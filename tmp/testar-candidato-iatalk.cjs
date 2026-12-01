'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const http = require('http');
const assert = require('assert/strict');
const pasta = path.resolve(process.argv[2]);
const zip = path.join(pasta, 'ia-talk-candidato.zip');
if (!pasta.startsWith(path.resolve(__dirname) + path.sep)) throw new Error('Pasta de ensaio inválida.');
const instalacao = fs.mkdtempSync(path.join(pasta, 'ensaio-instalacao-'));
const extrair = path.join(instalacao, 'extrair.ps1');
fs.writeFileSync(extrair, "param($z,$p)\n$ErrorActionPreference = 'Stop'\nExpand-Archive -LiteralPath $z -DestinationPath $p\n");
const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', extrair, zip, instalacao], { encoding: 'utf8', windowsHide: true });
if (r.status !== 0) throw new Error(r.stderr || r.stdout);
const apps = path.join(instalacao, 'apps');
fs.mkdirSync(apps);
fs.renameSync(path.join(instalacao, 'ia-talk'), path.join(apps, 'IA Talk'));
const talk = path.join(apps, 'IA Talk');
process.env.IA_TALK_DATA_DIR = path.join(instalacao, 'dados-isolados');
const db = require(path.join(talk, 'backend/database')).abrirBanco();
const avaliacao = require(path.join(talk, 'backend/homologacao/preflight')).avaliar(db);
assert.equal(avaliacao.versao, 18);
assert.equal(avaliacao.pronto, true, JSON.stringify(avaliacao));
const supervisor = new Proxy({}, { get: (_, n) => n === 'then' ? undefined : () => undefined });
const app = require(path.join(talk, 'backend/servidor')).criarApp({ db, supervisor, log: { error() {} }, transportes: { whatsapp: async () => ({ ok: false }) } });
const servidor = http.createServer(app);
servidor.listen(0, '127.0.0.1', async () => {
  try {
    const base = `http://127.0.0.1:${servidor.address().port}/app/ia-talk`;
    const saude = await fetch(`${base}/api/saude`);
    const body = await saude.json();
    assert.equal(saude.status, 200);
    assert.equal(body.banco, 'ok');
    for (const pagina of ['canais.html', 'atendimento.html']) assert.equal((await fetch(`${base}/${pagina}`)).status, 200, pagina);
    console.log(JSON.stringify({ banco: avaliacao.versao, preflight: avaliacao.pronto, saude: body.banco, paginas: 'ok', ui_compartilhada_presente: fs.existsSync(path.join(instalacao, 'packages/ui/frontend')) }, null, 2));
  } catch (err) { console.error(err); process.exitCode = 1; }
  finally { servidor.close(() => db.close()); }
});
