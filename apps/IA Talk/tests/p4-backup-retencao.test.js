'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { executar } = require('../backend/cli/backup');

test('backup completo preserva banco, chave e anexos e rejeita ausência da chave', async () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-backup-'));
  try {
    const dados = path.join(raiz, 'dados');
    const destino = path.join(raiz, 'backups');
    fs.mkdirSync(path.join(dados, 'midias', 'empresa'), { recursive: true });
    const db = new Database(path.join(dados, 'ia-talk.db'));
    db.exec("CREATE TABLE exemplo (conteudo TEXT); INSERT INTO exemplo VALUES ('mensagem'); CREATE TABLE midias (caminho TEXT, apagada_em TEXT); INSERT INTO midias VALUES ('empresa/anexo.bin', NULL);");
    db.close();
    fs.writeFileSync(path.join(dados, '.chave-mestra'), 'chave de teste');
    fs.writeFileSync(path.join(dados, 'midias', 'empresa', 'anexo.bin'), 'arquivo de teste');
    const resultado = await executar({ destino, dirDados: dados, completo: true });
    assert.equal(fs.readFileSync(path.join(resultado.pasta, '.chave-mestra'), 'utf8'), 'chave de teste');
    assert.equal(fs.readFileSync(path.join(resultado.pasta, 'midias', 'empresa', 'anexo.bin'), 'utf8'), 'arquivo de teste');
    const restaurado = new Database(path.join(resultado.pasta, 'ia-talk.db'), { readonly: true });
    assert.equal(restaurado.prepare('SELECT conteudo FROM exemplo').get().conteudo, 'mensagem');
    restaurado.close();
    // Anexo que já faltava na origem: não há o que copiar; o backup sai com AVISO (não trava toda atualização).
    fs.rmSync(path.join(dados, 'midias', 'empresa', 'anexo.bin'));
    const comAviso = await executar({ destino, dirDados: dados, completo: true, agora: new Date(Date.now() + 10000) });
    assert.equal(comAviso.midias_ausentes_na_origem, 1);
    assert.match(fs.readFileSync(path.join(comAviso.pasta, 'LEIA-ME.txt'), 'utf8'), /AVISO: 1 anexo/);
    fs.rmSync(path.join(dados, '.chave-mestra'));
    await assert.rejects(executar({ destino, dirDados: dados, completo: true, agora: new Date(Date.now() + 20000) }), /chave mestra/);
    // O backup que falhou não deixa pasta (nem .parcial) e não entra na retenção.
    assert.deepEqual(fs.readdirSync(destino).sort(), [path.basename(resultado.pasta), path.basename(comAviso.pasta)].sort());
    fs.writeFileSync(path.join(dados, '.chave-mestra'), 'chave de teste');
    const terceiro = await executar({ destino, dirDados: dados, completo: true, manter: 2, agora: new Date(Date.now() + 30000) });
    assert.deepEqual(fs.readdirSync(destino).sort(), [path.basename(comAviso.pasta), path.basename(terceiro.pasta)].sort(), 'retém só os 2 completos mais recentes');
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
});
