// Rotas do radar/chat para SESSÃO EXTERNA (login por telefone/WhatsApp,
// namespace /api/ia-service-externo/*) — mesma lógica de negócio das rotas
// normais em routes/index.js (reaproveita os MESMOS services), só troca a
// origem da identidade: em vez de req.session (cookie do IA HUB) + middleware
// requireAuth/requireIaService/requireEmpresaContext, usa
// requireSessaoExterna (token validado em login-externo-service.js), que
// popula req.svcEmpresaId/req.svcConsultorExterno.
//
// Superfície já ampliada além dos endpoints originais (fila, abrir-atendimento,
// mensagens, anexos, investigar, config): inclui também confirmação de
// solução (Fase 3) e, agora, Avaliação Humana + Pré-avaliação por IA — cada
// ampliação replica o MESMO service usado no namespace interno, só trocando
// a origem da identidade (req.svcConsultorExterno em vez de req.session.user_id).
// Nunca expor endpoint cuja lógica de negócio não exista já no namespace
// interno.

const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { requireSessaoExterna } = require('../services/sessao-externa-middleware');
const atendimentoService = require('../services/atendimento-service');
const investigacaoService = require('../services/investigacao-service');
const extracaoConteudo = require('../services/extracao-conteudo');
const anexoRepo = require('../repositories/anexo-repository');
const turnoLockService = require('../services/turno-lock-service');
const progressoTurno = require('../services/progresso-turno-service');
const armazenamento = require('../services/armazenamento-anexos');
const radarService = require('../services/radar-service');
const anexosSoftExpertService = require('../services/anexos-softexpert-service');
const consultorService = require('../services/consultor-service');
const loginExternoService = require('../services/login-externo-service');
const historicoAcessos = require('../services/acesso-historico-service');
const technicalResearchService = require('../services/technical-research-service');
const radarRefreshService = require('../services/radar-refresh-service');
const investigacaoExecucaoRepo = require('../repositories/investigacao-execucao-repository');
const investigacaoDossieService = require('../services/investigacao-dossie-service');
const trilhaInvestigacaoService = require('../services/trilha-investigacao-service');
const respostaOperacionalService = require('../services/resposta-operacional-service');
const validacaoSolucaoService = require('../services/validacao-solucao-service');
const validacaoSolucaoRepo = require('../repositories/validacao-solucao-repository');
const avaliacaoInvestigacaoService = require('../services/avaliacao-investigacao-service');
const avaliacoesPendentes = require('../services/avaliacoes-pendentes-service');
const preAvaliacaoIaService = require('../services/pre-avaliacao-ia-service');
const crud = require('../../../IAHUB/backend/crud');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: armazenamento.TAMANHO_MAXIMO_BYTES } });

function _erroParaStatus(err) {
  if (err.status) return err.status;
  if (/não encontrado|not found/i.test(err.message)) return 404;
  if (/obrigatóri|inválid|Já existe|não permitid|excede o limite|vazio/i.test(err.message)) return 400;
  return 500;
}
function _handleErro(res, err) {
  res.status(_erroParaStatus(err)).json({ error: err.message });
}

module.exports = function registrarRotasExterno(app) {
  app.use('/api/ia-service-externo', requireSessaoExterna);
  require('./retorno-softexpert-routes')(app, '/api/ia-service-externo');
  require('./monitor-acessos-routes').registrarExterno(app);
  require('./chat-interno-routes')(app);
  require('./analise-log-routes')(app, '/api/ia-service-externo');

  // A empresa vem exclusivamente da sessão externa validada acima.
  app.get('/api/ia-service-externo/noticias', (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(require('../repositories/noticias-chat-repository').listar(req.svcEmpresaId, req.query?.offset));
    } catch (err) { _handleErro(res, err); }
  });

  app.get('/api/ia-service-externo/noticias/fontes', (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(require('../repositories/noticias-chat-repository').listarFontes(req.svcEmpresaId));
    } catch (err) { _handleErro(res, err); }
  });

  // Identidade da sessão externa — usado para exibir o badge fixo de
  // empresa/consultor no cabeçalho do chat (ver radar.html) e, agora, para
  // saber se o telefone tem OUTRAS empresas disponíveis (2026-09, troca de
  // empresa dentro do chat sem novo OTP — outrasEmpresas nunca inclui a
  // empresa atual). Não é usado para decisão de autorização (isso já é
  // feito por requireSessaoExterna a cada request via req.svcEmpresaId).
  //
  // logoUrl (2026-09): reaproveita empresas.login_logo_url, mesmo campo já
  // usado na tela de login principal do IAHub — a logomarca real só pode
  // ser mostrada AQUI (pós-login), não na tela de entrada por telefone
  // (entrar.html), porque a empresa só é conhecida depois do OTP.
  app.get('/api/ia-service-externo/whoami', (req, res) => {
    try {
      const empresa = crud.buscarPorId('empresas', req.svcEmpresaId);
      const consultor = consultorService.getConsultor(req.svcEmpresaId, req.svcConsultorExterno);
      const outrasEmpresas = consultor?.telefone
        ? loginExternoService.listarEmpresasDoTelefone(consultor.telefone)
            .filter(e => Number(e.id) !== Number(req.svcEmpresaId))
            .map(e => ({ id: e.id, nome: e.nome }))
        : [];
      res.json({
        empresaNome: empresa?.razao_social || empresa?.nome || null,
        empresaLogoUrl: empresa?.login_logo_url || null,
        // Antes só usava o nome do usuário IAHub vinculado (usuarioIdIahub),
        // que é opcional e raramente preenchido hoje (login é só por
        // telefone, ver migration v25) — ficava quase sempre null. Agora
        // resolve via técnico importado do SoftExpert como fallback
        // (consultorService.getNomeExibicao), pedido do usuário, 2026-10:
        // mostrar "Minha fila — <nome>" no radar.
        consultorNome: consultorService.getNomeExibicao(req.svcEmpresaId, req.svcConsultorExterno),
        outrasEmpresas,
      });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Troca a empresa ativa da sessão SEM novo OTP — o telefone já foi
  // validado uma vez no login; trocar de empresa só reconfirma (dentro de
  // login-externo-service.trocarEmpresa) que aquele telefone tem consultor
  // ativo na empresa de destino antes de emitir um token novo.
  app.post('/api/ia-service-externo/trocar-empresa', (req, res) => {
    try {
      const tokenAtual = req.headers['x-sessao-externa'];
      const resultado = loginExternoService.trocarEmpresa(String(tokenAtual), req.body?.empresaId, historicoAcessos.clienteDaRequisicao(req));
      res.json({ ok: true, token: resultado.token, expiraEm: resultado.expiraEm });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Fase 3, seção 6 — mesmo resumo agregado disponível no namespace interno.
  app.get('/api/ia-service-externo/radar/validacoes-pendentes', (req, res) => {
    try {
      res.json(validacaoSolucaoService.obterResumoPendencias(req.svcEmpresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/radar/fila', async (req, res) => {
    try {
      const { filtro_sla, limite, force_sync } = req.query || {};
      // aguardarMs: 0 — a fila nunca espera a sincronizacao com o SoftExpert
      // terminar (podia levar ate 8s, sentido como lentidao pelo usuario a
      // cada carregamento/auto-refresh). Dispara a sincronizacao em paralelo
      // e responde na hora com o que ja esta no banco local; o resultado
      // atualizado aparece no PROXIMO carregamento/auto-refresh.
      const opcoesFila = { filtroSla: filtro_sla || 'todos', limite: limite ? Number(limite) : undefined };
      const chamadoIdsTela = radarService.getFilaPorConsultorId(req.svcEmpresaId, req.svcConsultorExterno, opcoesFila).chamados.map(c => c.id);
      const sincronizacao = await radarRefreshService.sincronizarAntesDaFila(req.svcEmpresaId, {
        force: force_sync === 'true',
        aguardarMs: 0,
        chamadoIds: chamadoIdsTela,
      });
      const resultado = radarService.getFilaPorConsultorId(req.svcEmpresaId, req.svcConsultorExterno, {
        filtroSla: filtro_sla || 'todos',
        limite: limite ? Number(limite) : undefined,
      });
      res.json({ ...resultado, sincronizacao });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/avaliacoes-pendentes', (req, res) => {
    try { res.json(avaliacoesPendentes.listar(req.svcEmpresaId, req.svcConsultorExterno)); } catch (err) { _handleErro(res, err); }
  });
  app.post('/api/ia-service-externo/avaliacoes-pendentes/convite', (req, res) => {
    try { res.json(avaliacoesPendentes.convidar(req.svcEmpresaId, req.svcConsultorExterno)); } catch (err) { _handleErro(res, err); }
  });
  app.post('/api/ia-service-externo/avaliacoes-pendentes', (req, res) => {
    try { res.status(201).json(avaliacoesPendentes.registrar(req.svcEmpresaId, req.svcConsultorExterno, req.body)); } catch (err) { _handleErro(res, err); }
  });

  // Risco SLA é sempre uma visão de TODOS os consultores (mesmo motivo já
  // corrigido na rota de sessão por cookie, routes/index.js — "radar:
  // acompanhar todos, não só o que está logado"). Essa rota do modo
  // externo (login por telefone) usava getRiscoSlaPorConsultorId, que
  // SEMPRE restringe ao consultor da própria sessão — nunca existia um
  // caminho "todos" aqui, por isso quem entrava por telefone só via a
  // própria fila mesmo depois da correção equivalente na rota de sessão
  // normal (bug real, reportado múltiplas vezes pelo usuário, 2026-10).
  app.get('/api/ia-service-externo/radar/risco-sla', async (req, res) => {
    try {
      const { filtro, limite, force_sync } = req.query || {};
      const sincronizacao = await radarRefreshService.sincronizarAntesDaFila(req.svcEmpresaId, {
        force: force_sync === 'true',
        aguardarMs: 0,
      });
      const resultado = radarService.getRiscoSla(req.svcEmpresaId, {
        filtroRisco: filtro || 'todos',
        limite: limite ? Number(limite) : undefined,
      });
      res.json({ ...resultado, avisoSemVinculo: false, sincronizacao });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/radar/chamados/:chamadoId/anexos-softexpert', async (req, res) => {
    try {
      const anexos = await anexosSoftExpertService.listarAnexosDoChamado(req.svcEmpresaId, req.params.chamadoId);
      res.json({ anexos });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/radar/chamados/:chamadoId/anexos-softexpert/:oid', async (req, res) => {
    try {
      const anexo = await anexosSoftExpertService.baixarAnexo(req.svcEmpresaId, req.params.chamadoId, req.params.oid);
      res.setHeader('Content-Type', anexo.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(anexo.nome)}"`);
      res.send(anexo.buffer);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Espelho da rota interna (index.js) — usada pelo botão "Pesquisar
  // Soluções" do Radar externo (login por telefone) antes de reenviar tudo
  // para a IA. Faltava aqui: a rota só existia no canal interno, por isso o
  // clique no Radar externo retornava 404 (2026-10, achado real em produção).
  app.post('/api/ia-service-externo/radar/chamados/:chamadoId/anexos-softexpert/sincronizar', async (req, res) => {
    try {
      const { atendimentoId } = req.body || {};
      if (!atendimentoId) return res.status(400).json({ error: 'atendimentoId é obrigatório.' });
      const { sincronizados, indisponiveis, verificado, erro, faltantes } = await anexosSoftExpertService.sincronizarEValidarAnexosParaAtendimento(req.svcEmpresaId, req.params.chamadoId, atendimentoId);
      res.json({ sincronizados: sincronizados.length, indisponiveis, verificado, erro, faltantes });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  function iniciarAnaliseRadarExterno(req, res) {
    try {
      const { atendimento, reaberto, preAnaliseDisparada, somenteLeitura, chamado } = radarService.iniciarAnalise(req.svcEmpresaId, req.params.chamadoId, {
        consultorId: req.svcConsultorExterno,
      });
      res.status(reaberto ? 200 : 201).json({ atendimentoId: atendimento.id, reaberto, preAnaliseDisparada: !!preAnaliseDisparada, somenteLeitura: !!somenteLeitura, chamado });
    } catch (err) {
      _handleErro(res, err);
    }
  }

  app.post('/api/ia-service-externo/radar/chamados/:chamadoId/iniciar-analise', iniciarAnaliseRadarExterno);
  app.post('/api/ia-service-externo/radar/chamados/:chamadoId/abrir-atendimento', iniciarAnaliseRadarExterno);

  app.get('/api/ia-service-externo/radar/chamados/:chamadoId/relacionados', (req, res) => {
    try {
      const { limite } = req.query || {};
      res.json(radarService.buscarRelacionados(req.svcEmpresaId, req.params.chamadoId, {
        limite: limite ? Number(limite) : undefined,
      }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/radar/chamados/:chamadoId/pesquisa-tecnica', async (req, res) => {
    try {
      res.json(await technicalResearchService.pesquisarParaChamado(req.svcEmpresaId, req.params.chamadoId, {
        limiteRelacionados: req.query?.limiteRelacionados ? Number(req.query.limiteRelacionados) : undefined,
      }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/radar/config', (req, res) => {
    try {
      res.json(radarService.getConfig(req.svcEmpresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service-externo/radar/config', (req, res) => {
    try {
      const { autoRefreshSegundos } = req.body || {};
      res.json(radarService.salvarConfig(req.svcEmpresaId, { autoRefreshSegundos }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/mensagens', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const consultorExternoId = req.svcConsultorExterno || null;
      const mensagens = atendimentoService.listarMensagens(empresaId, req.params.id);
      const idsAssistente = mensagens.filter(m => m.papel === 'assistant').map(m => m.id);
      const estadosValidacao = validacaoSolucaoRepo.obterEstadoAtualPorMensagens(empresaId, idsAssistente);
      const avaliacoesPorMensagem = avaliacaoInvestigacaoService.obterAvaliacoesEmLote(empresaId, idsAssistente);
      const statusExecucaoPorMensagem = investigacaoExecucaoRepo.listarStatusPorMensagens(empresaId, idsAssistente);
      res.json(mensagens.map(m => {
        const todasAsAvaliacoesAtuais = avaliacoesPorMensagem[m.id] || [];
        const minhaAvaliacaoAtual = consultorExternoId
          ? todasAsAvaliacoesAtuais.find(a => String(a.usuarioId) === String(consultorExternoId)) || null
          : null;
        return respostaOperacionalService.anexarFichaOperacional(m, {
          validacaoSolucao: estadosValidacao[m.id] || null,
          avaliacaoHumana: { minhaAvaliacaoAtual, todasAsAvaliacoesAtuais },
          qualityGateBloqueado: statusExecucaoPorMensagem[m.id] === 'revisao_necessaria_quality_gate',
          avaliavel: respostaOperacionalService.execucaoAvaliavel(statusExecucaoPorMensagem[m.id], m.respostaCurta),
        });
      }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Fase 3 — confirmação explícita pelo mesmo analista logado no canal
  // externo (telefone/WhatsApp). Amplia deliberadamente a "superfície
  // mínima" original deste namespace (nota do cabeçalho do arquivo) porque a
  // especificação da Fase 3 exige confirmação discreta tanto no Atendimento
  // V1 quanto no Radar, e o Radar roda neste namespace quando acessado via
  // login externo. Identidade vem de req.svcConsultorExterno (nunca do
  // corpo da requisição — seção 10).
// Exclusão lógica de mensagem do chat (2026-11-02): só mensagem digitada no
  // chat ou resposta da IA; do SoftExpert nunca (regras em
  // atendimento-service.excluirMensagem). Bloqueada durante uma análise em
  // andamento no mesmo atendimento. Quem excluiu vem da sessão externa.
  app.delete('/api/ia-service-externo/atendimentos/:id/mensagens/:mensagemId', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const quem = req.svcConsultorExterno ? `consultor:${req.svcConsultorExterno}` : null;
      if (!quem) return res.status(401).json({ error: 'Usuário não identificado para excluir a mensagem.' });
      if (turnoLockService.estaProcessando(empresaId, req.params.id)) {
        return res.status(409).json({ error: 'Aguarde a análise em andamento terminar antes de excluir mensagens.' });
      }
      res.json(atendimentoService.excluirMensagem(empresaId, req.params.id, req.params.mensagemId, { excluidaPor: quem }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.post('/api/ia-service-externo/atendimentos/:id/mensagens/:mensagemId/validacao', async (req, res) => {
    try {
      if (!req.svcConsultorExterno) return res.status(401).json({ error: 'Consultor não identificado para confirmar solução.' });
      const { resultado, comentario, anexoVersaoId } = req.body || {};
      const { evento, estadoAtual } = await validacaoSolucaoService.confirmarSolucao(req.svcEmpresaId, {
        atendimentoId: req.params.id,
        mensagemAssistenteId: req.params.mensagemId,
        anexoVersaoId: anexoVersaoId || null,
        resultado,
        comentario: comentario || null,
        usuarioId: req.svcConsultorExterno,
      });
      res.status(201).json({ evento, estadoAtual });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/mensagens/:mensagemId/validacao', (req, res) => {
    try {
      res.json(validacaoSolucaoService.obterEstadoValidacao(req.svcEmpresaId, req.params.mensagemId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Avaliacao Humana + Pre-avaliacao por IA (2026-10) -- mesmo service do
  // namespace interno (index.js), so troca a origem da identidade:
  // req.svcConsultorExterno (tabela consultores) em vez de
  // req.session.user_id (tabela usuarios do IAHub). origemIdentidade:
  // 'consultor_externo' e sempre explicito, nunca inferido -- evita colisao
  // numerica entre as duas tabelas de identidade na mesma coluna usuario_id
  // (migration 43). Nunca confia em ID enviado pelo corpo da requisicao.
  app.post('/api/ia-service-externo/atendimentos/:id/mensagens/:mensagemId/avaliacao', async (req, res) => {
    try {
      if (!req.svcConsultorExterno) return res.status(401).json({ error: 'Consultor não identificado para avaliar a investigação.' });
      const { notas, observacoes, erroTecnicoCritico } = req.body || {};
      const { evento, avaliacaoAtual } = await avaliacaoInvestigacaoService.avaliarInvestigacao(req.svcEmpresaId, {
        atendimentoId: req.params.id,
        mensagemAssistenteId: req.params.mensagemId,
        notas,
        observacoes: observacoes || null,
        erroTecnicoCritico: !!erroTecnicoCritico,
        usuarioId: req.svcConsultorExterno,
        origemIdentidade: 'consultor_externo',
      });
      res.status(201).json({ evento, avaliacaoAtual });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/mensagens/:mensagemId/avaliacao', (req, res) => {
    try {
      const avaliacaoAtual = avaliacaoInvestigacaoService.obterAvaliacaoAtual(
        req.svcEmpresaId, req.params.mensagemId, req.svcConsultorExterno || null, req.params.id,
      );
      res.json(avaliacaoAtual);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/mensagens/:mensagemId/avaliacao/todas', (req, res) => {
    try {
      res.json(avaliacaoInvestigacaoService.obterAvaliacoesAtuaisDaMensagem(req.svcEmpresaId, req.params.mensagemId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/mensagens/:mensagemId/avaliacao/historico', (req, res) => {
    try {
      if (!req.svcConsultorExterno) return res.status(401).json({ error: 'Consultor não identificado.' });
      const historico = avaliacaoInvestigacaoService.obterHistoricoDoUsuario(req.svcEmpresaId, req.params.mensagemId, req.svcConsultorExterno);
      res.json(historico);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Sugestao de avaliacao gerada por IA -- sempre 200 mesmo em falha (corpo
  // indica sucesso:false), nunca bloqueia a avaliacao manual (mesmo contrato
  // da rota interna em routes/index.js).
  app.get('/api/ia-service-externo/atendimentos/:id/mensagens/:mensagemId/avaliacao/sugestao', async (req, res) => {
    try {
      const resultado = await preAvaliacaoIaService.gerarPreAvaliacao(req.svcEmpresaId, {
        atendimentoId: req.params.id,
        mensagemAssistenteId: req.params.mensagemId,
      });
      res.json(resultado);
    } catch (err) {
      res.json({ sucesso: false });
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/anexos', (req, res) => {
    try {
      res.json(atendimentoService.listarAnexos(req.svcEmpresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/investigacoes', (req, res) => {
    try {
      const atendimento = atendimentoService.getAtendimento(req.svcEmpresaId, req.params.id);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });
      const limite = Math.min(Number(req.query?.limite) || 20, 100);
      res.json({ execucoes: investigacaoExecucaoRepo.listarPorAtendimento(req.svcEmpresaId, req.params.id, { limite }) });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/dossie', (req, res) => {
    try {
      const atendimento = atendimentoService.getAtendimento(req.svcEmpresaId, req.params.id);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });
      res.json(investigacaoDossieService.obterEstadoCompleto(req.svcEmpresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/atendimentos/:id/trilha', (req, res) => {
    try {
      const atendimento = atendimentoService.getAtendimento(req.svcEmpresaId, req.params.id);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });
      const limite = Math.min(Number(req.query?.limite) || 20, 100);
      const execucoes = investigacaoExecucaoRepo.listarPorAtendimento(req.svcEmpresaId, req.params.id, { limite });
      const mensagens = atendimentoService.listarMensagens(req.svcEmpresaId, req.params.id);
      res.json({ trilha: trilhaInvestigacaoService.montarTrilha(execucoes, mensagens).slice(-limite) });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service-externo/anexos/:id/download', (req, res) => {
    try {
      const anexo = anexoRepo.getAnexo(req.svcEmpresaId, req.params.id);
      if (!anexo) return res.status(404).json({ error: 'Anexo não encontrado.' });

      const caminhoAbsoluto = armazenamento.resolverCaminhoSeguro(anexo.caminhoRelativo);
      if (!fs.existsSync(caminhoAbsoluto)) return res.status(404).json({ error: 'Arquivo não encontrado em disco.' });

      // Fonte (inclusive HTML/JS) nunca é interpretado pelo navegador.
      const ehFonte = anexo.eCodigo || armazenamento.ehFonteTextual(anexo.nomeOriginal);
      res.setHeader('Content-Type', ehFonte ? 'text/plain' : (anexo.mimeType || 'application/octet-stream'));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(anexo.nomeOriginal)}"`);
      fs.createReadStream(caminhoAbsoluto).pipe(res);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.post('/api/ia-service-externo/atendimentos/:id/anexos', upload.single('arquivo'), async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const atendimentoId = req.params.id;
      if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado (campo "arquivo").' });

      const atendimento = atendimentoService.getAtendimento(empresaId, atendimentoId);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });

      const extraido = await extracaoConteudo.extrairConteudo({
        buffer: req.file.buffer,
        nomeOriginal: req.file.originalname,
        mimeDeclarado: req.file.mimetype,
      });

      const anexo = armazenamento.salvarAnexo(empresaId, atendimentoId, {
        nomeOriginal: req.file.originalname,
        mimeType: extraido.mimeReal,
        tamanho: req.file.size,
        conteudo: req.file.buffer,
        usuarioId: null,
      });

      const anexoAtualizado = anexoRepo.atualizarExtracao(empresaId, anexo.id, {
        conteudoExtraido: extraido.conteudoExtraido,
        linguagemDetectada: extraido.linguagemDetectada,
        encodingDetectado: extraido.encodingDetectado,
        eCodigo: extraido.eCodigo,
      });

      res.status(201).json(anexoAtualizado);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Andamento do turno em processamento (etapas da pesquisa/análise) para o chat.
  app.get('/api/ia-service-externo/atendimentos/:id/progresso', (req, res) => {
    res.json(progressoTurno.obter(req.svcEmpresaId, req.params.id));
  });

  app.post('/api/ia-service-externo/atendimentos/:id/investigar', async (req, res) => {
    const empresaId = req.svcEmpresaId;
    const atendimentoId = req.params.id;
    if (!turnoLockService.tentarAdquirir(empresaId, atendimentoId)) {
      return res.status(409).json({ error: 'Este atendimento já está processando uma investigação. Aguarde a resposta atual.' });
    }
    try {
      const { texto, anexoIds, anexosComoContexto, forcarPesquisa, origemAcao } = req.body || {};
      if (!texto || !String(texto).trim()) {
        return res.status(400).json({ error: 'texto é obrigatório.' });
      }
      const analistaAtualNome = consultorService.getNomeExibicao(empresaId, req.svcConsultorExterno);
      progressoTurno.iniciar(empresaId, atendimentoId);
      const mensagemAssistente = await investigacaoService.processarTurno(empresaId, atendimentoId, {
        texto: String(texto).trim(),
        usuarioId: null,
        consultorId: req.svcConsultorExterno,
        anexoIds: Array.isArray(anexoIds) ? anexoIds : [],
        anexosComoContexto: anexosComoContexto === true,
        forcarPesquisa: forcarPesquisa === true,
        // Origem EXPLICITA da acao (botao_pesquisar | texto_livre): preservada ate o gate
        // de pesquisa externa; valor invalido e ignorado la (nunca confiado cegamente).
        origemAcao: typeof origemAcao === 'string' ? origemAcao : undefined,
        analistaAtualNome,
      });
      res.status(201).json(mensagemAssistente);
    } catch (err) {
      _handleErro(res, err);
    } finally {
      turnoLockService.liberar(empresaId, atendimentoId);
      progressoTurno.finalizar(empresaId, atendimentoId);
    }
  });

  app.get('/api/ia-service-externo/radar/minhas-preferencias', (req, res) => {
    try {
      const consultor = consultorService.getConsultor(req.svcEmpresaId, req.svcConsultorExterno);
      if (!consultor) return res.status(404).json({ error: 'Consultor não encontrado nesta empresa.' });
      res.json({
        consultorEncontrado: true,
        consultorId: consultor.id,
        preAnaliseAutomatica: consultor.preAnaliseAutomatica !== false,
        preAnalisePadrao: consultor.preAnalisePadrao !== false,
        preAnalisePessoal: consultor.preAnalisePessoal,
        estiloResposta: consultorService.obterEstiloResposta(req.svcEmpresaId, consultor.id),
      });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service-externo/radar/minhas-preferencias', (req, res) => {
    try {
      const consultor = consultorService.getConsultor(req.svcEmpresaId, req.svcConsultorExterno);
      if (!consultor) return res.status(404).json({ error: 'Consultor não encontrado nesta empresa.' });

      // null = "voltar ao padrao" (remove a escolha pessoal); true/false = escolha do analista.
      const atualizado = consultorService.salvarPreferencias(req.svcEmpresaId, consultor.id, req.body || {});
      res.json({
        consultorEncontrado: true,
        consultorId: atualizado.id,
        preAnaliseAutomatica: atualizado.preAnaliseAutomatica !== false,
        preAnalisePadrao: atualizado.preAnalisePadrao !== false,
        preAnalisePessoal: atualizado.preAnalisePessoal,
        estiloResposta: atualizado.estiloResposta,
      });
    } catch (err) {
      _handleErro(res, err);
    }
  });
};
