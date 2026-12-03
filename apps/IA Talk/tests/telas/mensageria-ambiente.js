'use strict';

// Ambiente das telas da mensageria (contratos §17) — J2A Consultoria. Servidor REAL (criarApp)
// com banco em memória, para a tela conversar com as rotas de verdade: duas empresas (Alfa e
// Beta), canal institucional, aplicação com token geral, grupo corporativo e o despachante com um
// supervisor falso (nada sai da máquina). Usado por m3-mensageria-browser.test.js e capturar-m3.js.
// Dados fictícios; tokens gerados na hora e descartados com o processo.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

/**
 * Sobe o servidor e prepara as empresas. Defina IA_TALK_DATA_DIR antes de exigir o servidor:
 * por isso o require fica aqui dentro.
 * @returns {Promise<{db, base:string, origem:string, A:object, B:object, admin:Function, lote:Function,
 *   rodada:Function, cookiePara:Function, papel:Function, fechar:Function}>}
 */
async function criarAmbiente() {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-m3-'));
  process.env.IA_TALK_DATA_DIR = pasta;
  const { abrirBanco } = require('../../backend/database');
  const { criarApp } = require('../../backend/servidor');
  const { Despachante } = require('../../backend/mensagens/despachante');
  const { RegistroGrupos } = require('../../backend/grupos/registro-grupo');
  const { executar: primeiroAcesso } = require('../../backend/cli/primeiro-acesso');

  const db = abrirBanco({ arquivo: ':memory:' });
  let seq = 0;
  const supervisor = { filhos: new Map(), async enviar() { return { ok: true, id_provedor: `wa_${++seq}` }; }, log() {} };
  const despachante = new Despachante({ db, supervisor, emitir: () => {}, intervaloMinimoMs: 0, variacaoMs: 0, esperas: [10, 10], grupos: new RegistroGrupos({ db }) });
  // Parâmetros da IA Gestão simulados: parametros['iatalk.modelos.enviar_teste'] = true liga o "Enviar teste".
  const parametros = {};
  const servidor = http.createServer(criarApp({ db, log: { error() {} }, despachante, transportes: { whatsapp: async () => ({ ok: false }) },
    parametroHub: (_hub, chave) => parametros[chave] }));
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  const origem = `http://127.0.0.1:${servidor.address().port}`;
  const base = `${origem}/app/ia-talk`;

  async function http_(caminho, { metodo = 'GET', corpo, cookie, token, chave } = {}) {
    const r = await fetch(`${base}${caminho}`, { method: metodo, redirect: 'manual', headers: { 'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(chave ? { 'Idempotency-Key': chave } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const tipo = r.headers.get('content-type') || '';
    return { status: r.status, corpo: tipo.includes('json') ? await r.json() : await r.text() };
  }
  const admin = (e, caminho, metodo = 'GET', corpo) => http_(`/api/admin${caminho}`, { metodo, corpo, cookie: e.cookie });
  const lote = (token, mensagens, chave, extra = {}) => http_('/api/v1/lotes', { metodo: 'POST', corpo: { mensagens, ...extra }, token, chave });
  const rodada = async (n = 1) => { for (let i = 0; i < n; i += 1) { despachante.acordar(); await new Promise(r => setTimeout(r, 25)); } };
  const agoraIso = () => new Date().toISOString();

  async function empresa(e, { nome, apelido, telefone }) {
    const { link } = primeiroAcesso({ db, nome: `Admin ${nome}`, telefone, empresa: nome, apelido });
    e.cookie = (await fetch(`${base}${link.slice(link.indexOf('/api/publico'))}`, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    e.id = db.prepare('SELECT id FROM empresas WHERE apelido = ?').get(apelido).id;
    e.telefone = telefone;
  }
  function canal(e, id, nome) {
    const t = agoraIso();
    db.prepare(`INSERT INTO canais (id, empresa_dona_id, nome, numero, provedor, estado, estado_desde, ligado, sessao_id, numeros_teste, envio_modo, recebimento_modo, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, 'wweb', 'conectado', ?, 1, ?, '[]', 'qualquer', 'teste', ?, ?)`).run(id, e.id, nome, `5565900${String(1000 + seq++).padStart(6, '0')}`, t, `s_${id}`, t, t);
    supervisor.filhos.set(id, {});
  }

  const A = {}; const B = {};
  await empresa(A, { nome: 'Alfa', apelido: 'alfa', telefone: '5565999990001' });
  await empresa(B, { nome: 'Beta', apelido: 'beta', telefone: '5565999990002' });
  canal(A, 'cn_alfa', 'Suporte Alfa');
  canal(B, 'cn_beta', 'Suporte Beta');
  for (const [e, c] of [[A, 'cn_alfa'], [B, 'cn_beta']]) {
    const app = (await admin(e, '/aplicacoes', 'POST', { nome: 'ERP', escopos: ['mensagens:enviar', 'mensagens:ler'], canais_autorizados: [c] })).corpo;
    e.app = app.id;
    e.token = (await admin(e, `/aplicacoes/${app.id}/tokens`, 'POST')).corpo.token;
  }
  const t = agoraIso();
  db.prepare(`INSERT INTO conversas_whatsapp (id, empresa_id, tipo, grupo_ref, nome, importacao, situacao, criada_em, atualizada_em)
    VALUES ('cwg_alfa', ?, 'grupo', '120363000000000009@g.us', 'Suporte — Cliente Alfa', 'corporativa', 'ativa', ?, ?)`).run(A.id, t, t);
  db.prepare("INSERT INTO conversa_canais (conversa_whatsapp_id, canal_id, participa, observa, primeira_vez_em, ultima_vez_em) VALUES ('cwg_alfa', 'cn_alfa', 1, 1, ?, ?)").run(t, t);

  /** Cookie da sessão da empresa, no formato do contexto do Playwright. */
  const cookiePara = (e) => { const [name, value] = e.cookie.split('='); return [{ name, value, url: origem }]; };
  /** Troca o papel do administrador da empresa (o servidor relê o papel a cada pedido). Fora de
   *  admin_empresa ele deixa de ser da plataforma (o primeiro acesso cria administrador da plataforma). */
  const papel = (e, codigo) => {
    db.prepare('UPDATE usuarios SET administrador_plataforma = ? WHERE telefone = ?').run(codigo === 'admin_empresa' ? 1 : 0, e.telefone);
    db.prepare('UPDATE membros SET papel = ? WHERE empresa_id = ?').run(codigo, e.id);
  };

  return {
    db, base, origem, A, B, admin, lote, rodada, cookiePara, papel, parametros,
    async fechar() {
      despachante.parar();
      await new Promise(r => servidor.close(r));
      fs.rmSync(pasta, { recursive: true, force: true });
    },
  };
}

module.exports = { criarAmbiente };
