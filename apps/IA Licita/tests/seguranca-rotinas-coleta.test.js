'use strict';

// J2A Consultoria — Segurança multiempresa (rotinas, troca de empresa, socket) e coleta resiliente.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { abrirBanco } = require('../backend/database');
const { criarAplicacao, autenticarSocket } = require('../backend/servidor');
const { assinarSessaoCookie } = require('../backend/acesso/ticket-hub');
const { diagnosticarErroColeta, limparMensagemErro, ehErroTransitorio } = require('../backend/lib/diagnostico-erro');
const { ProcessadorLicita } = require('../workers/processador');

function ouvirEfemera(app) {
  return new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}

function cookieDe(ctx) {
  return `licita.sid=${encodeURIComponent(assinarSessaoCookie(ctx))}`;
}

const usuarioComum = (rotinas, extra = {}) => ({
  empresa_id: 'emp_a',
  nome_empresa: 'Empresa A',
  usuario_id: 'usr_1',
  nome_usuario: 'Usuária Teste',
  papel: 'gestor',
  rotinas,
  empresas_disponiveis: [],
  ...extra,
});

async function semDevAuth(fn) {
  const anterior = process.env.IA_LICITA_DEV_AUTH;
  delete process.env.IA_LICITA_DEV_AUTH;
  try { await fn(); } finally {
    if (anterior === undefined) delete process.env.IA_LICITA_DEV_AUTH;
    else process.env.IA_LICITA_DEV_AUTH = anterior;
  }
}

test('Rotinas: Caixa de Entrada exige licita-triagem e ações de Perfil exigem licita-perfis', async () => {
  const db = abrirBanco(':memory:');
  const { srv, base } = await ouvirEfemera(criarAplicacao({ db }));
  try {
    await semDevAuth(async () => {
      const soFontes = { cookie: cookieDe(usuarioComum(['licita-fontes'])) };
      for (const [metodo, rota] of [
        ['GET', '/matches'],
        ['GET', '/matches/qualquer'],
        ['PATCH', '/matches/qualquer/decisao'],
        ['GET', '/anexos/qualquer/download'],
        ['POST', '/editais/qualquer/perguntar'],
        ['POST', '/perfis'],
        ['PUT', '/perfis/qualquer'],
        ['POST', '/perfis/qualquer/testar'],
      ]) {
        const r = await fetch(`${base}/app/ia-licita/api${rota}`, {
          method: metodo,
          headers: { ...soFontes, 'Content-Type': 'application/json' },
          body: metodo === 'GET' ? undefined : '{}',
        });
        assert.equal(r.status, 403, `${metodo} ${rota} deveria exigir a rotina`);
      }

      const comTriagem = await fetch(`${base}/app/ia-licita/api/matches`, { headers: { cookie: cookieDe(usuarioComum(['licita-triagem'])) } });
      assert.equal(comTriagem.status, 200);

      // Admin (rotinas null) continua sem restrição.
      const admin = await fetch(`${base}/app/ia-licita/api/matches`, { headers: { cookie: cookieDe(usuarioComum(null, { papel: 'admin' })) } });
      assert.equal(admin.status, 200);
    });
  } finally {
    srv.close();
    db.close();
  }
});

test('Troca de empresa aplica as rotinas da empresa de destino (nunca as da anterior)', async () => {
  const db = abrirBanco(':memory:');
  const { srv, base } = await ouvirEfemera(criarAplicacao({ db }));
  const trocar = (ctx, empresaId) => fetch(`${base}/app/ia-licita/api/sessao/empresa`, {
    method: 'POST',
    headers: { cookie: cookieDe(ctx), 'Content-Type': 'application/json' },
    body: JSON.stringify({ empresa_id: empresaId }),
  });
  try {
    await semDevAuth(async () => {
      const ctx = usuarioComum(['licita-triagem', 'licita-perfis'], {
        empresas_disponiveis: [
          { id: 'emp_a', nome: 'Empresa A', rotinas: ['licita-triagem', 'licita-perfis'] },
          { id: 'emp_b', nome: 'Empresa B', rotinas: ['licita-fontes'] },
        ],
      });
      const r = await trocar(ctx, 'emp_b');
      assert.equal(r.status, 200);
      const { sessao } = await r.json();
      assert.equal(sessao.empresa_id, 'emp_b');
      assert.deepEqual(sessao.rotinas, ['licita-fontes']);

      // O cookie novo já não abre a Caixa de Entrada na empresa B.
      const novoCookie = r.headers.get('set-cookie').split(';')[0];
      const caixa = await fetch(`${base}/app/ia-licita/api/matches`, { headers: { cookie: novoCookie } });
      assert.equal(caixa.status, 403);

      // Sessão antiga (lista sem rotinas por empresa): pede nova entrada pelo card.
      const antigo = usuarioComum(['licita-triagem'], { empresas_disponiveis: [{ id: 'emp_b', nome: 'Empresa B' }] });
      const rAntigo = await trocar(antigo, 'emp_b');
      assert.equal(rAntigo.status, 403);
      assert.match((await rAntigo.json()).erro.mensagem, /card do IAHub/);

      // Empresa fora da lista assinada continua bloqueada.
      assert.equal((await trocar(ctx, 'emp_x')).status, 404);

      // Admin troca e segue sem restrição.
      const rAdmin = await trocar(usuarioComum(null, { papel: 'admin', empresas_disponiveis: [{ id: 'emp_b', nome: 'B', rotinas: null }] }), 'emp_b');
      assert.equal(rAdmin.status, 200);
      assert.equal((await rAdmin.json()).sessao.rotinas, null);
    });
  } finally {
    srv.close();
    db.close();
  }
});

test('Socket: sem sessão é recusado; a empresa vem do cookie assinado, não do navegador', () => {
  const rodar = (headers, auth = {}) => {
    const socket = { handshake: { headers, auth }, data: {} };
    let erro = null;
    autenticarSocket(socket, (e) => { erro = e || null; });
    return { erro, socket };
  };

  assert.match(String(rodar({}).erro), /nao_autenticado/);
  assert.match(String(rodar({ cookie: 'licita.sid=forjado.assinatura' }).erro), /nao_autenticado/);
  assert.match(String(rodar({ cookie: 'licita.sid=%E0%A4%A' }).erro), /nao_autenticado/); // cookie malformado não derruba

  const ok = rodar({ cookie: cookieDe(usuarioComum(['licita-triagem'])) }, { empresa_id: 'emp_outra' });
  assert.equal(ok.erro, null);
  assert.equal(ok.socket.data.ctx.empresa_id, 'emp_a');
});

test('Diagnóstico de coleta: conexão recusada, códigos de cor removidos e falha passageira', () => {
  const ESC = String.fromCharCode(27);
  const d = diagnosticarErroColeta(new Error('connect ECONNREFUSED 187.72.30.39:443'), { fonte: { codigo: 'sest_senat_nacional', tipo: 'api' } });
  assert.equal(d.categoria, 'conexao_recusada');
  assert.match(d.resumoUsuario, /recusou a conexão/);

  const playwright = new Error(`page.goto: Timeout 25000ms exceeded.\nCall log:\n${ESC}[2m  - navigating to "https://fiero.org.br/"${ESC}[22m`);
  const dTimeout = diagnosticarErroColeta(playwright);
  assert.equal(dTimeout.categoria, 'timeout');
  assert.doesNotMatch(dTimeout.detalheTecnico, /\[2m|\[22m|\u001b/);
  assert.equal(limparMensagemErro(`a${ESC}[2m b [22m\n c`), 'a b c');

  assert.equal(ehErroTransitorio(playwright), true);
  assert.equal(ehErroTransitorio(new Error('connect ECONNREFUSED 1.2.3.4:443')), true);
  assert.equal(ehErroTransitorio(new Error('Portal retornou HTTP 503')), true);
  assert.equal(ehErroTransitorio(new Error('getaddrinfo ENOTFOUND portal.inexistente')), false);
  assert.equal(ehErroTransitorio(new Error('API retornou HTTP 404')), false);
  assert.equal(ehErroTransitorio(new Error('Portal apresentou verificação anti-bot/CAPTCHA')), false);

  // Códigos do Chromium (fontes "scraper" via Playwright).
  const recusada = new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:9/');
  assert.equal(diagnosticarErroColeta(recusada).categoria, 'conexao_recusada');
  assert.equal(ehErroTransitorio(recusada), true);
  const semDominio = new Error('page.goto: net::ERR_NAME_NOT_RESOLVED at https://portal.inexistente/');
  assert.equal(diagnosticarErroColeta(semDominio).categoria, 'dns_rede');
  assert.equal(ehErroTransitorio(semDominio), false);
  assert.equal(diagnosticarErroColeta(new Error('page.goto: net::ERR_TIMED_OUT at https://x/')).categoria, 'timeout');
  assert.equal(diagnosticarErroColeta(new Error('page.goto: net::ERR_SSL_PROTOCOL_ERROR at https://x/')).categoria, 'ssl_tls');
});

test('Agendamento: falha passageira tenta de novo 1 vez; erro permanente não repete; aviso só para a empresa', async () => {
  const db = abrirBanco(':memory:');
  const eventos = [];
  const proc = new ProcessadorLicita({
    db,
    esperaNovaTentativaMs: 1,
    emitirEvento: (empresaId, evento) => eventos.push({ empresaId, evento }),
    emitirGlobal: (evento) => eventos.push({ empresaId: '*', evento }),
  });
  const fontes = db.prepare('SELECT id FROM sources ORDER BY id LIMIT 3').all().map((f) => f.id);
  assert.equal(fontes.length, 3);
  db.prepare(`INSERT INTO capture_schedules (id, empresa_id, nome, escopo_fontes, fontes_ids_json) VALUES ('sch_t', 'emp_a', 'Teste', 'selecionadas', ?)`)
    .run(JSON.stringify(fontes));

  const chamadas = {};
  const roteiro = {
    [fontes[0]]: [new Error('page.goto: Timeout 25000ms exceeded.'), { lidos: 4, novos: 1 }], // passageira → 2ª dá certo
    [fontes[1]]: [new Error('getaddrinfo ENOTFOUND x'), { lidos: 9, novos: 9 }], // permanente → não repete
    [fontes[2]]: [new Error('connect ECONNREFUSED 1.2.3.4:443'), new Error('connect ECONNREFUSED 1.2.3.4:443')], // falha 2x
  };
  proc._executarColeta = async ({ source_id: id }) => {
    const i = chamadas[id] || 0;
    chamadas[id] = i + 1;
    const passo = roteiro[id][i];
    if (passo instanceof Error) throw passo;
    return passo;
  };

  try {
    await proc._executarAgendamento({ schedule_id: 'sch_t' });
    assert.equal(chamadas[fontes[0]], 2);
    assert.equal(chamadas[fontes[1]], 1);
    assert.equal(chamadas[fontes[2]], 2);

    const run = db.prepare("SELECT * FROM schedule_runs WHERE schedule_id = 'sch_t'").get();
    assert.equal(run.status, 'parcial');
    assert.equal(run.fontes_ok, 1);
    assert.equal(run.fontes_erro, 2);
    const det = JSON.parse(run.detalhes_json);
    const recusada = det.find((x) => x.source_id === fontes[2]);
    assert.equal(recusada.tentativas, 2);
    assert.match(recusada.erro, /recusou a conexão/);

    const avisos = eventos.filter((e) => e.evento === 'agendamento:status');
    assert.equal(avisos.length, 1);
    assert.equal(avisos[0].empresaId, 'emp_a');
  } finally {
    db.close();
  }
});
