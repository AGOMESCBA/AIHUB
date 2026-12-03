'use strict';

// Rotas de mensagens da tela (rotina talk-mensagens). Contrato: docs/contratos.md §5.
// Só as mensagens da empresa da sessão. Reenviar e dar como falha só em
// "desconhecida"/"falhou" (decisão humana; nunca automático).

const express = require('express');
const { erro, middlewareErros } = require('../erros');
const { lerPaginacao, montarPagina } = require('../paginacao');
const auditoria = require('../repositorios/auditoria');
const { ROTINAS } = require('../acesso/papeis');
const { exigirRotina, ipDe } = require('../acesso/middleware');
const telefone = require('../seguranca/telefone');
const { ESTADOS_COM_ACAO_MANUAL } = require('../contratos');
const repo = require('../mensagens/repositorio');
const config = require('../config');
const { SQL_VISIVEIS } = require('./canais');
const repoAtd = require('../atendimento/repositorio');
const grupos = require('../grupos-corporativos');

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const MAX_EXPORTAR = 10_000;

function criarRotasMensagens({ db, despachante = null, log = console }) {
  const r = express.Router();
  const exigir = exigirRotina(ROTINAS.mensagens);
  const auditar = (req, acao, alvoId, resumo) => auditoria.registrar(db, req.contexto, { acao, alvoTipo: 'mensagem', alvoId, resumo, ip: ipDe(req) });

  const SELECT = `SELECT m.*, c.nome AS canal_nome, a.nome AS aplicacao_nome, ${repo.SQL_TOKEN_MODELO} AS token_modelo_nome
    FROM mensagens m JOIN canais c ON c.id = m.canal_id LEFT JOIN aplicacoes a ON a.id = m.aplicacao_id`;

  // Filtros da lista (§5), os mesmos na tela e na exportação.
  // Mensagem para grupo só para quem tem autorização de ver o grupo (Histórico e Painel).
  function filtroDeGrupos(req, onde, p) {
    if (!grupos.ativo(db)) return;
    p.usuarioGrupo = req.contexto.usuarioId;
    onde.push(`(m.destino NOT LIKE '%@g.us' OR EXISTS (SELECT 1 FROM conversas_whatsapp cw
      JOIN grupo_autorizacoes ga ON ga.conversa_whatsapp_id = cw.id AND ga.empresa_id = cw.empresa_id
      JOIN empresas e ON e.id = ga.empresa_id AND e.situacao = 'ativa'
      JOIN membros mb ON mb.empresa_id = ga.empresa_id AND mb.usuario_id = ga.usuario_id AND mb.situacao = 'ativo'
      JOIN usuarios u ON u.id = ga.usuario_id AND u.situacao = 'ativo'
      WHERE cw.empresa_id = m.empresa_id AND cw.tipo = 'grupo' AND cw.grupo_ref = m.destino
        AND cw.importacao = 'corporativa' AND ga.usuario_id = @usuarioGrupo AND ga.pode_ver = 1 AND ga.revogada_em IS NULL))`);
  }

  function filtrosDaLista(req) {
    const q = req.query;
    const onde = ['m.empresa_id = @empresa'];
    const p = { empresa: req.contexto.exigirEmpresa() };
    filtroDeGrupos(req, onde, p);
    if (q.de) { if (!DATA.test(q.de)) throw erro('requisicao_invalida', 'Data inicial inválida.', { campos: { de: 'AAAA-MM-DD' } }); onde.push('m.criada_em >= @de'); p.de = q.de; }
    if (q.ate) { if (!DATA.test(q.ate)) throw erro('requisicao_invalida', 'Data final inválida.', { campos: { ate: 'AAAA-MM-DD' } }); onde.push('substr(m.criada_em, 1, 10) <= @ate'); p.ate = q.ate; }
    if (q.canal_id) { onde.push('m.canal_id = @canal'); p.canal = String(q.canal_id); }
    if (q.aplicacao_id === 'nenhuma') onde.push('m.aplicacao_id IS NULL');
    else if (q.aplicacao_id) { onde.push('m.aplicacao_id = @app'); p.app = String(q.aplicacao_id); }
    if (q.direcao) { onde.push('m.direcao = @direcao'); p.direcao = String(q.direcao); }
    if (q.tipo) { onde.push('m.tipo = @tipo'); p.tipo = String(q.tipo); }
    const estados = q.apenas_falhas === '1' || q.apenas_falhas === 'true' ? [...ESTADOS_COM_ACAO_MANUAL] : (q.estado ? String(q.estado).split('|') : []);
    if (estados.length) { onde.push(`m.estado IN (${estados.map((_, i) => `@e${i}`).join(', ')})`); estados.forEach((e, i) => { p[`e${i}`] = e; }); }
    if (q.correlacao_id) { onde.push("m.correlacao_id LIKE @corr ESCAPE '\\'"); p.corr = `%${String(q.correlacao_id).replace(/[%_\\]/g, '\\$&')}%`; }
    if (q.destinatario) {
      const variantes = telefone.variantesBrasil(q.destinatario);
      if (!variantes.length) throw erro('requisicao_invalida', 'Número inválido.', { campos: { destinatario: 'Use DDI e DDD.' } });
      onde.push(`m.destino IN (${variantes.map((_, i) => `@d${i}`).join(', ')})`); variantes.forEach((v, i) => { p[`d${i}`] = v; });
    }
    if (q.busca) {
      onde.push("(m.previa LIKE @busca ESCAPE '\\' OR m.id = @buscaExata OR m.correlacao_id LIKE @busca ESCAPE '\\')");
      p.busca = `%${String(q.busca).replace(/[%_\\]/g, '\\$&')}%`; p.buscaExata = String(q.busca);
    }
    return { onde, p };
  }

  r.get('/mensagens', exigir, (req, res) => {
    const { limite, cursor } = lerPaginacao(req.query);
    const { onde, p } = filtrosDaLista(req);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM mensagens m WHERE ${onde.join(' AND ')}`).get(p).n;
    if (cursor) { onde.push('(m.criada_em < @cc OR (m.criada_em = @cc AND m.id < @ci))'); p.cc = String(cursor.c); p.ci = String(cursor.i); }
    const itens = db.prepare(`${SELECT} WHERE ${onde.join(' AND ')} ORDER BY m.criada_em DESC, m.id DESC LIMIT ${limite + 1}`).all(p).map(repo.paraResumo);
    res.json(montarPagina(itens, { limite, total, cursorDoUltimo: (u) => ({ c: u.criada_em, i: u.id }) }));
  });

  // Exportação (§5): CSV com ";" e BOM (abre direto no Excel), mais recentes primeiro, até MAX_EXPORTAR
  // linhas. Telefone sempre mascarado; célula que começa com = + - @ ganha apóstrofo (não vira fórmula).
  r.get('/mensagens/exportar', exigir, (req, res) => {
    const { onde, p } = filtrosDaLista(req);
    const linhas = db.prepare(`${SELECT} WHERE ${onde.join(' AND ')} ORDER BY m.criada_em DESC, m.id DESC LIMIT ${MAX_EXPORTAR}`).all(p).map(repo.paraResumo);
    const celula = (v) => {
      const t = String(v ?? '').replace(/[\r\n;]+/g, ' ');
      return /^[=+\-@]/.test(t) ? `'${t}` : t;
    };
    const csv = ['id;direcao;canal;aplicacao;contato;tipo;estado;correlacao;criada_em']
      .concat(linhas.map(m => [m.id, m.direcao, m.canal.nome, m.aplicacao?.nome || '', m.contato_mascarado, m.tipo, m.estado, m.correlacao_id || '', m.criada_em].map(celula).join(';')))
      .join('\r\n');
    auditar(req, 'mensagens.exportadas', null, `Exportou ${linhas.length} mensagem(ns) em CSV`);
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="mensagens.csv"').send(`﻿${csv}`);
  });

  const acharDaEmpresa = (req) => {
    const m = repo.buscar(db, req.params.id);
    if (!m || m.empresa_id !== req.contexto.empresaId) throw erro('nao_encontrado', 'Mensagem não encontrada.');
    if (String(m.destino || '').endsWith('@g.us')) {
      const cw = grupos.ativo(db) && db.prepare("SELECT id FROM conversas_whatsapp WHERE empresa_id = ? AND tipo = 'grupo' AND grupo_ref = ?").get(m.empresa_id, m.destino);
      if (!cw || !grupos.permissoes(db, { empresaId: m.empresa_id, usuarioId: req.contexto.usuarioId, conversaId: cw.id }).ver)
        throw erro('nao_encontrado', 'Mensagem não encontrada.');
    }
    return m;
  };

  r.get('/mensagens/:id', exigir, (req, res) => res.json(repo.paraDetalhe(db, acharDaEmpresa(req))));

  // Reenviar uma "desconhecida" pode duplicar no celular do destinatário: a tela avisa antes.
  r.post('/mensagens/:id/reenviar', exigir, (req, res) => {
    const m = acharDaEmpresa(req);
    if (!ESTADOS_COM_ACAO_MANUAL.includes(m.estado)) throw erro('conflito', 'Só mensagens com resultado desconhecido ou com falha podem ser reenviadas.');
    if (String(m.destino || '').endsWith('@g.us')) {
      const cw = db.prepare("SELECT id FROM conversas_whatsapp WHERE empresa_id = ? AND tipo = 'grupo' AND grupo_ref = ?").get(m.empresa_id, m.destino);
      if (!cw || !grupos.canaisDeEnvio(db, { empresaId: m.empresa_id, usuarioId: req.contexto.usuarioId, conversaId: cw.id }).some(c => c.id === m.canal_id))
        throw erro('sem_permissao', 'Você não tem autorização para enviar neste grupo por este número.');
    }
    const nova = repo.reabrir(db, m.id, 'Reenvio pedido manualmente na tela.');
    auditar(req, 'mensagem.reenviada', m.id, `Pediu o reenvio da mensagem para ${telefone.mascarar(m.destino)} (estava ${m.estado})`);
    despachante?.avisar(nova);
    setImmediate(() => despachante?.acordar());
    res.json(repo.paraDetalhe(db, nova));
  });

  r.post('/mensagens/:id/dar-como-falha', exigir, (req, res) => {
    const m = acharDaEmpresa(req);
    if (m.estado !== 'desconhecida') throw erro('conflito', 'Só mensagens com resultado desconhecido podem ser dadas como falha.');
    const nova = repo.mudarEstado(db, m.id, 'falhou', { detalhe: 'Marcada como falha manualmente na tela.' });
    auditar(req, 'mensagem.dada_como_falha', m.id, `Deu como falha a mensagem para ${telefone.mascarar(m.destino)}`);
    despachante?.avisar(nova);
    res.json(repo.paraDetalhe(db, nova));
  });

  // Painel (rotina talk-painel): números do dia e pendências da empresa da sessão.
  r.get('/painel', exigirRotina(ROTINAS.painel), (req, res) => {
    const empresa = req.contexto.exigirEmpresa();
    const hoje = new Date().toISOString().slice(0, 10);
    const retornosVencidos = (empresaId) => db.prepare(`SELECT a.id, a.nome, COUNT(*) AS n FROM retornos r JOIN aplicacoes a ON a.id = r.aplicacao_id
        WHERE r.empresa_id = ? AND r.confirmado_em IS NULL AND r.em < ? GROUP BY a.id, a.nome ORDER BY a.nome`)
      .all(empresaId, new Date(Date.now() - repoAtd.VALIDADE_RETORNO_MS).toISOString());
    const canais = db.prepare(`SELECT * FROM (${SQL_VISIVEIS.replace(/@empresa_id/g, '?')})`).all(empresa, empresa);
    const comProblema = canais.filter(c => !['conectado', 'parado'].includes(c.estado));
    const conta = (sql, ...p) => db.prepare(sql).get(...p).n;
    const doDia = "empresa_id = ? AND substr(criada_em, 1, 10) = ?";
    const idsCanais = canais.map(c => c.id);
    const recebidas = idsCanais.length ? conta(`SELECT COUNT(*) AS n FROM canal_log WHERE tipo = 'received' AND substr(em, 1, 10) = ? AND canal_id IN (${idsCanais.map(() => '?').join(',')})`, hoje, ...idsCanais) : 0;
    const desconhecidas = conta("SELECT COUNT(*) AS n FROM mensagens WHERE empresa_id = ? AND estado = 'desconhecida'", empresa);
    // Tempo médio entre aceitar e o WhatsApp confirmar o envio (mensagens de hoje).
    const tempo = db.prepare(`SELECT AVG((julianday(e.em) - julianday(m.criada_em)) * 86400000) AS ms FROM mensagens m
        JOIN mensagem_estados e ON e.mensagem_id = m.id AND e.estado = 'enviada'
       WHERE m.empresa_id = ? AND substr(m.criada_em, 1, 10) = ?`).get(empresa, hoje).ms;
    const B = config.BASE_PATH;
    const falhasHoje = conta(`SELECT COUNT(*) AS n FROM mensagens WHERE ${doDia} AND estado = 'falhou'`, empresa, hoje);
    // Pedidos da API de hoje: só para quem acompanha os envios por API.
    const veApi = req.rotinas.includes(ROTINAS.envios_api);
    const apiHoje = veApi ? db.prepare(`SELECT COUNT(*) AS lotes, COALESCE(SUM(itens_aceitos), 0) AS aceitos, COALESCE(SUM(itens_recusados), 0) AS recusados
        FROM lotes WHERE empresa_id = ? AND substr(criado_em, 1, 10) = ?`).get(empresa, hoje) : null;
    const pendencias = [
      ...(falhasHoje ? [{ tipo: 'mensagens_falhas', gravidade: 'media', mensagem: `${falhasHoje} envio(s) falharam hoje. Veja o motivo de cada um.`, link: `${B}/mensagens.html?estado=falhou&de=${hoje}` }] : []),
      ...(apiHoje?.recusados ? [{ tipo: 'api_recusados', gravidade: 'media', mensagem: `${apiHoje.recusados} item(ns) recusado(s) hoje em pedidos pela API. Confira o motivo e o sistema de origem.`, link: `${B}/envios-api.html?de=${hoje}` }] : []),
      ...(desconhecidas ? [{ tipo: 'mensagens_desconhecidas', gravidade: 'alta', mensagem: `${desconhecidas} mensagem(ns) com resultado desconhecido: confira e decida reenviar ou dar como falha.`, link: `${B}/mensagens.html?estado=desconhecida` }] : []),
      ...comProblema.map(c => ({ tipo: 'canal_com_problema', gravidade: c.estado === 'erro' ? 'alta' : 'media',
        mensagem: `O canal ${c.nome} está ${c.estado.replace('_', ' ')}.`, link: `${B}/canais.html?id=${encodeURIComponent(c.id)}` })),
      // C9 §8.9: retorno que o sistema de origem não confirmou em 30 dias vence (fica guardado, não é mais entregue).
      ...retornosVencidos(empresa).map(a => ({ tipo: 'retornos_vencidos', gravidade: 'media',
        mensagem: `${a.n} retorno(s) para ${a.nome} venceram sem confirmação (mais de 30 dias). Confira a integração desse sistema.`,
        link: `${B}/aplicacoes.html?id=${encodeURIComponent(a.id)}` })),
    ];
    res.json({
      canais: { total: canais.length, conectados: canais.filter(c => c.estado === 'conectado').length, com_problema: comProblema.length },
      mensagens_hoje: {
        enviadas: conta(`SELECT COUNT(*) AS n FROM mensagens WHERE ${doDia} AND estado IN ('enviada', 'entregue', 'lida')`, empresa, hoje),
        recebidas,
        falhas: falhasHoje,
        entregues: conta(`SELECT COUNT(*) AS n FROM mensagens WHERE ${doDia} AND estado IN ('entregue', 'lida')`, empresa, hoje),
      },
      ...(apiHoje ? { api_hoje: { pedidos: apiHoje.lotes, itens_aceitos: apiHoje.aceitos, itens_recusados: apiHoje.recusados } } : {}),
      fila: { aguardando: conta("SELECT COUNT(*) AS n FROM mensagens WHERE empresa_id = ? AND estado IN ('aceita', 'aguardando')", empresa), desconhecidas },
      tempo_medio_envio_ms: tempo === null ? null : Math.round(tempo),
      pendencias,
      atualizado_em: new Date().toISOString(),
    });
  });

  // ── Movimento do Painel: tudo o que aconteceu, numa lista só (mais recente primeiro) ──
  // Junta envios (qualquer origem, com o estado atual), recebimentos e eventos dos canais (log do
  // canal) e pedidos da API. Só metadados: contato mascarado, nunca o texto. Exige também
  // talk-mensagens (mesma regra de grupos do Histórico); pedidos da API só com talk-envios-api;
  // log de canal compartilhado só com talk-canais (como o Terminal). A análise fica em cada tela.
  const ORIGENS_MOVIMENTO = ['api', 'atendimento', 'teste_tela', 'automatica', 'recebida', 'canal'];
  const DIA_MS = 86_400_000;
  const QUEM_PADRAO = { teste_tela: 'Envio de teste', automatica: 'Automática', atendimento: 'Atendimento', api: 'API' };
  const GRAVIDADE_ESTADO = { falhou: 'erro', desconhecida: 'erro', entregue: 'ok', lida: 'ok', enviada: 'info' };
  const GRAVIDADE_LOG = { error: 'erro', warning: 'aviso', success: 'ok', received: 'info' };

  r.get('/painel/movimento', exigirRotina(ROTINAS.painel), exigir, (req, res) => {
    const q = req.query;
    const empresa = req.contexto.exigirEmpresa();
    // Período: AAAA-MM-DD (dia UTC, como o resto do Painel) ou data e hora ISO — a tela manda o
    // início e o fim do dia no fuso de quem olha, para não perder o fim da tarde no Brasil.
    const instante = (v, fimDoDia) => {
      const s = String(v);
      if (DATA.test(s)) return fimDoDia ? `${s}T23:59:59.999Z` : `${s}T00:00:00.000Z`;
      const t = Date.parse(s);
      if (Number.isNaN(t) || !/^\d{4}-\d{2}-\d{2}T/.test(s)) throw erro('requisicao_invalida', 'Período inválido.', { campos: { de: 'AAAA-MM-DD ou data e hora ISO' } });
      return new Date(t).toISOString();
    };
    const hoje = new Date().toISOString().slice(0, 10);
    const de = instante(q.de || hoje, false);
    const ate = instante(q.ate || hoje, true);
    if (ate < de) throw erro('requisicao_invalida', 'A data final é anterior à inicial.', { campos: { ate: 'Confira o período.' } });
    if ((Date.parse(ate) - Date.parse(de)) / DIA_MS > 7) throw erro('requisicao_invalida', 'Escolha um período de até 7 dias.', { campos: { ate: 'Até 7 dias.' } });
    const origem = q.origem ? String(q.origem) : '';
    if (origem && !ORIGENS_MOVIMENTO.includes(origem)) throw erro('requisicao_invalida', 'Origem inválida.', { campos: { origem: ORIGENS_MOVIMENTO.join(', ') } });
    const antes = q.antes ? String(q.antes) : null;
    if (antes && Number.isNaN(Date.parse(antes))) throw erro('requisicao_invalida', 'Cursor inválido.', { campos: { antes: 'Data e hora ISO.' } });
    const canalId = q.canal_id ? String(q.canal_id) : null;
    const problemas = q.apenas_problemas === '1' || q.apenas_problemas === 'true';
    const limite = Math.min(Math.max(Number.parseInt(q.limite, 10) || 50, 1), 100);
    const B = config.BASE_PATH;
    const periodo = (col, onde, p) => {
      onde.push(`${col} >= @de`, `${col} <= @ate`);
      Object.assign(p, { de, ate });
      if (antes) { onde.push(`${col} < @antes`); p.antes = antes; }
    };
    const itens = [];

    // 1) Envios: o estado atual de cada mensagem (a linha sobe quando o estado muda).
    if (!['recebida', 'canal'].includes(origem)) {
      const onde = ["m.empresa_id = @empresa", "m.direcao = 'saida'"];
      const p = { empresa, limite };
      filtroDeGrupos(req, onde, p);
      periodo('m.atualizada_em', onde, p);
      if (origem) { onde.push('m.origem = @origem'); p.origem = origem; }
      if (canalId) { onde.push('m.canal_id = @canal'); p.canal = canalId; }
      if (problemas) onde.push("m.estado IN ('falhou', 'desconhecida')");
      const linhas = db.prepare(`SELECT m.id, m.atualizada_em AS em, m.origem, m.estado, m.destino, m.tipo, m.canal_id, c.nome AS canal_nome,
          m.ultimo_erro, a.nome AS aplicacao_nome, ${repo.SQL_TOKEN_MODELO} AS token_modelo_nome, u.nome AS usuario_nome,
          (SELECT cw.nome FROM conversas_whatsapp cw WHERE cw.empresa_id = m.empresa_id AND cw.tipo = 'grupo' AND cw.grupo_ref = m.destino) AS grupo_nome
        FROM mensagens m JOIN canais c ON c.id = m.canal_id LEFT JOIN aplicacoes a ON a.id = m.aplicacao_id LEFT JOIN usuarios u ON u.id = m.usuario_id
        WHERE ${onde.join(' AND ')} ORDER BY m.atualizada_em DESC, m.id DESC LIMIT @limite`).all(p);
      for (const m of linhas) {
        itens.push({
          id: `msg:${m.id}`, em: m.em, tipo: 'envio', origem: m.origem, canal: { id: m.canal_id, nome: m.canal_nome },
          quem: m.aplicacao_nome || m.token_modelo_nome || m.usuario_nome || QUEM_PADRAO[m.origem] || m.origem,
          para: m.grupo_nome ? `Grupo ${m.grupo_nome}` : telefone.mascarar(m.destino),
          situacao: m.estado, gravidade: GRAVIDADE_ESTADO[m.estado] || 'info',
          resumo: m.estado === 'falhou' && m.ultimo_erro ? `Envio (${m.tipo}) falhou: ${String(m.ultimo_erro).slice(0, 160)}` : `Envio (${m.tipo})`,
          link: `${B}/mensagens.html?id=${encodeURIComponent(m.id)}`,
        });
      }
    }

    // 2) Log dos canais: mensagens recebidas (número mascarado, sem texto) e conexão/erros.
    const tiposLog = origem === 'recebida' ? ['received'] : origem === 'canal' ? ['error', 'warning', 'success']
      : origem ? [] : problemas ? ['error', 'warning'] : ['received', 'error', 'warning', 'success'];
    if (tiposLog.length) {
      const canaisSql = req.rotinas.includes(ROTINAS.canais) ? SQL_VISIVEIS : 'SELECT c.* FROM canais c WHERE c.empresa_dona_id = @empresa_id';
      const onde = [`l.canal_id IN (SELECT id FROM (${canaisSql}))`, `l.tipo IN (${tiposLog.map((_, i) => `@t${i}`).join(', ')})`];
      const p = { empresa_id: empresa, limite };
      tiposLog.forEach((t, i) => { p[`t${i}`] = t; });
      periodo('l.em', onde, p);
      if (canalId) { onde.push('l.canal_id = @canal'); p.canal = canalId; }
      const linhas = db.prepare(`SELECT l.id, l.em, l.tipo, l.mensagem, l.canal_id, c.nome AS canal_nome FROM canal_log l JOIN canais c ON c.id = l.canal_id
        WHERE ${onde.join(' AND ')} ORDER BY l.em DESC, l.id DESC LIMIT @limite`).all(p);
      const verCanal = req.rotinas.includes(ROTINAS.canais);
      for (const l of linhas) {
        const recebida = l.tipo === 'received';
        itens.push({
          id: `log:${l.id}`, em: l.em, tipo: recebida ? 'recebida' : 'canal', origem: recebida ? 'recebida' : 'canal',
          canal: { id: l.canal_id, nome: l.canal_nome }, quem: null, para: null,
          situacao: recebida ? 'recebida' : l.tipo, gravidade: GRAVIDADE_LOG[l.tipo] || 'info', resumo: l.mensagem,
          link: verCanal ? `${B}/canais.html?id=${encodeURIComponent(l.canal_id)}` : null,
        });
      }
    }

    // 3) Pedidos recebidos pela API (lotes), com quem enviou e quantos itens foram aceitos/recusados.
    if (req.rotinas.includes(ROTINAS.envios_api) && (!origem || origem === 'api') && !canalId) {
      const onde = ['l.empresa_id = @empresa'];
      const p = { empresa, limite };
      periodo('l.criado_em', onde, p);
      if (problemas) onde.push('l.itens_recusados > 0');
      const linhas = db.prepare(`SELECT l.id, l.criado_em AS em, l.referencia_lote, l.itens_total, l.itens_aceitos, l.itens_recusados,
          COALESCE(a.nome, (SELECT md.codigo || ' · ' || t.apelido FROM modelo_tokens t JOIN modelos_mensagem md ON md.id = t.modelo_id WHERE t.id = l.modelo_token_id),
            (SELECT 'Teste pela tela · ' || u.nome FROM usuarios u WHERE u.id = l.teste_usuario_id)) AS quem_nome
        FROM lotes l LEFT JOIN aplicacoes a ON a.id = l.aplicacao_id
        WHERE ${onde.join(' AND ')} ORDER BY l.criado_em DESC, l.id DESC LIMIT @limite`).all(p);
      for (const l of linhas) {
        const situacao = l.itens_recusados === 0 ? 'aceito' : l.itens_aceitos === 0 ? 'recusado' : 'parcial';
        itens.push({
          id: `lote:${l.id}`, em: l.em, tipo: 'lote', origem: 'api', canal: null, quem: l.quem_nome || 'API', para: null,
          situacao, gravidade: situacao === 'aceito' ? 'ok' : situacao === 'parcial' ? 'aviso' : 'erro',
          resumo: `Pedido pela API${l.referencia_lote ? ` ${l.referencia_lote}` : ''}: ${l.itens_aceitos} aceito(s), ${l.itens_recusados} recusado(s)`,
          link: `${B}/envios-api.html?id=${encodeURIComponent(l.id)}`,
        });
      }
    }

    itens.sort((x, y) => (x.em < y.em ? 1 : x.em > y.em ? -1 : 0));
    const pagina = itens.slice(0, limite);
    // Mais itens: alguma fonte encheu o limite ou a junção passou dele (cursor = hora do último).
    const mais = itens.length > limite || pagina.length === limite;
    res.json({ itens: pagina, proximo: mais && pagina.length ? pagina[pagina.length - 1].em : null, de, ate, atualizado_em: new Date().toISOString() });
  });

  r.use(middlewareErros(log));
  return r;
}

module.exports = { criarRotasMensagens };
