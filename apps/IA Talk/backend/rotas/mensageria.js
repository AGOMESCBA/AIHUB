'use strict';

// Mensageria — rotas da tela (prefixo /api/admin) — J2A Consultoria. Contrato: docs/contratos.md §17.
//  - Modelos de mensagem (rotina talk-modelos): cadastro com versões imutáveis e prévia sem envio.
//  - Envios por API (rotina talk-envios-api): lotes recebidos, com o conteúdo montado e os estados.
//  - Tokens do modelo (rotina talk-modelos): um por sistema que usa o modelo, com apelido.
//  - Grupos na API (rotina talk-canais): liberação do grupo corporativo para a API e o código dele.
// Empresa sempre da sessão (escopo); registro de outra empresa responde 404. Toda alteração é auditada
// (resumo sem conteúdo de mensagem nem número completo).

const crypto = require('crypto');
const express = require('express');
const { erro, corpoErro } = require('../erros');
const { novoId, agora } = require('../ids');
const auditoria = require('../repositorios/auditoria');
const { escopo } = require('../repositorios/base');
const { ROTINAS } = require('../acesso/papeis');
const { exigirRotina, ipDe } = require('../acesso/middleware');
const { lerPaginacao, montarPagina } = require('../paginacao');
const modelos = require('../lib/modelos-mensagem');
const lotes = require('../mensageria/lotes');
const telefone = require('../seguranca/telefone');
const tokensModelo = require('../acesso/tokens-modelo');
const { PRONTOS, pronto } = require('../mensageria/modelos-prontos');
const listasDestinatarios = require('../mensageria/listas-destinatarios');

const CODIGO_GRUPO = /^[a-z0-9][a-z0-9_-]{1,59}$/;
const VERSOES_GUARDADAS = 10;   // versões de um modelo mantidas na base; as mais antigas saem ao salvar uma nova
const campos = (mapa) => erro('requisicao_invalida', 'Confira os campos destacados.', { campos: mapa });

function criarRotasMensageria({ db, despachante = null }) {
  const r = express.Router();
  const auditar = (req, acao, alvoTipo, alvoId, resumo) => auditoria.registrar(db, req.contexto, { acao, alvoTipo, alvoId, resumo, ip: ipDe(req) });
  const nomeUsuario = (id) => (id ? db.prepare('SELECT nome FROM usuarios WHERE id = ?').get(id)?.nome || null : null);

  // Listas exigem permissão própria e sempre pertencem à empresa da sessão.
  const exigirListas = exigirRotina(ROTINAS.listas_destinatarios);
  r.get('/listas-destinatarios/opcoes', exigirListas, (req,res) => res.json({usuarios:listasDestinatarios.opcoes(db,req.contexto)}));
  r.get('/listas-destinatarios', exigirListas, (req,res) => res.json({itens:listasDestinatarios.listar(db,req.contexto)}));
  r.get('/listas-destinatarios/:id', exigirListas, (req,res) => res.json(listasDestinatarios.obter(db,req.contexto,String(req.params.id))));
  r.post('/listas-destinatarios', exigirListas, (req,res) => {
    const lista=listasDestinatarios.salvar(db,req.contexto,null,req.body);
    auditar(req,'lista.criada','lista',lista.id,`Lista de destinatários criada: ${lista.nome}`); res.status(201).json(lista);
  });
  r.put('/listas-destinatarios/:id', exigirListas, (req,res) => {
    const lista=listasDestinatarios.salvar(db,req.contexto,String(req.params.id),req.body);
    auditar(req,'lista.alterada','lista',lista.id,`Lista de destinatários alterada: ${lista.nome}`); res.json(lista);
  });

  // Canais institucionais da empresa (modelo nunca usa número individual: a API não envia por ele).
  const canaisInstitucionais = (empresaId) => db.prepare(`SELECT c.id, c.nome, c.numero, c.estado, c.envio_modo, c.uso FROM canais c
      WHERE COALESCE(c.tipo_numero, 'institucional') = 'institucional'
        AND (c.empresa_dona_id = ? OR EXISTS (SELECT 1 FROM canal_empresas ce WHERE ce.canal_id = c.id AND ce.empresa_id = ?))
      ORDER BY c.nome`).all(empresaId, empresaId)
    .map(c => ({ id: c.id, nome: c.nome, numero_mascarado: c.numero ? telefone.mascarar(c.numero) : null, estado: c.estado, envio_modo: c.envio_modo, uso: c.uso }));

  // ════════════════════════ Modelos de mensagem ════════════════════════
  const exigirModelos = exigirRotina(ROTINAS.modelos);

  function modeloPublico(m) {
    const canal = db.prepare('SELECT id, nome FROM canais WHERE id = ?').get(m.canal_id);
    return {
      id: m.id, codigo: m.codigo, nome: m.nome, descricao: m.descricao, situacao: m.situacao,
      canal: canal ? { id: canal.id, nome: canal.nome } : { id: m.canal_id, nome: null },
      texto: m.texto, variaveis: JSON.parse(m.variaveis || '[]'), versao: m.versao,
      criado_em: m.criado_em, atualizado_em: m.atualizado_em, atualizado_por: nomeUsuario(m.atualizado_por),
    };
  }
  const acharModelo = (req, id) => {
    const m = escopo(db, req.contexto).um('SELECT * FROM modelos_mensagem WHERE empresa_id = @empresa_id AND id = @id', { id: String(id) });
    if (!m) throw erro('nao_encontrado', 'Modelo não encontrado.');
    return m;
  };
  const conferirCanal = (req, canalId) => {
    if (!canaisInstitucionais(req.contexto.exigirEmpresa()).some(c => c.id === canalId)) {
      throw campos({ canal_id: 'Escolha um número institucional desta empresa.' });
    }
  };
  const lerTextoCurto = (v, max, rotulo, obrigatorio) => {
    if (v === undefined || v === null || v === '') { if (obrigatorio) throw campos({ [rotulo]: 'Obrigatório.' }); return null; }
    if (typeof v !== 'string' || v.trim().length > max) throw campos({ [rotulo]: `Use texto de até ${max} caracteres.` });
    return v.trim();
  };

  r.get('/modelos/opcoes', exigirModelos, (req, res) => res.json({
    canais: canaisInstitucionais(req.contexto.exigirEmpresa()),
    limites: { texto: modelos.TEXTO_MAXIMO, valor: modelos.VALOR_MAXIMO, variaveis: modelos.VARIAVEIS_MAXIMAS },
    se_vazia: modelos.SE_VAZIA,
    // Catálogo da publicação (mensageria/modelos-prontos.js); ja_criado: a empresa já tem um modelo com o código.
    prontos: PRONTOS.map(p => ({ ...p, ja_criado: !!db.prepare('SELECT 1 FROM modelos_mensagem WHERE empresa_id = ? AND codigo = ?').get(req.contexto.exigirEmpresa(), p.codigo) })),
  }));

  r.get('/modelos', exigirModelos, (req, res) => {
    const termo = String(req.query.busca || '').trim().toLowerCase();
    const itens = escopo(db, req.contexto).todos('SELECT * FROM modelos_mensagem WHERE empresa_id = @empresa_id ORDER BY nome, codigo')
      .filter(m => !req.query.situacao || m.situacao === req.query.situacao)
      .filter(m => !termo || [m.codigo, m.nome, m.descricao].some(x => String(x || '').toLowerCase().includes(termo)))
      .map(modeloPublico);
    res.json({ itens, proximo_cursor: null });
  });

  r.get('/modelos/:id', exigirModelos, (req, res) => {
    const m = acharModelo(req, req.params.id);
    const versoes = db.prepare('SELECT versao, canal_id, texto, variaveis, criado_por, criado_em FROM modelo_versoes WHERE modelo_id = ? ORDER BY versao DESC').all(m.id)
      .map(v => ({ versao: v.versao, canal_id: v.canal_id, texto: v.texto, variaveis: JSON.parse(v.variaveis), criado_em: v.criado_em, criado_por: nomeUsuario(v.criado_por) }));
    res.json({ ...modeloPublico(m), versoes });
  });

  // Exclui apenas modelos sem vínculos ou envios registrados no Talk; não altera outros sistemas.
  r.delete('/modelos/:id', exigirModelos, (req, res, next) => {
    try { db.transaction(() => {
      const m = acharModelo(req, req.params.id);
      if (db.prepare('SELECT 1 FROM modelo_tokens WHERE empresa_id=? AND modelo_id=? LIMIT 1').get(m.empresa_id,m.id))
        throw erro('conflito','Este modelo possui tokens registrados e não pode ser excluído. Inative-o se não for mais necessário.');
      if (db.prepare('SELECT 1 FROM lote_itens WHERE empresa_id=? AND modelo_id=? LIMIT 1').get(m.empresa_id,m.id))
        throw erro('conflito','Este modelo possui envios registrados e não pode ser excluído. Inative-o para preservar o histórico.');
      if (db.prepare('SELECT 1 FROM grupo_api_autorizacoes WHERE empresa_id=? AND modelo_id=? LIMIT 1').get(m.empresa_id,m.id))
        throw erro('conflito','Este modelo possui autorizações de grupos registradas e não pode ser excluído. Inative-o para preservar o histórico.');
      db.prepare('DELETE FROM modelos_mensagem WHERE empresa_id=? AND id=?').run(m.empresa_id,m.id);
      auditar(req,'modelo.excluido','modelo',m.id,`Excluiu o modelo ${m.codigo} sem vínculos registrados`);
    }).immediate();
    res.status(204).end();
    } catch (e) { if(e.codigo && e.status) return res.status(e.status).json(corpoErro(e)); return next(e); }
  });

  // "Enviar teste" da Prévia (sempre disponível para quem tem Modelos — decisão do usuário): o modelo SALVO, pelo mesmo caminho da API (lotes.receberLote, regras do token do
  // modelo), sem token — vale a sessão. Fica em Envios por API ("Teste pela tela · usuário") e na auditoria.
  // Responde sempre 200 com { ok, resultado | erro }: o IIS da produção troca o corpo dos 4xx pela página
  // "Bad Request" e o motivo da recusa se perderia.
  const testesRecentes = new Map(); // usuário → horários (ms) dos testes no último minuto
  const TESTES_POR_MINUTO = 10;
  r.post('/modelos/:id/enviar-teste', exigirModelos, (req, res, next) => (async () => {
    const m = acharModelo(req, req.params.id);
    const usuario = req.contexto.usuarioId;
    const agoraMs = Date.now();
    const recentes = (testesRecentes.get(usuario) || []).filter(t => agoraMs - t < 60_000);
    if (recentes.length >= TESTES_POR_MINUTO) {
      return res.json({ ok: false, http: 429, resultado: lotes.respostaDeErro({ codigo: 'limite_excedido', mensagem: `Limite de ${TESTES_POR_MINUTO} testes por minuto. Aguarde um pouco.`, repetir: 'tentar_depois' }) });
    }
    testesRecentes.set(usuario, [...recentes, agoraMs]);
    const b = req.body || {};
    const ref = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 128) : undefined);
    const item = { modelo: m.codigo, destino: b.destino, variaveis: b.variaveis ?? {} };
    if (ref(b.id_mensagem)) item.id_mensagem = ref(b.id_mensagem);
    const corpo = { mensagens: [item] };
    if (ref(b.desc_lote)) corpo.desc_lote = ref(b.desc_lote);
    const app = { aplicacaoId: null, modeloTokenId: null, testeUsuarioId: usuario, modeloId: m.id, modeloCodigo: m.codigo, empresaId: m.empresa_id, quem: null };
    const destinoTxt = b.destino?.tipo === 'grupo' ? `grupo ${String(b.destino.codigo || b.destino.id || '').slice(0, 60)}` : `telefone ${telefone.mascarar(String(b.destino?.numero || ''))}`;
    try {
      const r2 = await lotes.receberLote(db, app, { corpo, chave: `tela-${crypto.randomBytes(12).toString('base64url')}` });
      setImmediate(() => despachante?.acordar());
      auditar(req, 'modelo.teste_enviado', 'modelo', m.id, `Enviou teste do modelo ${m.codigo} (versão ${m.versao}) para ${destinoTxt}: ${r2.corpo.resumo.aceitos ? 'aceito' : 'recusado'}`);
      res.json({ ok: true, http: r2.status, resultado: r2.corpo });
    } catch (e) {
      if (e?.name !== 'ErroTalk') throw e;
      auditar(req, 'modelo.teste_enviado', 'modelo', m.id, `Teste do modelo ${m.codigo} para ${destinoTxt} recusado: ${e.codigo}`);
      // Mesmo corpo que o sistema de origem receberia da API (estrutura única do POST /v1/lotes).
      res.json({ ok: false, http: e.status, resultado: lotes.respostaDeErro(corpoErro(e, { comRepetir: true }).erro, corpo) });
    }
  })().catch(next));

  // Prévia sem salvar nem enviar: valores informados; na falta, o exemplo da variável.
  r.post('/modelos/previa', exigirModelos, (req, res) => {
    const b = req.body || {};
    const md = modelos.validarModelo({ texto: b.texto, variaveis: b.variaveis });
    res.json({ texto: modelos.previa(md, b.valores || {}) });
  });

  // { pronto: "msg_se_chamado", canal_id } cria a partir do catálogo; campos enviados junto substituem os do catálogo.
  r.post('/modelos', exigirModelos, (req, res) => {
    let b = req.body || {};
    const empresaId = req.contexto.exigirEmpresa();
    let criarCopia = false;
    if (b.pronto !== undefined) {
      const base = pronto(String(b.pronto));
      if (!base) throw campos({ pronto: 'Modelo pronto não encontrado.' });
      const { pronto: _p, ...resto } = b;
      b = { ...base, variaveis: base.variaveis.map(v => ({ ...v })), ...resto };
      criarCopia = !Object.prototype.hasOwnProperty.call(resto, 'codigo');
    } else if (b.copiar_de !== undefined) {
      const origem = acharModelo(req, String(b.copiar_de));
      b = { codigo: origem.codigo, nome: origem.nome, descricao: origem.descricao, canal_id: origem.canal_id, texto: origem.texto, variaveis: JSON.parse(origem.variaveis) };
      criarCopia = true;
    }
    if (criarCopia && db.prepare('SELECT 1 FROM modelos_mensagem WHERE empresa_id = ? AND codigo = ?').get(empresaId, b.codigo)) {
      const base = b.codigo;
      let numero = 2, codigo;
      do { const sufixo = `_${numero++}`; codigo = `${base.slice(0, 60 - sufixo.length)}${sufixo}`; } while (db.prepare('SELECT 1 FROM modelos_mensagem WHERE empresa_id = ? AND codigo = ?').get(empresaId, codigo));
      b.codigo = codigo;
      b.nome = `${String(b.nome).slice(0, 105)} (cópia ${numero - 1})`;
    }
    const md = modelos.validarModelo({ codigo: b.codigo, texto: b.texto, variaveis: b.variaveis }, { exigirCodigo: true });
    const nome = lerTextoCurto(b.nome, 120, 'nome', true);
    const descricao = lerTextoCurto(b.descricao, 500, 'descricao', false);
    conferirCanal(req, b.canal_id);
    if (db.prepare('SELECT 1 FROM modelos_mensagem WHERE empresa_id = ? AND codigo = ?').get(empresaId, b.codigo)) {
      throw erro('conflito', 'Já existe um modelo com este código.', { campos: { codigo: 'Código em uso nesta empresa.' } });
    }
    const id = novoId('modelo');
    const t = agora();
    const vars = JSON.stringify(md.variaveis);
    db.transaction(() => {
      db.prepare(`INSERT INTO modelos_mensagem (id, empresa_id, codigo, nome, descricao, situacao, canal_id, texto, variaveis, versao, criado_por, criado_em, atualizado_por, atualizado_em)
        VALUES (?, ?, ?, ?, ?, 'ativo', ?, ?, ?, 1, ?, ?, ?, ?)`).run(id, empresaId, b.codigo, nome, descricao, b.canal_id, md.texto, vars, req.contexto.usuarioId, t, req.contexto.usuarioId, t);
      db.prepare('INSERT INTO modelo_versoes (modelo_id, versao, canal_id, texto, variaveis, criado_por, criado_em) VALUES (?, 1, ?, ?, ?, ?, ?)')
        .run(id, b.canal_id, md.texto, vars, req.contexto.usuarioId, t);
    })();
    auditar(req, 'modelo.criado', 'modelo', id, `Cadastrou o modelo ${b.codigo} (versão 1)`);
    res.status(201).json(modeloPublico(acharModelo(req, id)));
  });

  // O código não muda (os sistemas de origem dependem dele). Texto, variáveis ou canal novos = nova versão.
  r.put('/modelos/:id', exigirModelos, (req, res) => {
    const m = acharModelo(req, req.params.id);
    const b = req.body || {};
    if (b.codigo !== undefined && b.codigo !== m.codigo) throw campos({ codigo: 'O código não pode ser alterado: crie outro modelo.' });
    if (b.situacao !== undefined && !['ativo', 'inativo'].includes(b.situacao)) throw campos({ situacao: 'Use ativo ou inativo.' });
    const md = modelos.validarModelo({ texto: b.texto ?? m.texto, variaveis: b.variaveis ?? JSON.parse(m.variaveis) });
    const canalId = b.canal_id ?? m.canal_id;
    if (canalId !== m.canal_id) conferirCanal(req, canalId);
    const nome = b.nome === undefined ? m.nome : lerTextoCurto(b.nome, 120, 'nome', true);
    const descricao = b.descricao === undefined ? m.descricao : lerTextoCurto(b.descricao, 500, 'descricao', false);
    const vars = JSON.stringify(md.variaveis);
    const novaVersao = md.texto !== m.texto || vars !== m.variaveis || canalId !== m.canal_id;
    const versao = novaVersao ? m.versao + 1 : m.versao;
    const t = agora();
    let apagadas = 0;
    db.transaction(() => {
      db.prepare(`UPDATE modelos_mensagem SET nome = ?, descricao = ?, situacao = ?, canal_id = ?, texto = ?, variaveis = ?, versao = ?, atualizado_por = ?, atualizado_em = ?
        WHERE id = ? AND empresa_id = ?`).run(nome, descricao, b.situacao ?? m.situacao, canalId, md.texto, vars, versao, req.contexto.usuarioId, t, m.id, m.empresa_id);
      if (novaVersao) {
        db.prepare('INSERT INTO modelo_versoes (modelo_id, versao, canal_id, texto, variaveis, criado_por, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(m.id, versao, canalId, md.texto, vars, req.contexto.usuarioId, t);
        // Guarda só as últimas VERSOES_GUARDADAS (decisão do usuário). O envio não depende delas:
        // lote_itens guarda o texto montado e o número da versão, sem chave estrangeira.
        apagadas = db.prepare('DELETE FROM modelo_versoes WHERE modelo_id = ? AND versao <= ?').run(m.id, versao - VERSOES_GUARDADAS).changes;
      }
    })();
    const mudou = [novaVersao && `versão ${m.versao} → ${versao}`, apagadas > 0 && `${apagadas} versão(ões) antiga(s) apagada(s), ficam as ${VERSOES_GUARDADAS} últimas`, (b.situacao && b.situacao !== m.situacao) && `situação ${m.situacao} → ${b.situacao}`,
      nome !== m.nome && 'nome', descricao !== m.descricao && 'descrição'].filter(Boolean);
    auditar(req, 'modelo.alterado', 'modelo', m.id, `Alterou o modelo ${m.codigo}: ${mudou.join(', ') || 'sem mudança'}`);
    res.json(modeloPublico(acharModelo(req, m.id)));
  });

  // Tokens próprios do modelo (§17.1): vários por modelo, um por sistema, identificados pelo apelido.
  const tokenPublico = (t) => ({ id: t.id, apelido: t.apelido, prefixo: t.prefixo, criado_em: t.criado_em, criado_por: nomeUsuario(t.criado_por),
    ultimo_uso_em: t.ultimo_uso_em, revogado_em: t.revogado_em,
    // Olhinho: só token ativo com cópia cifrada (gerado a partir da migração 23).
    pode_ver: !t.revogado_em && (t.pode_ver ?? !!t.token_cifrado) });

  r.get('/modelos/:id/tokens', exigirModelos, (req, res) => {
    const m = acharModelo(req, req.params.id);
    res.json({ itens: db.prepare('SELECT * FROM modelo_tokens WHERE modelo_id = ? AND empresa_id = ? ORDER BY revogado_em IS NOT NULL, criado_em DESC').all(m.id, m.empresa_id).map(tokenPublico) });
  });

  r.post('/modelos/:id/tokens', exigirModelos, (req, res) => {
    const m = acharModelo(req, req.params.id);
    const apelido = lerTextoCurto(req.body?.apelido, 60, 'apelido', true);
    if (db.prepare('SELECT 1 FROM modelo_tokens WHERE modelo_id = ? AND apelido = ? AND revogado_em IS NULL').get(m.id, apelido)) {
      throw erro('conflito', 'Já existe um token ativo com este apelido neste modelo.', { campos: { apelido: 'Apelido em uso.' } });
    }
    const { token, registro } = tokensModelo.gerar(db, { modeloId: m.id, empresaId: m.empresa_id, apelido, usuarioId: req.contexto.usuarioId });
    auditar(req, 'modelo.token_gerado', 'modelo', m.id, `Gerou o token ${registro.prefixo}… (${apelido}) do modelo ${m.codigo}`);
    // Token completo nesta resposta; depois, só pelo olhinho (revelar), que fica na auditoria.
    res.status(201).json({ token, registro: tokenPublico({ ...registro, criado_por: req.contexto.usuarioId }), aviso: 'Copie o token e entregue-o por um canal seguro. Para ver de novo, use o olho na lista de tokens.' });
  });

  // Olhinho da tela: devolve o token completo e registra quem viu.
  r.post('/modelos/:id/tokens/:tokenId/revelar', exigirModelos, (req, res) => {
    const m = acharModelo(req, req.params.id);
    const t = db.prepare('SELECT id, apelido, prefixo FROM modelo_tokens WHERE id = ? AND modelo_id = ? AND empresa_id = ?').get(String(req.params.tokenId), m.id, m.empresa_id);
    if (!t) throw erro('nao_encontrado', 'Token não encontrado.');
    const token = tokensModelo.revelar(db, { modeloId: m.id, empresaId: m.empresa_id, tokenId: t.id });
    if (!token) throw erro('conflito', 'Este token não pode ser exibido: está revogado ou foi gerado antes desta versão. Gere um novo e revogue este.');
    auditar(req, 'modelo.token_visualizado', 'modelo', m.id, `Viu o token ${t.prefixo}… (${t.apelido}) do modelo ${m.codigo}`);
    res.set('Cache-Control', 'no-store');
    res.json({ token });
  });

  r.delete('/modelos/:id/tokens/:tokenId', exigirModelos, (req, res) => {
    const m = acharModelo(req, req.params.id);
    const t = db.prepare('SELECT * FROM modelo_tokens WHERE id = ? AND modelo_id = ? AND empresa_id = ?').get(String(req.params.tokenId), m.id, m.empresa_id);
    if (!t) throw erro('nao_encontrado', 'Token não encontrado.');
    if (!t.revogado_em) {
      db.prepare('UPDATE modelo_tokens SET revogado_em = ?, revogado_por = ? WHERE id = ?').run(agora(), req.contexto.usuarioId, t.id);
      auditar(req, 'modelo.token_revogado', 'modelo', m.id, `Revogou o token ${t.prefixo}… (${t.apelido}) do modelo ${m.codigo}`);
    }
    res.json({ ok: true });
  });

  // ════════════════════════ Envios por API (lotes) ════════════════════════
  const exigirEnvios = exigirRotina(ROTINAS.envios_api);
  // Quem enviou: aplicação (token geral), "modelo · apelido" (token do modelo) ou "Teste pela tela · usuário".
  const SQL_QUEM = `CASE WHEN l.aplicacao_id IS NOT NULL THEN a.nome
      WHEN l.modelo_token_id IS NOT NULL THEN (SELECT m.codigo || ' · ' || t.apelido FROM modelo_tokens t
      JOIN modelos_mensagem m ON m.id = t.modelo_id WHERE t.id = l.modelo_token_id)
      WHEN l.teste_usuario_id IS NOT NULL THEN 'Teste pela tela · ' || COALESCE((SELECT u.nome FROM usuarios u WHERE u.id = l.teste_usuario_id), 'usuário removido') END`;
  const quemPublico = (l) => (l.aplicacao_id ? { tipo: 'aplicacao', id: l.aplicacao_id, nome: l.quem_nome }
    : l.modelo_token_id ? { tipo: 'token_modelo', id: l.modelo_token_id, nome: l.quem_nome }
    : l.teste_usuario_id ? { tipo: 'teste_tela', id: null, nome: l.quem_nome } : null);

  r.get('/lotes', exigirEnvios, (req, res) => {
    const { limite, cursor } = lerPaginacao(req.query);
    const onde = ['l.empresa_id = @empresa_id'];
    const p = {};
    if (req.query.aplicacao) { onde.push('l.aplicacao_id = @app'); p.app = String(req.query.aplicacao); }
    if (req.query.de) { onde.push('l.criado_em >= @de'); p.de = String(req.query.de); }
    if (req.query.ate) { onde.push('l.criado_em <= @ate'); p.ate = String(req.query.ate); }
    if (req.query.desc_lote) { onde.push('l.referencia_lote = @rl'); p.rl = String(req.query.desc_lote); }
    if (req.query.id_mensagem) {
      onde.push('EXISTS (SELECT 1 FROM lote_itens i WHERE i.lote_id = l.id AND i.referencia_externa = @ref)');
      p.ref = String(req.query.id_mensagem);
    }
    if (cursor) { onde.push('(l.criado_em < @ca OR (l.criado_em = @ca AND l.id < @ci))'); p.ca = String(cursor.a); p.ci = String(cursor.i); }
    const linhas = escopo(db, req.contexto).todos(`SELECT l.*, ${SQL_QUEM} AS quem_nome,
        (SELECT COUNT(*) FROM mensagens m JOIN lote_itens i ON i.id = m.lote_item_id WHERE i.lote_id = l.id AND m.estado IN ('aceita', 'aguardando', 'encaminhada')) AS envios_pendentes,
        (SELECT COUNT(*) FROM mensagens m JOIN lote_itens i ON i.id = m.lote_item_id WHERE i.lote_id = l.id AND m.estado IN ('falhou', 'desconhecida')) AS envios_com_problema,
        (SELECT COUNT(*) FROM mensagens m JOIN lote_itens i ON i.id = m.lote_item_id WHERE i.lote_id = l.id) AS envios_total
      FROM lotes l LEFT JOIN aplicacoes a ON a.id = l.aplicacao_id WHERE ${onde.join(' AND ')}
      ORDER BY l.criado_em DESC, l.id DESC LIMIT ${limite + 1}`, p);
    res.json(montarPagina(linhas.map(l => ({
      id: l.id, criado_em: l.criado_em, desc_lote: l.referencia_lote, enviado_por: quemPublico(l),
      resumo: { itens: l.itens_total, aceitos: l.itens_aceitos, recusados: l.itens_recusados },
      envios: { total: l.envios_total, pendentes: l.envios_pendentes, com_problema: l.envios_com_problema },
    })), { limite, cursorDoUltimo: (u) => ({ a: u.criado_em, i: u.id }) }));
  });

  r.get('/lotes/:id', exigirEnvios, (req, res) => {
    const lote = escopo(db, req.contexto).um(`SELECT l.*, ${SQL_QUEM} AS quem_nome FROM lotes l LEFT JOIN aplicacoes a ON a.id = l.aplicacao_id
      WHERE l.empresa_id = @empresa_id AND l.id = @id`, { id: String(req.params.id) });
    if (!lote) throw erro('nao_encontrado', 'Lote não encontrado.');
    res.json({ ...lotes.detalheDoLote(db, lote, { comConteudo: true }), enviado_por: quemPublico(lote) });
  });

  // ════════════════════════ Grupos na API (rotina talk-canais) ════════════════════════
  // Liberação e código ficam no próprio grupo corporativo (§17.4) e valem como chave geral; além
  // dela, cada aplicação (token geral) ou modelo (tokens do modelo) precisa estar autorizado no grupo.
  // Nada é autorizado sozinho; revogar vale também para o que já foi aceito e ainda não saiu.
  const exigirCanais = exigirRotina(ROTINAS.canais);
  const acharGrupo = (req, id) => {
    const g = escopo(db, req.contexto).um(`SELECT * FROM conversas_whatsapp WHERE empresa_id = @empresa_id AND id = @id
      AND tipo = 'grupo' AND importacao = 'corporativa'`, { id: String(id) });
    if (!g) throw erro('nao_encontrado', 'Grupo não encontrado.');
    return g;
  };
  // Autorizações ativas do grupo, com o nome da aplicação ou o código/nome do modelo.
  const autorizacoesDoGrupo = (g) => db.prepare(`SELECT ga.id, ga.aplicacao_id, ga.modelo_id, ga.concedida_em, ga.concedida_por,
        a.nome AS app_nome, a.situacao AS app_situacao, m.codigo AS modelo_codigo, m.nome AS modelo_nome, m.situacao AS modelo_situacao
      FROM grupo_api_autorizacoes ga LEFT JOIN aplicacoes a ON a.id = ga.aplicacao_id LEFT JOIN modelos_mensagem m ON m.id = ga.modelo_id
     WHERE ga.conversa_whatsapp_id = ? AND ga.empresa_id = ? AND ga.revogada_em IS NULL ORDER BY ga.concedida_em`).all(g.id, g.empresa_id)
    .map(x => (x.aplicacao_id
      ? { id: x.id, tipo: 'aplicacao', alvo_id: x.aplicacao_id, nome: x.app_nome, situacao: x.app_situacao, concedida_em: x.concedida_em, concedida_por: nomeUsuario(x.concedida_por) }
      : { id: x.id, tipo: 'modelo', alvo_id: x.modelo_id, nome: `${x.modelo_codigo} · ${x.modelo_nome}`, situacao: x.modelo_situacao, concedida_em: x.concedida_em, concedida_por: nomeUsuario(x.concedida_por) }));
  // Números institucionais da empresa ligados ao grupo, com o que importa para a API: estar no grupo
  // (participa e observa) e o modo de envio do canal (grupo só recebe pela API com "qualquer número").
  const canaisDoGrupo = (g) => db.prepare(`SELECT c.id, c.nome, c.envio_modo, cc.participa, cc.observa FROM conversa_canais cc
      JOIN canais c ON c.id = cc.canal_id
     WHERE cc.conversa_whatsapp_id = ? AND COALESCE(c.tipo_numero, 'institucional') = 'institucional'
       AND (c.empresa_dona_id = ? OR c.id IN (SELECT canal_id FROM canal_empresas WHERE empresa_id = ?)) ORDER BY c.nome`)
    .all(g.id, g.empresa_id, g.empresa_id)
    .map(c => ({ id: c.id, nome: c.nome, no_grupo: !!(c.participa && c.observa), envio_modo: c.envio_modo }));

  // O que impede o grupo de receber pela API por um canal (mesmas regras do aceite e do despacho:
  // grupoLiberadoParaApi e mensagens/servico.js). Lista vazia = pronto.
  const PENDENCIA_TEXTO = {
    grupo_inativo: 'Grupo desativado no IA Talk.',
    sem_codigo: 'Grupo sem código na API.',
    envios_pausados: 'Envios pela API pausados neste grupo.',
    canal_fora_do_grupo: 'O número que envia não está no grupo.',
    canal_envio_desligado: 'Envio desligado no número.',
    canal_em_teste: 'Número em modo de teste: grupo não recebe pela API.',
  };
  function pendenciasDoGrupo(g, canalId) {
    const p = [];
    if (g.situacao !== 'ativa') p.push('grupo_inativo');
    if (!g.codigo_integracao) p.push('sem_codigo');
    if (!g.api_liberado) p.push('envios_pausados');
    if (canalId) {
      const c = canaisDoGrupo(g).find(x => x.id === canalId);
      if (!c || !c.no_grupo) p.push('canal_fora_do_grupo');
      const canal = db.prepare('SELECT envio_modo FROM canais WHERE id = ?').get(canalId);
      if (canal?.envio_modo === 'desligado') p.push('canal_envio_desligado');
      else if (canal && canal.envio_modo !== 'qualquer') p.push('canal_em_teste');
    }
    return p.map(codigo => ({ codigo, mensagem: PENDENCIA_TEXTO[codigo] }));
  }

  const grupoApiPublico = (g) => {
    const autorizacoes = autorizacoesDoGrupo(g).map((a) => {
      if (a.tipo !== 'modelo') return a;
      // Modelo envia pelo canal dele: avisa se esse número não está no grupo ou está em teste.
      const canalId = db.prepare('SELECT canal_id FROM modelos_mensagem WHERE id = ?').get(a.alvo_id)?.canal_id;
      const doCanal = pendenciasDoGrupo(g, canalId).filter(x => x.codigo.startsWith('canal_'));
      return { ...a, pendencias: doCanal };
    });
    return { id: g.id, nome: g.nome || 'Grupo sem nome', situacao: g.situacao, api_liberado: !!g.api_liberado,
      codigo_integracao: g.codigo_integracao, canais: canaisDoGrupo(g), autorizacoes };
  };

  // Aplicações e modelos da empresa que podem ser autorizados (só nome e situação; nada de token).
  r.get('/grupos-integracao/opcoes', exigirCanais, (req, res) => {
    const empresaId = req.contexto.exigirEmpresa();
    res.json({
      aplicacoes: db.prepare('SELECT id, nome, situacao FROM aplicacoes WHERE empresa_id = ? ORDER BY nome').all(empresaId),
      modelos: db.prepare('SELECT id, codigo, nome, situacao FROM modelos_mensagem WHERE empresa_id = ? ORDER BY nome, codigo').all(empresaId),
    });
  });

  r.get('/grupos-integracao', exigirCanais, (req, res) => {
    res.json({ itens: escopo(db, req.contexto).todos(`SELECT * FROM conversas_whatsapp WHERE empresa_id = @empresa_id AND tipo = 'grupo'
      AND importacao = 'corporativa' ORDER BY nome, id`).map(grupoApiPublico) });
  });

  r.get('/grupos-integracao/:grupoId', exigirCanais, (req, res) => res.json(grupoApiPublico(acharGrupo(req, req.params.grupoId))));

  // Corpo { api_liberado?: boolean, codigo?: string|null }. Liberar exige grupo ativo e código.
  r.put('/grupos-integracao/:grupoId', exigirCanais, (req, res) => {
    const g = acharGrupo(req, req.params.grupoId);
    const b = req.body || {};
    let codigo = g.codigo_integracao;
    if (b.codigo !== undefined) {
      codigo = b.codigo === null || b.codigo === '' ? null : b.codigo;
      if (codigo !== null && (typeof codigo !== 'string' || !CODIGO_GRUPO.test(codigo))) {
        throw campos({ codigo: 'Use de 2 a 60 caracteres: letras minúsculas, números, _ e -.' });
      }
      if (codigo && db.prepare('SELECT 1 FROM conversas_whatsapp WHERE empresa_id = ? AND codigo_integracao = ? AND id <> ?').get(g.empresa_id, codigo, g.id)) {
        throw erro('conflito', 'Outro grupo desta empresa já usa este código.', { campos: { codigo: 'Código em uso.' } });
      }
    }
    if (b.api_liberado !== undefined && typeof b.api_liberado !== 'boolean') throw campos({ api_liberado: 'Use true ou false.' });
    const liberado = b.api_liberado ?? !!g.api_liberado;
    if (liberado && !g.api_liberado && g.situacao !== 'ativa') throw erro('conflito', 'Ative o grupo antes de liberá-lo para a API.');
    if (liberado && !codigo) throw campos({ codigo: 'Informe o código do grupo para liberá-lo na API.' });
    db.prepare('UPDATE conversas_whatsapp SET codigo_integracao = ?, api_liberado = ? WHERE id = ? AND empresa_id = ?').run(codigo, liberado ? 1 : 0, g.id, g.empresa_id);
    const mudou = [codigo !== g.codigo_integracao && `código ${g.codigo_integracao || 'nenhum'} → ${codigo || 'nenhum'}`,
      liberado !== !!g.api_liberado && (liberado ? 'liberado para a API' : 'retirado da API')].filter(Boolean);
    if (mudou.length) auditar(req, 'grupo.api_alterado', 'grupo', g.id, `Grupo "${g.nome || 'sem nome'}": ${mudou.join(', ')}`);
    res.json(grupoApiPublico({ ...g, codigo_integracao: codigo, api_liberado: liberado ? 1 : 0 }));
  });

  // Corpo { aplicacao_id } OU { modelo_id }, da mesma empresa. Repetir a mesma autorização ativa → 409.
  r.post('/grupos-integracao/:grupoId/autorizacoes', exigirCanais, (req, res) => {
    const g = acharGrupo(req, req.params.grupoId);
    const b = req.body || {};
    const chaves = ['aplicacao_id', 'modelo_id'].filter(k => b[k] !== undefined && b[k] !== null && b[k] !== '');
    if (chaves.length !== 1 || typeof b[chaves[0]] !== 'string') throw campos({ alvo: 'Informe exatamente um entre aplicacao_id e modelo_id.' });
    const porApp = chaves[0] === 'aplicacao_id';
    const alvo = porApp
      ? db.prepare('SELECT id, nome FROM aplicacoes WHERE id = ? AND empresa_id = ?').get(b.aplicacao_id, g.empresa_id)
      : db.prepare("SELECT id, codigo || ' · ' || nome AS nome FROM modelos_mensagem WHERE id = ? AND empresa_id = ?").get(b.modelo_id, g.empresa_id);
    if (!alvo) throw erro('nao_encontrado', porApp ? 'Aplicação não encontrada.' : 'Modelo não encontrado.', { campos: { [chaves[0]]: 'Não encontrado nesta empresa.' } });
    if (db.prepare(`SELECT 1 FROM grupo_api_autorizacoes WHERE conversa_whatsapp_id = ? AND ${chaves[0]} = ? AND revogada_em IS NULL`).get(g.id, alvo.id)) {
      throw erro('conflito', 'Já autorizado neste grupo.', { campos: { [chaves[0]]: 'Já autorizado.' } });
    }
    const id = novoId('grupo_api_aut');
    db.prepare(`INSERT INTO grupo_api_autorizacoes (id, conversa_whatsapp_id, empresa_id, aplicacao_id, modelo_id, concedida_por, concedida_em)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, g.id, g.empresa_id, porApp ? alvo.id : null, porApp ? null : alvo.id, req.contexto.usuarioId, agora());
    auditar(req, 'grupo.api_autorizado', 'grupo', g.id, `Grupo "${g.nome || 'sem nome'}": ${porApp ? 'aplicação' : 'modelo'} ${alvo.nome} autorizado(a) a enviar pela API`);
    res.status(201).json(grupoApiPublico(g));
  });

  // Revoga (a linha fica, para auditoria). Envios já aceitos e ainda não saídos passam a falhar no despacho.
  r.delete('/grupos-integracao/:grupoId/autorizacoes/:autorizacaoId', exigirCanais, (req, res) => {
    const g = acharGrupo(req, req.params.grupoId);
    const a = db.prepare(`SELECT ga.*, ap.nome AS app_nome, m.codigo AS modelo_codigo FROM grupo_api_autorizacoes ga
        LEFT JOIN aplicacoes ap ON ap.id = ga.aplicacao_id LEFT JOIN modelos_mensagem m ON m.id = ga.modelo_id
       WHERE ga.id = ? AND ga.conversa_whatsapp_id = ? AND ga.empresa_id = ?`).get(String(req.params.autorizacaoId), g.id, g.empresa_id);
    if (!a) throw erro('nao_encontrado', 'Autorização não encontrada.');
    if (!a.revogada_em) {
      db.prepare('UPDATE grupo_api_autorizacoes SET revogada_em = ?, revogada_por = ? WHERE id = ?').run(agora(), req.contexto.usuarioId, a.id);
      auditar(req, 'grupo.api_revogado', 'grupo', g.id, `Grupo "${g.nome || 'sem nome'}": ${a.aplicacao_id ? `aplicação ${a.app_nome}` : `modelo ${a.modelo_codigo}`} deixou de enviar pela API`);
    }
    res.json(grupoApiPublico(g));
  });

  // ════════════════ Grupos de um modelo (aba Grupos do modelo; talk-modelos + talk-canais) ════════════════
  // Todos os grupos corporativos da empresa com a situação para ESTE modelo: nao_autorizado, pronto
  // ou pendente (autorizado, mas algo impede o envio pelo canal do modelo). Autorizar/revogar em lote
  // grava uma linha de auditoria por grupo; nada é autorizado sozinho.
  const MAX_GRUPOS_LOTE = 200;
  function gruposDoModelo(m) {
    const autorizacoes = new Map(db.prepare(`SELECT ga.conversa_whatsapp_id, ga.id, ga.concedida_em, ga.concedida_por FROM grupo_api_autorizacoes ga
        WHERE ga.modelo_id = ? AND ga.empresa_id = ? AND ga.revogada_em IS NULL`).all(m.id, m.empresa_id).map(a => [a.conversa_whatsapp_id, a]));
    return db.prepare(`SELECT * FROM conversas_whatsapp WHERE empresa_id = ? AND tipo = 'grupo' AND importacao = 'corporativa'
        ORDER BY nome COLLATE NOCASE, id`).all(m.empresa_id).map((g) => {
      const a = autorizacoes.get(g.id);
      const pendencias = pendenciasDoGrupo(g, m.canal_id);
      return {
        id: g.id, nome: g.nome || 'Grupo sem nome', codigo: g.codigo_integracao, grupo_situacao: g.situacao,
        canais: canaisDoGrupo(g).filter(c => c.no_grupo).map(c => c.nome),
        situacao: !a ? 'nao_autorizado' : pendencias.length ? 'pendente' : 'pronto',
        pendencias, autorizado_em: a?.concedida_em || null, autorizado_por: a ? nomeUsuario(a.concedida_por) : null,
      };
    });
  }
  const lerGrupos = (b) => {
    const ids = b?.grupos;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_GRUPOS_LOTE || !ids.every(x => typeof x === 'string' && x)) {
      throw campos({ grupos: `Selecione de 1 a ${MAX_GRUPOS_LOTE} grupos.` });
    }
    return [...new Set(ids)];
  };

  r.get('/modelos/:id/grupos', exigirModelos, exigirCanais, (req, res) => {
    const m = acharModelo(req, req.params.id);
    const canal = db.prepare('SELECT id, nome, envio_modo FROM canais WHERE id = ?').get(m.canal_id);
    res.json({ modelo: { id: m.id, codigo: m.codigo, situacao: m.situacao }, canal: canal || null, itens: gruposDoModelo(m) });
  });

  r.post('/modelos/:id/grupos/autorizar', exigirModelos, exigirCanais, (req, res) => {
    const m = acharModelo(req, req.params.id);
    const ids = lerGrupos(req.body);
    let novos = 0;
    db.transaction(() => {
      for (const id of ids) {
        const g = acharGrupo(req, id);
        if (db.prepare('SELECT 1 FROM grupo_api_autorizacoes WHERE conversa_whatsapp_id = ? AND modelo_id = ? AND revogada_em IS NULL').get(g.id, m.id)) continue;
        db.prepare(`INSERT INTO grupo_api_autorizacoes (id, conversa_whatsapp_id, empresa_id, aplicacao_id, modelo_id, concedida_por, concedida_em)
          VALUES (?, ?, ?, NULL, ?, ?, ?)`).run(novoId('grupo_api_aut'), g.id, g.empresa_id, m.id, req.contexto.usuarioId, agora());
        auditar(req, 'grupo.api_autorizado', 'grupo', g.id, `Grupo "${g.nome || 'sem nome'}": modelo ${m.codigo} · ${m.nome} autorizado(a) a enviar pela API`);
        novos += 1;
      }
    })();
    res.json({ autorizados: novos, ja_estavam: ids.length - novos, itens: gruposDoModelo(m) });
  });

  r.post('/modelos/:id/grupos/revogar', exigirModelos, exigirCanais, (req, res) => {
    const m = acharModelo(req, req.params.id);
    const ids = lerGrupos(req.body);
    let revogados = 0;
    db.transaction(() => {
      for (const id of ids) {
        const g = acharGrupo(req, id);
        const a = db.prepare('SELECT id FROM grupo_api_autorizacoes WHERE conversa_whatsapp_id = ? AND modelo_id = ? AND revogada_em IS NULL').get(g.id, m.id);
        if (!a) continue;
        db.prepare('UPDATE grupo_api_autorizacoes SET revogada_em = ?, revogada_por = ? WHERE id = ?').run(agora(), req.contexto.usuarioId, a.id);
        auditar(req, 'grupo.api_revogado', 'grupo', g.id, `Grupo "${g.nome || 'sem nome'}": modelo ${m.codigo} deixou de enviar pela API`);
        revogados += 1;
      }
    })();
    res.json({ revogados, itens: gruposDoModelo(m) });
  });

  return r;
}

module.exports = { criarRotasMensageria };
