'use strict';

// Grupos corporativos no simulado (§15.4): mesmas rotas, formas e regras do servidor real
// (backend/rotas/grupos.js + backend/grupos-corporativos), com dados fictícios em memória.
// Casos: "Obra Centro" ativo, "Compras" desativado, "Família Silva" só detectado, "Fornecedor Aço"
// ativo na Horizonte (ambíguo para a J2A) e "Diretoria Horizonte" da outra empresa.
// Pessoas na J2A: Bruno vê; Carla vê e envia; Ana administra mas não tem autorização (não lê).

const { erro } = require('../erros');
const { ROTINAS } = require('../acesso/papeis');
const { mascararTelefone } = require('./dados');

const G = {
  obra: '120363111111111101@g.us', compras: '120363111111111102@g.us', familia: '120363111111111103@g.us',
  aco: '120363111111111104@g.us', dirHz: '120363111111111105@g.us',
};
const MOTIVO_AMBIGUO = 'Este grupo está ativo como corporativo em outra empresa. Ele só pode ser ativado aqui depois de desativado lá.';
const campos = (mapa) => erro('requisicao_invalida', 'Confira os campos destacados.', { campos: mapa });
const naoEncontrado = () => erro('nao_encontrado', 'Grupo não encontrado.');
const simNao = (v) => (v ? 'sim' : 'não');
const mascararLid = (lid) => `código interno •••${String(lid).slice(-4)}`;

function criarGruposSimulado({ dados, sessao, novo, agora, ajudas }) {
  const { usuarioId, exigirRotina } = ajudas;
  const em = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const at = dados.atendimento;

  const detectados = [
    { canal_id: 'cn_suporte', grupo_ref: G.obra, nome: 'Obra Centro', participantes: 12 },
    { canal_id: 'cn_suporte', grupo_ref: G.compras, nome: 'Compras', participantes: 6 },
    { canal_id: 'cn_suporte', grupo_ref: G.familia, nome: 'Família Silva', participantes: 9 },
    { canal_id: 'cn_suporte', grupo_ref: G.aco, nome: 'Fornecedor Aço', participantes: 15 },
    { canal_id: 'cn_financeiro', grupo_ref: G.obra, nome: 'Obra Centro', participantes: 12 },
    { canal_id: 'cn_horizonte', grupo_ref: G.aco, nome: 'Fornecedor Aço', participantes: 15 },
    { canal_id: 'cn_horizonte', grupo_ref: G.dirHz, nome: 'Diretoria Horizonte', participantes: 4 },
  ].map(d => ({ ...d, participa: true, visto_em: em(5), saiu_em: null }));

  const grupo = (id, empresa_id, grupo_ref, nome, situacao, canais, extra = {}) => ({
    id, empresa_id, grupo_ref, nome, importacao: 'corporativa', situacao, classificada_em: em(3 * 24 * 60), atualizada_em: em(60),
    canais: canais.map(canal_id => ({ canal_id, participa: true, observa: true })), setores: [], autorizacoes: [], participantes: [], ...extra,
  });
  const grupos = [
    grupo('gcw_obra', 'emp_j2a', G.obra, 'Obra Centro', 'ativa', ['cn_suporte'], {
      setores: ['set_suporte'],
      autorizacoes: [{ usuario_id: 'usr_bruno', pode_ver: true, pode_enviar: false }, { usuario_id: 'usr_carla', pode_ver: true, pode_enviar: true }],
      participantes: [
        { id: 'gpt_s1', nome: 'Carlos Obra', telefone: '5565988887777', lid: null, administrador: true, saiu_em: null },
        { id: 'gpt_s2', nome: 'Marina Engenharia', telefone: null, lid: '204812345678901', administrador: false, saiu_em: null },
        { id: 'gpt_s3', nome: 'Rui Almoxarifado', telefone: '5565977771111', lid: null, administrador: false, saiu_em: em(2 * 24 * 60) },
      ] }),
    grupo('gcw_compras', 'emp_j2a', G.compras, 'Compras', 'inativa', ['cn_suporte'], {
      autorizacoes: [{ usuario_id: 'usr_carla', pode_ver: true, pode_enviar: false }] }),
    grupo('gcw_aco', 'emp_horizonte', G.aco, 'Fornecedor Aço', 'ativa', ['cn_horizonte']),
    grupo('gcw_dirhz', 'emp_horizonte', G.dirHz, 'Diretoria Horizonte', 'ativa', ['cn_horizonte']),
  ];

  // Dois atendimentos abertos do grupo "Obra Centro" e uma mensagem com associação ambígua. Só entram
  // com o cenário ?simular=grupos (as demais telas do simulado conferem contadores fixos da Central).
  const mensagens = [];
  let semeado = false;
  function semearAtendimentos() {
    if (semeado) return;
    semeado = true;
    const contato = (id, nome, telefone) => {
      const ct = { id, empresa_id: 'emp_j2a', nome, nome_whatsapp: nome.split(' ')[0], telefone, criado_em: em(10 * 24 * 60) };
      at.contatos.push(ct);
      return ct;
    };
    const carlos = contato('ct_grp1', 'Carlos Obra', '5565988887777');
    const marina = contato('ct_grp2', 'Marina Engenharia', '5565966665555');
    const atdGrupo = (id, protocolo, ct, respId, falas) => {
      const itens = falas.map(([quem, texto, min, cm], k) => ({
        id: `itm_${id}_${k + 1}`, categoria: 'mensagem', direcao: quem === 'c' ? 'entrada' : 'saida',
        autor: quem === 'c' ? { tipo: 'contato', id: ct.id, nome: ct.nome } : { tipo: 'atendente', id: respId, nome: dados.usuarios.find(u => u.id === respId).nome },
        tipo: 'texto', texto, estado: quem === 'c' ? 'recebida' : 'entregue', em: em(min), mensagem_id: null, midia: null, conversa_mensagem_id: cm,
      }));
      const cv = {
        id, empresa_id: 'emp_j2a', protocolo, canal: { id: 'cn_suporte', nome: 'Suporte J2A' }, contato_id: ct.id,
        setor: { id: 'set_suporte', nome: 'Suporte' }, responsavel: respId ? { id: respId, nome: dados.usuarios.find(u => u.id === respId).nome } : null,
        situacao: 'aberta', nao_lidas: 0, etiquetas: ['Grupo'], itens, prioridade: 'normal', referencias: [], triagem: null, oferta: null, pesquisa: null,
        aberta_em: itens[0].em, atualizada_em: itens[itens.length - 1].em, encerrada_em: null, motivo_encerramento: null,
        conversa_whatsapp_id: 'gcw_obra',
      };
      at.conversas.unshift(cv);
      return cv;
    };
    atdGrupo('cv_grp01', '2026-000201', carlos, 'usr_carla', [
      ['c', 'O material da etapa 2 chegou na obra?', 40, 'cm_g1'], ['a', 'Chegou sim, Carlos. Conferido às 10h.', 35, 'cm_g2']]);
    atdGrupo('cv_grp02', '2026-000202', marina, null, [['c', 'Preciso da medição de novembro.', 25, 'cm_g3']]);
    mensagens.push(
      { id: 'cm_g1', conversa_whatsapp_id: 'gcw_obra', direcao: 'entrada', autor_tipo: 'participante', autor_telefone: '5565988887777', autor_lid: null,
        texto: 'O material da etapa 2 chegou na obra?', em: em(40), canal_id: 'cn_suporte', atendimento_id: 'cv_grp01', associacao: 'automatica' },
      { id: 'cm_g2', conversa_whatsapp_id: 'gcw_obra', direcao: 'saida', autor_tipo: 'proprio', autor_telefone: null, autor_lid: null,
        texto: 'Chegou sim, Carlos. Conferido às 10h.', em: em(35), canal_id: 'cn_suporte', atendimento_id: 'cv_grp01', associacao: 'automatica' },
      { id: 'cm_g3', conversa_whatsapp_id: 'gcw_obra', direcao: 'entrada', autor_tipo: 'participante', autor_telefone: null, autor_lid: '204812345678901',
        texto: 'Preciso da medição de novembro.', em: em(25), canal_id: 'cn_suporte', atendimento_id: 'cv_grp02', associacao: 'automatica' },
      { id: 'cm_g4', conversa_whatsapp_id: 'gcw_obra', direcao: 'entrada', autor_tipo: 'participante', autor_telefone: null, autor_lid: '204812345678901',
        texto: 'Alguém confirma o horário da entrega de amanhã?', em: em(10), canal_id: 'cn_suporte', atendimento_id: null, associacao: 'ambigua' });
  }
  const aoCenario = (req) => { if (req.cenarios?.has('grupos')) semearAtendimentos(); };

  // ── Regras (mesmas do real) ───────────────────────────────────────────────
  const empresa = () => sessao.empresaId;
  const canalDaEmpresa = (empresaId, canalId) => dados.canais.find(c => c.id === canalId
    && (c.empresa_dona?.id === empresaId || (c.empresas_vinculadas || []).some(v => v.id === empresaId))) || null;
  const ativoEmOutra = (empresaId, ref) => grupos.some(g => g.grupo_ref === ref && g.importacao === 'corporativa' && g.situacao === 'ativa' && g.empresa_id !== empresaId);
  const estado = (empresaId, ref, proprio) => {
    if (ativoEmOutra(empresaId, ref)) return 'ambiguo';
    if (proprio && proprio.importacao === 'corporativa') return proprio.situacao === 'ativa' ? 'corporativo' : 'desativado';
    return 'detectado';
  };
  const usuario = (id) => dados.usuarios.find(u => u.id === id);
  const membroAtivo = (id) => { const u = usuario(id); return u && u.situacao === 'ativo' ? u : null; };
  const canalCurto = (c) => ({ id: c.id, nome: c.nome, numero_mascarado: mascararTelefone(c.numero), estado: c.estado, tipo_numero: c.tipo_numero || 'institucional' });
  const acharGrupo = (id, { comRemovido = false } = {}) => {
    const g = grupos.find(x => x.id === id && x.empresa_id === empresa());
    if (!g || (!comRemovido && g.importacao !== 'corporativa')) throw naoEncontrado();
    return g;
  };
  const autorizacaoAtiva = (g, uid) => g.autorizacoes.find(a => a.usuario_id === uid && !a.revogada_em);
  const permissoes = (g, uid) => {
    const a = g.importacao === 'corporativa' && membroAtivo(uid) && autorizacaoAtiva(g, uid);
    if (!a || !a.pode_ver) return { ver: false, enviar: false };
    return { ver: true, enviar: !!a.pode_enviar && g.situacao === 'ativa' };
  };
  const canaisDoGrupo = (g) => g.canais.map(x => ({ ...canalCurto(dados.canais.find(c => c.id === x.canal_id)), participa: x.participa, observa: x.observa }));
  const participantesNoGrupo = (g) => Math.max(g.participantes.filter(p => !p.saiu_em).length,
    ...detectados.filter(d => d.grupo_ref === g.grupo_ref && g.canais.some(x => x.canal_id === d.canal_id)).map(d => d.participantes || 0), 0);
  const resumo = (g) => ({
    id: g.id, grupo_ref: g.grupo_ref, nome: g.nome, situacao: g.situacao, estado: estado(g.empresa_id, g.grupo_ref, g),
    canais: canaisDoGrupo(g), participantes: participantesNoGrupo(g), setores: g.setores.length,
    autorizados: g.autorizacoes.filter(a => !a.revogada_em && a.pode_ver).length, classificada_em: g.classificada_em, atualizada_em: g.atualizada_em,
  });
  const opcoes = (g) => ({
    setores: at.setores.filter(s => s.empresa_id === empresa() && s.situacao === 'ativo').map(s => ({ id: s.id, nome: s.nome })),
    usuarios: dados.usuarios.filter(u => u.situacao === 'ativo').map(u => ({ id: u.id, nome: u.nome })),
    canais: detectados.filter(d => d.grupo_ref === g.grupo_ref && canalDaEmpresa(empresa(), d.canal_id)).map(d => canalCurto(dados.canais.find(c => c.id === d.canal_id))),
  });
  const detalhe = (g) => {
    const r = resumo(g);
    return { ...r, motivo: r.estado === 'ambiguo' ? MOTIVO_AMBIGUO : null,
      setores: g.setores.map(id => { const s = at.setores.find(x => x.id === id); return { id: s.id, nome: s.nome }; }),
      autorizacoes: g.autorizacoes.filter(a => !a.revogada_em).map(a => ({ id: a.usuario_id, nome: usuario(a.usuario_id).nome, pode_ver: a.pode_ver, pode_enviar: a.pode_enviar })),
      opcoes: opcoes(g) };
  };
  function auditar(req, acao, alvoId, texto) {
    const u = usuario(usuarioId(req));
    dados.auditoria.unshift({ id: novo('aud'), em: agora(), usuario: { id: u.id, nome: u.nome }, aplicacao: null,
      acao, alvo_tipo: 'grupo', alvo_id: alvoId, resumo: texto, ip_mascarado: '127.0.•••.•••' });
  }
  const admin = (req) => exigirRotina(req, ROTINAS.canais);
  const central = (req) => exigirRotina(req, ROTINAS.atendimento);

  function rotas(r) {
    r.get('/canais/:id/grupos', (req, res) => {
      admin(req);
      const canal = canalDaEmpresa(empresa(), req.params.id);
      if (!canal) throw erro('nao_encontrado', 'Canal não encontrado.');
      const itens = detectados.filter(d => d.canal_id === canal.id).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(d => {
        const proprio = grupos.find(g => g.empresa_id === empresa() && g.grupo_ref === d.grupo_ref);
        const est = estado(empresa(), d.grupo_ref, proprio);
        return { grupo_ref: d.grupo_ref, nome: d.nome, participantes: d.participantes, participa: d.participa, visto_em: d.visto_em, saiu_em: d.saiu_em,
          estado: est, motivo: est === 'ambiguo' ? MOTIVO_AMBIGUO : null,
          grupo_id: proprio && proprio.importacao === 'corporativa' ? proprio.id : null, historico_preservado: !!(proprio && proprio.importacao !== 'corporativa') };
      });
      const atual = dados.empresas.find(e => e.id === empresa());
      res.json({ itens, empresas_responsaveis: [{ id: atual.id, nome: atual.nome, da_sessao: true }] });
    });

    r.get('/canais/:id/grupos/:grupoId/participantes-atuais', (req, res) => {
      admin(req);
      const canal = canalDaEmpresa(empresa(), req.params.id);
      const g = acharGrupo(req.params.grupoId);
      if (!canal || !g.canais.some(c => c.canal_id === canal.id && c.participa)) throw erro('nao_encontrado', 'Grupo não encontrado neste canal.');
      res.json({ itens: g.participantes.filter(p => !p.saiu_em).map(p => ({ identificacao: p.telefone ? `+${p.telefone}` : `Código interno •••${String(p.lid).slice(-4)}`, forma: p.telefone ? 'telefone' : 'codigo_interno', administrador: p.administrador })),
        origem: 'whatsapp', observacao: 'Participantes do grupo no WhatsApp. Quem lê e envia pelo IA Talk é definido em Autorizações.' });
    });

    r.get('/grupos', (req, res) => {
      admin(req);
      const itens = grupos.filter(g => g.empresa_id === empresa() && g.importacao === 'corporativa').sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(resumo);
      res.json({ itens, total: itens.length });
    });
    r.get('/grupos/:id', (req, res) => { admin(req); res.json(detalhe(acharGrupo(req.params.id))); });
    r.get('/grupos/:id/participantes', (req, res) => {
      admin(req);
      const itens = acharGrupo(req.params.id).participantes.map(p => ({ id: p.id, nome: p.nome, identificacao: p.telefone ? mascararTelefone(p.telefone) : mascararLid(p.lid),
        forma: p.telefone ? 'telefone' : 'codigo_interno', administrador: p.administrador, no_grupo: !p.saiu_em }));
      res.json({ itens, total: itens.length });
    });

    r.post('/grupos', (req, res) => {
      admin(req);
      const b = req.body || {};
      const canal = canalDaEmpresa(empresa(), String(b.canal_id || ''));
      if (!canal) throw campos({ canal_id: 'Escolha um número desta empresa.' });
      if (b.empresa_id && b.empresa_id !== empresa()) throw campos({ empresa_id: 'Escolha uma empresa que você administra e que usa este número.' });
      const d = detectados.find(x => x.canal_id === canal.id && x.grupo_ref === b.grupo_ref);
      if (!d) throw campos({ grupo_ref: 'Este número ainda não encontrou o grupo. Atualize a lista de grupos do número.' });
      if (ativoEmOutra(empresa(), d.grupo_ref)) throw erro('conflito', MOTIVO_AMBIGUO);
      let g = grupos.find(x => x.empresa_id === empresa() && x.grupo_ref === d.grupo_ref);
      if (g && g.importacao === 'corporativa') throw erro('conflito', 'Este grupo já está cadastrado como corporativo nesta empresa.');
      if (g) Object.assign(g, { importacao: 'corporativa', situacao: 'ativa', classificada_em: agora(), atualizada_em: agora() });
      else { g = grupo(novo('cv'), empresa(), d.grupo_ref, d.nome, 'ativa', []); grupos.push(g); }
      if (!g.canais.some(x => x.canal_id === canal.id)) g.canais.push({ canal_id: canal.id, participa: d.participa, observa: true });
      else g.canais.find(x => x.canal_id === canal.id).observa = true;
      auditar(req, 'grupo.cadastrado', g.id, `Cadastrou o grupo "${g.nome}" como corporativo pelo número ${canal.nome}`);
      res.status(201).json({ ...detalhe(g), empresa_responsavel: empresa(), da_sessao: true });
    });

    r.put('/grupos/:id', (req, res) => {
      admin(req);
      const g = acharGrupo(req.params.id);
      const b = req.body || {};
      const antes = detalhe(g);
      const erros = {};
      if (b.setor_ids !== undefined && (!Array.isArray(b.setor_ids)
        || b.setor_ids.some(id => !at.setores.some(s => s.id === id && s.empresa_id === empresa() && s.situacao === 'ativo')))) erros.setor_ids = 'Escolha apenas setores ativos desta empresa.';
      if (b.canal_ids !== undefined && (!Array.isArray(b.canal_ids) || !b.canal_ids.length
        || b.canal_ids.some(id => !canalDaEmpresa(empresa(), id) || !detectados.some(d => d.canal_id === id && d.grupo_ref === g.grupo_ref)))) {
        erros.canal_ids = Array.isArray(b.canal_ids) && !b.canal_ids.length ? 'Escolha ao menos um número para observar o grupo.' : 'Escolha apenas números desta empresa que encontraram o grupo.';
      }
      if (b.nome !== undefined && (!String(b.nome).trim() || String(b.nome).trim().length > 120)) erros.nome = 'Informe um nome com até 120 caracteres.';
      if (Object.keys(erros).length) throw campos(erros);
      if (b.nome !== undefined) g.nome = String(b.nome).trim();
      if (b.setor_ids) g.setores = [...new Set(b.setor_ids)];
      if (b.canal_ids) {
        for (const x of g.canais) x.observa = b.canal_ids.includes(x.canal_id);
        for (const id of b.canal_ids) if (!g.canais.some(x => x.canal_id === id)) g.canais.push({ canal_id: id, participa: true, observa: true });
      }
      g.atualizada_em = agora();
      const depois = detalhe(g);
      const nomes = (l) => (l.length ? l.map(i => i.nome).join(', ') : 'nenhum');
      const partes = [];
      if (antes.nome !== depois.nome) partes.push(`nome "${antes.nome}" → "${depois.nome}"`);
      if (b.setor_ids) partes.push(`setores ${nomes(antes.setores)} → ${nomes(depois.setores)}`);
      if (b.canal_ids) partes.push(`números ${nomes(antes.canais.filter(c => c.observa))} → ${nomes(depois.canais.filter(c => c.observa))}`);
      auditar(req, 'grupo.alterado', g.id, `Grupo "${g.nome}": ${partes.join('; ') || 'sem mudanças'}`);
      res.json(depois);
    });

    r.put('/grupos/:id/autorizacoes/:usuarioId', (req, res) => {
      admin(req);
      const g = acharGrupo(req.params.id);
      const alvo = membroAtivo(req.params.usuarioId);
      if (!alvo) throw campos({ usuario_id: 'Escolha uma pessoa ativa desta empresa.' });
      const podeVer = req.body?.pode_ver === true; const podeEnviar = req.body?.pode_enviar === true;
      if (podeEnviar && !podeVer) throw campos({ pode_enviar: 'Para enviar, a pessoa também precisa ver o grupo.' });
      if (!podeVer) throw campos({ pode_ver: 'Marque ao menos "pode ver". Para tirar o acesso, use Revogar.' });
      const antes = autorizacaoAtiva(g, alvo.id);
      const de = antes ? `ver ${simNao(antes.pode_ver)}, enviar ${simNao(antes.pode_enviar)}` : 'sem acesso';
      g.autorizacoes = g.autorizacoes.filter(a => a.usuario_id !== alvo.id);
      g.autorizacoes.push({ usuario_id: alvo.id, pode_ver: true, pode_enviar: podeEnviar });
      auditar(req, 'grupo.autorizacao_alterada', g.id, `Grupo "${g.nome}": ${alvo.nome} — ${de} → ver sim, enviar ${simNao(podeEnviar)}`);
      res.json(detalhe(g));
    });
    r.delete('/grupos/:id/autorizacoes/:usuarioId', (req, res) => {
      admin(req);
      const g = acharGrupo(req.params.id);
      const a = autorizacaoAtiva(g, req.params.usuarioId);
      if (!a) throw erro('nao_encontrado', 'Autorização não encontrada.');
      a.revogada_em = agora();
      auditar(req, 'grupo.autorizacao_revogada', g.id, `Grupo "${g.nome}": ${usuario(a.usuario_id).nome} — ver ${simNao(a.pode_ver)}, enviar ${simNao(a.pode_enviar)} → sem acesso`);
      res.json(detalhe(g));
    });

    // §17.4 — grupo na API (mesmas regras de rotas/mensageria.js): chave geral + aplicações/modelos autorizados.
    // O simulado não tem modelos de mensagem, então a lista de modelos vem vazia.
    const grupoApi = (g) => ({ id: g.id, nome: g.nome, situacao: g.situacao, api_liberado: !!g.api_liberado, codigo_integracao: g.codigo_integracao || null,
      autorizacoes: (g.api_autorizacoes || []).filter(a => !a.revogada_em).map(a => {
        const app = dados.aplicacoes.find(x => x.id === a.aplicacao_id);
        return { id: a.id, tipo: 'aplicacao', alvo_id: a.aplicacao_id, nome: app?.nome || null, situacao: app?.situacao || null, concedida_em: a.concedida_em, concedida_por: a.concedida_por };
      }) });
    r.get('/grupos-integracao/opcoes', (req, res) => {
      admin(req);
      res.json({ aplicacoes: dados.aplicacoes.map(a => ({ id: a.id, nome: a.nome, situacao: a.situacao })), modelos: [] });
    });
    r.get('/grupos-integracao', (req, res) => { admin(req); res.json({ itens: grupos.filter(g => g.empresa_id === empresa()).map(grupoApi) }); });
    r.get('/grupos-integracao/:id', (req, res) => { admin(req); res.json(grupoApi(acharGrupo(req.params.id))); });
    r.put('/grupos-integracao/:id', (req, res) => {
      admin(req);
      const g = acharGrupo(req.params.id);
      const b = req.body || {};
      const codigo = b.codigo === undefined ? (g.codigo_integracao || null) : (b.codigo || null);
      if (codigo && !/^[a-z0-9][a-z0-9_-]{1,59}$/.test(codigo)) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { codigo: 'Use de 2 a 60 caracteres: letras minúsculas, números, _ e -.' } });
      const liberado = b.api_liberado ?? !!g.api_liberado;
      if (liberado && !g.api_liberado && g.situacao !== 'ativa') throw erro('conflito', 'Ative o grupo antes de liberá-lo para a API.');
      if (liberado && !codigo) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { codigo: 'Informe o código do grupo para liberá-lo na API.' } });
      g.codigo_integracao = codigo; g.api_liberado = liberado;
      auditar(req, 'grupo.api_alterado', g.id, `Grupo "${g.nome}": ${liberado ? 'liberado para a API' : 'fora da API'}, código ${codigo || 'nenhum'}`);
      res.json(grupoApi(g));
    });
    r.post('/grupos-integracao/:id/autorizacoes', (req, res) => {
      admin(req);
      const g = acharGrupo(req.params.id);
      const app = dados.aplicacoes.find(a => a.id === req.body?.aplicacao_id);
      if (!app) throw erro('nao_encontrado', 'Aplicação não encontrada.', { campos: { aplicacao_id: 'Não encontrado nesta empresa.' } });
      g.api_autorizacoes = g.api_autorizacoes || [];
      if (g.api_autorizacoes.some(a => a.aplicacao_id === app.id && !a.revogada_em)) throw erro('conflito', 'Já autorizado neste grupo.');
      g.api_autorizacoes.push({ id: novo('gaa'), aplicacao_id: app.id, concedida_em: agora(), concedida_por: usuario(usuarioId(req)).nome, revogada_em: null });
      auditar(req, 'grupo.api_autorizado', g.id, `Grupo "${g.nome}": aplicação ${app.nome} autorizada a enviar pela API`);
      res.status(201).json(grupoApi(g));
    });
    r.delete('/grupos-integracao/:id/autorizacoes/:autId', (req, res) => {
      admin(req);
      const g = acharGrupo(req.params.id);
      const a = (g.api_autorizacoes || []).find(x => x.id === req.params.autId);
      if (!a) throw erro('nao_encontrado', 'Autorização não encontrada.');
      if (!a.revogada_em) { a.revogada_em = agora(); auditar(req, 'grupo.api_revogado', g.id, `Grupo "${g.nome}": aplicação deixou de enviar pela API`); }
      res.json(grupoApi(g));
    });

    for (const [rota, situacao, acao] of [['ativar', 'ativa', 'grupo.ativado'], ['desativar', 'inativa', 'grupo.desativado']]) {
      r.post(`/grupos/:id/${rota}`, (req, res) => {
        admin(req);
        const g = acharGrupo(req.params.id);
        if (g.situacao !== situacao) {
          if (situacao === 'ativa' && ativoEmOutra(empresa(), g.grupo_ref)) throw erro('conflito', MOTIVO_AMBIGUO);
          const texto = { ativa: 'ativo', inativa: 'desativado' };
          auditar(req, acao, g.id, `Grupo "${g.nome}": ${texto[g.situacao]} → ${texto[situacao]}`);
          g.situacao = situacao; g.atualizada_em = agora();
        }
        res.json(detalhe(g));
      });
    }

    r.delete('/grupos/:id/classificacao', (req, res) => {
      admin(req);
      const g = acharGrupo(req.params.id);
      const revogadas = g.autorizacoes.filter(a => !a.revogada_em);
      for (const a of revogadas) a.revogada_em = agora();
      g.importacao = 'ignorada'; g.situacao = 'inativa'; g.atualizada_em = agora();
      const preservadas = mensagens.filter(m => m.conversa_whatsapp_id === g.id).length;
      auditar(req, 'grupo.classificacao_removida', g.id,
        `Grupo "${g.nome}": corporativo → classificação removida (${preservadas} mensagem(ns) preservada(s), ${revogadas.length} autorização(ões) revogada(s))`);
      res.json({ grupo_id: g.id, mensagens_preservadas: preservadas, autorizacoes_revogadas: revogadas.length });
    });

    // ── Central ────────────────────────────────────────────────────────────
    r.get('/conversas/:id/grupo', (req, res) => {
      central(req);
      const atd = at.conversas.find(c => c.id === req.params.id && c.empresa_id === empresa());
      if (!atd) throw erro('nao_encontrado', 'Conversa não encontrada.');
      const g = atd.conversa_whatsapp_id && grupos.find(x => x.id === atd.conversa_whatsapp_id && x.empresa_id === empresa());
      if (!g) return res.json({ grupo: null });
      const uid = usuarioId(req);
      const perm = permissoes(g, uid);
      const base = { id: g.id, nome: g.nome, situacao: g.importacao === 'corporativa' ? g.situacao : 'removido' };
      if (!perm.ver) return res.json({ grupo: base, restrito: true, permissao: { ver: false, enviar: false, corrigir: false } });
      const autor = (m) => {
        if (m.autor_tipo === 'proprio') return { tipo: 'proprio', nome: 'Número da empresa', identificacao: null };
        const p = g.participantes.find(x => (m.autor_telefone && x.telefone === m.autor_telefone) || (m.autor_lid && x.lid === m.autor_lid));
        return { tipo: 'participante', nome: p?.nome || 'Participante', identificacao: m.autor_telefone ? mascararTelefone(m.autor_telefone) : mascararLid(m.autor_lid) };
      };
      const curto = (id) => { const a = at.conversas.find(c => c.id === id); return a ? { id: a.id, protocolo: a.protocolo, situacao: a.situacao } : null; };
      const lista = mensagens.filter(m => m.conversa_whatsapp_id === g.id && (m.atendimento_id === atd.id || ['pendente', 'ambigua'].includes(m.associacao)))
        .sort((a, b) => a.em.localeCompare(b.em)).map(m => ({
          id: m.id, item_id: atd.itens.find(i => i.conversa_mensagem_id === m.id)?.id || null, direcao: m.direcao, em: m.em, tipo: 'texto',
          previa: m.atendimento_id === atd.id ? null : m.texto, autor: autor(m), canal: canalCurto(dados.canais.find(c => c.id === m.canal_id)),
          associacao: { estado: m.associacao, atendimento: curto(m.atendimento_id) },
        }));
      res.json({
        grupo: { ...base, canais: canaisDoGrupo(g).filter(c => c.observa) }, restrito: false,
        permissao: { ver: true, enviar: perm.enviar, corrigir: true },
        canais_envio: perm.enviar ? canaisDoGrupo(g).filter(c => c.observa && c.participa) : [],
        mensagens: lista,
        atendimentos: at.conversas.filter(c => c.conversa_whatsapp_id === g.id && c.empresa_id === empresa() && (c.situacao === 'aberta' || c.id === atd.id))
          .map(c => ({ id: c.id, protocolo: c.protocolo, situacao: c.situacao })),
        pendentes: lista.filter(m => ['pendente', 'ambigua'].includes(m.associacao.estado)).length,
      });
    });

    r.put('/grupos/:id/mensagens/:mensagemId/atendimento', (req, res) => {
      central(req);
      const g = acharGrupo(req.params.id, { comRemovido: true });
      if (!permissoes(g, usuarioId(req)).ver) throw naoEncontrado();
      const m = mensagens.find(x => x.id === req.params.mensagemId && x.conversa_whatsapp_id === g.id);
      if (!m) throw erro('nao_encontrado', 'Mensagem não encontrada.');
      const alvo = req.body?.atendimento_id ?? null;
      const destino = alvo ? at.conversas.find(c => c.id === alvo && c.empresa_id === empresa() && c.conversa_whatsapp_id === g.id && c.situacao === 'aberta') : null;
      if (alvo && !destino) throw campos({ atendimento_id: 'Escolha um atendimento aberto deste grupo.' });
      const antes = m.atendimento_id ? at.conversas.find(c => c.id === m.atendimento_id) : null;
      m.atendimento_id = destino?.id || null; m.associacao = destino ? 'manual' : 'sem_atendimento';
      if (destino) {
        // O item da linha do tempo acompanha a mensagem.
        for (const cv of at.conversas) {
          const i = cv.itens.findIndex(x => x.conversa_mensagem_id === m.id);
          if (i >= 0 && cv.id !== destino.id) { destino.itens.push(...cv.itens.splice(i, 1)); destino.itens.sort((a, b) => a.em.localeCompare(b.em)); }
        }
      }
      auditar(req, 'grupo.associacao_corrigida', g.id,
        `Mensagem do grupo "${g.nome}": ${antes ? antes.protocolo : 'sem atendimento definido'} → ${destino ? destino.protocolo : 'sem atendimento'}`);
      res.json({ mensagem_id: m.id, associacao: { estado: m.associacao, atendimento: destino ? { id: destino.id, protocolo: destino.protocolo, situacao: 'aberta' } : null } });
    });
  }

  return { rotas, aoCenario, semearAtendimentos, grupos, mensagens, detectados };
}

module.exports = { criarGruposSimulado, GRUPOS_SIMULADOS: G };
