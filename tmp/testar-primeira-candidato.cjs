'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const http = require('http');
const assert = require('assert/strict');
const pasta = path.resolve(process.argv[2]);
const raiz = path.resolve(__dirname, '..');
if (!pasta.startsWith(path.resolve(__dirname) + path.sep)) throw new Error('Candidato fora da pasta temporária.');
const teste = fs.mkdtempSync(path.join(pasta, 'primeira-instalacao-'));
const projeto = path.join(teste, 'iahub');
fs.mkdirSync(path.join(projeto, 'packages', 'ui'), { recursive: true });
fs.cpSync(path.join(raiz, 'packages/ui/frontend'), path.join(projeto, 'packages/ui/frontend'), { recursive: true });
fs.symlinkSync(path.join(raiz, 'node_modules'), path.join(projeto, 'node_modules'), 'junction');
const wrapper = path.join(teste, 'rodar.ps1');
fs.writeFileSync(wrapper, "param($script,$zip,$projeto)\n$ErrorActionPreference = 'Stop'\nfunction Get-Service { return $null }\n& $script -Zip $zip -Projeto $projeto\n");
const instalador = path.join(pasta, 'checkout/deploy/ia-talk/1-preparar-primeira-instalacao.ps1');
const zip = path.join(pasta, 'ia-talk-candidato.zip');
const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', wrapper, instalador, zip, projeto], { encoding: 'utf8', windowsHide: true });
if (r.status !== 0) throw new Error(r.stderr || r.stdout);
const talk = path.join(projeto, 'apps/IA Talk');
process.env.IA_TALK_DATA_DIR = path.join(teste, 'dados');
const db = require(path.join(talk, 'backend/database')).abrirBanco();
const avaliacao = require(path.join(talk, 'backend/homologacao/preflight')).avaliar(db);
assert.equal(avaliacao.versao, 18); assert.equal(avaliacao.pronto, true, JSON.stringify(avaliacao));
const supervisor = new Proxy({}, { get: (_, n) => n === 'then' ? undefined : () => undefined });
const app = require(path.join(talk, 'backend/servidor')).criarApp({ db, supervisor, log: { error() {} }, transportes: { whatsapp: async () => ({ ok: false }) } });
const server = http.createServer(app);
server.listen(0, '127.0.0.1', async () => {
  try {
    const base = `http://127.0.0.1:${server.address().port}/app/ia-talk`;
    const saude = await fetch(`${base}/api/saude`); const body = await saude.json();
    assert.equal(body.banco, 'ok'); assert.equal(saude.status, 200);
    for (const pagina of ['canais.html', 'atendimento.html']) assert.equal((await fetch(`${base}/${pagina}`)).status, 200);
    console.log(JSON.stringify({ instalacao: 'ok', banco: avaliacao.versao, preflight: avaliacao.pronto, saude: body.banco, telas: 'ok' }, null, 2));
  } catch (err) { console.error(err); process.exitCode = 1; }
  finally { server.close(() => db.close()); }
});
