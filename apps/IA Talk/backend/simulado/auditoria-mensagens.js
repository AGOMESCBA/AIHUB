'use strict';

// Simulado da auditoria de mensagens (docs/contratos.md §16). J2A Consultoria.
// Mesmas rotas e regras do servidor real (backend/rotas/auditoria-mensagens.js), com dados fictícios:
//  - ocorrências de recebimento da empresa da sessão (rotina talk-canais), uma de cada tipo e uma resolvida;
//  - limpeza manual só para administrador da empresa ou da plataforma, prévia de 15 min, confirmação
//    "APAGAR", prévia já usada → 409. Nada é apagado de verdade: o simulado só registra o histórico.
// Cenários para as telas (?simular= ou sessionStorage talk_simular):
//   limpeza_desatualizada · limpeza_expirada → a execução responde o 409 correspondente;
//   arquivos_pendentes → a execução informa 2 arquivos ainda no disco.

const { erro } = require('../erros');

const CONFIRMACAO = 'APAGAR';
const VALIDADE_MS = 15 * 60 * 1000;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * @param {{ sessao: object, novo: Function, agora: Function, ajudas: object, grupos: Array, auditar: Function }} deps
 * `grupos`: lista do simulado de grupos (empresa_id, id, nome). `auditar`: registra na Auditoria do simulado.
 */
function criarAuditoriaMensagensSimulada({ sessao, novo, agora, ajudas, grupos, auditar }) {
  const { usuarioId, exigirRotina, plataforma, usuario } = ajudas;
  const h = (horas) => new Date(Date.now() - horas * 3600_000).toISOString();
  const ocorrencias = [
    { id: 'oco_s1', empresa_id: 'emp_j2a', canal_id: 'cn_suporte', canal_nome: 'Suporte J2A', conversa_whatsapp_id: null, grupo_nome: null, escopo: 'canal',
      tipo: 'lacuna', motivo: 'janela_excedida', detalhe: 'O canal ficou fora mais de 24 h: o que chegou antes das últimas 24 h não é recuperado pelo WhatsApp Web.',
      mensagem_em: null, periodo_de: h(40), periodo_ate: h(24), quantidade: 1, criada_em: h(3), atualizada_em: h(3), resolvida_em: null, resolucao: null },
    { id: 'oco_s2', empresa_id: 'emp_j2a', canal_id: 'cn_suporte', canal_nome: 'Suporte J2A', conversa_whatsapp_id: null, grupo_nome: null, escopo: 'individual',
      tipo: 'falha_gravacao', motivo: 'erro_banco', detalhe: 'A mensagem não foi gravada na conversa; ficou na fila de nova tentativa (a cada minuto).',
      mensagem_em: h(2), periodo_de: null, periodo_ate: null, quantidade: 1, criada_em: h(2), atualizada_em: h(2), resolvida_em: null, resolucao: null },
    { id: 'oco_s3', empresa_id: 'emp_j2a', canal_id: 'cn_suporte', canal_nome: 'Suporte J2A', conversa_whatsapp_id: 'gcw_obra', grupo_nome: 'Obra Centro', escopo: 'grupo',
      tipo: 'midia_nao_guardada', motivo: 'acima_do_limite', detalhe: 'Arquivo acima de 16 MB: não foi baixado nem guardado.',
      mensagem_em: h(1), periodo_de: null, periodo_ate: null, quantidade: 1, criada_em: h(1), atualizada_em: h(1), resolvida_em: null, resolucao: null },
    { id: 'oco_s4', empresa_id: 'emp_j2a', canal_id: 'cn_suporte', canal_nome: 'Suporte J2A', conversa_whatsapp_id: null, grupo_nome: null, escopo: 'individual',
      tipo: 'saida_nao_vinculada', motivo: 'sem_confirmacao_ia_command', detalhe: 'Resposta própria no número compartilhado sem confirmação do IA Command de que a pessoa está com o IA Talk: não gravada.',
      mensagem_em: h(0.5), periodo_de: null, periodo_ate: null, quantidade: 1, criada_em: h(0.5), atualizada_em: h(0.5), resolvida_em: null, resolucao: null },
    { id: 'oco_s5', empresa_id: 'emp_j2a', canal_id: 'cn_suporte', canal_nome: 'Suporte J2A', conversa_whatsapp_id: null, grupo_nome: null, escopo: 'individual',
      tipo: 'falha_gravacao', motivo: 'erro_banco', detalhe: 'A mensagem não foi gravada na conversa; ficou na fila de nova tentativa (a cada minuto).',
      mensagem_em: h(6), periodo_de: null, periodo_ate: null, quantidade: 1, criada_em: h(6), atualizada_em: h(5.9), resolvida_em: h(5.9), resolucao: 'gravada' },
    { id: 'oco_h1', empresa_id: 'emp_horizonte', canal_id: 'cn_horizonte', canal_nome: 'Obras Horizonte', conversa_whatsapp_id: null, grupo_nome: null, escopo: 'canal',
      tipo: 'lacuna', motivo: 'limite_conversas', detalhe: 'Mensagem da outra empresa (nunca aparece para a J2A).',
      mensagem_em: null, periodo_de: null, periodo_ate: null, quantidade: 3, criada_em: h(1), atualizada_em: h(1), resolvida_em: null, resolucao: null },
  ];
  const limpezas = [];
  const min = (m) => new Date(Date.now() - m * 60_000).toISOString();
  const pendentesDecisao = [
    {
      empresa_id: 'emp_j2a',
      canal_id: 'cn_suporte',
      canal_nome: 'Suporte J2A',
      mensagem_id: 'sim_pend_01',
      telefone_mascarado: '+55 65 9••••-1001',
      tipo: 'texto',
      recebida_em: min(75),
      criada_em: min(75),
      tentativas: 8,
      ultima_tentativa_em: min(45),
      situacao: 'sem_decisao',
    },
    {
      empresa_id: 'emp_j2a',
      canal_id: 'cn_suporte',
      canal_nome: 'Suporte J2A',
      mensagem_id: 'sim_pend_02',
      telefone_mascarado: '+55 65 9••••-1002',
      tipo: 'imagem',
      recebida_em: min(42),
      criada_em: min(42),
      tentativas: 5,
      ultima_tentativa_em: min(12),
      situacao: 'sem_decisao',
    },
    {
      empresa_id: 'emp_j2a',
      canal_id: 'cn_suporte',
      canal_nome: 'Suporte J2A',
      mensagem_id: 'sim_pend_03',
      telefone_mascarado: '+55 65 9••••-1003',
      tipo: 'audio',
      recebida_em: min(12),
      criada_em: min(12),
      tentativas: 2,
      ultima_tentativa_em: min(2),
      situacao: 'aguardando_decisao',
    },
    {
      empresa_id: 'emp_j2a',
      canal_id: 'cn_financeiro',
      canal_nome: 'Financeiro',
      mensagem_id: 'sim_pend_04',
      telefone_mascarado: '+55 65 9••••-1004',
      tipo: 'documento',
      recebida_em: min(55),
      criada_em: min(55),
      tentativas: 14,
      ultima_tentativa_em: min(1),
      situacao: 'nova_tentativa',
    },
    {
      empresa_id: 'emp_horizonte',
      canal_id: 'cn_horizonte',
      canal_nome: 'Obras Horizonte',
      mensagem_id: 'sim_pend_h1',
      telefone_mascarado: '+55 65 9••••-9999',
      tipo: 'texto',
      recebida_em: min(90),
      criada_em: min(90),
      tentativas: 10,
      ultima_tentativa_em: min(60),
      situacao: 'sem_decisao',
    },
  ];

  const podeLimpar = (req) => plataforma(req) || usuario(usuarioId(req))?.papel === 'admin_empresa';
  const exigirAdmin = (req) => {
    if (!podeLimpar(req)) throw erro('sem_permissao', 'Só o administrador da empresa ou da plataforma pode apagar mensagens.');
  };
  const publica = (l) => {
    const { empresa_id, usuario_id, ...resto } = l;
    return { ...resto, confirmacao: l.situacao === 'previa' ? CONFIRMACAO : null };
  };

  function validar(b = {}) {
    const campos = {};
    const escopo = String(b.escopo || '');
    if (!['individuais', 'grupos', 'tudo'].includes(escopo)) campos.escopo = 'Escolha individuais, grupos ou tudo.';
    const de = ISO.test(String(b.de || '')) ? new Date(b.de) : null;
    const ate = ISO.test(String(b.ate || '')) ? new Date(b.ate) : null;
    if (!de) campos.de = 'Informe o início do período (data e hora com fuso).';
    if (!ate) campos.ate = 'Informe o fim do período (data e hora com fuso).';
    if (de && ate && de > ate) campos.ate = 'O fim precisa ser depois do início.';
    if (ate && ate.getTime() > Date.now()) campos.ate = 'O fim do período não pode estar no futuro.';
    const grupoId = b.grupo_id ? String(b.grupo_id) : null;
    if (grupoId && escopo !== 'grupos') campos.grupo_id = 'Um grupo específico só vale para a limpeza de grupos.';
    if (Object.keys(campos).length) throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos });
    if (grupoId && !grupos.some(g => g.id === grupoId && g.empresa_id === sessao.empresaId)) throw erro('nao_encontrado', 'Grupo não encontrado.');
    return { escopo, de: de.toISOString(), ate: ate.toISOString(), grupo_id: grupoId };
  }

  // Quantidades fictícias e estáveis por escopo (a tela só exibe).
  function contagem({ escopo, grupo_id: grupoId }) {
    const ind = escopo !== 'grupos';
    const grp = escopo !== 'individuais';
    const protegidas = {};
    if (ind) { protegidas.atendimento_aberto = 2; protegidas.envio_pendente = 1; protegidas.retorno_pendente = 1; }
    if (grp) protegidas.associada_a_atendimento_aberto = 1;
    return { atendimentos: ind ? 4 : 0, mensagens_de_atendimento: ind ? 37 : 0, mensagens_de_grupo: grp ? (grupoId ? 6 : 14) : 0,
      mensagens_avulsas: ind ? 3 : 0, arquivos: (ind ? 5 : 0) + (grp ? 2 : 0), protegidas };
  }

  function rotas(admin) {
    admin.get('/recebimento/ocorrencias', (req, res) => {
      exigirRotina(req, 'talk-canais');
      const canalId = req.query.canal_id ? String(req.query.canal_id) : null;
      const daEmpresa = ocorrencias.filter(o => o.empresa_id === sessao.empresaId);
      if (canalId && !daEmpresa.some(o => o.canal_id === canalId) && !['cn_suporte', 'cn_financeiro', 'cn_teste', 'cn_diretoria'].includes(canalId)) {
        throw erro('nao_encontrado', 'Canal não encontrado.');
      }
      const situacao = ['abertas', 'resolvidas', 'todas'].includes(req.query.situacao) ? req.query.situacao : 'abertas';
      let itens = req.cenarios.has('vazio') ? [] : daEmpresa.filter(o => !canalId || o.canal_id === canalId);
      if (situacao === 'abertas') itens = itens.filter(o => !o.resolvida_em);
      if (situacao === 'resolvidas') itens = itens.filter(o => o.resolvida_em);
      if (req.query.tipo) itens = itens.filter(o => o.tipo === req.query.tipo);
      const saida = itens.sort((a, b) => b.criada_em.localeCompare(a.criada_em)).map(({ empresa_id, ...o }) => o);
      res.set('Cache-Control', 'no-store');
      res.json({ itens: saida, total: saida.length });
    });

    admin.post('/limpeza/previa', (req, res) => {
      exigirAdmin(req);
      const filtro = validar(req.body);
      const u = usuario(usuarioId(req));
      const l = { id: novo('lmp'), empresa_id: sessao.empresaId, usuario_id: u.id, ...filtro, situacao: 'previa', previa: contagem(filtro), resultado: null,
        executada_por: { id: u.id, nome: u.nome, plataforma: plataforma(req) }, criada_em: agora(),
        confirmar_ate: new Date(Date.now() + VALIDADE_MS).toISOString(), executada_em: null };
      limpezas.unshift(l);
      res.status(201).json(publica(l));
    });

    admin.post('/limpeza/:id/executar', (req, res) => {
      exigirAdmin(req);
      if (String(req.body?.confirmacao || '') !== CONFIRMACAO) {
        throw erro('requisicao_invalida', 'Confirme digitando APAGAR.', { campos: { confirmacao: `Digite ${CONFIRMACAO} para confirmar.` } });
      }
      const l = limpezas.find(x => x.id === req.params.id && x.empresa_id === sessao.empresaId);
      if (!l) throw erro('nao_encontrado', 'Prévia de limpeza não encontrada.');
      if (l.situacao !== 'previa') throw erro('conflito', 'Esta prévia já foi usada. Gere uma nova prévia.', { detalhe: { motivo: 'previa_usada' } });
      if (l.usuario_id !== usuarioId(req)) throw erro('sem_permissao', 'Só quem gerou a prévia pode confirmá-la.');
      if (req.cenarios.has('limpeza_expirada') || l.confirmar_ate < agora()) {
        l.situacao = 'descartada';
        throw erro('conflito', 'A prévia passou de 15 minutos. Gere uma nova prévia.', { detalhe: { motivo: 'previa_expirada' } });
      }
      if (req.cenarios.has('limpeza_desatualizada')) {
        throw erro('conflito', 'Os dados mudaram desde a prévia. Gere uma nova prévia antes de apagar.', { detalhe: { motivo: 'previa_desatualizada' } });
      }
      const p = l.previa;
      l.situacao = 'executada';
      l.executada_em = agora();
      l.resultado = { atendimentos: p.atendimentos, mensagens: p.mensagens_de_atendimento + p.mensagens_de_grupo + p.mensagens_avulsas,
        arquivos: p.arquivos, identificadores_guardados: p.mensagens_de_atendimento + p.mensagens_de_grupo + p.mensagens_avulsas,
        protegidas: p.protegidas, arquivos_pendentes_no_disco: req.cenarios.has('arquivos_pendentes') ? 2 : 0 };
      auditar('limpeza.executada', `Limpeza ${l.escopo} de ${l.de.slice(0, 10)} a ${l.ate.slice(0, 10)}: ${l.resultado.mensagens} mensagem(ns) apagadas; backups preservados.`);
      res.json(publica(l));
    });

    admin.get('/limpeza', (req, res) => {
      exigirAdmin(req);
      const itens = req.cenarios.has('vazio') ? [] : limpezas.filter(l => l.empresa_id === sessao.empresaId && l.situacao === 'executada').map(publica);
      res.set('Cache-Control', 'no-store');
      res.json({ itens });
    });

    // N8: grade "Mensagens sem decisão" no simulado
    admin.get('/recebimento/pendentes-decisao', (req, res) => {
      exigirRotina(req, 'talk-canais');
      if (req.cenarios.has('vazio')) {
        res.set('Cache-Control', 'no-store');
        return res.json({ itens: [], total: 0, mais_antiga_em: null });
      }
      const agoraMs = Date.now();
      const canalId = req.query.canal_id ? String(req.query.canal_id) : null;
      const sitFiltro = req.query.situacao ? String(req.query.situacao) : null;
      const de = req.query.de ? String(req.query.de) : null;
      const ate = req.query.ate ? String(req.query.ate) : null;
      let itens = pendentesDecisao.filter(p => p.empresa_id === sessao.empresaId);
      if (canalId) itens = itens.filter(p => p.canal_id === canalId);
      if (sitFiltro) itens = itens.filter(p => p.situacao === sitFiltro);
      if (de) itens = itens.filter(p => p.recebida_em >= (de.length === 10 ? new Date(`${de}T00:00:00.000-03:00`).toISOString() : de));
      if (ate) itens = itens.filter(p => p.recebida_em <= (ate.length === 10 ? new Date(`${ate}T23:59:59.999-03:00`).toISOString() : ate));
      const saida = itens
        .slice()
        .sort((a, b) => a.recebida_em.localeCompare(b.recebida_em))
        .map(({ empresa_id, ...p }) => {
          const paradaMs = Math.max(0, agoraMs - Date.parse(p.criada_em));
          return {
            ...p,
            tempo_parada_ms: paradaMs,
            pode_marcar_lote: p.situacao === 'sem_decisao',
            pode_excluir_individual: p.situacao === 'sem_decisao' || (p.situacao === 'nova_tentativa' && paradaMs >= 30 * 60_000),
            pode_tentar_novamente: p.situacao === 'sem_decisao',
          };
        });
      res.set('Cache-Control', 'no-store');
      res.json({ itens: saida, total: saida.length, mais_antiga_em: saida.length ? saida[0].recebida_em : null });
    });

    admin.post('/recebimento/pendentes-decisao/excluir', (req, res) => {
      exigirAdmin(req);
      const listaItens = Array.isArray(req.body?.itens) ? req.body.itens : [];
      if (!listaItens.length) throw erro('requisicao_invalida', 'Selecione pelo menos uma mensagem para excluir.');
      const ehLote = listaItens.length > 1;
      let excluidos = 0; let ignorados = 0; let recusados = 0;
      const porCanal = new Map();
      for (const reqIt of listaItens) {
        const idx = pendentesDecisao.findIndex(p => p.empresa_id === sessao.empresaId && p.canal_id === reqIt.canal_id && p.mensagem_id === reqIt.mensagem_id);
        if (idx === -1) { ignorados += 1; continue; }
        const reg = pendentesDecisao[idx];
        const paradaMs = Math.max(0, Date.now() - Date.parse(reg.criada_em));
        if (reg.situacao === 'aguardando_decisao' || (reg.situacao === 'nova_tentativa' && (ehLote || paradaMs < 30 * 60_000))) {
          recusados += 1;
          continue;
        }
        pendentesDecisao.splice(idx, 1);
        excluidos += 1;
        porCanal.set(reg.canal_id, { nome: reg.canal_nome, qtd: (porCanal.get(reg.canal_id)?.qtd || 0) + 1 });
      }
      for (const [canalId, info] of porCanal) {
        auditar('pendentes_decisao.excluida', `Excluiu ${info.qtd} mensagem(ns) sem decisão no canal ${info.nome || canalId}.`);
      }
      res.set('Cache-Control', 'no-store');
      res.json({ excluidos, ignorados, recusados, detalhes_recusados: [] });
    });

    admin.post('/recebimento/pendentes-decisao/tentar-novamente', (req, res) => {
      exigirRotina(req, 'talk-canais');
      const listaItens = Array.isArray(req.body?.itens) ? req.body.itens : [];
      if (!listaItens.length) throw erro('requisicao_invalida', 'Selecione pelo menos uma mensagem para tentar novamente.');
      let tentados = 0; let ignorados = 0;
      for (const reqIt of listaItens) {
        const reg = pendentesDecisao.find(p => p.empresa_id === sessao.empresaId && p.canal_id === reqIt.canal_id && p.mensagem_id === reqIt.mensagem_id);
        if (!reg || reg.situacao !== 'sem_decisao') { ignorados += 1; continue; }
        reg.tentativas += 1;
        reg.ultima_tentativa_em = agora();
        tentados += 1;
      }
      res.set('Cache-Control', 'no-store');
      res.json({ tentados, ignorados });
    });
  }

  return { rotas, ocorrencias, limpezas };
}

module.exports = { criarAuditoriaMensagensSimulada };
