'use strict';
const {comDestinos, aplicarComDiario} = require('./transacao-sistema');
const { randomUUID, createHash } = require('node:crypto');

const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');

const PAPEIS_TALK = ['atendente', 'supervisor', 'admin_empresa', 'auditor'];

const acoes = [
  'Alterar gravação Talk',
  'Prévia de gravação Talk',
  'Confirmar gravação Talk',
  'Prévia de reversão Talk',
  'Confirmar reversão Talk',
];

function exigir(ok, msg = 'Dados alterados. Atualize a ficha e confira a origem.', status = 409) {
  if (!ok) throw Object.assign(new Error(msg), { status });
}

function campos(c, permitidos) {
  exigir(c && typeof c === 'object' && Object.keys(c).every(k => permitidos.includes(k)), 'Campos inválidos para gravação no IA Talk.', 422);
}

function validarDadosTalk(d) {
  exigir(d && typeof d === 'object' && !Array.isArray(d), 'Dados inválidos.', 422);
  const permitidos = ['papel', 'situacao', 'nome', 'email', 'telefone'];
  exigir(Object.keys(d).length > 0 && Object.keys(d).every(k => permitidos.includes(k)), 'Campos não permitidos para IA Talk.', 422);
  const out = {};
  if (Object.hasOwn(d, 'papel')) {
    const papel = String(d.papel || '').trim();
    exigir(PAPEIS_TALK.includes(papel), 'Papel inválido no IA Talk.', 422);
    out.papel = papel;
  }
  if (Object.hasOwn(d, 'situacao')) {
    const situacao = String(d.situacao || '').trim();
    exigir(['ativo', 'inativo'].includes(situacao), 'Situação inválida no IA Talk.', 422);
    out.situacao = situacao;
  }
  if (Object.hasOwn(d, 'nome')) {
    const nome = String(d.nome || '').trim();
    exigir(nome.length > 0 && nome.length <= 120 && !/[\x00-\x1f]/.test(nome), 'Nome inválido.', 422);
    out.nome = nome;
  }
  if (Object.hasOwn(d, 'email')) {
    const email = String(d.email || '').trim().toLowerCase().slice(0, 160);
    if (email) exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'E-mail inválido.', 422);
    out.email = email || null;
  }
  if (Object.hasOwn(d, 'telefone')) {
    const tel = String(d.telefone || '').replace(/\D/g, '');
    exigir(/^\d{10,15}$/.test(tel), 'Telefone inválido para IA Talk.', 422);
    out.telefone = tel;
  }
  return out;
}

function gravacaoTalk(db, backends = {}) {
  const getTalkDb = backends.getTalkDb;
  const disponivel = () => typeof getTalkDb === 'function';

  const consultar = (sql, ...args) => db.consultar(sql, ...args)[0];
  const operacao = (id, empresa) => consultar('SELECT * FROM HUB_OperacaoSistema WHERE id=? AND empresa=? AND sistema=?', id, empresa, 'ia-talk');
  const controle = ctx => ctx.dados.fase2.chaves.find(c => c.id === 'talk-usuarios');

  function resolverEmpresaTalk(tDb, hubEmpresaId) {
    const rows = tDb.prepare('SELECT id FROM empresas WHERE hub_empresa_id=?').all(Number(hubEmpresaId));
    exigir(rows.length === 1, 'Vínculo de empresa no IA Talk não comprovado.');
    return rows[0].id;
  }

  function estadoAtualMembro(tDb, hubEmpresaId, membroId) {
    const talkEmpresaId = resolverEmpresaTalk(tDb, hubEmpresaId);
    const membro = tDb.prepare('SELECT id,empresa_id,usuario_id,papel,situacao,atualizado_em FROM membros WHERE id=? AND empresa_id=?').get(String(membroId), talkEmpresaId);
    if (!membro) return null;
    const usuario = tDb.prepare('SELECT id,nome,email,telefone,situacao,atualizado_em FROM usuarios WHERE id=?').get(membro.usuario_id);
    if (!usuario) return null;
    const outrasEmpresas = tDb.prepare('SELECT count(*) n FROM membros WHERE usuario_id=? AND empresa_id<>?').get(membro.usuario_id, talkEmpresaId).n;
    return { talkEmpresaId, membro, usuario, exclusivo: outrasEmpresas === 0 };
  }

  function contarAtendimentosEmAndamento(tDb, talkEmpresaId, usuarioId) {
    return tDb.prepare("SELECT count(*) n FROM conversas WHERE empresa_id=? AND responsavel_id=? AND situacao='aberta'").get(talkEmpresaId, usuarioId).n;
  }

  function revogarSessoesTalk(tDb, talkEmpresaId, usuarioId) {
    require('../../../IA Talk/backend/acesso/sessoes').revogarDoUsuario(tDb, usuarioId, {empresaId:talkEmpresaId});
  }

  function resumo({membro,usuario}) {
    return {papel:membro.papel,situacao:membro.situacao,nome:usuario.nome,email:usuario.email,telefone:usuario.telefone};
  }

  function registrar(op, estado) {
    if (estado === 'aplicada') {
      const ordem = (consultar("SELECT COALESCE(MAX(ordem_aplicacao),0) n FROM HUB_OperacaoSistema WHERE sistema='ia-talk'")?.n || 0) + 1;
      db.gravarSql('UPDATE HUB_OperacaoSistema SET estado=?,ordem_aplicacao=? WHERE id=?', estado, ordem, op.id);
    } else {
      db.gravarSql('UPDATE HUB_OperacaoSistema SET estado=? WHERE id=?', estado, op.id);
    }
    const tipo = op.retorno ? 'Reversão IA Talk' : 'Gravação IA Talk';
    db.evento(op.empresa, op.operador, tipo, op.id, {
      detalhe: 'IA Talk · membro ' + op.alvo + ' · ' + estado + ' · ' + op.id,
      retorno: op.retorno,
    });
  }

  function recuperar() {
    if (!disponivel() || !consultar("SELECT 1 FROM HUB_OperacaoSistema WHERE sistema='ia-talk' AND estado='aplicando' LIMIT 1")) return;
    const tDb = getTalkDb();
    comDestinos([tDb], () => db.atomico(() => {
      const pendentes = db.consultar("SELECT * FROM HUB_OperacaoSistema WHERE sistema='ia-talk' AND estado='aplicando'");
      if (!pendentes.length) return;
      for (const op of pendentes) {
        const atual = estadoAtualMembro(tDb, op.empresa, op.alvo);
        const atualHash = atual ? hash({ membro: atual.membro, usuario: atual.usuario }) : null;
        registrar(op, atualHash === op.depois_hash ? 'aplicada' : atualHash === op.antes_hash ? 'interrompida' : 'conflito');
      }
    }));
  }

  function apresentar(ctx, sistema) {
    const chave = controle(ctx);
    if (!chave) return;
    chave.podeGravarTalk = disponivel() && sistema === 'ia-talk';
    if (!chave.podeGravarTalk || !chave.gravacaoTalk) return;
    const ultimas = new Map();
    for (const op of db.consultar(
      "SELECT id,alvo,retorno FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-talk' AND estado='aplicada' ORDER BY COALESCE(ordem_aplicacao,0),rowid",
      ctx.dados.empresa
    )) {
      ultimas.set(String(op.alvo), op.retorno ? null : op.id);
    }
    for (const p of ctx.dados.pessoas) {
      const talkOrigem = p.chaves.map(k => ctx.estado.anteriores.get(k)).find(r => r?.sistema === 'IA Talk' && r.entidade === 'membros');
      if (talkOrigem) {
        p.reverterTalk = ultimas.get(String(talkOrigem.id));
        const m = estadoAtualMembro(getTalkDb(), ctx.dados.empresa, talkOrigem.id)?.membro;
        if (m) p.atualTalk = { papel:m.papel, situacao:m.situacao };
      }
    }
  }

  function executar(ler, empresa, autor, acao, c) {
    const confirmar = acao.startsWith('Confirmar');
    const voltar = acao.includes('reversão');

    function contexto() {
      const ctx = ler();
      const chave = controle(ctx);
      exigir(disponivel() && chave?.pronta && chave.modo === 'novo', 'A gravação exige Usuários e papéis em Novo e o gravador IA Talk habilitado.', 403);
      if (acao !== 'Alterar gravação Talk') exigir(chave.gravacaoTalk, 'Gravação do IA Talk desligada nesta empresa.', 403);
      return ctx;
    }

    if (acao === 'Alterar gravação Talk') {
      return db.atomico(() => {
        const ctx = contexto();
        campos(c, ['referencia', 'id', 'ligada', 'confirmado']);
        exigir(c.referencia === ctx.referencia);
        exigir(c.id === 'talk-usuarios' && typeof c.ligada === 'boolean' && c.confirmado === true, 'Confirme a alteração da gravação do IA Talk.', 422);
        const chave = controle(ctx);
        if (chave.gravacaoTalk !== c.ligada) {
          db.evento(empresa, autor, acao, c.id, { ligada: c.ligada, detalhe: 'IA Talk · ' + (c.ligada ? 'Ligada' : 'Desligada') });
        }
        return 'Gravação do IA Talk atualizada.';
      });
    }

    const tDb = getTalkDb();

    const op = db.atomico(() => {
      const ctx = contexto();
      const chave = controle(ctx);

      if (voltar) {
        campos(c, ['referencia', 'fichaId', 'retorno', ...(confirmar ? ['operacao', 'confirmado'] : [])]);
        exigir(typeof c.fichaId === 'string' && typeof c.retorno === 'string', 'Parâmetros inválidos para reversão.', 422);
        let item;
        if (confirmar) {
          exigir(c.confirmado === true && typeof c.operacao === 'string', 'Confirmação explícita obrigatória.', 422);
          item = operacao(c.operacao, empresa);
          exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoTalk &&
            item.referencia === c.referencia && item.retorno === c.retorno);
          if (item.estado === 'aplicada') return { operacao: item.id, estado: 'aplicada', repetida: true };
          exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida.');
        }
        exigir(ctx.referencia === c.referencia);
        const p = ctx.cadastro.porId.get(c.fichaId);
        const talkOrigem = p?.chaves.map(k => ctx.estado.anteriores.get(k)).find(r => r?.sistema === 'IA Talk' && r.entidade === 'membros');
        exigir(talkOrigem, 'Ficha sem vínculo IA Talk importado.');
        const anterior = operacao(c.retorno, empresa);
        exigir(anterior && anterior.estado === 'aplicada' && !anterior.retorno && anterior.alvo === String(talkOrigem.id) &&
          p.reverterTalk === anterior.id, 'Reversão bloqueada. O membro mudou ou já foi desfeito.');
        const atual = estadoAtualMembro(tDb, empresa, talkOrigem.id);
        exigir(atual && hash({ membro: atual.membro, usuario: atual.usuario }) === anterior.depois_hash,
          'O membro foi alterado posteriormente. Reversão bloqueada.');

        const restaurar = JSON.parse(anterior.payload_reversao).snapshot;
        exigir(atual.exclusivo || ['nome','email','telefone'].every(k => restaurar.usuario[k] === atual.usuario[k]), 'Usuário compartilhado. Reversão global bloqueada.');
        if (!confirmar) {
          const id = randomUUID();
          const agora = Date.now();
          db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-talk' AND estado='prevista' AND expira<=?", agora);
          db.gravarSql(
            `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
             VALUES(?,?,'ia-talk',?,?,?,?,'atualizar',?,?,?, ?,NULL,?,?,'prevista',?)`,
            id, empresa, autor, chave.geracaoTalk, c.fichaId, String(talkOrigem.id), ctx.estado.atual?.id || '',
            c.referencia, anterior.depois_hash, anterior.antes_hash, anterior.payload_reversao, anterior.id, agora + 600000
          );
          return { operacao: id, acao: 'reverter', alvo: String(talkOrigem.id), antes: resumo(atual), depois: resumo(restaurar) };
        }
        exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-talk' AND alvo=? AND estado='aplicando'", item.alvo), 'Membro em processamento.');
        db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando' WHERE id=?", item.id);
        return { ...item, snapshotAnterior: JSON.parse(anterior.payload_reversao), aplicar: true, voltar: true };
      }

      campos(c, ['referencia', 'fichaId', 'dados', ...(confirmar ? ['operacao', 'confirmado'] : [])]);
      exigir(typeof c.fichaId === 'string', 'Ficha inválida.', 422);
      const dadosTalk = validarDadosTalk(c.dados);
      const propostaHash = hash([c.fichaId, dadosTalk]);
      let item;
      if (confirmar) {
        exigir(c.confirmado === true && typeof c.operacao === 'string', 'Confirmação explícita obrigatória.', 422);
        item = operacao(c.operacao, empresa);
        exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoTalk &&
          item.referencia === c.referencia && !item.retorno);
        if (item.estado === 'aplicada') {
          exigir(item.proposta_hash === propostaHash);
          return { operacao: item.id, estado: 'aplicada', repetida: true };
        }
        exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida ou encerrada.');
      }
      exigir(ctx.referencia === c.referencia);
      const p = ctx.cadastro.porId.get(c.fichaId);
      const talkOrigem = p?.chaves.map(k => ctx.estado.anteriores.get(k)).find(r => r?.sistema === 'IA Talk' && r.entidade === 'membros');
      exigir(talkOrigem, 'Ficha sem membro IA Talk importado.');
      const atual = estadoAtualMembro(tDb, empresa, talkOrigem.id);
      exigir(atual, 'Membro não encontrado no IA Talk.');

      const alteraGlobal = Object.hasOwn(dadosTalk, 'nome') || Object.hasOwn(dadosTalk, 'email') || Object.hasOwn(dadosTalk, 'telefone');
      exigir(!alteraGlobal || atual.exclusivo, 'Usuário compartilhado entre empresas no IA Talk: edite apenas papel e situação nesta empresa.');
      if (dadosTalk.telefone) {
        const outro = tDb.prepare('SELECT id FROM usuarios WHERE telefone=? AND id<>?').get(dadosTalk.telefone, atual.usuario.id);
        exigir(!outro, 'Este celular já pertence a outro usuário no IA Talk.');
      }

      const antesHash = hash({ membro: atual.membro, usuario: atual.usuario });
      const stamp = item?.payload_reversao
        ? (JSON.parse(item.payload_reversao).aplicado_em || new Date().toISOString())
        : new Date().toISOString();

      if (!confirmar) {
        const id = randomUUID();
        const agora = Date.now();
        db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-talk' AND ((estado='prevista' AND expira<=?) OR (estado IN ('interrompida','conflito') AND expira<=?))", agora, agora - 2592000000);
        exigir(consultar("SELECT count(*) n FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-talk' AND operador=? AND estado='prevista'", empresa, autor).n < 100, 'Limite de prévias.', 429);
        db.gravarSql(
          `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
           VALUES(?,?,'ia-talk',?,?,?,?,'atualizar',?,?,?,?,?,?,NULL,'prevista',?)`,
          id, empresa, autor, chave.geracaoTalk, c.fichaId, String(talkOrigem.id), ctx.estado.atual?.id || '',
          c.referencia, antesHash, '', propostaHash, JSON.stringify({ snapshot: { membro: atual.membro, usuario: atual.usuario }, aplicado_em: stamp }), agora + 600000
        );
        return { operacao: id, acao: 'atualizar', alvo: String(talkOrigem.id), papel: dadosTalk.papel || atual.membro.papel, antes:resumo(atual), depois:dadosTalk };
      }

      exigir(item.antes_hash === antesHash && item.proposta_hash === propostaHash);
      exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-talk' AND alvo=? AND estado='aplicando'", item.alvo), 'Membro em processamento.');
      db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando' WHERE id=?", item.id);
      return { ...item, dadosTalk, atual, stamp, aplicar: true, voltar: false };
    });

    if (!op.aplicar) return op;
    try {
      return aplicarComDiario(db, [tDb], op, () => {
        const ctx = contexto();
        exigir(op.expira > Date.now(), 'A prévia venceu.');
        exigir(operacao(op.id, empresa).estado === 'aplicando' && ctx.referencia === op.referencia && controle(ctx).geracaoTalk === op.chave);

        const atual = estadoAtualMembro(tDb, empresa, op.alvo);
        exigir(atual && hash({ membro: atual.membro, usuario: atual.usuario }) === op.antes_hash);
        const destino = op.voltar ? op.snapshotAnterior.snapshot : null;
        const alteraGlobal = destino
          ? ['nome','email','telefone'].some(k => destino.usuario[k] !== atual.usuario[k])
          : ['nome','email','telefone'].some(k => Object.hasOwn(op.dadosTalk,k));
        exigir(!alteraGlobal || atual.exclusivo, 'Usuário compartilhado. Alteração global bloqueada.');
        if (destino?.membro.situacao === 'inativo' && atual.membro.situacao !== 'inativo')
          exigir(!contarAtendimentosEmAndamento(tDb, atual.talkEmpresaId, atual.usuario.id), 'Transfira as conversas abertas antes de reverter.');
        if (op.voltar) {
          const snap = op.snapshotAnterior.snapshot;
          if (snap.membro.situacao === 'inativo' && atual.membro.situacao !== 'inativo')
            require('../../../IA Talk/backend/atuacao').revogarDoUsuario(tDb, {empresaId:atual.talkEmpresaId,usuarioId:atual.usuario.id});
          if (alteraGlobal) tDb.prepare('UPDATE usuarios SET nome=?, email=?, telefone=?, atualizado_em=? WHERE id=?')
            .run(snap.usuario.nome, snap.usuario.email, snap.usuario.telefone, snap.usuario.atualizado_em, snap.usuario.id);
          tDb.prepare('UPDATE membros SET papel=?, situacao=?, atualizado_em=? WHERE id=?')
            .run(snap.membro.papel, snap.membro.situacao, snap.membro.atualizado_em, snap.membro.id);
          revogarSessoesTalk(tDb, snap.membro.empresa_id, snap.usuario.id);
        } else {
          const { membro, usuario, talkEmpresaId } = op.atual;
          const d = op.dadosTalk;
          const novoPapel = d.papel ?? membro.papel;
          const novaSituacao = d.situacao ?? membro.situacao;
          const inativando = novaSituacao === 'inativo' && membro.situacao !== 'inativo';
          if (inativando) {
            const emAndamento = contarAtendimentosEmAndamento(tDb, talkEmpresaId, usuario.id);
            exigir(emAndamento === 0, `Usuário ainda tem ${emAndamento} atendimento(s) em andamento. Transfira antes de inativar.`);
          }
          if (Object.hasOwn(d, 'nome') || Object.hasOwn(d, 'email') || Object.hasOwn(d, 'telefone')) {
            tDb.prepare('UPDATE usuarios SET nome=?, email=?, telefone=?, atualizado_em=? WHERE id=?')
              .run(d.nome ?? usuario.nome, Object.hasOwn(d, 'email') ? d.email : usuario.email, d.telefone ?? usuario.telefone, op.stamp, usuario.id);
          }
          tDb.prepare('UPDATE membros SET papel=?, situacao=?, atualizado_em=? WHERE id=?')
            .run(novoPapel, novaSituacao, op.stamp, membro.id);
          if (inativando) require('../../../IA Talk/backend/atuacao').revogarDoUsuario(tDb, {empresaId:talkEmpresaId,usuarioId:usuario.id});
          if (alteraGlobal || novoPapel !== membro.papel || novaSituacao !== membro.situacao) {
            revogarSessoesTalk(tDb, talkEmpresaId, usuario.id);
          }
        }

        const depois = estadoAtualMembro(tDb, empresa, op.alvo);
        const depoisHash = hash({ membro: depois.membro, usuario: depois.usuario });
        return depoisHash;
      }, registrar);
    } catch (err) {
      recuperar();
      throw err;
    }
  }

  recuperar();
  return { apresentar, executar };
}

module.exports = { gravacaoTalk, acoes };
