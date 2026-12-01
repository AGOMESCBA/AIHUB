'use strict';

// Backup do IA Talk (P4). Copia o banco com a cópia ONLINE do SQLite (consistente com o serviço no ar),
// a chave mestra (sem ela, mídias e segredos não abrem) e, com --completo, as mídias e as sessões do
// WhatsApp. Roda só no servidor; o 3-atualizar.ps1 chama antes de cada atualização.
//
//   node "apps/IA Talk/backend/cli/backup.js" --destino C:\Web\backups [--completo] [--manter 10]
//
// Cria <destino>\ia-talk-AAAAMMDD_HHMMSS\ com ia-talk.db, .chave-mestra, LEIA-ME.txt e (completo)
// midias\ e sessoes\. --manter apaga os backups mais antigos do IA Talk na mesma pasta (padrão 10).
// Restaurar: parar o serviço IAHub-Talk e copiar o conteúdo da pasta para apps\IA Talk\data\.

const fs = require('fs');
const path = require('path');
const config = require('../config');

function lerArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return args;
}

// Carimbo local AAAAMMDD_HHMMSS (o mesmo formato dos backups do IAHub).
function carimbo(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Copia uma pasta tolerando arquivo em uso (sessão do Chrome aberta): conta o que não conseguiu.
function copiarPasta(origem, destino) {
  let copiados = 0; let falhas = 0;
  if (!fs.existsSync(origem)) return { copiados, falhas };
  for (const item of fs.readdirSync(origem, { withFileTypes: true })) {
    const de = path.join(origem, item.name);
    const para = path.join(destino, item.name);
    if (item.isDirectory()) {
      const r = copiarPasta(de, para);
      copiados += r.copiados; falhas += r.falhas;
    } else {
      try { fs.mkdirSync(destino, { recursive: true }); fs.copyFileSync(de, para); copiados++; } catch (_) { falhas++; }
    }
  }
  return { copiados, falhas };
}

// Faz o backup. Devolve { pasta, banco_bytes, chave, midias, sessoes }.
async function executar({ destino, completo = false, manter = 10, dirDados = config.DIR_DADOS, agora = new Date() }) {
  if (!destino) throw new Error('Informe --destino (pasta onde o backup será criado).');
  const banco = path.join(dirDados, 'ia-talk.db');
  if (!fs.existsSync(banco)) throw new Error(`Banco do IA Talk não encontrado em ${banco}.`);
  const pasta = path.join(destino, `ia-talk-${carimbo(agora)}`);
  fs.mkdirSync(pasta, { recursive: true });

  const Database = require('better-sqlite3');
  const db = new Database(banco, { readonly: true, fileMustExist: true });
  try { await db.backup(path.join(pasta, 'ia-talk.db')); } finally { db.close(); }

  const chave = path.join(dirDados, '.chave-mestra');
  const temChave = fs.existsSync(chave);
  if (temChave) fs.copyFileSync(chave, path.join(pasta, '.chave-mestra'));

  const r = { pasta, banco_bytes: fs.statSync(path.join(pasta, 'ia-talk.db')).size, chave: temChave, midias: null, sessoes: null };
  if (completo) {
    r.midias = copiarPasta(path.join(dirDados, 'midias'), path.join(pasta, 'midias'));
    r.sessoes = copiarPasta(path.join(dirDados, 'sessoes'), path.join(pasta, 'sessoes'));
  }
  fs.writeFileSync(path.join(pasta, 'LEIA-ME.txt'), [
    `Backup do IA Talk em ${agora.toISOString()} (versão ${require('../../package-versao.json').versao}).`,
    'Restaurar: pare o serviço IAHub-Talk e copie o conteúdo desta pasta para C:\\Web\\iahub\\apps\\IA Talk\\data\\.',
    'Antes de restaurar, mova para uma pasta de quarentena ia-talk.db, ia-talk.db-wal e ia-talk.db-shm atuais. Nunca deixe WAL/SHM antigos ao lado do banco restaurado.',
    'A .chave-mestra é obrigatória: sem ela as mídias e os segredos cifrados não abrem. Guarde este backup com o mesmo cuidado de uma senha.',
    completo ? 'Backup completo: banco, chave, mídias e sessões do WhatsApp.' : 'Backup rápido: banco e chave (sem mídias e sessões).',
  ].join('\r\n'));

  // Mantém só os N mais recentes do IA Talk nesta pasta (os do IAHub não são tocados).
  const antigos = fs.readdirSync(destino).filter(n => /^ia-talk-\d{8}_\d{6}$/.test(n)).sort().reverse().slice(Math.max(1, Number(manter) || 10));
  for (const n of antigos) fs.rmSync(path.join(destino, n), { recursive: true, force: true });
  return r;
}

if (require.main === module) {
  const args = lerArgs(process.argv.slice(2));
  executar({ destino: args.destino, completo: !!args.completo, manter: args.manter })
    .then((r) => {
      console.log(`Backup do IA Talk: ${r.pasta}`);
      console.log(`  banco: ${(r.banco_bytes / 1024 / 1024).toFixed(1)} MB · chave mestra: ${r.chave ? 'sim' : 'NÃO ENCONTRADA'}`);
      if (r.midias) console.log(`  mídias: ${r.midias.copiados} arquivo(s)${r.midias.falhas ? `, ${r.midias.falhas} em uso não copiado(s)` : ''}`);
      if (r.sessoes) console.log(`  sessões: ${r.sessoes.copiados} arquivo(s)${r.sessoes.falhas ? `, ${r.sessoes.falhas} em uso não copiado(s)` : ''}`);
    })
    .catch((err) => { console.error(`Backup do IA Talk falhou: ${err.message}`); process.exitCode = 1; });
}

module.exports = { executar, carimbo };
