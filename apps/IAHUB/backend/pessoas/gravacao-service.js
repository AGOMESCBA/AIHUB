'use strict';
const {comDestinos, aplicarComDiario} = require('./transacao-sistema');
const { randomUUID, createHash } = require('node:crypto');
const { normalizarEstilo, validarEstilo } = require('../estilos-resposta');

const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');

const acoes = [
  'Alterar gravação Service',
  'Prévia de gravação Service',
  'Confirmar gravação Service',
  'Prévia de reversão Service',
  'Confirmar reversão Service',
];

function exigir(ok, msg = 'Dados alterados. Atualize a ficha e confira a origem.', status = 409) {
  if (!ok) throw Object.assign(new Error(msg), { status });
}

function campos(c, permitidos) {
  exigir(c && typeof c === 'object' && Object.keys(c).every(k => permitidos.includes(k)), 'Campos inválidos para gravação no IA Service.', 422);
}

function validarDadosService(d) {
  exigir(d && typeof d === 'object' && !Array.isArray(d), 'Dados inválidos.', 422);
  const permitidos = ['idSoftexpert', 'papel', 'email', 'preAnaliseAutomatica', 'estiloResposta', 'liberado', 'usuarioIdIahub'];
  exigir(Object.keys(d).every(k => permitidos.includes(k)), 'Campos não permitidos para IA Service.', 422);

  const idSoftexpert = String(d.idSoftexpert || '').trim();
  exigir(idSoftexpert.length > 0 && idSoftexpert.length <= 40, 'Informe um ID SoftExpert válido (até 40 caracteres).', 422);
  const papel = String(d.papel || 'analista').trim().toLowerCase();
  exigir(['analista', 'gestor'].includes(papel), 'Papel inválido para IA Service (use analista ou gestor).', 422);
  const email = String(d.email || '').trim().slice(0, 160);
  if (email) exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'E-mail inválido.', 422);
  const estiloResposta = validarEstilo(d.estiloResposta || 'NATURAL');
  for (const k of ['liberado','preAnaliseAutomatica'])
    exigir(d[k] === undefined || typeof d[k] === 'boolean', 'Indicador inválido.', 422);
  const liberado = d.liberado !== false;
  const preAnaliseAutomatica = d.preAnaliseAutomatica !== false;
  let usuarioIdIahub;
  if (d.usuarioIdIahub !== undefined) {
    usuarioIdIahub = d.usuarioIdIahub === null || d.usuarioIdIahub === '' ? null : Number(d.usuarioIdIahub);
    exigir(usuarioIdIahub === null || (Number.isInteger(usuarioIdIahub) && usuarioIdIahub > 0), 'Usuário IAHub inválido.', 422);
  }
  return { idSoftexpert, papel, email, preAnaliseAutomatica, estiloResposta, liberado, usuarioIdIahub };
}

function gravacaoService(db, backends = {}) {
  const getPlatformDb = backends.getPlatformDb;
  const getServiceDb = backends.getServiceDb;
  const disponivel = () => typeof getPlatformDb === 'function' && typeof getServiceDb === 'function';

  const consultar = (sql, ...args) => db.consultar(sql, ...args)[0];
  const operacao = (id, empresa) => consultar('SELECT * FROM HUB_OperacaoSistema WHERE id=? AND empresa=? AND sistema=?', id, empresa, 'ia-service');
  const controle = ctx => ctx.dados.fase2.chaves.find(c => c.id === 'service-numeros');

  const digitos = numero => String(numero ?? '').replace(/\D/g, '');
  // IA Service v53: o ID SoftExpert pode ser compartilhado e não identifica o consultor.
  function indiceConsultores(sDb, empresa) {
    const indice = new Map();
    const linhas = sDb.prepare(`SELECT id,usuario_id_iahub,id_softexpert,telefone,ativo,pre_analise_automatica,pre_analise_pessoal,atualizado_em
      FROM consultores WHERE empresa_id=?`).iterate(Number(empresa));
    for (const c of linhas) {
      for (const chave of ['id:'+c.id, c.usuario_id_iahub && 'u:'+c.usuario_id_iahub, digitos(c.telefone) && 't:'+digitos(c.telefone)]) {
        if (!chave) continue;
        if (!indice.has(chave)) indice.set(chave,[]);
        indice.get(chave).push(c);
      }
    }
    return indice;
  }

  function estadoAtualAlvo(pDb, sDb, empresa, identityId, indice = indiceConsultores(sDb,empresa)) {
    const eid = Number(empresa);
    const identity = pDb.prepare('SELECT id,empresa_id,nome,numero,numero_normalizado,ativo,metadata_json,atualizado_em FROM platform_whatsapp_identities WHERE empresa_id=? AND id=?').get(eid, identityId);
    if (!identity) return null;
    const roles = pDb.prepare("SELECT id,papel,codigo_identidade,liberado,metadata_json,origem_sistema,origem_id,atualizado_em FROM platform_identity_roles WHERE empresa_id=? AND identity_id=? AND lower(sistema)='ia-service' AND lower(modulo)='chat-web' ORDER BY id").all(eid, identityId);
    const svcMeta = JSON.parse(identity.metadata_json || '{}').iaService || {};
    const roleMeta = JSON.parse(roles[0]?.metadata_json || '{}');
    const usuarioId = Number(svcMeta.usuarioIdIahub ?? roleMeta.usuarioIdIahub) || null;
    exigir(!roleMeta.usuarioIdIahub || Number(roleMeta.usuarioIdIahub) === usuarioId, 'Papel e identidade apontam para usuários diferentes.');
    const numero = digitos(identity.numero || identity.numero_normalizado);
    const candidatos = [...new Set(['id:'+identityId,'u:'+usuarioId,'t:'+numero].flatMap(k => indice.get(k) || []))];
    exigir(candidatos.length <= 1 && roles.length <= 1, 'Vínculos ambíguos no IA Service.');
    const consultor = candidatos[0] ?? null;
    exigir(!consultor?.telefone || digitos(consultor.telefone) === numero, 'Telefone divergente no vínculo do consultor.');
    exigir(!usuarioId || !consultor?.usuario_id_iahub || usuarioId === Number(consultor.usuario_id_iahub), 'Vínculos de usuário divergentes.');
    return { identity, roles, consultor };
  }

  function resolverIdentityId(pDb, empresa, svcOrigem) {
    if (!svcOrigem) return null;
    if (svcOrigem.entidade === 'platform_identity_roles') {
      const role = pDb.prepare('SELECT identity_id FROM platform_identity_roles WHERE id=? AND empresa_id=? AND lower(sistema)=\'ia-service\' AND lower(modulo)=\'chat-web\'').get(String(svcOrigem.id), Number(empresa));
      return role?.identity_id || null;
    }
    return svcOrigem.entidade === 'platform_whatsapp_identities' ? String(svcOrigem.id) : null;
  }

  function origemDaFicha(pDb, ctx, p, empresa) {
    const ids = new Set((p?.chaves || []).map(k => ctx.estado.anteriores.get(k))
      .filter(r => r?.sistema === 'IA Service').map(r => resolverIdentityId(pDb, empresa, r)).filter(Boolean));
    return ids.size === 1 ? { id:[...ids][0] } : null;
  }

  function valores(atual) {
    const role = atual.roles[0], cons = atual.consultor;
    const meta = {...JSON.parse(role?.metadata_json || '{}'), ...JSON.parse(atual.identity.metadata_json || '{}').iaService};
    return {
      idSoftexpert: meta.idSoftexpert ?? role?.codigo_identidade ?? cons?.id_softexpert ?? '',
      papel: role?.papel ?? meta.papel ?? '', email: meta.email ?? '',
      usuarioIdIahub: meta.usuarioIdIahub ?? cons?.usuario_id_iahub ?? null,
      liberado: role ? !!role.liberado : meta.habilitado === true,
      preAnaliseAutomatica: meta.preAnaliseAutomatica ?? !!cons?.pre_analise_automatica,
      estiloResposta: normalizarEstilo(meta.estiloResposta)
    };
  }

  function registrar(op, estado) {
    if (estado === 'aplicada') {
      const ordem = (consultar("SELECT COALESCE(MAX(ordem_aplicacao),0) n FROM HUB_OperacaoSistema WHERE sistema='ia-service'")?.n || 0) + 1;
      db.gravarSql('UPDATE HUB_OperacaoSistema SET estado=?,ordem_aplicacao=? WHERE id=?', estado, ordem, op.id);
    } else {
      db.gravarSql('UPDATE HUB_OperacaoSistema SET estado=? WHERE id=?', estado, op.id);
    }
    const tipo = op.retorno ? 'Reversão IA Service' : 'Gravação IA Service';
    db.evento(op.empresa, op.operador, tipo, op.id, {
      detalhe: 'IA Service · alvo ' + op.alvo + ' · ' + estado + ' · ' + op.id,
      retorno: op.retorno,
    });
  }

  function recuperar() {
    if (!disponivel() || !consultar("SELECT 1 FROM HUB_OperacaoSistema WHERE sistema='ia-service' AND estado='aplicando' LIMIT 1")) return;
    const pDb = getPlatformDb();
    const sDb = getServiceDb();
    comDestinos([pDb, sDb], () => db.atomico(() => {
      const pendentes = db.consultar("SELECT * FROM HUB_OperacaoSistema WHERE sistema='ia-service' AND estado='aplicando'");
      if (!pendentes.length) return;
      for (const op of pendentes) {
        const atual = estadoAtualAlvo(pDb, sDb, op.empresa, op.alvo);
        const atualHash = atual ? hash(atual) : null;
        registrar(op, atualHash === op.depois_hash ? 'aplicada' : atualHash === op.antes_hash ? 'interrompida' : 'conflito');
      }
    }));
  }

  function apresentar(ctx, sistema) {
    const chave = controle(ctx);
    if (!chave) return;
    chave.podeGravarService = disponivel() && sistema === 'ia-service';
    if (!chave.podeGravarService || !chave.gravacaoService) return;
    const ultimas = new Map();
    for (const op of db.consultar(
      "SELECT id,alvo,retorno FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-service' AND estado='aplicada' ORDER BY COALESCE(ordem_aplicacao,0),rowid",
      ctx.dados.empresa
    )) {
      ultimas.set(String(op.alvo), op.retorno ? null : op.id);
    }
    const indice = indiceConsultores(getServiceDb(),ctx.dados.empresa);
    for (const p of ctx.dados.pessoas) {
      const svcOrigem = origemDaFicha(getPlatformDb(), ctx, p, ctx.dados.empresa);
      if (svcOrigem) {
        p.reverterService = ultimas.get(String(svcOrigem.id));
        const atual = estadoAtualAlvo(getPlatformDb(),getServiceDb(),ctx.dados.empresa,svcOrigem.id,indice);
        if (atual) {
          p.atualService = valores(atual);
          p.consultorService = !!atual.consultor;
        }
      }
    }
  }

  function conferirAcesso(ctx, usuario) {
    if (usuario != null) exigir(ctx.dados.fase2.catalogoService?.usuarios?.some(u => String(u.id) === String(usuario)),
      'Usuário sem acesso ao IA Service nesta empresa.');
  }

  function conferirUsuarioLivre(pDb, empresa, identityId, usuarioIdIahub) {
    if (!usuarioIdIahub) return;
    const eid = Number(empresa);
    const papeis = pDb.prepare("SELECT metadata_json FROM platform_identity_roles WHERE empresa_id=? AND identity_id<>? AND lower(sistema)='ia-service' AND lower(modulo)='chat-web'").all(eid,identityId);
    for (const p of papeis) exigir(Number(JSON.parse(p.metadata_json || '{}').usuarioIdIahub) !== Number(usuarioIdIahub),'Usuário já vinculado a outro papel.');
    const outros = pDb.prepare("SELECT id,metadata_json FROM platform_whatsapp_identities WHERE empresa_id=? AND id<>?").all(eid, identityId);
    for (const o of outros) {
      let meta = {};
      try { meta = JSON.parse(o.metadata_json || '{}'); }
      catch { exigir(false,'Metadados inválidos. Confira a vinculação do usuário.'); }
      exigir(Number(meta.iaService?.usuarioIdIahub) !== usuarioIdIahub, 'Usuário IAHub já vinculado a outro número nesta empresa.');
    }
  }

  function conferirConsultorLivre(sDb, empresa, id, usuario) {
    if (usuario) exigir(!sDb.prepare('SELECT 1 FROM consultores WHERE empresa_id=? AND usuario_id_iahub=? AND id IS NOT ?').get(Number(empresa),usuario,id ?? null),'Usuário IAHub já atribuído a outro consultor.');
  }

  function aplicarEstadoService(pDb, sDb, empresa, identityId, svc, stamp, preservarConsultorId = null) {
    const eid = Number(empresa);
    const identity = pDb.prepare('SELECT * FROM platform_whatsapp_identities WHERE empresa_id=? AND id=?').get(eid, identityId);
    exigir(identity, 'Identidade não encontrada na Platform.', 409);
    conferirUsuarioLivre(pDb, empresa, identityId, svc.usuarioIdIahub);

    const meta = (() => { try { return JSON.parse(identity.metadata_json || '{}'); } catch { return {}; } })();
    meta.iaService = {
      ...(meta.iaService || {}),
      habilitado: svc.liberado,
      papel: svc.papel,
      email: svc.email || '',
      idSoftexpert: svc.idSoftexpert,
      preAnaliseAutomatica: svc.preAnaliseAutomatica,
      estiloResposta: normalizarEstilo(svc.estiloResposta),
    };
    if ('usuarioIdIahub' in svc) meta.iaService.usuarioIdIahub = svc.usuarioIdIahub;

    pDb.prepare('UPDATE platform_whatsapp_identities SET metadata_json=?, atualizado_em=? WHERE empresa_id=? AND id=?')
      .run(JSON.stringify(meta), stamp, eid, identityId);

    const chatWeb = pDb.prepare("SELECT * FROM platform_identity_roles WHERE empresa_id=? AND identity_id=? AND lower(sistema)='ia-service' AND lower(modulo)='chat-web'").all(eid, identityId);
    if (!chatWeb.length) {
      pDb.prepare(`
        INSERT INTO platform_identity_roles (id, identity_id, empresa_id, sistema, modulo, papel, codigo_identidade, liberado, metadata_json, criado_em, atualizado_em)
        VALUES (?, ?, ?, 'ia-service', 'chat-web', ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), identityId, eid, svc.papel, svc.idSoftexpert, svc.liberado ? 1 : 0,
        JSON.stringify({ idSoftexpert: svc.idSoftexpert, preAnaliseAutomatica: svc.preAnaliseAutomatica, ...('usuarioIdIahub' in svc ? { usuarioIdIahub: svc.usuarioIdIahub } : {}) }),
        stamp, stamp
      );
    } else {
      for (const r of chatWeb) {
        const rMeta = (() => { try { return JSON.parse(r.metadata_json || '{}'); } catch { return {}; } })();
        rMeta.idSoftexpert = svc.idSoftexpert;
        rMeta.preAnaliseAutomatica = svc.preAnaliseAutomatica;
        if ('usuarioIdIahub' in svc) rMeta.usuarioIdIahub = svc.usuarioIdIahub;
        pDb.prepare(`
          UPDATE platform_identity_roles
             SET papel=?, codigo_identidade=?, liberado=?, metadata_json=?, origem_sistema=NULL, origem_id=NULL, atualizado_em=?
           WHERE id=?
        `).run(svc.papel, svc.idSoftexpert, svc.liberado ? 1 : 0, JSON.stringify(rMeta), stamp, r.id);
      }
    }

    // Sincroniza tabela consultores preservando consultores.id e pre_analise_pessoal
    const existente = preservarConsultorId ? sDb.prepare('SELECT * FROM consultores WHERE empresa_id=? AND id=?').get(eid,preservarConsultorId) : null;

    const usuarioIdFinal = 'usuarioIdIahub' in svc ? svc.usuarioIdIahub : (existente?.usuario_id_iahub ?? null);
    const telefone = digitos(identity.numero || identity.numero_normalizado);
    exigir(telefone, 'Número ausente na identidade do Service.');
    const ativoFinal = Number(identity.ativo) !== 0 && svc.liberado ? 1 : 0;
    if (existente) {
      sDb.prepare(`
        UPDATE consultores
           SET usuario_id_iahub=?, id_softexpert=?, telefone=?, ativo=?, pre_analise_automatica=?, atualizado_em=?
         WHERE id=? AND empresa_id=?
      `).run(usuarioIdFinal, svc.idSoftexpert, telefone, ativoFinal, svc.preAnaliseAutomatica ? 1 : 0, stamp, existente.id, eid);
    } else {
      sDb.prepare(`
        INSERT INTO consultores (id, usuario_id_iahub, empresa_id, id_softexpert, telefone, ativo, pre_analise_automatica, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(identityId, usuarioIdFinal, eid, svc.idSoftexpert, telefone, ativoFinal, svc.preAnaliseAutomatica ? 1 : 0, stamp, stamp);
    }
  }

  function executar(ler, empresa, autor, acao, c) {
    const confirmar = acao.startsWith('Confirmar');
    const voltar = acao.includes('reversão');

    function contexto() {
      const ctx = ler();
      const chave = controle(ctx);
      exigir(disponivel() && chave?.pronta && chave.modo === 'novo', 'A gravação exige Números autorizados em Novo e o gravador IA Service habilitado.', 403);
      if (acao !== 'Alterar gravação Service') exigir(chave.gravacaoService, 'Gravação do IA Service desligada nesta empresa.', 403);
      return ctx;
    }

    if (acao === 'Alterar gravação Service') {
      return db.atomico(() => {
        const ctx = contexto();
        campos(c, ['referencia', 'id', 'ligada', 'confirmado']);
        exigir(c.referencia === ctx.referencia);
        exigir(c.id === 'service-numeros' && typeof c.ligada === 'boolean' && c.confirmado === true, 'Confirme a alteração da gravação do IA Service.', 422);
        const chave = controle(ctx);
        if (chave.gravacaoService !== c.ligada) {
          db.evento(empresa, autor, acao, c.id, { ligada: c.ligada, detalhe: 'IA Service · ' + (c.ligada ? 'Ligada' : 'Desligada') });
        }
        return 'Gravação do IA Service atualizada.';
      });
    }

    const pDb = getPlatformDb();
    const sDb = getServiceDb();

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
          exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoService &&
            item.referencia === c.referencia && item.retorno === c.retorno);
          if (item.estado === 'aplicada') return { operacao: item.id, estado: 'aplicada', repetida: true };
          exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida.');
        }
        exigir(ctx.referencia === c.referencia);
        const p = ctx.cadastro.porId.get(c.fichaId);
        const svcOrigem = origemDaFicha(pDb,ctx,p,empresa);
        exigir(svcOrigem, 'Ficha sem vínculo IA Service importado.');
        const anterior = operacao(c.retorno, empresa);
        exigir(anterior && anterior.estado === 'aplicada' && !anterior.retorno && anterior.alvo === String(svcOrigem.id) &&
          p.reverterService === anterior.id, 'Reversão bloqueada. O registro mudou ou já foi desfeito.');
        const atual = estadoAtualAlvo(pDb, sDb, empresa, svcOrigem.id);
        exigir(atual && hash(atual) === anterior.depois_hash, 'O registro foi alterado posteriormente. Reversão bloqueada.');

        if (!confirmar) {
          const id = randomUUID();
          const agora = Date.now();
          db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-service' AND estado='prevista' AND expira<=?", agora);
          db.gravarSql(
            `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
             VALUES(?,?,'ia-service',?,?,?,?,'atualizar',?,?,?, ?,NULL,?,?,'prevista',?)`,
            id, empresa, autor, chave.geracaoService, c.fichaId, String(svcOrigem.id), ctx.estado.atual?.id || '',
            c.referencia, anterior.depois_hash, anterior.antes_hash, anterior.payload_reversao, anterior.id, agora + 600000
          );
          return { operacao: id, acao: 'reverter', alvo: String(svcOrigem.id), antes: valores(atual), depois: valores(JSON.parse(anterior.payload_reversao).snapshot) };
        }
        exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-service' AND alvo=? AND estado='aplicando'", item.alvo), 'Registro em processamento.');
        db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando' WHERE id=?", item.id);
        return { ...item, snapshotAnterior: JSON.parse(anterior.payload_reversao), aplicar: true, voltar: true };
      }

      campos(c, ['referencia', 'fichaId', 'dados', ...(confirmar ? ['operacao', 'confirmado'] : [])]);
      exigir(typeof c.fichaId === 'string', 'Ficha inválida.', 422);
      exigir(c.dados && typeof c.dados === 'object' && !Array.isArray(c.dados) && Object.keys(c.dados).length, 'Informe as alterações.',422);
      const propostaHash = hash([c.fichaId, c.dados]);
      let item;
      if (confirmar) {
        exigir(c.confirmado === true && typeof c.operacao === 'string', 'Confirmação explícita obrigatória.', 422);
        item = operacao(c.operacao, empresa);
        exigir(item && item.operador === autor && item.ficha === c.fichaId && item.chave === chave.geracaoService &&
          item.referencia === c.referencia && !item.retorno);
        if (item.estado === 'aplicada') {
          exigir(item.proposta_hash === propostaHash);
          return { operacao: item.id, estado: 'aplicada', repetida: true };
        }
        exigir(item.estado === 'prevista' && item.expira > Date.now(), 'Prévia vencida ou encerrada.');
      }
      exigir(ctx.referencia === c.referencia);
      const p = ctx.cadastro.porId.get(c.fichaId);
      const svcOrigem = origemDaFicha(pDb,ctx,p,empresa);
      exigir(svcOrigem, 'Ficha sem registro IA Service importado.');
      const atual = estadoAtualAlvo(pDb, sDb, empresa, svcOrigem.id);
      exigir(atual, 'Registro não encontrado no IA Service.');
      const svc = validarDadosService({...valores(atual), ...c.dados});
      conferirAcesso(ctx, svc.usuarioIdIahub);
      conferirUsuarioLivre(pDb, empresa, svcOrigem.id, svc.usuarioIdIahub);
      conferirConsultorLivre(sDb,empresa,atual.consultor?.id,svc.usuarioIdIahub);
      const antesHash = hash(atual);

      const stamp = item?.payload_reversao
        ? (JSON.parse(item.payload_reversao).aplicado_em || new Date().toISOString())
        : new Date().toISOString();

      if (!confirmar) {
        const id = randomUUID();
        const agora = Date.now();
        db.gravarSql("DELETE FROM HUB_OperacaoSistema WHERE sistema='ia-service' AND ((estado='prevista' AND expira<=?) OR (estado IN ('interrompida','conflito') AND expira<=?))", agora, agora - 2592000000);
        exigir(consultar("SELECT count(*) n FROM HUB_OperacaoSistema WHERE empresa=? AND sistema='ia-service' AND operador=? AND estado='prevista'", empresa, autor).n < 100, 'Limite de prévias.', 429);
        db.gravarSql(
          `INSERT INTO HUB_OperacaoSistema(id,empresa,sistema,operador,chave,ficha,alvo,acao,lote,referencia,antes_hash,depois_hash,proposta_hash,payload_reversao,retorno,estado,expira)
           VALUES(?,?,'ia-service',?,?,?,?,'atualizar',?,?,?,?,?,?,NULL,'prevista',?)`,
          id, empresa, autor, chave.geracaoService, c.fichaId, String(svcOrigem.id), ctx.estado.atual?.id || '',
          c.referencia, antesHash, '', propostaHash, JSON.stringify({ snapshot: atual, aplicado_em: stamp }), agora + 600000
        );
        return { operacao: id, acao: 'atualizar', alvo: String(svcOrigem.id), papel: svc.papel, idSoftexpert: svc.idSoftexpert, antes: valores(atual), depois: svc };
      }

      exigir(item.antes_hash === antesHash && item.proposta_hash === propostaHash);
      exigir(!consultar("SELECT id FROM HUB_OperacaoSistema WHERE sistema='ia-service' AND alvo=? AND estado='aplicando'", item.alvo), 'Registro em processamento.');
      db.gravarSql("UPDATE HUB_OperacaoSistema SET estado='aplicando' WHERE id=?", item.id);
      return { ...item, svc, stamp, aplicar: true, voltar: false };
    });

    if (!op.aplicar) return op;
    try {
      return aplicarComDiario(db, [pDb, sDb], op, () => {
        const ctx = contexto();
        exigir(op.expira > Date.now(), 'A prévia venceu.');
        exigir(operacao(op.id, empresa).estado === 'aplicando' && ctx.referencia === op.referencia && controle(ctx).geracaoService === op.chave);

        const atual = estadoAtualAlvo(pDb,sDb,empresa,op.alvo);
        exigir(atual && hash(atual) === op.antes_hash);
        const usuario = op.voltar ? valores(op.snapshotAnterior.snapshot).usuarioIdIahub : op.svc.usuarioIdIahub;
        conferirAcesso(ctx,usuario);
        conferirUsuarioLivre(pDb,empresa,op.alvo,usuario);
        conferirConsultorLivre(sDb,empresa,atual.consultor?.id,usuario);
        if (op.voltar) {
          const snap = op.snapshotAnterior.snapshot;
          const eid = Number(empresa);
          pDb.prepare('UPDATE platform_whatsapp_identities SET metadata_json=?, atualizado_em=? WHERE empresa_id=? AND id=?')
            .run(snap.identity.metadata_json, snap.identity.atualizado_em, eid, op.alvo);
          if (!snap.roles.length && atual.roles.length)
            pDb.prepare('DELETE FROM platform_identity_roles WHERE id=? AND identity_id=? AND empresa_id=?').run(atual.roles[0].id,op.alvo,eid);
          if (!snap.consultor && atual.consultor) {
            exigir(atual.consultor.id === op.alvo);
            sDb.prepare('DELETE FROM consultores WHERE id=? AND empresa_id=?').run(op.alvo,eid);
          }
          for (const r of snap.roles) {
            pDb.prepare('UPDATE platform_identity_roles SET papel=?, codigo_identidade=?, liberado=?, metadata_json=?, origem_sistema=?, origem_id=?, atualizado_em=? WHERE id=?')
              .run(r.papel, r.codigo_identidade, r.liberado, r.metadata_json, r.origem_sistema, r.origem_id, r.atualizado_em, r.id);
          }
          if (snap.consultor) {
            sDb.prepare('UPDATE consultores SET usuario_id_iahub=?, id_softexpert=?, telefone=?, ativo=?, pre_analise_automatica=?, atualizado_em=? WHERE id=? AND empresa_id=?')
              .run(snap.consultor.usuario_id_iahub, snap.consultor.id_softexpert, snap.consultor.telefone, snap.consultor.ativo, snap.consultor.pre_analise_automatica, snap.consultor.atualizado_em, snap.consultor.id, eid);
          }
        } else {
          aplicarEstadoService(pDb, sDb, empresa, op.alvo, op.svc, op.stamp, atual.consultor?.id);
        }

        const depois = estadoAtualAlvo(pDb, sDb, empresa, op.alvo);
        const depoisHash = hash(depois);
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

module.exports = { gravacaoService, acoes };
