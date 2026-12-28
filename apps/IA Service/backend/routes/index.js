// Registro central de rotas do IA Service — mesmo padrão de
// apps/IA Command/modules/routes.js: recebe (app, deps) e monta os
// sub-routers. Etapa 1: CRUD de fundação. Etapa 2: upload de anexos,
// investigação com IA (texto+imagem+código correlacionados), versionamento
// de fonte corrigido, configuração de providers de IA.

const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { requireEmpresaContext } = require('../services/empresa-context');
const atendimentoService = require('../services/atendimento-service');
const consultorService = require('../services/consultor-service');
const armazenamento = require('../services/armazenamento-anexos');
const extracaoConteudo = require('../services/extracao-conteudo');
const anexoRepo = require('../repositories/anexo-repository');
const investigacaoService = require('../services/investigacao-service');
const versaoFonteService = require('../services/versao-fonte-service');
const respostaOperacionalService = require('../services/resposta-operacional-service');
const aiConfigService = require('../services/ai-config-service');
const aiProviderClient = require('../services/ai-provider-client');
const agenteLocalService = require('../services/agente-local-service');
const historicalImportService = require('../services/import/historical-import-service');
const historicalSyncService = require('../services/import/historical-sync-service');
const importacaoRepo = require('../repositories/importacao-repository');
const chamadoRepo = require('../repositories/chamado-repository');
const clienteRepo = require('../repositories/cliente-repository');
const radarService = require('../services/radar-service');
const anexosSoftExpertService = require('../services/anexos-softexpert-service');
const technicalResearchService = require('../services/technical-research-service');
const radarRefreshService = require('../services/radar-refresh-service');
const jadePaService = require('../services/jade-pa-service');
const investigacaoExecucaoRepo = require('../repositories/investigacao-execucao-repository');
const investigacaoDossieService = require('../services/investigacao-dossie-service');
const trilhaInvestigacaoService = require('../services/trilha-investigacao-service');
const turnoLockService = require('../services/turno-lock-service');
const progressoTurno = require('../services/progresso-turno-service');
const validacaoSolucaoService = require('../services/validacao-solucao-service');
const validacaoSolucaoRepo = require('../repositories/validacao-solucao-repository');
const avaliacaoInvestigacaoService = require('../services/avaliacao-investigacao-service');
const homologacaoService = require('../services/homologacao-service');
const preAvaliacaoIaService = require('../services/pre-avaliacao-ia-service');

// multer com storage em memória — o binário só vai para disco depois da
// validação (armazenamento.validarAnexo), nunca antes. Limite de tamanho
// aplicado aqui também (defesa em profundidade, além da validação do service).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: armazenamento.TAMANHO_MAXIMO_BYTES } });

function _erroParaStatus(err) {
  if (err.status) return err.status;
  if (err.code === 'CONFLITO_VERSAO_DOSSIE' || err.status === 409) return 409;
  if (/não encontrado|not found/i.test(err.message)) return 404;
  if (/obrigatóri|inválid|Já existe|não permitid|excede o limite|vazio/i.test(err.message)) return 400;
  return 500;
}

// Nunca expor err.stack ao frontend (seção 24 do prompt) — apenas a mensagem,
// que já é controlada e em pt-BR nos services/repositories acima.
function _handleErro(res, err) {
  const status = _erroParaStatus(err);
  res.status(status).json({ error: err.message });
}

function _validarRelacaoVersao(original, versao) {
  if (!original || !versao) return false;
  if (String(original.empresaId) !== String(versao.empresaId)) return false;
  if (String(original.atendimentoId) !== String(versao.atendimentoId)) return false;
  if (!versao.anexoOriginalId) return false;
  return String(versao.anexoOriginalId) === String(original.id);
}

function _resolverCaminhoAnexoSeguro(caminhoRelativo) {
  const base = path.resolve(armazenamento.ANEXOS_DIR);
  const destino = path.resolve(base, String(caminhoRelativo || ''));
  if (destino !== base && !destino.startsWith(base + path.sep)) {
    throw new Error('Caminho de anexo invalido.');
  }
  return destino;
}

module.exports = function registrarRotas(app, { requireAuth, requireIaService }) {
  app.use('/api/ia-service', requireAuth, requireIaService, requireEmpresaContext);
  app.use('/api/ia-service', require('./monitor-acessos-routes').bloquearDesconectados);
  require('../services/rotina-permissao').aplicarRotinasPorPrefixo(app);
  require('./retorno-softexpert-routes')(app, '/api/ia-service');
  require('./monitor-acessos-routes').registrarInterno(app);
  require('./numeros-autorizados-routes').registrar(app);
  require('./analise-log-routes')(app, '/api/ia-service');
  require('./noticias-routes')(app);
  require('./radar-email-routes')(app);

  // ── Atendimentos ────────────────────────────────────────────────────────
  app.post('/api/ia-service/atendimentos', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { conteudoBruto, origem, canalEntrada, referenciaExterna, anexos } = req.body || {};
      const atendimento = atendimentoService.criarAtendimentoDeEntradaCanonica({
        origem,
        canalEntrada: canalEntrada || 'web',
        referenciaExterna,
        empresaId,
        conteudoBruto,
        anexos,
        metadados: { criadoPorUsuarioId: req.session?.user_id || null },
      });
      res.status(201).json(atendimento);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/atendimentos', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { status, consultorId, limite } = req.query || {};
      const lista = atendimentoService.listarAtendimentos(empresaId, { status, consultorId, limite });
      res.json(lista);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/atendimentos/:id', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const atendimento = atendimentoService.getAtendimento(empresaId, req.params.id);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });
      res.json(atendimento);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/atendimentos/:id/status', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const atendimento = atendimentoService.atualizarStatus(empresaId, req.params.id, req.body?.status);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });
      res.json(atendimento);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // ── Mensagens ───────────────────────────────────────────────────────────
  // Envio simples (sem acionar a IA) — usado internamente/testes. O fluxo
  // real do chat usa POST .../investigar (abaixo), que persiste a mensagem
  // do usuário E aciona a análise, na mesma chamada.
  app.post('/api/ia-service/atendimentos/:id/mensagens', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { papel, conteudo } = req.body || {};
      const mensagem = atendimentoService.adicionarMensagem(empresaId, req.params.id, {
        papel: papel || 'user',
        conteudo,
        usuarioId: req.session?.user_id || null,
      });
      res.status(201).json(mensagem);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/atendimentos/:id/mensagens', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const usuarioId = req.session?.user_id || null;
      const mensagens = atendimentoService.listarMensagens(empresaId, req.params.id);
      const idsAssistente = mensagens.filter(m => m.papel === 'assistant').map(m => m.id);
      const estadosValidacao = validacaoSolucaoRepo.obterEstadoAtualPorMensagens(empresaId, idsAssistente);
      const avaliacoesPorMensagem = avaliacaoInvestigacaoService.obterAvaliacoesEmLote(empresaId, idsAssistente);
      const statusExecucaoPorMensagem = investigacaoExecucaoRepo.listarStatusPorMensagens(empresaId, idsAssistente);
      res.json(mensagens.map(m => {
        const todasAsAvaliacoesAtuais = avaliacoesPorMensagem[m.id] || [];
        const minhaAvaliacaoAtual = usuarioId
          ? todasAsAvaliacoesAtuais.find(a => String(a.usuarioId) === String(usuarioId)) || null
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


  // Exclusão lógica de mensagem do chat (2026-11-02): só mensagem digitada no
  // chat ou resposta da IA; do SoftExpert nunca (regras em
  // atendimento-service.excluirMensagem). Bloqueada durante uma análise em
  // andamento no mesmo atendimento. Quem excluiu vem da sessão, nunca do corpo da requisição.
  app.delete('/api/ia-service/atendimentos/:id/mensagens/:mensagemId', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const quem = req.session?.user_id ? `usuario:${req.session.user_id}` : null;
      if (!quem) return res.status(401).json({ error: 'Usuário não identificado para excluir a mensagem.' });
      if (turnoLockService.estaProcessando(empresaId, req.params.id)) {
        return res.status(409).json({ error: 'Aguarde a análise em andamento terminar antes de excluir mensagens.' });
      }
      res.json(atendimentoService.excluirMensagem(empresaId, req.params.id, req.params.mensagemId, { excluidaPor: quem }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Fase 3 — Confirmação explícita do analista (seção 3/4): sempre cria um
  // evento novo em validacoes_solucao, nunca sobrescreve o anterior. Exige
  // usuário autenticado (nunca confia em ID enviado pelo corpo da requisição
  // para identificar quem confirmou — seção 10).
  app.post('/api/ia-service/atendimentos/:id/mensagens/:mensagemId/validacao', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const usuarioId = req.session?.user_id;
      if (!usuarioId) return res.status(401).json({ error: 'Usuário não identificado para confirmar solução.' });
      const { resultado, comentario, anexoVersaoId } = req.body || {};
      const { evento, estadoAtual } = await validacaoSolucaoService.confirmarSolucao(empresaId, {
        atendimentoId: req.params.id,
        mensagemAssistenteId: req.params.mensagemId,
        anexoVersaoId: anexoVersaoId || null,
        resultado,
        comentario: comentario || null,
        usuarioId,
      });
      res.status(201).json({ evento, estadoAtual });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Histórico completo de validações de uma orientação (nunca apagado —
  // seção 7: "registrar alterações posteriores de resultado sem apagar o
  // histórico anterior").
  app.get('/api/ia-service/atendimentos/:id/mensagens/:mensagemId/validacao', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const estadoAtual = validacaoSolucaoService.obterEstadoValidacao(empresaId, req.params.mensagemId, req.params.id);
      res.json(estadoAtual);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Avaliacao humana da investigacao (consultor avalia utilidade tecnica real
  // da resposta da IA, independente do Quality Gate) -- sempre cria um evento
  // novo em avaliacoes_investigacao, nunca sobrescreve o anterior. Exige
  // usuario autenticado (nunca confia em ID enviado pelo corpo da requisicao
  // para identificar quem avaliou -- mesma regra da Fase 3/confirmacao de
  // solucao).
  app.post('/api/ia-service/atendimentos/:id/mensagens/:mensagemId/avaliacao', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const usuarioId = req.session?.user_id;
      if (!usuarioId) return res.status(401).json({ error: 'Usuário não identificado para avaliar a investigação.' });
      const { notas, observacoes, erroTecnicoCritico } = req.body || {};
      const { evento, avaliacaoAtual } = await avaliacaoInvestigacaoService.avaliarInvestigacao(empresaId, {
        atendimentoId: req.params.id,
        mensagemAssistenteId: req.params.mensagemId,
        notas,
        observacoes: observacoes || null,
        erroTecnicoCritico: !!erroTecnicoCritico,
        usuarioId,
        origemIdentidade: 'usuario_iahub',
      });
      res.status(201).json({ evento, avaliacaoAtual });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Avaliacao atual do usuario logado para aquela mensagem (pre-popular
  // "consultar e atualizar a propria avaliacao").
  app.get('/api/ia-service/atendimentos/:id/mensagens/:mensagemId/avaliacao', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const usuarioId = req.session?.user_id || null;
      const avaliacaoAtual = avaliacaoInvestigacaoService.obterAvaliacaoAtual(empresaId, req.params.mensagemId, usuarioId, req.params.id);
      res.json(avaliacaoAtual);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Todas as avaliacoes atuais da mensagem (todos os consultores, com nome
  // do avaliador) -- visivel a qualquer consultor da empresa, mesmo nivel de
  // acesso da validacao de solucao.
  app.get('/api/ia-service/atendimentos/:id/mensagens/:mensagemId/avaliacao/todas', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const todas = avaliacaoInvestigacaoService.obterAvaliacoesAtuaisDaMensagem(empresaId, req.params.mensagemId);
      res.json(todas);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Historico completo de avaliacoes do usuario logado para uma mensagem
  // (nunca apagado -- cada reavaliacao e um evento novo preservado).
  app.get('/api/ia-service/atendimentos/:id/mensagens/:mensagemId/avaliacao/historico', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const usuarioId = req.session?.user_id;
      if (!usuarioId) return res.status(401).json({ error: 'Usuário não identificado.' });
      const historico = avaliacaoInvestigacaoService.obterHistoricoDoUsuario(empresaId, req.params.mensagemId, usuarioId);
      res.json(historico);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Sugestao de avaliacao gerada por IA (pre-preenche o modal, NUNCA
  // persiste nada) -- reducao deliberada do esforco manual do consultor
  // (decisao explicita do usuario, 2026-10), sempre 200 mesmo em falha: o
  // corpo indica sucesso:false e o frontend trata como "sem sugestao",
  // nunca como erro de rede que bloqueia a avaliacao manual.
  app.get('/api/ia-service/atendimentos/:id/mensagens/:mensagemId/avaliacao/sugestao', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const resultado = await preAvaliacaoIaService.gerarPreAvaliacao(empresaId, {
        atendimentoId: req.params.id,
        mensagemAssistenteId: req.params.mensagemId,
      });
      res.json(resultado);
    } catch (err) {
      res.json({ sucesso: false });
    }
  });

  // Relatorio agregado de homologacao da IA -- visivel a qualquer consultor
  // da empresa (mesmo nivel de acesso das telas de radar/atendimentos hoje).
  app.get('/api/ia-service/homologacao/resumo', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { provider, model, produto } = req.query || {};
      const relatorio = homologacaoService.obterRelatorioAgregado(empresaId, { provider, model, produto });
      res.json(relatorio);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/atendimentos/:id/investigacoes', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const atendimento = atendimentoService.getAtendimento(empresaId, req.params.id);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });
      const limite = Math.min(Number(req.query?.limite) || 20, 100);
      res.json({ execucoes: investigacaoExecucaoRepo.listarPorAtendimento(empresaId, req.params.id, { limite }) });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/atendimentos/:id/dossie', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const atendimento = atendimentoService.getAtendimento(empresaId, req.params.id);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });
      res.json(investigacaoDossieService.obterEstadoCompleto(empresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/atendimentos/:id/trilha', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const atendimento = atendimentoService.getAtendimento(empresaId, req.params.id);
      if (!atendimento) return res.status(404).json({ error: 'Atendimento não encontrado.' });
      const limite = Math.min(Number(req.query?.limite) || 20, 100);
      const execucoes = investigacaoExecucaoRepo.listarPorAtendimento(empresaId, req.params.id, { limite });
      const mensagens = atendimentoService.listarMensagens(empresaId, req.params.id);
      res.json({ trilha: trilhaInvestigacaoService.montarTrilha(execucoes, mensagens).slice(-limite) });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // ── Investigação (Etapa 2) — o fluxo principal do chat técnico ──────────
  // Recebe texto + IDs de anexos já enviados (via /anexos abaixo), persiste o
  // turno do usuário, monta contexto (histórico + anexos), chama a IA,
  // persiste e devolve a resposta estruturada.
  // Andamento do turno em processamento (etapas da pesquisa/análise) para o chat.
  app.get('/api/ia-service/atendimentos/:id/progresso', (req, res) => {
    res.json(progressoTurno.obter(req.svcEmpresaId, req.params.id));
  });

  app.post('/api/ia-service/atendimentos/:id/investigar', async (req, res) => {
    const empresaId = req.svcEmpresaId;
    const atendimentoId = req.params.id;
    // Lock por empresa+atendimento (não por usuário/global): duplo-clique,
    // refresh ou retry HTTP enquanto este MESMO atendimento já está sendo
    // processado é rejeitado com 409; outro atendimento qualquer (do mesmo
    // usuário ou de outro) processa em paralelo sem nenhuma espera — o
    // backend nunca teve lock global, então não há nada para "destravar"
    // além desta proteção pontual de idempotência.
    if (!turnoLockService.tentarAdquirir(empresaId, atendimentoId)) {
      return res.status(409).json({ error: 'Este atendimento já está processando uma investigação. Aguarde a resposta atual.' });
    }
    try {
      const { texto, anexoIds, anexosComoContexto, forcarPesquisa, origemAcao } = req.body || {};
      if (!texto || !String(texto).trim()) {
        return res.status(400).json({ error: 'texto é obrigatório.' });
      }
      const analistaAtualNome = consultorService.getNomeExibicaoPorUsuarioIahub(req.session?.user_id || null);
      progressoTurno.iniciar(empresaId, atendimentoId);
      const mensagemAssistente = await investigacaoService.processarTurno(empresaId, atendimentoId, {
        texto: String(texto).trim(),
        usuarioId: req.session?.user_id || null,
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

  // ── Anexos ───────────────────────────────────────────────────────────────
  app.get('/api/ia-service/atendimentos/:id/anexos', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const anexos = atendimentoService.listarAnexos(empresaId, req.params.id);
      res.json(anexos);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Upload real (multipart/form-data, campo "arquivo"). Valida, extrai
  // conteúdo (texto/linguagem/encoding — nunca confia só na extensão), salva
  // em disco (fora do SQLite) e grava metadados. Anexo fica "solto" (sem
  // mensagem_id) até ser referenciado em POST .../investigar.
  app.post('/api/ia-service/atendimentos/:id/anexos', upload.single('arquivo'), async (req, res) => {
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
        usuarioId: req.session?.user_id || null,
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

  // ── Versionamento de fonte (Etapa 2, seção 9/10 do prompt) ───────────────
  app.get('/api/ia-service/anexos/:id/versoes', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const versoes = versaoFonteService.listarVersoes(empresaId, req.params.id);
      res.json(versoes.map((v, i) => ({ ...v, numeroVersao: i + 1 })));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/anexos/:id/diff/:versaoId', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const original = anexoRepo.getAnexo(empresaId, req.params.id);
      const versao = anexoRepo.getAnexo(empresaId, req.params.versaoId);
      if (!original || !versao) return res.status(404).json({ error: 'Anexo ou versão não encontrados.' });
      if (!_validarRelacaoVersao(original, versao)) return res.status(400).json({ error: 'Versão corrigida não pertence ao anexo original informado.' });
      const diff = versaoFonteService.calcularDiff(original.conteudoExtraido, versao.conteudoExtraido);
      res.json({ original, versao, diff });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Download do binário do anexo (original ou versão corrigida) — o caminho
  // em disco nunca é exposto ao cliente, só resolvido internamente a partir
  // do nome_interno já validado no momento do upload.
  app.get('/api/ia-service/anexos/:id/download', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const anexo = anexoRepo.getAnexo(empresaId, req.params.id);
      if (!anexo) return res.status(404).json({ error: 'Anexo não encontrado.' });

      const caminhoAbsoluto = _resolverCaminhoAnexoSeguro(anexo.caminhoRelativo);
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

  // ── Configuração de IA por empresa ────────────────────────────────────────
  app.get('/api/ia-service/config/ia', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      res.json(aiConfigService.getConfig(empresaId) || { empresaId, configurado: false });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/config/ia', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const {
        provedorPrimario, fallbackOrdem, groqApiKey, openaiApiKey, claudeApiKey, geminiApiKey, loginExternoApelido,
        groqModelo, openaiModelo, claudeModelo, geminiModelo,
      } = req.body || {};
      aiConfigService.salvarConfig(empresaId, {
        provedorPrimario, fallbackOrdem, groqApiKey, openaiApiKey, claudeApiKey, geminiApiKey, loginExternoApelido,
        groqModelo, openaiModelo, claudeModelo, geminiModelo,
      });
      res.json(aiConfigService.getConfig(empresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Testa UM provedor com a chave do body (ou a já salva, se vazio) —
  // chamada real e mínima ao provedor, reaproveitando o motor já existente
  // (aiProviderClient.chamarProvedor). Nunca persiste nada.
  app.post('/api/ia-service/config/ia/testar', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { provedor, apiKey } = req.body || {};
      if (!provedor || !aiProviderClient.PROVIDER_CONFIGS[provedor]) {
        return res.status(400).json({ error: 'Provedor inválido.' });
      }
      let chave = apiKey && String(apiKey).trim();
      if (!chave) {
        const { keys } = aiConfigService.resolverKeysEOrdem(empresaId);
        chave = keys?.[provedor];
      }
      if (!chave) return res.status(400).json({ ok: false, erro: 'Nenhuma chave informada nem salva para este provedor.' });

      await aiProviderClient.chamarProvedor(provedor, chave, 'Você é um assistente de teste.', 'Responda apenas OK.', [], { maxTokens: 10, timeoutMs: 15000 });
      res.json({ ok: true });
    } catch (err) {
      res.json({ ok: false, erro: err.message });
    }
  });

  // ── Consultores/Técnicos ───────────────────────────────────────────────
  app.post('/api/ia-service/consultores', (req, res) => {
    try {
      if (process.env.SVC_ALLOW_LEGACY_CONSULTORES_WRITE !== '1') {
        return res.status(410).json({ error: 'Cadastro de Analistas isolado. Use IAHub Platform > Números Autorizados > aba IA Service.' });
      }
      const empresaId = req.svcEmpresaId;
      const { usuarioIdIahub, idSoftexpert, telefone, preAnaliseAutomatica } = req.body || {};
      const consultor = consultorService.criarConsultor(empresaId, { usuarioIdIahub, idSoftexpert, telefone, preAnaliseAutomatica });
      res.status(201).json(consultor);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/consultores', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { ativo } = req.query || {};
      const filtros = ativo !== undefined ? { ativo: ativo === 'true' } : {};
      const lista = consultorService.listarConsultores(empresaId, filtros);
      res.json(lista);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/consultores/:id', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const consultor = consultorService.getConsultor(empresaId, req.params.id);
      if (!consultor) return res.status(404).json({ error: 'Consultor não encontrado.' });
      res.json(consultor);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/consultores/:id', (req, res) => {
    try {
      if (process.env.SVC_ALLOW_LEGACY_CONSULTORES_WRITE !== '1') {
        return res.status(410).json({ error: 'Cadastro de Analistas isolado. Use IAHub Platform > Números Autorizados > aba IA Service.' });
      }
      const empresaId = req.svcEmpresaId;
      const { idSoftexpert, telefone, ativo, preAnaliseAutomatica } = req.body || {};
      const consultor = consultorService.atualizarConsultor(empresaId, req.params.id, { idSoftexpert, telefone, ativo, preAnaliseAutomatica });
      if (!consultor) return res.status(404).json({ error: 'Consultor não encontrado.' });
      res.json(consultor);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.delete('/api/ia-service/consultores/:id', (req, res) => {
    try {
      if (process.env.SVC_ALLOW_LEGACY_CONSULTORES_WRITE !== '1') {
        return res.status(410).json({ error: 'Cadastro de Analistas isolado. Use IAHub Platform > Números Autorizados > aba IA Service.' });
      }
      const empresaId = req.svcEmpresaId;
      const excluido = consultorService.excluirConsultor(empresaId, req.params.id);
      if (!excluido) return res.status(404).json({ error: 'Consultor não encontrado.' });
      res.status(204).end();
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // ── Base histórica: Agente Local ─────────────────────────────────────────
  app.get('/api/ia-service/base-historica/agente-local', (req, res) => {
    try {
      res.json(agenteLocalService.getConfig(req.svcEmpresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/base-historica/agente-local', (req, res) => {
    try {
      const { url, token, cryptoKey, cryptoAtivo } = req.body || {};
      res.json(agenteLocalService.salvarConfig(req.svcEmpresaId, { url, token, cryptoKey, cryptoAtivo }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Revela o token JÁ SALVO em texto puro — só sob clique explícito do
  // usuário no "olhinho" (nunca chamada junto do carregamento normal da
  // tela). Exige a mesma sessão autenticada de empresa que todo o resto do
  // IA Service (req.svcEmpresaId já populado pelo middleware do router).
  app.get('/api/ia-service/base-historica/agente-local/token', (req, res) => {
    try {
      res.json({ token: agenteLocalService.getTokenRevelado(req.svcEmpresaId) });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Mesmo padrão da rota de token acima, para a CRYPTO_KEY.
  app.get('/api/ia-service/base-historica/agente-local/crypto-key', (req, res) => {
    try {
      res.json({ cryptoKey: agenteLocalService.getCryptoKeyRevelada(req.svcEmpresaId) });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Lista connection_key já cadastradas no Agente Local — para o dropdown
  // de Fontes Históricas. Se o agente estiver numa versão sem essa rota
  // (404/erro), a UI cai no fallback de digitar manualmente.
  app.get('/api/ia-service/base-historica/agente-local/conexoes', async (req, res) => {
    try {
      res.json(await agenteLocalService.listarConexoesDoAgente(req.svcEmpresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.post('/api/ia-service/base-historica/agente-local/testar', async (req, res) => {
    try {
      res.json(await agenteLocalService.testarConexao(req.svcEmpresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // ── Base histórica: Fontes ────────────────────────────────────────────────
  app.get('/api/ia-service/base-historica/fontes', (req, res) => {
    try {
      res.json(agenteLocalService.listarFontes(req.svcEmpresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.post('/api/ia-service/base-historica/fontes', (req, res) => {
    try {
      const { connectionKey, nome, sistemaOrigem, adapter } = req.body || {};
      const fonte = agenteLocalService.criarFonte(req.svcEmpresaId, { connectionKey, nome, sistemaOrigem, adapter });
      res.status(201).json(fonte);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/base-historica/fontes/:id', (req, res) => {
    try {
      const { nome, connectionKey, ativo } = req.body || {};
      const fonte = agenteLocalService.atualizarFonte(req.svcEmpresaId, req.params.id, { nome, connectionKey, ativo });
      if (!fonte) return res.status(404).json({ error: 'Fonte não encontrada.' });
      res.json(fonte);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // ── Jaade no Primeiro Atendimento (configuração por fonte) ────────────────
  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa', (req, res) => {
    try {
      const painel = jadePaService.getPainel(req.svcEmpresaId, req.params.id);
      if (painel.agendas) painel.agendas.admin = req.session?.role === 'admin';
      // Chave da empresa "Abertura no SoftExpert" (Configurações da Jaade, desde 19/12/2026).
      res.json({ ...painel, aberturaSoftexpert: require('../services/jaade-empresa-config').situacaoAbertura(req.svcEmpresaId) });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // O PA segue a permissão da tela. Comandos sobre outros canais e a agenda
  // inteira exigem o mesmo papel das operações manuais do Radar.
  app.post('/api/ia-service/base-historica/fontes/:id/jade-pa/agendas', (req, res) => {
    try {
      if (!req.is('application/json')) return res.sendStatus(415);
      if (req.session?.role !== 'admin' && (req.body?.id !== jadePaService.JOB_ID_SERVICO ||
          ['pausarAgenda','retomarAgenda'].includes(req.body?.acao))) {
        return res.status(403).json({ error: 'Somente administradores podem controlar as rotinas auxiliares.' });
      }
      require('../services/jaade-agendas').comando(req.svcEmpresaId, req.params.id, req.body || {}, req.session.user_id);
      res.status(req.body.acao === 'executar' ? 202 : 200).json({ ok: true });
    } catch (err) {
      if (err.status) return _handleErro(res, err);
      console.error('[IA Service] Falha ao alterar agenda:', err.message);
      res.status(500).json({ error: 'Não foi possível confirmar a operação. Atualize a agenda.' });
    }
  });

  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/agendas/historico', (req, res) => {
    try {
      if (req.session?.role !== 'admin' && req.query.job !== jadePaService.JOB_ID_SERVICO) return res.sendStatus(403);
      res.json(require('../services/jaade-agendas').historico(req.svcEmpresaId, req.params.id, req.query.job));
    } catch (err) {
      if (err.status) return _handleErro(res, err);
      res.status(500).json({ error: 'Histórico indisponível.' });
    }
  });

  // Serviços do SoftExpert (DYNSERVICOS) para marcar os que vão direto como IA-RESPONDIDO.
  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/servicos', async (req, res) => {
    try {
      res.json(await jadePaService.listarServicos(req.svcEmpresaId, req.params.id, req.query.produto || 'Protheus'));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Marcação de um produto (Protheus ou SoftExpert); listados = nomes que a janela mostrou.
  app.put('/api/ia-service/base-historica/fontes/:id/jade-pa/servicos', async (req, res) => {
    try {
      const { produto, marcados, listados } = req.body || {};
      res.json(await jadePaService.salvarServicos(req.svcEmpresaId, req.params.id, { produto, marcados, listados }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/lotes/:loteId', (req, res) => {
    try { res.json(jadePaService.getLote(req.svcEmpresaId, req.params.id, req.params.loteId)); }
    catch (err) { _handleErro(res, err); }
  });

  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/execucoes/:execucaoId', (req, res) => {
    try {
      res.json(jadePaService.getAuditoria(req.svcEmpresaId, req.params.id, req.params.execucaoId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Limpeza dos logs do job (lotes e auditoria), sempre auditada como a do
  // Histórico de Acessos. Só o banco do IA Service; o SoftExpert não é tocado.
  app.delete('/api/ia-service/base-historica/fontes/:id/jade-pa/logs', (req, res) => {
    try {
      const { de, ate, tudo, motivo, execucaoIds } = req.body || {};
      const resultado = jadePaService.limparLogs(req.svcEmpresaId, req.params.id, { de, ate, tudo: tudo === true, execucaoIds });
      require('../services/presenca-service').registrarAuditoria({
        empresaId: req.svcEmpresaId, acao: 'jade_pa_limpar_logs', alvo: req.params.id, usuarioId: Number(req.session?.user_id) || null,
        motivo, detalhe: { tudo: tudo === true, de: tudo === true ? null : de, ate: tudo === true ? null : ate, execucaoIds, ...resultado },
      });
      res.json(resultado);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/base-historica/fontes/:id/jade-pa', async (req, res) => {
    try {
      const {
        ativo, modo, devolucaoAtiva, referenciaAtiva, avisoArquivosAtivo, coletarLogs, aberturaEmail, aberturaWhatsapp, aberturaModuloPadrao, aberturaModuloPadraoSe, aberturaServicoPadrao, aberturaServicoPadraoSe, intervaloMinutos, limiteDiario, processamentosSimultaneos, usuarioSoftexpert, somenteChamados, servicosResponder,
        gruposAvisoFalha, gruposAvisoSucesso, gruposAvisoWhatsapp, avisoWhatsappSempre, canalAviso, destinatariosAvisoFalha, destinatariosAvisoSucesso, destinatariosAvisoWhatsapp, aberturaSoftexpert,
        avisoRadar, gruposAvisoRadar, destinatariosAvisoRadar, aberturaEmailPorCiclo, aberturaEmailSimultaneos,
      } = req.body || {};
      const opcoesAbertura = { aberturaEmail, aberturaEmailPorCiclo, aberturaEmailSimultaneos, aberturaWhatsapp,
        aberturaModuloPadrao, aberturaModuloPadraoSe, aberturaServicoPadrao, aberturaServicoPadraoSe };
      if (req.session?.role !== 'admin' && Object.values(opcoesAbertura).some(v => v !== undefined))
        return res.status(403).json({error:'Somente administradores podem alterar as opções de abertura de chamados.'});
      // Chave da empresa "Abertura no SoftExpert" (antes em Parâmetros por Empresa): só administrador.
      const salvo = await require('../services/jaade-empresa-config').salvarComChave({
        empresaId: req.svcEmpresaId, usuarioId: req.session?.user_id, papel: req.session?.role, alvo: req.params.id, aberturaSoftexpert,
      }, () => jadePaService.salvarConfig(req.svcEmpresaId, req.params.id, {
        ativo, modo, devolucaoAtiva, referenciaAtiva, avisoArquivosAtivo, coletarLogs, aberturaEmail, aberturaWhatsapp, aberturaModuloPadrao, aberturaModuloPadraoSe, aberturaServicoPadrao, aberturaServicoPadraoSe, intervaloMinutos, limiteDiario, processamentosSimultaneos, usuarioSoftexpert, somenteChamados, servicosResponder,
        gruposAvisoFalha, gruposAvisoSucesso, gruposAvisoWhatsapp, avisoWhatsappSempre, canalAviso, destinatariosAvisoFalha, destinatariosAvisoSucesso, destinatariosAvisoWhatsapp,
        avisoRadar, gruposAvisoRadar, destinatariosAvisoRadar, aberturaEmailPorCiclo, aberturaEmailSimultaneos,
      }));
      res.json(salvo);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Aviso pelo IA Talk: canais da aplicação (confere o token) e entrega das mensagens de um chamado.
  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/iatalk-canais', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await jadePaService.conferirIaTalk(req.svcEmpresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // J2A Consultoria — Parte C: setor reserva (iatalk.jaade.setor_humano) e prévia dos setores elegíveis do IA Talk.
  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/iatalk-setores', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const paramsStore = require('../../../IAHUB/backend/parametros/store');
      const envio = require('../services/iatalk-envio-service');
      const setorReserva = String(paramsStore.valores(req.svcEmpresaId)['iatalk.jaade.setor_humano'] || '').trim();
      const r = await envio.listarSetoresJaade(req.svcEmpresaId);
      const papel = String(req.session?.role || req.session?.papel || '').toLowerCase();
      const podeAlterar = !!(req.session?.is_admin || req.session?.admin || papel === 'admin');
      res.json({
        setor_reserva: setorReserva,
        elegiveis: r.itens || [],
        opcoes_reserva: r.reserva || [],
        erro_talk: r.sucesso ? null : (r.erro || 'IA Talk indisponível'),
        pode_alterar: podeAlterar,
      });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/base-historica/fontes/:id/jade-pa/iatalk-setores', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const papel = String(req.session?.role || req.session?.papel || '').toLowerCase();
      const podeAlterar = !!(req.session?.is_admin || req.session?.admin || papel === 'admin');
      if (!podeAlterar) return res.status(403).json({ erro: 'Apenas administradores podem alterar o setor reserva.' });
      const paramsStore = require('../../../IAHUB/backend/parametros/store');
      const codigo = String(req.body?.setor_reserva ?? '').trim();
      // Mesmo formato aceito na leitura (jaade-talk-execucao.js setorHumano); vazio = sem reserva.
      if (codigo && !/^[w.-]{1,64}$/.test(codigo)) return res.status(400).json({ erro: 'Código de setor inválido.' });
      const usuario = req.session?.email || req.session?.nome || String(req.session?.user_id || 'admin');
      paramsStore.salvar(req.svcEmpresaId, { alteracoes: { 'iatalk.jaade.setor_humano': codigo } }, { usuario });
      res.json({ ok: true, setor_reserva: codigo });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/execucoes/:execucaoId/entrega', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await jadePaService.entregaDoAviso(req.svcEmpresaId, req.params.id, req.params.execucaoId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Grupos de WhatsApp (cadastro do IA Command) para os avisos de fim de lote.
  // Só leitura: palavras de suporte do número compartilhado (a chave é do IA Talk › Canais).
  app.get('/api/ia-service/base-historica/jade-pa/talk-suporte', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ disponivel: true, ...(await require('../services/jade-pa-aviso-service').canaisSuporteTalk(req.svcEmpresaId)) });
    } catch (_) {
      res.json({ disponivel: false, itens: [] });
    }
  });

  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/grupos-whatsapp', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(await jadePaService.listarGruposAviso(req.svcEmpresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/base-historica/fontes/:id/jade-pa/iatalk-usuarios', (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(jadePaService.listarUsuariosTalkAviso(req.svcEmpresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.post('/api/ia-service/base-historica/fontes/:id/jade-pa/executar', (req, res) => {
    try {
      jadePaService.getConfig(req.svcEmpresaId, req.params.id);
      res.status(202).json(jadePaService.executarAgora(req.svcEmpresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Exclusão SEMPRE apaga em cascata (ON DELETE CASCADE) o histórico de
  // importações/chamados/posicionamentos vinculado — ver
  // agenteLocalService.excluirFonte. A confirmação clara disso fica na UI.
  app.delete('/api/ia-service/base-historica/fontes/:id', async (req, res) => {
    try {
      const resultado = await agenteLocalService.excluirFonte(req.svcEmpresaId, req.params.id);
      if (!resultado?.excluida) return res.status(404).json({ error: 'Fonte não encontrada.' });
      res.json(resultado);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // "Limpar Log" — apaga só o log de importações (status/contadores de
  // execução). Não toca em atendimentos/chamados/posicionamentos/anexos.
  // Ver agenteLocalService.limparHistoricoFonte.
  app.delete('/api/ia-service/base-historica/fontes/:id/historico', async (req, res) => {
    try {
      const resultado = await agenteLocalService.limparHistoricoFonte(req.svcEmpresaId, req.params.id);
      if (!resultado?.limpa) return res.status(404).json({ error: 'Fonte não encontrada.' });
      res.json(resultado);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // "Pesquisa da IA" — apaga só dossiês e execuções de investigação da
  // fonte (preserva atendimentos/chamados/posicionamentos/mensagens/
  // anexos). Ver agenteLocalService.limparPesquisaIAFonte.
  app.delete('/api/ia-service/base-historica/fontes/:id/pesquisa-ia', async (req, res) => {
    try {
      const resultado = await agenteLocalService.limparPesquisaIAFonte(req.svcEmpresaId, req.params.id);
      if (!resultado?.limpa) return res.status(404).json({ error: 'Fonte não encontrada.' });
      res.json(resultado);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // "Zerar Base" — reset radical da fonte (chamados/posicionamentos/
  // atendimentos/anexos/importações), sem reimportar em seguida. Mantém o
  // cadastro da fonte (nome/connection_key) intacto. Ver
  // agenteLocalService.zerarBaseFonte.
  app.delete('/api/ia-service/base-historica/fontes/:id/zerar-base', async (req, res) => {
    try {
      const { atendimentoIdsRemovidos, ...resultado } = await agenteLocalService.zerarBaseFonte(req.svcEmpresaId, req.params.id);
      if (!resultado?.zerada) return res.status(404).json({ error: 'Fonte não encontrada.' });
      res.json(resultado);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Diagnóstico TEMPORÁRIO (2026-09) para investigar importação retornando
  // 0 registros mesmo com conexão testada OK — isola cada camada do filtro
  // (data, JOIN WFPROCESS, CDPROCESSMODEL) com SELECT COUNT(*) separados,
  // pra achar exatamente onde o resultado zera. Remover depois de resolvido.
  app.get('/api/ia-service/base-historica/fontes/:id/diagnostico', async (req, res) => {
    try {
      const { periodoInicio, periodoFim } = req.query || {};
      if (!periodoInicio || !periodoFim) {
        return res.status(400).json({ error: 'periodoInicio e periodoFim são obrigatórios (formato YYYYMMDD).' });
      }
      const params = { inicio: periodoInicio, fim: periodoFim };
      const empresaId = req.svcEmpresaId;
      const fonteId = req.params.id;

      const valorColuna = (row, nomes) => {
        if (!row) return null;
        const mapa = Object.fromEntries(Object.entries(row).map(([k, v]) => [String(k).toLowerCase(), v]));
        for (const nome of nomes) {
          const valor = mapa[String(nome).toLowerCase()];
          if (valor !== undefined && valor !== null) return valor;
        }
        return null;
      };

      const rodar = async (label, sql) => {
        try {
          const rows = await agenteLocalService.executarSelectNaFonte(empresaId, fonteId, { sql, params, limit: 5 });
          return {
            label,
            ok: true,
            total: valorColuna(rows?.[0], ['total', 'qtd', 'count', 'count(*)']),
            amostra: rows?.slice(0, 3) ?? [],
          };
        } catch (err) {
          return { label, ok: false, erro: err.message };
        }
      };

      const resultados = [];
      resultados.push(await rodar(
        '1. Total DYNITSM no período (sem JOIN nenhum)',
        `SELECT COUNT(*) AS total FROM DYNITSM D WHERE D.DT >= CONVERT(datetime, @inicio, 112) AND D.DT < CONVERT(datetime, @fim, 112)`
      ));
      resultados.push(await rodar(
        '2. Com JOIN WFPROCESS básico (só IDPROCESS)',
        `SELECT COUNT(*) AS total FROM DYNITSM D INNER JOIN WFPROCESS W ON D.IDPROCESS = W.IDPROCESS WHERE D.DT >= CONVERT(datetime, @inicio, 112) AND D.DT < CONVERT(datetime, @fim, 112)`
      ));
      resultados.push(await rodar(
        '3. + D.FGENABLED = 1',
        `SELECT COUNT(*) AS total FROM DYNITSM D INNER JOIN WFPROCESS W ON D.FGENABLED = 1 AND D.IDPROCESS = W.IDPROCESS WHERE D.DT >= CONVERT(datetime, @inicio, 112) AND D.DT < CONVERT(datetime, @fim, 112)`
      ));
      resultados.push(await rodar(
        '4. + CDPRODAUTOMATION NOT NULL / NOT IN (160,202,275)',
        `SELECT COUNT(*) AS total FROM DYNITSM D INNER JOIN WFPROCESS W ON D.FGENABLED = 1 AND D.IDPROCESS = W.IDPROCESS AND W.CDPRODAUTOMATION IS NOT NULL AND W.CDPRODAUTOMATION NOT IN (160, 202, 275) WHERE D.DT >= CONVERT(datetime, @inicio, 112) AND D.DT < CONVERT(datetime, @fim, 112)`
      ));
      resultados.push(await rodar(
        '5. + CDPROCESSMODEL = 1759 (candidato a causa)',
        `SELECT COUNT(*) AS total FROM DYNITSM D INNER JOIN WFPROCESS W ON D.FGENABLED = 1 AND D.IDPROCESS = W.IDPROCESS AND W.CDPRODAUTOMATION IS NOT NULL AND W.CDPRODAUTOMATION NOT IN (160, 202, 275) AND W.CDPROCESSMODEL = 1759 WHERE D.DT >= CONVERT(datetime, @inicio, 112) AND D.DT < CONVERT(datetime, @fim, 112)`
      ));
      resultados.push(await rodar(
        '6. Query COMPLETA (igual à importação real hoje)',
        `SELECT COUNT(*) AS total FROM DYNITSM D INNER JOIN WFPROCESS W ON D.FGENABLED = 1 AND D.IDPROCESS = W.IDPROCESS AND W.CDPRODAUTOMATION IS NOT NULL AND W.CDPRODAUTOMATION NOT IN (160, 202, 275) AND W.CDPROCESSMODEL = 1759 AND W.FGWFGROUP = 1 AND W.FGSTATUS NOT IN (3) WHERE D.DT >= CONVERT(datetime, @inicio, 112) AND D.DT < CONVERT(datetime, @fim, 112)`
      ));
      resultados.push(await rodar(
        '7. Distinct CDPROCESSMODEL usados por DYNITSM no período (top 10)',
        `SELECT TOP 10 W.CDPROCESSMODEL AS total, COUNT(*) AS qtd FROM DYNITSM D INNER JOIN WFPROCESS W ON D.IDPROCESS = W.IDPROCESS WHERE D.DT >= CONVERT(datetime, @inicio, 112) AND D.DT < CONVERT(datetime, @fim, 112) GROUP BY W.CDPROCESSMODEL ORDER BY COUNT(*) DESC`
      ));

      res.json({ periodoInicio, periodoFim, resultados });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.post('/api/ia-service/base-historica/fontes/:id/testar', async (req, res) => {
    try {
      res.json(await agenteLocalService.testarFonte(req.svcEmpresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // ── Base histórica: Importação (Checkpoints 4-6) ─────────────────────────
  // Disparo em background — a requisição HTTP não fica presa esperando a
  // importação inteira (pode levar minutos/horas em bases grandes). O
  // cliente consulta progresso via GET /importacoes/:id (polling).
  app.post('/api/ia-service/base-historica/fontes/:id/importar', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { periodoInicio, periodoFim, tamanhoLote } = req.body || {};
      if (!periodoInicio || !periodoFim) {
        return res.status(400).json({ error: 'periodoInicio e periodoFim são obrigatórios (formato YYYYMMDD).' });
      }

      const importacaoInicial = importacaoRepo.criarImportacao(empresaId, {
        fonteId: req.params.id, tipo: 'full', periodoInicio, periodoFim,
      });

      // Dispara em background — erros são persistidos na própria importação
      // (status='falhou', mensagemErro), não precisam propagar para cá.
      historicalImportService.executarFullLoad(empresaId, req.params.id, {
        periodoInicio, periodoFim, tamanhoLote: tamanhoLote || historicalImportService.TAMANHO_LOTE_PADRAO,
        importacaoExistenteId: importacaoInicial.id,
      }).catch(err => {
        console.error('[IA Service] Importação histórica falhou:', err.message);
      });

      res.status(202).json(importacaoInicial);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.post('/api/ia-service/base-historica/fontes/:id/importar/retomar/:importacaoId', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const importacao = importacaoRepo.getImportacao(empresaId, req.params.importacaoId);
      if (!importacao) return res.status(404).json({ error: 'Importação não encontrada.' });

      historicalImportService.executarFullLoad(empresaId, req.params.id, {
        periodoInicio: importacao.periodoInicio, periodoFim: importacao.periodoFim,
        importacaoExistenteId: importacao.id,
      }).catch(err => {
        console.error('[IA Service] Retomada de importação falhou:', err.message);
      });

      res.status(202).json(importacao);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.post('/api/ia-service/base-historica/fontes/:id/sincronizar-incremental', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { janelaDias } = req.body || {};

      const { importacao, promise } = historicalSyncService.iniciarIncremental(empresaId, req.params.id, { janelaDias });
      promise.catch(err => {
        console.error('[IA Service] Sincronização incremental falhou:', err.message);
      });

      res.status(202).json({ ok: true, mensagem: 'Sincronização incremental iniciada.', importacao });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/base-historica/importacoes', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { fonteId, limite } = req.query || {};
      res.json(importacaoRepo.listarImportacoes(empresaId, { fonteId, limite }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/base-historica/importacoes/:id', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const importacao = importacaoRepo.getImportacao(empresaId, req.params.id);
      if (!importacao) return res.status(404).json({ error: 'Importação não encontrada.' });
      res.json(importacao);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/base-historica/importacoes/:id/inconsistencias', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      res.json(importacaoRepo.listarInconsistencias(empresaId, req.params.id));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Fase 3, seção 6 — resumo agregado de pendências de validação para o
  // Radar: quantidade aguardando validação/resolvida/não resolveu/parcial.
  // Leitura leve (sem sincronizar com SoftExpert), pensada para um indicador
  // discreto no topo da fila, não uma tela administrativa nova.
  app.get('/api/ia-service/radar/validacoes-pendentes', (req, res) => {
    try {
      res.json(validacaoSolucaoService.obterResumoPendencias(req.svcEmpresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // ── Radar de chamados (fila do analista) ────────────────────────────────
  app.get('/api/ia-service/radar/fila', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { apenas_minha, filtro_sla, limite, force_sync } = req.query || {};
      // aguardarMs: 0 — nao bloqueia a resposta esperando a sincronizacao com
      // o SoftExpert (ver mesmo ajuste em routes/externo-routes.js).
      // Chamados que o consultor está vendo agora: o Refresh atualiza todos eles
      // por ID (independente da data de abertura), além do que mudou na origem.
      const opcoesFila = {
        apenasMinha: apenas_minha === 'true',
        filtroSla: filtro_sla || 'todos',
        limite: limite ? Number(limite) : undefined,
      };
      const chamadoIdsTela = radarService.getFila(empresaId, req.session?.user_id || null, opcoesFila).chamados.map(c => c.id);
      const sincronizacao = await radarRefreshService.sincronizarAntesDaFila(empresaId, {
        force: force_sync === 'true',
        aguardarMs: 0,
        chamadoIds: chamadoIdsTela,
      });
      const resultado = radarService.getFila(empresaId, req.session?.user_id || null, {
        apenasMinha: apenas_minha === 'true',
        filtroSla: filtro_sla || 'todos',
        limite: limite ? Number(limite) : undefined,
      });
      res.json({ ...resultado, sincronizacao });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/radar/risco-sla', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { apenas_minha, filtro, limite, force_sync } = req.query || {};
      const sincronizacao = await radarRefreshService.sincronizarAntesDaFila(empresaId, {
        force: force_sync === 'true',
        aguardarMs: 0,
      });
      const resultado = radarService.getRiscoSlaUsuario(empresaId, req.session?.user_id || null, {
        apenasMinha: apenas_minha === 'true',
        filtroRisco: filtro || 'todos',
        limite: limite ? Number(limite) : undefined,
      });
      res.json({ ...resultado, sincronizacao });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  function iniciarAnaliseRadar(req, res) {
    try {
      const empresaId = req.svcEmpresaId;
      const { atendimento, reaberto, preAnaliseDisparada, somenteLeitura, chamado } = radarService.iniciarAnalise(empresaId, req.params.chamadoId, {
        usuarioIdIahub: req.session?.user_id || null,
      });
      res.status(reaberto ? 200 : 201).json({ atendimentoId: atendimento.id, reaberto, preAnaliseDisparada: !!preAnaliseDisparada, somenteLeitura: !!somenteLeitura, chamado });
    } catch (err) {
      _handleErro(res, err);
    }
  }

  app.post('/api/ia-service/radar/chamados/:chamadoId/iniciar-analise', iniciarAnaliseRadar);
  app.post('/api/ia-service/radar/chamados/:chamadoId/abrir-atendimento', iniciarAnaliseRadar);

  app.get('/api/ia-service/radar/chamados/:chamadoId/relacionados', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { limite } = req.query || {};
      res.json(radarService.buscarRelacionados(empresaId, req.params.chamadoId, {
        limite: limite ? Number(limite) : undefined,
      }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/radar/chamados/:chamadoId/pesquisa-tecnica', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      res.json(await technicalResearchService.pesquisarParaChamado(empresaId, req.params.chamadoId, {
        limiteRelacionados: req.query?.limiteRelacionados ? Number(req.query.limiteRelacionados) : undefined,
      }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/radar/config', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      res.json(radarService.getConfig(empresaId));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // ── Anexos REAIS do SoftExpert (distintos dos uploads do analista, ver
  // /atendimentos/:id/anexos acima) — buscados ao vivo via Agente Local, sem
  // cache local do binário (ver anexos-softexpert-service.js).
  app.get('/api/ia-service/radar/chamados/:chamadoId/anexos-softexpert', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const anexos = await anexosSoftExpertService.listarAnexosDoChamado(empresaId, req.params.chamadoId);
      res.json({ anexos });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/radar/chamados/:chamadoId/anexos-softexpert/:oid', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const anexo = await anexosSoftExpertService.baixarAnexo(empresaId, req.params.chamadoId, req.params.oid);
      res.setHeader('Content-Type', anexo.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(anexo.nome)}"`);
      res.send(anexo.buffer);
    } catch (err) {
      _handleErro(res, err);
    }
  });

  // Força a sincronização (download + extração de texto) de qualquer anexo
  // do SoftExpert ainda não baixado para este atendimento — usado pelo botão
  // "Pesquisar Soluções" antes de reenviar tudo para a IA (pedido do
  // usuário, 2026-10: garantir que nenhum anexo do chamado fique de fora da
  // nova análise, mesmo que a pré-análise automática nunca tenha rodado
  // para ele). Mesmo service já usado internamente pela pré-análise.
  app.post('/api/ia-service/radar/chamados/:chamadoId/anexos-softexpert/sincronizar', async (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { atendimentoId } = req.body || {};
      if (!atendimentoId) return res.status(400).json({ error: 'atendimentoId é obrigatório.' });
      const { sincronizados, indisponiveis, verificado, erro, faltantes } = await anexosSoftExpertService.sincronizarEValidarAnexosParaAtendimento(empresaId, req.params.chamadoId, atendimentoId);
      res.json({ sincronizados: sincronizados.length, indisponiveis, verificado, erro, faltantes });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/radar/config', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const { autoRefreshSegundos } = req.body || {};
      res.json(radarService.salvarConfig(empresaId, { autoRefreshSegundos }));
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.get('/api/ia-service/radar/minhas-preferencias', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const usuarioId = req.session?.user_id;
      const consultor = usuarioId ? consultorService.getConsultorPorUsuario(empresaId, usuarioId) : null;
      if (!consultor) {
        return res.json({ consultorEncontrado: false, preAnaliseAutomatica: false, estiloResposta: 'ORIGINAL' });
      }
      res.json({
        consultorEncontrado: true,
        consultorId: consultor.id,
        preAnaliseAutomatica: consultor.preAnaliseAutomatica !== false,
        preAnalisePadrao: consultor.preAnalisePadrao !== false,
        preAnalisePessoal: consultor.preAnalisePessoal,
        estiloResposta: consultorService.obterEstiloResposta(empresaId, consultor.id),
      });
    } catch (err) {
      _handleErro(res, err);
    }
  });

  app.put('/api/ia-service/radar/minhas-preferencias', (req, res) => {
    try {
      const empresaId = req.svcEmpresaId;
      const usuarioId = req.session?.user_id;
      const consultor = usuarioId ? consultorService.getConsultorPorUsuario(empresaId, usuarioId) : null;
      if (!consultor) return res.status(404).json({ error: 'Consultor não encontrado para este usuário nesta empresa.' });

      const atualizado = consultorService.salvarPreferencias(empresaId, consultor.id, req.body || {});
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

  // ── Health check (mesmo padrão do IA Command) ──────────────────────────
  app.get('/api/ia-service/health', requireAuth, requireIaService, (req, res) => {
    try {
      const { getDB } = require('../database');
      const db = getDB();
      const versoes = db.prepare('SELECT COUNT(*) as total FROM schema_migrations').get();
      res.json({
        status: 'ok',
        sistema: 'IA Service',
        versao: '0.1.0-etapa1',
        migracoes: versoes.total,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({ status: 'erro', mensagem: err.message });
    }
  });
};
