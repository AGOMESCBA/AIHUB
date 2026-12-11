'use strict';
// Busca de relacionados fora do processo principal (#037219, 2026-12-10):
// worker devolve exatamente o mesmo que o caminho direto, falha vira erro
// tratável (não derruba o processo), limite de simultâneas é respeitado e a
// comparação de vetores com Float32Array é idêntica à leitura antiga.
// Também protege contra o arquivo do serviço faltar no pacote (2026-12-11:
// o pacote 20261211_1056 levou quem chama o serviço, mas não o serviço).
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'busca-relacionados-'));
const database = require('../backend/database');
database.inicializarDB(path.join(pasta, 'teste.db'));
const repo = require('../backend/repositories/chamado-repository');
const busca = require('../backend/services/busca-relacionados-service');
const vetores = require('../backend/services/base-conhecimento-vetores-service');

after(async () => {
  delete process.env.IA_SERVICE_BUSCA_WORKER;
  delete process.env.SVC_BUSCA_RELACIONADOS_PRAZO_MS;
  await busca.encerrarWorkers();
  database.fecharDB();
  fs.rmSync(pasta, { recursive: true, force: true });
});

database.getDB().prepare(`INSERT INTO fontes_historicas
  (id, empresa_id, connection_key, nome, sistema_origem, adapter, criado_em, atualizado_em)
  VALUES ('fonte-1', 1, 'fixture', 'Teste', 'teste', 'fixture', '2026-10-30', '2026-10-30')`).run();
function chamado(numero, descricao) {
  return repo.upsertChamado(1, { fonteId: 'fonte-1', oidOrigem: numero, numero, sistemaOrigem: 'teste', produto: 'Protheus', descricao }).chamado;
}
const atual = chamado('1', 'Contabilizacao em branco no LP 610 da nota de saida');
chamado('2', 'LP 610 sem conta credito na contabilizacao da nota');
chamado('3', 'Contabilizacao offline do faturamento sem lancamento');
chamado('4', 'Impressora sem papel');

test('todo arquivo que o backend exige com require relativo existe e está versionado no git', () => {
  // Pega "require('./x')" / "require('../x')" de todos os serviços e rotas.
  const backend = path.resolve(__dirname, '../backend');
  const { execFileSync } = require('node:child_process');
  const versionados = new Set(execFileSync('git', ['ls-files', '--', '.'], { cwd: backend, encoding: 'utf8' })
    .split('\n').filter(Boolean).map(f => path.resolve(backend, f).toLowerCase()));
  const faltando = [];
  for (const dir of ['services', 'routes', 'repositories', 'jobs', 'database']) {
    const base = path.join(backend, dir);
    if (!fs.existsSync(base)) continue;
    for (const arq of fs.readdirSync(base).filter(f => f.endsWith('.js'))) {
      const texto = fs.readFileSync(path.join(base, arq), 'utf8');
      for (const m of texto.matchAll(/require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)) {
        let alvo = path.resolve(base, m[1]);
        if (!path.extname(alvo)) alvo = fs.existsSync(`${alvo}.js`) ? `${alvo}.js` : path.join(alvo, 'index.js');
        if (!alvo.startsWith(backend)) continue;
        if (!fs.existsSync(alvo)) faltando.push(`${dir}/${arq} → ${m[1]} (não existe)`);
        else if (!versionados.has(alvo.toLowerCase())) faltando.push(`${dir}/${arq} → ${m[1]} (fora do git: não vai no pacote)`);
      }
    }
  }
  assert.deepEqual(faltando, []);
});

test('worker devolve exatamente o mesmo resultado do caminho direto e não trava o processo', async () => {
  const opts = { limite: 15, textoContexto: 'LP 610 contabilizacao', termosExpandidos: ['lancamento'] };
  const direto = repo.listarChamadosRelacionados(1, atual.id, opts);
  assert.ok(direto.length >= 2);
  process.env.IA_SERVICE_BUSCA_WORKER = '1';
  try {
    const viaWorker = await busca.executar('textual', [1, atual.id, opts]);
    assert.deepEqual(viaWorker, direto);
    assert.equal(busca._estado().workers, 1);
  } finally { delete process.env.IA_SERVICE_BUSCA_WORKER; }
  assert.deepEqual(await busca.executar('textual', [1, atual.id, opts]), direto, 'desligado: mesmo resultado no processo principal');
});

test('erro dentro do worker vira rejeição tratável e o worker segue utilizável', async () => {
  process.env.IA_SERVICE_BUSCA_WORKER = '1';
  try {
    await assert.rejects(busca.executar('textual', [1, 'nao-existe', {}]), /não encontrado/i);
    assert.ok((await busca.executar('textual', [1, atual.id, {}])).length >= 1);
  } finally { delete process.env.IA_SERVICE_BUSCA_WORKER; }
});

test('busca que passa do prazo encerra o worker e devolve erro', async () => {
  process.env.IA_SERVICE_BUSCA_WORKER = '1';
  try {
    await busca.encerrarWorkers();
    // Prazo de 1 ms: menor que a própria inicialização do worker.
    process.env.SVC_BUSCA_RELACIONADOS_PRAZO_MS = '1';
    await assert.rejects(busca.executar('textual', [1, atual.id, {}]), /passou de/);
    process.env.SVC_BUSCA_RELACIONADOS_PRAZO_MS = '20000';
    assert.ok((await busca.executar('textual', [1, atual.id, {}])).length >= 1, 'recria o worker depois do prazo');
  } finally {
    delete process.env.IA_SERVICE_BUSCA_WORKER;
    delete process.env.SVC_BUSCA_RELACIONADOS_PRAZO_MS;
  }
});

test('no máximo 2 buscas ao mesmo tempo (padrão), as demais aguardam na fila', async () => {
  const original = busca.TAREFAS.textual;
  let simultaneas = 0, maior = 0;
  busca.TAREFAS.textual = () => async () => {
    simultaneas += 1; maior = Math.max(maior, simultaneas);
    await new Promise(r => setTimeout(r, 20));
    simultaneas -= 1;
    return [];
  };
  try {
    await Promise.all(Array.from({ length: 6 }, () => busca.executar('textual', [])));
    assert.equal(maior, 2);
  } finally { busca.TAREFAS.textual = original; }
});

test('similaridade com Float32Array é idêntica à leitura antiga (alinhado e desalinhado)', () => {
  const dim = 3072;
  const antiga = (a, b) => {
    let p = 0, na = 0, nb = 0;
    for (let i = 0; i < dim; i++) { const x = a[i], y = b.readFloatLE(i * 4); p += x * y; na += x * x; nb += y * y; }
    return p / Math.sqrt(na * nb);
  };
  const aleatorio = () => Array.from({ length: dim }, () => Math.random() * 2 - 1);
  for (let k = 0; k < 5; k++) {
    const a = aleatorio();
    const alinhado = Buffer.alloc(dim * 4);
    aleatorio().forEach((n, i) => alinhado.writeFloatLE(n, i * 4));
    const grande = Buffer.alloc(dim * 4 + 1);
    alinhado.copy(grande, 1);
    const desalinhado = grande.subarray(1);
    assert.equal(vetores._similaridade(a, alinhado, dim), antiga(a, alinhado));
    assert.equal(vetores._similaridade(a, desalinhado, dim), antiga(a, alinhado));
  }
  const invalido = Buffer.alloc(dim * 4);
  invalido.writeFloatLE(NaN, 0);
  assert.equal(vetores._similaridade(aleatorio(), invalido, dim), null);
});
