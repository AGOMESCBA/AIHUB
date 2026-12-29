'use strict';
const { randomUUID, createHash } = require('node:crypto');
const bcrypt = require('bcryptjs');
const json = require('../crud/usuarios-json');
const { montarNovaContaHub, atualizarParcialContaHub, CAMPOS_ATUALIZAVEIS } = require('../usuarios/atualizar-parcial');

const hash = u => createHash('sha256').update(JSON.stringify(u)).digest('hex');

const acoes = [
  'Alterar gravação IAHub',
  'Prévia de criação IAHub',
  'Confirmar criação IAHub',
  'Prévia de atualização IAHub',
  'Confirmar atualização IAHub',
  'Prévia de reversão IAHub',
  'Confirmar reversão IAHub',
];

function exigir(ok, msg = 'Dados alterados. Atualize a ficha e confira a origem.', status = 409) {
  if (!ok) throw Object.assign(new Error(msg), { status });
}

function campos(c, permitidos) {
  exigir(c && typeof c === 'object' && Object.keys(c).every(k => permitidos.includes(k)), 'Campos inválidos para gravação no IAHub.', 422);
}

function contaExclusiva(lista, id, empresa) {
  const itens = lista.filter(u => String(u.id) === String(id));
  const u = itens[0];
  exigir(
    itens.length === 1 && u.role === 'usuario' && Array.isArray(u.empresas) &&
    u.empresas.length === 1 && String(u.empresas[0]) === String(empresa),
    'Conta ausente, duplicada ou compartilhada entre empresas.'
  );
  return u;
}

function gravacaoHub(db, arquivoUsuarios) {
  const consultar = (sql, ...args) => db.consultar(sql, ...args)[0];
  const operacao = (id, empresa) => consultar('SELECT * FROM HUB_OperacaoSistema WHERE id=? AND empresa=? AND sistema=?', id, empresa, 'ia-admin');
  const controle = ctx => ctx.dados.fase2.chaves.find(c => c.id === 'hub-contas');

  function registrar(op, estado) {
    if (estado === 'aplicada') {
      const ordem = (consultar("SELECT COALESCE(MAX(ordem_aplicacao),0) n FROM HUB_OperacaoSistema WHERE sistema='ia-admin'")?.n || 0) + 1;
      db.gravarSql('UPDATE HUB_OperacaoSistema SET estado=?,ordem_aplicacao=? WHERE id=?', estado, ordem, op.id);
    } else {
      db.gravarSql('UPDATE HUB_OperacaoSistema SET estado=? WHERE id=?', estado, op.id);
    }
    const tipo = op.retorno ? 'Reversão IAHub' : op.acao === 'criar' ? 'Criação IAHub' : 'Atualização IAHub';
    db.evento(op.empresa, op.operador, tipo, op.id, {
      detalhe: 'IAHub · alvo ' + op.alvo + ' · ' + estado + ' · ' + op.id,
      retorno: op.retorno,
    });
  }

  function recuperar() {
    if (!arquivoUsuarios) return;
    db.atomico(() => {
      const pendentes = db.consultar("SELECT * FROM HUB_OperacaoSistema WHERE sistema='ia-admin' AND estado='aplicando'");
      if (!pendentes.length) return;
      const { lista } = json.ler(arquivoUsuarios);
      for (const op of pendentes) {
        if (op.acao === 'criar') {
          const criados = lista.filter(u => String(u.usuario || '').toLowerCase() === String(op.alvo).toLowerCase());
          const atual = criados.length === 1 ? hash(criados[0]) : null;
          registrar(op, atual === op.depois_hash ? 'aplicada' : criados.length === 0 ? 'interrompida' : 'conflito');
        } else {
          const alvos = lista.filter(u => String(u.id) === String(op.alvo));
          const atual = alvos.length === 1 ? hash(alvos[0]) : null;
          registrar(op, atual === op.depois_hash ? 'aplicada' : atual === op.antes_hash ? 'interrompida' : 'conflito');
        }
      }
    });
  }

  function apresentar(ctx, sistema) {
    const chave = controle(ctx);
    if (!chave) return;
    chave.podeGravarHub = !!arquivoUsuarios && sistema === 'ia-admin';
    if (!chave.podeGravarHub || !chave.gravacaoHub) return;
    const criadas = new Map(db.consultar(
      "SELECT ficha,alvo,payload_reversao FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-admin' AND acao='criar' AND estado='aplicada'",
      ctx.dados.empresa
    ).map(op => [op.ficha, JSON.parse(op.payload_reversao)]));
    const contas = new Map(json.ler(arquivoUsuarios).lista.map(u => [String(u.id),u]));
    const ultimas = new Map();
    for (const op of db.consultar(
      "SELECT id,alvo,retorno,acao FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-admin' AND estado='aplicada' ORDER BY COALESCE(ordem_aplicacao,0),rowid",
      ctx.dados.empresa
    )) {
      if (op.acao === 'atualizar') ultimas.set(String(op.alvo), op.retorno ? null : op.id);
    }
    for (const p of ctx.dados.pessoas) {
      const vinculadas = (p.membros || [p.id]).filter(id => criadas.has(id));
      if (vinculadas.length) {
        p.criacaoPendente = true;
        const criacao = criadas.get(vinculadas[0]);
        const u = contas.get(String(criacao.contaId));
        if (vinculadas.length === 1 && u && u.criado_em === criacao.aplicado_em &&
            Array.isArray(u.empresas) && u.empresas.length === 1 && String(u.empresas[0]) === String(ctx.dados.empresa)) {
          if (!p.contasHub.length) p.contasHub.push({id:String(u.id),nome:u.nome});
          if (p.contasHub.length === 1 && String(p.contasHub[0].id) === String(u.id)) {
            p.criadaHub = true;
            delete p.criacaoPendente;
          }
        }
      }
      if (p.contasHub.length === 1) {
        const id = String(p.contasHub[0].id), u = contas.get(id);
        if (u?.role === 'usuario' && Array.isArray(u.empresas) && u.empresas.length === 1 && String(u.empresas[0]) === String(ctx.dados.empresa)) {
          p.reverterHub = ultimas.get(id);
          p.atualHub = {nome:u.nome, celular:u.celular, email:u.email, ativo:!!u.ativo};
        }
      }
    }
  }

  function executar(ler, empresa, autor, acao, c, usuarioId) {
    const confirmar = acao.startsWith('Confirmar');
    const voltar = acao.includes('reversão');
    const criar = acao.includes('criação');

    function contexto() {
      const ctx = ler();
      const chave = controle(ctx);
      exigir(arquivoUsuarios && chave?.pronta && chave.modo === 'novo', 'A gravação completa exige o cadastro Novo e o piloto IAHub habilitado.', 403);
      if (acao !== 'Alterar gravação IAHub') exigir(chave.gravacaoHub, 'Gravação completa do IAHub desligada nesta empresa.', 403);
      return ctx;
    }

    if (acao === 'Alterar gravação IAHub') {
      return db.atomico(() => {
        const ctx = contexto();
        campos(c, ['referencia', 'id', 'ligada', 'confirmado']);
        exigir(c.referencia === ctx.referencia);
        exigir(c.id === 'hub-contas' && typeof c.ligada === 'boolean' && c.confirmado === true, 'Confirme a alteração da gravação IAHub.', 422);
        const chave = controle(ctx);
        if (chave.gravacaoHub !== c.ligada) {
          db.evento(empresa, autor, acao, c.id, { ligada: c.ligada, detalhe: 'IAHub completo · ' + (c.ligada ? 'Ligada' : 'Desligada') });
        }
        return 'Gravação completa do IAHub atualizada.';
      });
    }

    const op = db.atomico(() => {
      const ctx = contexto();
      const chave = controle(ctx);

      if (criar) {
        campos(c, ['referencia', 'fichaId', 'dados', ...(confirmar ? ['operacao', 'confirmado'] : [])]);
        exigir(typeof c.fichaId === 'string' && c.dados && typeof c.dados === 'object', 'Dados inválidos para criação.', 422);
        const propostaHash = hash([c.fichaId, c.dados]);
        let item;
        if (confirmar) {
          exigir(c.confirmado === true && typeof c.operacao === 'string', 'Confirmação explícita obrigatória.', 422);
          item = operacao(c.operacao, empresa);
          exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoHub &&
            item.referencia === c.referencia && item.acao === 'criar');
          if (item.estado === 'aplicada') {
            exigir(item.proposta_hash === propostaHash);
            return { operacao: item.id, estado: 'aplicada', repetida: true };
          }
          exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida ou encerrada.');
        }
        exigir(ctx.referencia === c.referencia);
        const p = ctx.cadastro.porId.get(c.fichaId);
        exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-admin' AND ficha=? AND acao='criar' AND estado IN ('aplicada','aplicando','conflito')", empresa, c.fichaId), 'Já existe uma criação para esta ficha. Confira o vínculo antes de prosseguir.');
        exigir(p && !p.criacaoPendente && p.contasHub.length === 0, 'Esta ficha já possui conta IAHub vinculada ou não existe.');
        const { lista } = json.ler(arquivoUsuarios);
        const agoraIso = item?.payload_reversao
          ? (JSON.parse(item.payload_reversao).aplicado_em || new Date().toISOString())
          : new Date().toISOString();
        const senhaTemporaria = randomUUID() + 'Aa1!';
        const senhaHash = bcrypt.hashSync(senhaTemporaria, 10);
        const novaConta = montarNovaContaHub(lista, c.dados, empresa, senhaHash, agoraIso);
        const antesHash = hash({ listaVaziaPara: novaConta.usuario });
        const depoisHash = hash(novaConta);

        if (!confirmar) {
          const id = randomUUID();
          const agora = Date.now();
          db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-admin' AND ((estado='prevista' AND expira<=?) OR (estado IN ('interrompida','conflito') AND expira<=?))", agora, agora - 2592000000);
          exigir(consultar("SELECT count(*) n FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-admin' AND operador=? AND estado='prevista'", empresa, autor).n < 100, 'Limite de prévias.', 429);
          db.gravarSql(
            `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
             VALUES(?,?,'ia-admin',?,?,?,?,'criar',?,?,?,?,?,?,NULL,'prevista',?)`,
            id, empresa, autor, chave.geracaoHub, c.fichaId, novaConta.usuario, ctx.estado.atual?.id || '',
            c.referencia, antesHash, depoisHash, propostaHash, JSON.stringify({ aplicado_em: agoraIso, contaId:novaConta.id }), agora + 600000
          );
          return { operacao: id, acao: 'criar', usuario: novaConta.usuario, nome: novaConta.nome, empresa };
        }

        exigir(item.proposta_hash === propostaHash && JSON.parse(item.payload_reversao).contaId === novaConta.id);
        exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-admin' AND alvo=? AND estado='aplicando'", item.alvo), 'Operação em processamento.');
        db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando',depois_hash=? WHERE id=?", depoisHash, item.id);
        return { ...item, depois_hash: depoisHash, novaConta, aplicar: true };
      }

      if (voltar) {
        campos(c, ['referencia', 'fichaId', 'retorno', ...(confirmar ? ['operacao', 'confirmado'] : [])]);
        exigir(typeof c.fichaId === 'string' && typeof c.retorno === 'string', 'Parâmetros inválidos para reversão.', 422);
        let item;
        if (confirmar) {
          exigir(c.confirmado === true && typeof c.operacao === 'string', 'Confirmação explícita obrigatória.', 422);
          item = operacao(c.operacao, empresa);
          exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoHub &&
            item.referencia === c.referencia && item.retorno === c.retorno);
          if (item.estado === 'aplicada') return { operacao: item.id, estado: 'aplicada', repetida: true };
          exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida.');
        }
        exigir(ctx.referencia === c.referencia);
        const p = ctx.cadastro.porId.get(c.fichaId);
        exigir(p && p.contasHub.length === 1);
        const idConta = String(p.contasHub[0].id);
        const anterior = operacao(c.retorno, empresa);
        exigir(anterior && anterior.estado === 'aplicada' && !anterior.retorno && anterior.acao === 'atualizar' &&
          anterior.alvo === idConta && p.reverterHub === anterior.id, 'Reversão bloqueada. A conta mudou ou já foi desfeita.');
        const u = contaExclusiva(json.ler(arquivoUsuarios).lista, idConta, empresa);
        exigir(hash(u) === anterior.depois_hash, 'A conta foi alterada posteriormente. Reversão bloqueada.');
        const dadosAnteriores = JSON.parse(anterior.payload_reversao);
        const contaRevertida = { ...u, ...dadosAnteriores.patch };
        for (const k of dadosAnteriores.ausentes || []) delete contaRevertida[k];
        if (dadosAnteriores.atualizado_em === undefined) delete contaRevertida.atualizado_em;
        else contaRevertida.atualizado_em = dadosAnteriores.atualizado_em;
        exigir(hash(contaRevertida) === anterior.antes_hash, 'Estado anterior incompatível.');

        if (!confirmar) {
          const id = randomUUID();
          const agora = Date.now();
          db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-admin' AND estado='prevista' AND expira<=?", agora);
          db.gravarSql(
            `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
             VALUES(?,?,'ia-admin',?,?,?,?,'atualizar',?,?,?, ?,NULL,?,?,'prevista',?)`,
            id, empresa, autor, chave.geracaoHub, c.fichaId, idConta, ctx.estado.atual?.id || '',
            c.referencia, anterior.depois_hash, anterior.antes_hash, anterior.payload_reversao, anterior.id, agora + 600000
          );
          return { operacao: id, acao: 'reverter', conta: idConta, antes: Object.fromEntries(Object.keys(dadosAnteriores.patch).map(k => [k,u[k]])), depois: dadosAnteriores.patch };
        }

        exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-admin' AND alvo=? AND estado='aplicando'", item.alvo), 'Conta em processamento.');
        db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando' WHERE id=?", item.id);
        return { ...item, contaRevertida, aplicar: true };
      }

      // Atualização parcial (nome, celular, email, ativo)
      campos(c, ['referencia', 'fichaId', 'patch', ...(confirmar ? ['operacao', 'confirmado'] : [])]);
      exigir(typeof c.fichaId === 'string' && c.patch && typeof c.patch === 'object', 'Dados inválidos para atualização.', 422);
      const propostaHash = hash([c.fichaId, c.patch]);
      let item;
      if (confirmar) {
        exigir(c.confirmado === true && typeof c.operacao === 'string', 'Confirmação explícita obrigatória.', 422);
        item = operacao(c.operacao, empresa);
        exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoHub &&
          item.referencia === c.referencia && item.acao === 'atualizar' && !item.retorno);
        if (item.estado === 'aplicada') {
          exigir(item.proposta_hash === propostaHash);
          return { operacao: item.id, estado: 'aplicada', repetida: true };
        }
        exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida ou encerrada.');
      }
      exigir(ctx.referencia === c.referencia);
      const p = ctx.cadastro.porId.get(c.fichaId);
      exigir(p && p.contasHub.length === 1 && (p.criadaHub || (p.chaves.length === 1 && p.membros.length === 1)) && !p.revisao,
        'É necessária uma única conta IAHub exclusiva e sem pendências.');
      const idConta = String(p.contasHub[0].id);
      const u = contaExclusiva(json.ler(arquivoUsuarios).lista, idConta, empresa);
      const agoraIso = item?.payload_reversao ? (JSON.parse(item.payload_reversao).aplicado_em || new Date().toISOString()) : new Date().toISOString();
      const { conta: contaAtualizada, mudou } = atualizarParcialContaHub(u, c.patch, agoraIso);
      exigir(mudou, 'Nenhuma alteração detectada em relação à conta atual.', 422);

      const patchReversao = {};
      for (const k of Object.keys(c.patch)) {
        if (CAMPOS_ATUALIZAVEIS.includes(k)) patchReversao[k] = u[k];
      }
      const payloadReversao = JSON.stringify({ patch: patchReversao, ausentes: Object.keys(c.patch).filter(k => !Object.hasOwn(u,k)), atualizado_em: u.atualizado_em, aplicado_em: agoraIso });
      const antesHash = hash(u);
      const depoisHash = hash(contaAtualizada);

      if (!confirmar) {
        const id = randomUUID();
        const agora = Date.now();
        db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-admin' AND ((estado='prevista' AND expira<=?) OR (estado IN ('interrompida','conflito') AND expira<=?))", agora, agora - 2592000000);
        exigir(consultar("SELECT count(*) n FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-admin' AND operador=? AND estado='prevista'", empresa, autor).n < 100, 'Limite de prévias.', 429);
        db.gravarSql(
          `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
           VALUES(?,?,'ia-admin',?,?,?,?,'atualizar',?,?,?,?,?,?,NULL,'prevista',?)`,
          id, empresa, autor, chave.geracaoHub, c.fichaId, idConta, ctx.estado.atual?.id || '',
          c.referencia, antesHash, depoisHash, propostaHash, payloadReversao, agora + 600000
        );
        return { operacao: id, acao: 'atualizar', conta: idConta, antes: patchReversao, depois: c.patch };
      }

      exigir(item.antes_hash === antesHash && item.proposta_hash === propostaHash);
      exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-admin' AND alvo=? AND estado='aplicando'", item.alvo), 'Conta em processamento.');
      db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando' WHERE id=?", item.id);
      return { ...item, contaAtualizada, aplicar: true };
    });

    if (!op.aplicar) return op;
    try {
      return db.atomico(() => {
        const ctx = contexto();
        exigir(op.expira > Date.now(), 'A prévia venceu. Confira novamente.');
        exigir(operacao(op.id, empresa).estado === 'aplicando' && ctx.referencia === op.referencia && controle(ctx).geracaoHub === op.chave);
        json.editar(arquivoUsuarios, lista => {
          if (usuarioId !== undefined) {
            exigir(lista.some(u => u.id === usuarioId && u.role === 'admin' && u.ativo), 'A autorização do operador mudou.', 403);
          }
          if (op.acao === 'criar') {
            exigir(!lista.some(u => String(u.usuario || '').toLowerCase() === String(op.alvo).toLowerCase()), 'Login já cadastrado no IAHub.', 409);
            const proximoId = lista.length ? Math.max(...lista.map(u => Number(u.id) || 0)) + 1 : 1;
            exigir(proximoId === op.novaConta.id, 'Outra conta foi criada. Confira novamente.');
            const nova = op.novaConta;
            lista.push(nova);
            return true;
          }
          const u = contaExclusiva(lista, op.alvo, empresa);
          exigir(hash(u) === op.antes_hash);
          const alvoFinal = voltar ? op.contaRevertida : op.contaAtualizada;
          exigir(hash(alvoFinal) === op.depois_hash);
          lista[lista.indexOf(u)] = alvoFinal;
          return true;
        });
        registrar(op, 'aplicada');
        return { operacao: op.id, estado: 'aplicada', repetida: false };
      });
    } catch (err) {
      recuperar();
      throw err;
    }
  }

  recuperar();
  return { apresentar, executar };
}

module.exports = { gravacaoHub, acoes };
