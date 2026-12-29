'use strict';
const {comDestinos, aplicarComDiario} = require('./transacao-sistema');
const { randomUUID, createHash } = require('node:crypto');

const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');

const MODULOS_PROTHEUS_LEGADO = {
  financeiro: 'modulo_financeiro',
  compras: 'modulo_compras',
  faturamento: 'modulo_faturamento',
  comissao: 'modulo_comissao',
  estoque: 'modulo_estoque',
};

const PAPEIS_SOFTEXPERT = ['cliente', 'cliente_gestor', 'analista', 'gestor'];

const acoes = [
  'Alterar gravação Command',
  'Prévia de gravação Command',
  'Confirmar gravação Command',
  'Prévia de reversão Command',
  'Confirmar reversão Command',
];

function exigir(ok, msg = 'Dados alterados. Atualize a ficha e confira a origem.', status = 409) {
  if (!ok) throw Object.assign(new Error(msg), { status });
}

function campos(c, permitidos) {
  exigir(c && typeof c === 'object' && Object.keys(c).every(k => permitidos.includes(k)), 'Campos inválidos para gravação no IA Command.', 422);
}

function normalizarListaSegura(lista, nomeCampo) {
  exigir(Array.isArray(lista) && lista.length > 0 && lista.length <= 200, `${nomeCampo} deve ser uma lista não vazia.`, 422);
  const out = [];
  for (const raw of lista) {
    exigir(typeof raw === 'string' && /^[a-z0-9_-]{1,40}$/i.test(raw.trim()), 'Código de escopo inválido.',422);
    const v = raw.trim();
    exigir(v && v !== '*' && v.toLowerCase() !== 'all' && !/[\x00-\x1f]/.test(v), `Valor não permitido em ${nomeCampo}: ${v || 'vazio'}.`, 422);
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

function validarDadosCommand(d) {
  exigir(d && typeof d === 'object' && !Array.isArray(d), 'Dados inválidos.', 422);
  const permitidos = [
    'ativo', 'erp_tipo', 'erp_id', 'cod_aprov_erp', 'cod_cliente_erp',
    'modulos', 'empresas_permitidas', 'filiais_permitidas',
  ];
  exigir(Object.keys(d).length > 0 && Object.keys(d).every(k => permitidos.includes(k)), 'Campos não permitidos para IA Command.', 422);

  const out = {};
  if (Object.hasOwn(d, 'ativo')) {
    exigir(typeof d.ativo === 'boolean', 'Situação ativo inválida.', 422);
    out.ativo = d.ativo ? 1 : 0;
  }
  if (Object.hasOwn(d, 'erp_tipo')) {
    const tipo = String(d.erp_tipo || '').trim().toLowerCase();
    exigir(['', 'usuario', 'gestor'].includes(tipo), 'erp_tipo inválido (use "", "usuario" ou "gestor").', 422);
    out.erp_tipo = tipo;
  }
  for (const campo of ['erp_id', 'cod_aprov_erp', 'cod_cliente_erp']) {
    if (Object.hasOwn(d, campo)) {
      const v = String(d[campo] || '').trim().toUpperCase();
      exigir(v.length <= 60 && !/[\x00-\x1f]/.test(v), `Valor inválido para ${campo}.`, 422);
      out[campo] = v || null;
    }
  }
  if (Object.hasOwn(d, 'modulos')) {
    exigir(Array.isArray(d.modulos) && d.modulos.length <= 50, 'Lista de módulos inválida.', 422);
    out.modulos = d.modulos.map(m => {
      exigir(m && typeof m === 'object', 'Item de módulo inválido.', 422);
      const erp = String(m.erp || '').trim().toLowerCase();
      const modulo = String(m.modulo || '').trim().toLowerCase();
      exigir(['protheus', 'softexpert'].includes(erp), 'ERP inválido no módulo.', 422);
      exigir(modulo.length > 0 && modulo.length <= 60 && /^[a-z0-9_-]+$/.test(modulo), 'Nome de módulo inválido.', 422);
      exigir(typeof m.liberado === 'boolean', 'Liberado deve ser booleano.',422);
      const liberado = m.liberado ? 1 : 0;
      let papel = null;
      if (m.papel !== undefined && m.papel !== null && m.papel !== '') {
        const p = String(m.papel).trim().toLowerCase();
        if (erp === 'softexpert') exigir(PAPEIS_SOFTEXPERT.includes(p), 'Papel SoftExpert inválido.', 422);
        else exigir(['vendedor', 'aprovador', 'cliente', 'gestor'].includes(p), 'Papel Protheus inválido.', 422);
        papel = p;
      }
      const codigoIdentidade = String(m.codigo_identidade || '').trim().toUpperCase() || null;
      return { erp, modulo, liberado, papel, codigo_identidade: codigoIdentidade };
    });
  }
  if (Object.hasOwn(d, 'empresas_permitidas')) {
    out.empresas_permitidas = normalizarListaSegura(d.empresas_permitidas, 'empresas_permitidas');
  }
  if (Object.hasOwn(d, 'filiais_permitidas')) {
    out.filiais_permitidas = normalizarListaSegura(d.filiais_permitidas, 'filiais_permitidas');
  }
  return out;
}

// O catálogo autorizado vem do Protheus. Só se admite restringir o escopo
// sincronizado, mantendo a empresa e o grupo de cada filial.
function limitarEscopo(permissao, dados, empresa) {
  const empresas = JSON.parse(permissao.empresas_permitidas_json || '[]');
  const grupos = JSON.parse(permissao.filiais_permitidas_json || '[]');
  exigir(Array.isArray(empresas) && Array.isArray(grupos), 'Escopo inválido. Sincronize pelo Protheus.');
  const codigo = e => String(e?.codigoProtheus || e?.codigo_protheus || '').trim();
  const autorizadas = empresas.filter(e => Number(e.empresaId ?? e.empresa_id) === Number(empresa) && codigo(e));
  const selecionadas = dados.empresas_permitidas ?? autorizadas.map(codigo);
  const manter = autorizadas.filter(e => selecionadas.includes(codigo(e)));
  exigir(manter.length && manter.length === selecionadas.length && selecionadas.every(c => manter.filter(e => codigo(e) === c).length === 1),
    'Empresa não comprovada no escopo sincronizado.',422);
  if (dados.empresas_permitidas) {
    exigir(autorizadas.length === empresas.length, 'Confira o escopo multiempresa no Protheus.');
    dados.empresas_permitidas = manter;
  }
  if (dados.filiais_permitidas) {
    const ids = dados.filiais_permitidas;
    const vistos = new Set();
    dados.filiais_permitidas = grupos.map(g => {
      if (!selecionadas.includes(codigo(g))) return g;
      exigir(Array.isArray(g.filiais), 'Filiais não sincronizadas.');
      const filiais = g.filiais.filter(f => ids.includes(f));
      exigir(filiais.length && !filiais.some(f => vistos.has(f)), 'Filial ausente ou ambígua no grupo.',422);
      filiais.forEach(f => vistos.add(f));
      return {...g, filiais};
    });
    exigir(ids.every(f => vistos.has(f)) && selecionadas.every(c => grupos.filter(g => codigo(g) === c).length === 1),
      'Filial não comprovada no escopo sincronizado.',422);
  }
}

function gravacaoCommand(db, backends = {}) {
  const getCommandDb = backends.getCommandDb;
  const disponivel = () => typeof getCommandDb === 'function';

  const consultar = (sql, ...args) => db.consultar(sql, ...args)[0];
  const operacao = (id, empresa) => consultar('SELECT * FROM HUB_OperacaoSistema WHERE id=? AND empresa=? AND sistema=?', id, empresa, 'ia-command');
  const controle = ctx => ctx.dados.fase2.chaves.find(c => c.id === 'command-numeros');

  function estadoAtualNumero(cDb, empresa, numeroId) {
    const eid = Number(empresa);
    const num = cDb.prepare(`
      SELECT id,empresa_id,nome,numero,ativo,erp_tipo,erp_id,cod_cliente_erp,cod_aprov_erp,
             modulo_financeiro,modulo_compras,modulo_comissao,modulo_faturamento,modulo_estoque,atualizado_em
        FROM whatsapp_allowed_numbers WHERE empresa_id=? AND id=?
    `).get(eid, String(numeroId));
    if (!num) return null;
    const modulos = cDb.prepare(`
      SELECT id,erp,modulo,liberado,papel,codigo_identidade,criado_em,atualizado_em
        FROM whatsapp_numero_modulos WHERE empresa_id=? AND numero_id=? ORDER BY erp,modulo
    `).all(eid, num.id);
    const digitos = String(num.numero || '').replace(/\D/g, '');
    const temPerms = cDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='protheus_web_user_permissions'").get();
    let webPerm = null;
    let webPermAmbiguo = false;
    if (temPerms && digitos) {
      const candidatas = cDb.prepare('SELECT id,celular,empresas_permitidas_json,filiais_permitidas_json,atualizado_em FROM protheus_web_user_permissions WHERE empresa_id=? AND ativo=1').all(eid)
        .filter(p => String(p.celular || '').replace(/\D/g, '') === digitos);
      if (candidatas.length === 1) webPerm = candidatas[0];
      else if (candidatas.length > 1) webPermAmbiguo = true;
    }
    return { num, modulos, webPerm, webPermAmbiguo };
  }

  function resumo({num,webPerm,modulos}) {
    const {erp_tipo,erp_id,cod_aprov_erp,cod_cliente_erp,ativo} = num;
    return {erp_tipo,erp_id,cod_aprov_erp,cod_cliente_erp,ativo,
      empresas_permitidas:JSON.parse(webPerm?.empresas_permitidas_json || '[]'),
      filiais_permitidas:JSON.parse(webPerm?.filiais_permitidas_json || '[]'),
      modulos:modulos.map(({erp,modulo,papel,liberado,codigo_identidade})=>({erp,modulo,papel,liberado,codigo_identidade}))};
  }

  function registrar(op, estado) {
    if (estado === 'aplicada') {
      const ordem = (consultar("SELECT COALESCE(MAX(ordem_aplicacao),0) n FROM HUB_OperacaoSistema WHERE sistema='ia-command'")?.n || 0) + 1;
      db.gravarSql('UPDATE HUB_OperacaoSistema SET estado=?,ordem_aplicacao=? WHERE id=?', estado, ordem, op.id);
    } else {
      db.gravarSql('UPDATE HUB_OperacaoSistema SET estado=? WHERE id=?', estado, op.id);
    }
    const tipo = op.retorno ? 'Reversão IA Command' : 'Gravação IA Command';
    db.evento(op.empresa, op.operador, tipo, op.id, {
      detalhe: 'IA Command · número #' + op.alvo + ' · ' + estado + ' · ' + op.id,
      retorno: op.retorno,
    });
  }

  function recuperar() {
    if (!disponivel() || !consultar("SELECT 1 FROM HUB_OperacaoSistema WHERE sistema='ia-command' AND estado='aplicando' LIMIT 1")) return;
    const cDb = getCommandDb();
    comDestinos([cDb], () => db.atomico(() => {
      const pendentes = db.consultar("SELECT * FROM HUB_OperacaoSistema WHERE sistema='ia-command' AND estado='aplicando'");
      if (!pendentes.length) return;
      for (const op of pendentes) {
        const atual = estadoAtualNumero(cDb, op.empresa, op.alvo);
        const atualHash = atual ? hash({ num: atual.num, modulos: atual.modulos, webPerm: atual.webPerm }) : null;
        registrar(op, atualHash === op.depois_hash ? 'aplicada' : atualHash === op.antes_hash ? 'interrompida' : 'conflito');
      }
    }));
  }

  function apresentar(ctx, sistema) {
    const chave = controle(ctx);
    if (!chave) return;
    chave.podeGravarCommand = disponivel() && sistema === 'ia-command';
    if (!chave.podeGravarCommand || !chave.gravacaoCommand) return;
    const ultimas = new Map();
    for (const op of db.consultar(
      "SELECT id,alvo,retorno FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-command' AND estado='aplicada' ORDER BY COALESCE(ordem_aplicacao,0),rowid",
      ctx.dados.empresa
    )) {
      ultimas.set(String(op.alvo), op.retorno ? null : op.id);
    }
    for (const p of ctx.dados.pessoas) {
      const cmdOrigem = p.chaves.map(k => ctx.estado.anteriores.get(k)).find(r => r?.sistema === 'IA Command' && r.entidade === 'whatsapp_allowed_numbers');
      if (cmdOrigem) {
        p.reverterCommand = ultimas.get(String(cmdOrigem.id));
        const atual = estadoAtualNumero(getCommandDb(),ctx.dados.empresa,cmdOrigem.id);
        if (atual) {
          const {erp_tipo,erp_id,cod_aprov_erp,cod_cliente_erp} = atual.num;
          p.atualCommand = {erp_tipo,erp_id,cod_aprov_erp,cod_cliente_erp};
          if (atual.webPerm) {
            const empresas = JSON.parse(atual.webPerm.empresas_permitidas_json || '[]');
            const filiais = JSON.parse(atual.webPerm.filiais_permitidas_json || '[]');
            p.atualCommand.empresas_permitidas = empresas.map(e => e.codigoProtheus || e.codigo_protheus).filter(Boolean).join(',');
            p.atualCommand.filiais_permitidas = filiais.flatMap(g => g.filiais || []).join(',');
          }
        }
      }
    }
  }

  function executar(ler, empresa, autor, acao, c) {
    const confirmar = acao.startsWith('Confirmar');
    const voltar = acao.includes('reversão');

    function contexto() {
      const ctx = ler();
      const chave = controle(ctx);
      exigir(disponivel() && chave?.pronta && chave.modo === 'novo', 'A gravação exige Números autorizados em Novo e o gravador IA Command habilitado.', 403);
      if (acao !== 'Alterar gravação Command') exigir(chave.gravacaoCommand, 'Gravação do IA Command desligada nesta empresa.', 403);
      return ctx;
    }

    if (acao === 'Alterar gravação Command') {
      return db.atomico(() => {
        const ctx = contexto();
        campos(c, ['referencia', 'id', 'ligada', 'confirmado']);
        exigir(c.referencia === ctx.referencia);
        exigir(c.id === 'command-numeros' && typeof c.ligada === 'boolean' && c.confirmado === true, 'Confirme a alteração da gravação do IA Command.', 422);
        const chave = controle(ctx);
        if (chave.gravacaoCommand !== c.ligada) {
          db.evento(empresa, autor, acao, c.id, { ligada: c.ligada, detalhe: 'IA Command · ' + (c.ligada ? 'Ligada' : 'Desligada') });
        }
        return 'Gravação do IA Command atualizada.';
      });
    }

    const cDb = getCommandDb();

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
          exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoCommand &&
            item.referencia === c.referencia && item.retorno === c.retorno);
          if (item.estado === 'aplicada') return { operacao: item.id, estado: 'aplicada', repetida: true };
          exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida.');
        }
        exigir(ctx.referencia === c.referencia);
        const p = ctx.cadastro.porId.get(c.fichaId);
        const cmdOrigem = p?.chaves.map(k => ctx.estado.anteriores.get(k)).find(r => r?.sistema === 'IA Command' && r.entidade === 'whatsapp_allowed_numbers');
        exigir(cmdOrigem, 'Ficha sem vínculo IA Command importado.');
        const anterior = operacao(c.retorno, empresa);
        exigir(anterior && anterior.estado === 'aplicada' && !anterior.retorno && anterior.alvo === String(cmdOrigem.id) &&
          p.reverterCommand === anterior.id, 'Reversão bloqueada. O número mudou ou já foi desfeito.');
        const atual = estadoAtualNumero(cDb, empresa, cmdOrigem.id);
        exigir(atual && hash({ num: atual.num, modulos: atual.modulos, webPerm: atual.webPerm }) === anterior.depois_hash,
          'O registro foi alterado posteriormente. Reversão bloqueada.');

        if (!confirmar) {
          const id = randomUUID();
          const agora = Date.now();
          db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-command' AND estado='prevista' AND expira<=?", agora);
          db.gravarSql(
            `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
             VALUES(?,?,'ia-command',?,?,?,?,'atualizar',?,?,?, ?,NULL,?,?,'prevista',?)`,
            id, empresa, autor, chave.geracaoCommand, c.fichaId, String(cmdOrigem.id), ctx.estado.atual?.id || '',
            c.referencia, anterior.depois_hash, anterior.antes_hash, anterior.payload_reversao, anterior.id, agora + 600000
          );
          return { operacao: id, acao: 'reverter', alvo: String(cmdOrigem.id), antes:resumo(atual), depois:resumo(JSON.parse(anterior.payload_reversao).snapshot) };
        }
        exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-command' AND alvo=? AND estado='aplicando'", item.alvo), 'Número em processamento.');
        db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando' WHERE id=?", item.id);
        return { ...item, snapshotAnterior: JSON.parse(anterior.payload_reversao), aplicar: true, voltar: true };
      }

      campos(c, ['referencia', 'fichaId', 'dados', ...(confirmar ? ['operacao', 'confirmado'] : [])]);
      exigir(typeof c.fichaId === 'string', 'Ficha inválida.', 422);
      const dadosCmd = validarDadosCommand(c.dados);
      const propostaHash = hash([c.fichaId, dadosCmd]);
      let item;
      if (confirmar) {
        exigir(c.confirmado === true && typeof c.operacao === 'string', 'Confirmação explícita obrigatória.', 422);
        item = operacao(c.operacao, empresa);
        exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoCommand &&
          item.referencia === c.referencia && !item.retorno);
        if (item.estado === 'aplicada') {
          exigir(item.proposta_hash === propostaHash);
          return { operacao: item.id, estado: 'aplicada', repetida: true };
        }
        exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida ou encerrada.');
      }
      exigir(ctx.referencia === c.referencia);
      const p = ctx.cadastro.porId.get(c.fichaId);
      const cmdOrigem = p?.chaves.map(k => ctx.estado.anteriores.get(k)).find(r => r?.sistema === 'IA Command' && r.entidade === 'whatsapp_allowed_numbers');
      exigir(cmdOrigem, 'Ficha sem número IA Command importado.');
      const atual = estadoAtualNumero(cDb, empresa, cmdOrigem.id);
      exigir(atual, 'Número não encontrado no IA Command.');

      if (Object.hasOwn(dadosCmd, 'empresas_permitidas') || Object.hasOwn(dadosCmd, 'filiais_permitidas')) {
        exigir(!atual.webPermAmbiguo && atual.webPerm, 'Escopo Protheus ausente ou ambíguo para este celular nesta empresa.');
        limitarEscopo(atual.webPerm,dadosCmd,empresa);
      }

      const antesHash = hash({ num: atual.num, modulos: atual.modulos, webPerm: atual.webPerm });
      const stamp = item?.payload_reversao
        ? (JSON.parse(item.payload_reversao).aplicado_em || new Date().toISOString())
        : new Date().toISOString();

      if (!confirmar) {
        const id = randomUUID();
        const agora = Date.now();
        db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-command' AND ((estado='prevista' AND expira<=?) OR (estado IN ('interrompida','conflito') AND expira<=?))", agora, agora - 2592000000);
        exigir(consultar("SELECT count(*) n FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-command' AND operador=? AND estado='prevista'", empresa, autor).n < 100, 'Limite de prévias.', 429);
        db.gravarSql(
          `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
           VALUES(?,?,'ia-command',?,?,?,?,'atualizar',?,?,?,?,?,?,NULL,'prevista',?)`,
          id, empresa, autor, chave.geracaoCommand, c.fichaId, String(cmdOrigem.id), ctx.estado.atual?.id || '',
          c.referencia, antesHash, '', propostaHash,
          JSON.stringify({ snapshot: { num: atual.num, modulos: atual.modulos, webPerm: atual.webPerm }, aplicado_em: stamp }),
          agora + 600000
        );
        return { operacao: id, acao: 'atualizar', alvo: String(cmdOrigem.id), erp_tipo: dadosCmd.erp_tipo ?? atual.num.erp_tipo, antes:resumo(atual), depois:dadosCmd };
      }

      exigir(item.antes_hash === antesHash && item.proposta_hash === propostaHash);
      exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-command' AND alvo=? AND estado='aplicando'", item.alvo), 'Número em processamento.');
      db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando' WHERE id=?", item.id);
      return { ...item, dadosCmd, atual, stamp, aplicar: true, voltar: false };
    });

    if (!op.aplicar) return op;
    try {
      return aplicarComDiario(db, [cDb], op, () => {
        const ctx = contexto();
        exigir(op.expira > Date.now(), 'A prévia venceu.');
        exigir(operacao(op.id, empresa).estado === 'aplicando' && ctx.referencia === op.referencia && controle(ctx).geracaoCommand === op.chave);

        const eid = Number(empresa);
        const vigente = estadoAtualNumero(cDb, empresa, op.alvo);
        exigir(vigente && hash({num:vigente.num,modulos:vigente.modulos,webPerm:vigente.webPerm}) === op.antes_hash);
        exigir(!cDb.prepare('SELECT 1 FROM whatsapp_numero_modulos WHERE numero_id=? AND empresa_id<>?').get(vigente.num.id,eid),
          'Módulo com empresa divergente.');
        if (op.voltar) {
          const snap = op.snapshotAnterior.snapshot;
          cDb.prepare(`
            UPDATE whatsapp_allowed_numbers
               SET ativo=?, erp_tipo=?, erp_id=?, cod_aprov_erp=?, cod_cliente_erp=?,
                   modulo_financeiro=?, modulo_compras=?, modulo_comissao=?, modulo_faturamento=?, modulo_estoque=?,
                   atualizado_em=?
             WHERE id=? AND empresa_id=?
          `).run(
            snap.num.ativo, snap.num.erp_tipo, snap.num.erp_id, snap.num.cod_aprov_erp, snap.num.cod_cliente_erp,
            snap.num.modulo_financeiro, snap.num.modulo_compras, snap.num.modulo_comissao, snap.num.modulo_faturamento, snap.num.modulo_estoque,
            snap.num.atualizado_em, snap.num.id, eid
          );
          cDb.prepare('DELETE FROM whatsapp_numero_modulos WHERE numero_id=? AND empresa_id=?').run(snap.num.id, eid);
          const insMod = cDb.prepare(`
            INSERT INTO whatsapp_numero_modulos (id, numero_id, empresa_id, erp, modulo, liberado, papel, codigo_identidade, criado_em, atualizado_em)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const m of snap.modulos) {
            insMod.run(m.id, snap.num.id, eid, m.erp, m.modulo, m.liberado, m.papel, m.codigo_identidade, m.criado_em || op.stamp, m.atualizado_em || op.stamp);
          }
          if (snap.webPerm) {
            cDb.prepare('UPDATE protheus_web_user_permissions SET empresas_permitidas_json=?, filiais_permitidas_json=?, atualizado_em=? WHERE id=? AND empresa_id=?')
              .run(snap.webPerm.empresas_permitidas_json, snap.webPerm.filiais_permitidas_json, snap.webPerm.atualizado_em, snap.webPerm.id, eid);
          }
        } else {
          const { num, webPerm } = op.atual;
          const d = op.dadosCmd;
          const sets = [];
          const vals = [];
          for (const k of ['ativo', 'erp_tipo', 'erp_id', 'cod_aprov_erp', 'cod_cliente_erp']) {
            if (Object.hasOwn(d, k)) { sets.push(`${k}=?`); vals.push(d[k]); }
          }
          if (Array.isArray(d.modulos)) {
            const upsert = cDb.prepare(`
              INSERT INTO whatsapp_numero_modulos (id, numero_id, empresa_id, erp, modulo, liberado, papel, codigo_identidade, criado_em, atualizado_em)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(numero_id, erp, modulo) DO UPDATE SET
                liberado=excluded.liberado, papel=excluded.papel, codigo_identidade=excluded.codigo_identidade, atualizado_em=excluded.atualizado_em
            `);
            for (const m of d.modulos) {
              upsert.run(randomUUID(), num.id, eid, m.erp, m.modulo, m.liberado, m.papel, m.codigo_identidade, op.stamp, op.stamp);
              if (m.erp === 'protheus' && MODULOS_PROTHEUS_LEGADO[m.modulo]) {
                sets.push(`${MODULOS_PROTHEUS_LEGADO[m.modulo]}=?`);
                vals.push(m.liberado);
              }
            }
          }
          if (sets.length) {
            sets.push('atualizado_em=?');
            vals.push(op.stamp, num.id, eid);
            cDb.prepare(`UPDATE whatsapp_allowed_numbers SET ${sets.join(',')} WHERE id=? AND empresa_id=?`).run(...vals);
          }
          if (webPerm && (Object.hasOwn(d, 'empresas_permitidas') || Object.hasOwn(d, 'filiais_permitidas'))) {
            cDb.prepare('UPDATE protheus_web_user_permissions SET empresas_permitidas_json=?, filiais_permitidas_json=?, atualizado_em=? WHERE id=? AND empresa_id=?')
              .run(
                Object.hasOwn(d, 'empresas_permitidas') ? JSON.stringify(d.empresas_permitidas) : webPerm.empresas_permitidas_json,
                Object.hasOwn(d, 'filiais_permitidas') ? JSON.stringify(d.filiais_permitidas) : webPerm.filiais_permitidas_json,
                op.stamp, webPerm.id, eid
              );
          }
        }

        const depois = estadoAtualNumero(cDb, empresa, op.alvo);
        const depoisHash = hash({ num: depois.num, modulos: depois.modulos, webPerm: depois.webPerm });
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

module.exports = { gravacaoCommand, acoes };
