'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const instalacao = path.resolve(process.argv[2]);
if (!instalacao.startsWith(path.resolve(__dirname) + path.sep)) throw new Error('Instalação fora da pasta temporária.');
process.env.IA_TALK_DATA_DIR = fs.mkdtempSync(path.join(instalacao, 'dados-runtime-'));
const talk = path.join(instalacao, 'iahub/apps/IA Talk');
const { servidor, db } = require(path.join(talk, 'backend/servidor')).iniciar({ porta: 0, host: '127.0.0.1' });
servidor.on('listening', async () => {
  try {
    const base = `http://127.0.0.1:${servidor.address().port}/app/ia-talk`;
    const resposta = await fetch(`${base}/api/saude`);
    const saude = await resposta.json();
    assert.equal(resposta.status, 200); assert.equal(saude.banco, 'ok');
    assert.equal(db.prepare('SELECT MAX(versao) AS n FROM talk_migracoes').get().n, 18);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM canais').get().n, 0);
    console.log(JSON.stringify({ inicializacao_real: 'ok', banco: saude.banco, migration: 18, canais: 0 }));
    process.emit('SIGINT');
  } catch (e) { console.error(e); process.exit(1); }
});
