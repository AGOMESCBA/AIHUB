'use strict';

// J2A Consultoria — Rotas REST do IA Licita (/app/ia-licita/api).

const fs = require('fs');
const express = require('express');
const { erro } = require('../erros');
const { exigirAutenticacao, exigirPapel, exigirRotina } = require('../acesso/middleware');
const { verificarTicketHub, assinarSessaoCookie } = require('../acesso/ticket-hub');
const config = require('../config');
const { avaliarPerfil } = require('../lib/motor-lexico');
const { buscarArquivosPncp, buscarItensPncp } = require('../lib/pncp');
const { descobrirPortal } = require('../lib/descobridor-portal');
const { gerarPromptPerguntaEdital, validarRespostaQa, chamarLLMJson } = require('../lib/ia-julgador');
const { LicitaRepositorio } = require('../repositorios/licita-repo');
const { verificarSaudeBanco } = require('../database');

function criarRotasApi({ db, versao, onEnfileirar = null }) {
  const router = express.Router();
  const repo = new LicitaRepositorio(db);

  router.get('/saude', (_req, res) => {
    const saudeDb = verificarSaudeBanco(db);
    res.json({
      status: 'ok',
      servico: 'IAHub-Licita',
      versao,
      banco: saudeDb.status,
    });
  });

  // Handoff via Card do IAHub (ticket Ed25519 de 60s, uso único)
  router.get('/publico/entrar-hub', (req, res) => {
    try {
      const dados = verificarTicketHub(req.query.ticket);
      const ctx = {
        empresa_id: String(dados.empresa.id),
        nome_empresa: String(dados.empresa.nome || ''),
        usuario_id: String(dados.usuario.id),
        nome_usuario: String(dados.usuario.nome || 'Usuário'),
        papel: dados.usuario.admin ? 'admin' : 'gestor',
        rotinas: dados.rotinas === undefined ? null : dados.rotinas,
        empresas_disponiveis: Array.isArray(dados.empresas_disponiveis) ? dados.empresas_disponiveis : [],
      };
      const cookieVal = encodeURIComponent(assinarSessaoCookie(ctx));
      res.setHeader(
        'Set-Cookie',
        `licita.sid=${cookieVal}; Path=${config.BASE_PATH}; HttpOnly; SameSite=Lax; Max-Age=43200`
      );
      res.redirect(`${config.BASE_PATH}/shell.html`);
    } catch (err) {
      res.status(401).type('html').send(
        `<!DOCTYPE html><meta charset="utf-8"><body style="font-family:sans-serif;padding:40px;"><h2>Acesso não autorizado</h2><p>${String(err.message).replace(/</g, '&lt;')}</p><p><a href="/iahub.html">Voltar ao IAHub</a></p></body>`
      );
    }
  });

  router.post('/sair', (_req, res) => {
    res.setHeader('Set-Cookie', `licita.sid=; Path=${config.BASE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });

  router.use(exigirAutenticacao);

  router.get('/sessao', (req, res) => {
    try { repo.garantirPerfisPadrao(req.ctx); } catch (_) {}
    res.json({ sessao: req.ctx });
  });

  router.post('/sessao/empresa', (req, res, next) => {
    try {
      const novaId = String(req.body?.empresa_id || '');
      const disponiveis = Array.isArray(req.ctx.empresas_disponiveis) ? req.ctx.empresas_disponiveis : [];
      const destino = disponiveis.find((e) => String(e.id) === novaId);
      if (!destino) {
        throw erro('nao_encontrado', 'Empresa não disponível para o seu usuário.');
      }
      // As rotinas são as do usuário na empresa de DESTINO (assinadas pelo IAHub no ticket).
      // Admin continua sem restrição (null). Sessão antiga sem essa informação: pede nova entrada
      // pelo card em vez de levar as permissões da empresa anterior.
      let rotinas = null;
      if (req.ctx.papel !== 'admin') {
        if (!Array.isArray(destino.rotinas)) {
          throw erro('sem_permissao', 'Para trocar de empresa, entre novamente no IA Licita pelo card do IAHub.');
        }
        rotinas = destino.rotinas;
      }
      const novoCtx = { ...req.ctx, empresa_id: String(destino.id), nome_empresa: String(destino.nome || ''), rotinas };
      const cookieVal = encodeURIComponent(assinarSessaoCookie(novoCtx));
      res.setHeader(
        'Set-Cookie',
        `licita.sid=${cookieVal}; Path=${config.BASE_PATH}; HttpOnly; SameSite=Lax; Max-Age=43200`
      );
      res.json({ sessao: novoCtx });
    } catch (e) { next(e); }
  });

  // --- Fontes ---
  router.get('/fontes', exigirRotina('licita-fontes'), (_req, res, next) => {
    try {
      const itens = repo.listarFontes();
      res.json({ itens });
    } catch (e) { next(e); }
  });

  router.post('/fontes', exigirRotina('licita-fontes'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const { codigo, nome, tipo, segmento, entidade, regiao, uf, descricao_didatica, config: cfg } = req.body || {};
      if (!codigo || !nome) {
        throw erro('requisicao_invalida', 'Informe código e nome da fonte.');
      }
      const item = repo.criarFonte({
        codigo: String(codigo).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_'),
        nome: String(nome).trim(),
        tipo: tipo === 'scraper' ? 'scraper' : 'api',
        segmento: segmento || 'Geral',
        entidade: entidade || 'Geral',
        regiao: regiao || 'Nacional',
        uf: uf || 'BR',
        descricao_didatica: descricao_didatica || null,
        config: cfg || {},
      });
      res.status(201).json({ item });
    } catch (e) { next(e); }
  });

  router.get('/fontes/logs', exigirRotina('licita-fontes'), (req, res, next) => {
    try {
      const { source_id, status, de, ate, limit } = req.query || {};
      const dados = repo.listarLogsExecucao(req.ctx, {
        sourceId: source_id || null,
        status: status || null,
        de: de || null,
        ate: ate || null,
        limit: limit ? Number(limit) : 200,
      });
      res.json(dados);
    } catch (e) { next(e); }
  });

  router.get('/fontes/logs/:logId/editais', exigirRotina('licita-fontes'), (req, res, next) => {
    try {
      const dados = repo.listarEditaisDoLog(req.ctx, req.params.logId);
      res.json(dados);
    } catch (e) { next(e); }
  });

  router.post('/fontes/limpar', exigirRotina('licita-fontes'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const resultado = repo.limparImportacoes(req.ctx, req.body || {});
      res.json(resultado);
    } catch (e) { next(e); }
  });

  router.post('/fontes/descobrir', exigirRotina('licita-fontes'), exigirPapel('admin', 'gestor'), async (req, res, next) => {
    try {
      const url = String(req.body?.url || '').trim();
      if (!url) throw erro('requisicao_invalida', 'Informe a URL do portal para analisar.');
      const sugestao = await descobrirPortal(url);
      res.json({ sugestao });
    } catch (e) { next(e); }
  });

  // --- Agendamentos de Coleta ---
  router.get('/agendamentos', exigirRotina('licita-agendamentos'), (req, res, next) => {
    try {
      res.json({ itens: repo.listarAgendamentos(req.ctx) });
    } catch (e) { next(e); }
  });

  router.get('/agendamentos/historico', exigirRotina('licita-agendamentos'), (req, res, next) => {
    try {
      const { schedule_id, limit } = req.query || {};
      res.json({
        itens: repo.listarHistoricoAgendamentos(req.ctx, {
          scheduleId: schedule_id || null,
          limit: limit ? Number(limit) : 200,
        }),
      });
    } catch (e) { next(e); }
  });

  router.post('/agendamentos', exigirRotina('licita-agendamentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const item = repo.criarAgendamento(req.ctx, req.body || {});
      res.status(201).json({ item });
    } catch (e) { next(e); }
  });

  router.put('/agendamentos/:id', exigirRotina('licita-agendamentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const item = repo.atualizarAgendamento(req.ctx, req.params.id, req.body || {});
      res.json({ item });
    } catch (e) { next(e); }
  });

  router.patch('/agendamentos/:id/status', exigirRotina('licita-agendamentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const item = repo.atualizarAgendamento(req.ctx, req.params.id, { ativo: Boolean(req.body?.ativo) });
      res.json({ item });
    } catch (e) { next(e); }
  });

  router.delete('/agendamentos/:id', exigirRotina('licita-agendamentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      res.json(repo.excluirAgendamento(req.ctx, req.params.id));
    } catch (e) { next(e); }
  });

  router.post('/agendamentos/:id/executar', exigirRotina('licita-agendamentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const sch = repo.obterAgendamento(req.ctx, req.params.id);
      const job = repo.enfileirarJob('executar_agendamento', { schedule_id: sch.id, empresa_id: req.ctx.empresa_id });
      if (typeof onEnfileirar === 'function') setImmediate(() => onEnfileirar());
      res.status(202).json({ job });
    } catch (e) { next(e); }
  });

  router.patch('/fontes/lote/status', exigirRotina('licita-fontes'), exigirPapel('admin'), (req, res, next) => {
    try {
      const ativo = Boolean(req.body?.ativo);
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
      if (ids.length === 0) throw erro('requisicao_invalida', 'Nenhuma fonte informada.');
      const placeholders = ids.map(() => '?').join(',');
      const info = repo.conn()
        .prepare(`UPDATE sources SET ativo = ?, atualizado_em = datetime('now') WHERE id IN (${placeholders})`)
        .run(ativo ? 1 : 0, ...ids);
      res.json({ ok: true, atualizadas: info.changes });
    } catch (e) { next(e); }
  });

  router.post('/fontes/lote/executar', exigirRotina('licita-fontes'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
      const fontes = ids.length > 0
        ? repo.conn().prepare(`SELECT id, codigo, ativo FROM sources WHERE id IN (${ids.map(() => '?').join(',')}) AND ativo = 1`).all(...ids)
        : repo.conn().prepare('SELECT id, codigo, ativo FROM sources WHERE ativo = 1').all();
      // Fontes mais pesadas (ex.: TCE-RS ZIP consolidado) iniciam primeiro para rodar em paralelo desde o início da fila.
      const fontesOrdenadas = fontes.slice().sort((a, b) => (a.codigo === 'tce_rs' ? -1 : (b.codigo === 'tce_rs' ? 1 : 0)));
      const jobs = [];
      for (const f of fontesOrdenadas) {
        jobs.push(repo.enfileirarJob('coleta', { source_id: f.id }));
      }
      if (jobs.length > 0 && typeof onEnfileirar === 'function') {
        setImmediate(() => onEnfileirar());
      }
      res.status(202).json({ ok: true, enfileiradas: jobs.length, ids: fontes.map((f) => f.id) });
    } catch (e) { next(e); }
  });

  router.patch('/fontes/:id', exigirRotina('licita-fontes'), exigirPapel('admin'), (req, res, next) => {
    try {
      const item = repo.atualizarFonte(req.params.id, req.body || {});
      res.json({ item });
    } catch (e) { next(e); }
  });

  router.put('/fontes/:id', exigirRotina('licita-fontes'), exigirPapel('admin'), (req, res, next) => {
    try {
      const item = repo.atualizarFonteCompleta(req.params.id, req.body || {});
      res.json({ item });
    } catch (e) { next(e); }
  });

  router.delete('/fontes/:id', exigirRotina('licita-fontes'), exigirPapel('admin'), (req, res, next) => {
    try {
      res.json(repo.excluirFonte(req.params.id));
    } catch (e) { next(e); }
  });

  router.post('/fontes/:id/executar', exigirRotina('licita-fontes'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const fonte = repo.obterFontePorId(req.params.id);
      if (!fonte.ativo) {
        throw erro('recurso_nao_suportado', 'Ligue a fonte antes de executar a coleta.');
      }
      const job = repo.enfileirarJob('coleta', { source_id: fonte.id });
      if (typeof onEnfileirar === 'function') {
        setImmediate(() => onEnfileirar());
      }
      res.status(202).json({ job });
    } catch (e) { next(e); }
  });

  // --- Segmentos ---
  router.get('/segmentos', (req, res, next) => {
    try {
      repo.garantirPerfisPadrao(req.ctx);
      res.json({ itens: repo.listarSegmentos(req.ctx) });
    } catch (e) { next(e); }
  });

  router.post('/segmentos', exigirRotina('licita-segmentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const { nome, descricao } = req.body || {};
      if (!nome || String(nome).trim().length < 2) {
        throw erro('requisicao_invalida', 'Informe um nome válido para o segmento.');
      }
      res.status(201).json({ item: repo.criarSegmento(req.ctx, { nome, descricao }) });
    } catch (e) { next(e); }
  });

  router.put('/segmentos/:id', exigirRotina('licita-segmentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      res.json({ item: repo.atualizarSegmento(req.ctx, req.params.id, req.body || {}) });
    } catch (e) { next(e); }
  });

  router.patch('/segmentos/:id/status', exigirRotina('licita-segmentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      res.json({ item: repo.atualizarSegmento(req.ctx, req.params.id, { ativo: Boolean(req.body?.ativo) }) });
    } catch (e) { next(e); }
  });

  router.delete('/segmentos/:id', exigirRotina('licita-segmentos'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      res.json(repo.excluirSegmento(req.ctx, req.params.id));
    } catch (e) { next(e); }
  });

  // --- Perfis de Captação ---
  router.get('/perfis', exigirRotina('licita-perfis'), (req, res, next) => {
    try {
      repo.garantirPerfisPadrao(req.ctx);
      const itens = repo.listarPerfis(req.ctx);
      res.json({ itens });
    } catch (e) { next(e); }
  });

  router.post('/perfis', exigirRotina('licita-perfis'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const { nome } = req.body || {};
      if (!nome || String(nome).trim().length < 3) {
        throw erro('requisicao_invalida', 'Confira os campos destacados.', {
          campos: { nome: 'Informe um nome com pelo menos 3 caracteres.' },
        });
      }
      const item = repo.criarPerfil(req.ctx, req.body);
      res.status(201).json({ item });
    } catch (e) { next(e); }
  });

  router.put('/perfis/:id', exigirRotina('licita-perfis'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const item = repo.atualizarPerfil(req.ctx, req.params.id, req.body || {});
      res.json({ item });
    } catch (e) { next(e); }
  });

  router.patch('/perfis/:id/status', exigirRotina('licita-perfis'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      const ativo = Boolean(req.body?.ativo);
      const item = repo.atualizarPerfil(req.ctx, req.params.id, { ativo });
      res.json({ item });
    } catch (e) { next(e); }
  });

  router.delete('/perfis/:id', exigirRotina('licita-perfis'), exigirPapel('admin', 'gestor'), (req, res, next) => {
    try {
      res.json(repo.excluirPerfil(req.ctx, req.params.id));
    } catch (e) { next(e); }
  });

  router.post('/perfis/:id/testar', exigirRotina('licita-perfis'), (req, res, next) => {
    try {
      const perfil = repo.obterPerfil(req.ctx, req.params.id);
      const editais = repo.ultimosEditaisParaTeste(100);
      const resultados = editais
        .map((e) => ({ edital: e, avaliacao: avaliarPerfil(e, perfil) }))
        .filter((r) => r.avaliacao.aprovado);
      res.json({ total_testados: editais.length, total_aprovados: resultados.length, itens: resultados.slice(0, 20) });
    } catch (e) { next(e); }
  });

  // --- Matches / Caixa de Entrada Split-View ---
  router.get('/matches', exigirRotina('licita-triagem'), (req, res, next) => {
    try {
      const itens = repo.listarMatches(req.ctx, req.query);
      res.json({ itens });
    } catch (e) { next(e); }
  });

  router.get('/matches/:id', exigirRotina('licita-triagem'), async (req, res, next) => {
    try {
      const item = repo.obterMatchDetalhe(req.ctx, req.params.id);
      if (item.url_oficial && /pncp\.gov\.br\/app\/editais\//i.test(item.url_oficial)) {
        if (!item.anexos || item.anexos.length === 0) {
          try {
            const encontrados = await buscarArquivosPncp({
              cnpj: item.cnpj_orgao,
              ano: item.ano,
              urlOficial: item.url_oficial,
            });
            if (encontrados.length > 0) {
              item.anexos = repo.registrarAnexosEdital(item.tender_id, encontrados);
            }
          } catch (_) {}
        }
        try {
          item.itens_edital = await buscarItensPncp({
            cnpj: item.cnpj_orgao,
            ano: item.ano,
            urlOficial: item.url_oficial,
          });
        } catch (_) {
          item.itens_edital = [];
        }
      }
      res.json({ item });
    } catch (e) { next(e); }
  });

  router.patch('/matches/:id/decisao', exigirRotina('licita-triagem'), (req, res, next) => {
    try {
      const item = repo.registrarDecisaoMatch(req.ctx, req.params.id, req.body || {});
      res.json({ item });
    } catch (e) { next(e); }
  });

  // --- Anexos e "Pergunte ao Edital" ---
  router.get('/anexos/:id/download', exigirRotina('licita-triagem'), (req, res, next) => {
    try {
      const anexo = repo.obterAnexoParaEmpresa(req.ctx, req.params.id);
      if (!anexo.storage_path || !fs.existsSync(anexo.storage_path)) {
        throw erro('nao_encontrado', 'Arquivo do anexo ainda não foi baixado localmente.');
      }
      res.download(anexo.storage_path, anexo.nome_arquivo);
    } catch (e) { next(e); }
  });

  router.post('/editais/:id/perguntar', exigirRotina('licita-triagem'), async (req, res, next) => {
    try {
      const pergunta = String(req.body?.pergunta || '').trim();
      if (pergunta.length < 3) {
        throw erro('requisicao_invalida', 'Informe uma pergunta válida.', {
          campos: { pergunta: 'Digite pelo menos 3 caracteres.' },
        });
      }
      const anexos = repo.listarTextosAnexosEdital(req.ctx, req.params.id);
      const textos = anexos
        .filter((a) => a.texto_extraido)
        .map((a) => `### ARQUIVO: ${a.nome_arquivo}\n${a.texto_extraido}`)
        .join('\n\n');

      if (!textos) {
        throw erro('recurso_nao_suportado', 'Este edital ainda não possui texto extraído dos anexos para consulta.');
      }

      const prompt = gerarPromptPerguntaEdital(pergunta, textos);
      const bruto = await chamarLLMJson(prompt);
      const validado = validarRespostaQa(bruto);
      const registro = repo.salvarPerguntaEdital(req.ctx, req.params.id, {
        pergunta,
        resposta: validado.resposta,
        citacoes: validado.citacoes,
      });
      res.status(201).json({ item: registro });
    } catch (e) { next(e); }
  });

  return router;
}

module.exports = { criarRotasApi };
