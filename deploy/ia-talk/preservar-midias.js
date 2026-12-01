'use strict';

// IA Talk — proteção dos anexos num banco restaurado (retorno de versão). J2A Consultoria.
// Um banco de antes da migração 19 ainda traz o prazo de 180 dias em midias.expira_em, e a versão
// antiga do IA Talk apaga do disco os arquivos vencidos a cada 6 h. Este passo, rodado pelo
// 3-atualizar.ps1 (falha) e pelo 4-restaurar.ps1 ANTES de religar o serviço, deixa todo anexo
// ainda guardado sem vencimento e cria os mesmos gatilhos da migração 19 (IF NOT EXISTS), que
// valem também para o que a versão antiga gravar depois. Não apaga, não restaura e não migra nada.
//
//   node preservar-midias.js --banco "C:\Web\iahub\apps\IA Talk\data\ia-talk.db" --projeto C:\Web\iahub
//
// Saída 0 = protegido (ou banco sem tabela de mídias); 1 = falhou (não religar o serviço).

const fs = require('fs');

const SEM_VENCIMENTO = '9999-12-31T23:59:59.999Z';
const SQL = `
  UPDATE midias SET expira_em = '${SEM_VENCIMENTO}' WHERE caminho IS NOT NULL AND apagada_em IS NULL AND expira_em <> '${SEM_VENCIMENTO}';
  CREATE TRIGGER IF NOT EXISTS midias_sem_expiracao_insert AFTER INSERT ON midias
    WHEN NEW.caminho IS NOT NULL AND NEW.apagada_em IS NULL AND NEW.expira_em <> '${SEM_VENCIMENTO}'
    BEGIN UPDATE midias SET expira_em = '${SEM_VENCIMENTO}' WHERE id = NEW.id; END;
  CREATE TRIGGER IF NOT EXISTS midias_sem_expiracao_update AFTER UPDATE OF expira_em, caminho, apagada_em ON midias
    WHEN NEW.caminho IS NOT NULL AND NEW.apagada_em IS NULL AND NEW.expira_em <> '${SEM_VENCIMENTO}'
    BEGIN UPDATE midias SET expira_em = '${SEM_VENCIMENTO}' WHERE id = NEW.id; END;`;

/** Lê --nome valor da linha de comando. */
function argumento(nome) {
  const i = process.argv.indexOf(`--${nome}`);
  return i > 0 ? process.argv[i + 1] : null;
}

/**
 * Protege os anexos de um banco do IA Talk. Devolve { tabela: boolean, protegidas: number }.
 * Lança se o banco não existir ou não puder ser gravado.
 */
function preservar(banco, Database) {
  if (!banco || !fs.existsSync(banco)) throw new Error(`Banco não encontrado: ${banco}`);
  const db = new Database(banco, { fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'midias'").get()) return { tabela: false, protegidas: 0 };
    const antes = db.prepare(`SELECT COUNT(*) AS n FROM midias WHERE caminho IS NOT NULL AND apagada_em IS NULL AND expira_em <> ?`).get(SEM_VENCIMENTO).n;
    db.transaction(() => db.exec(SQL))();
    const restantes = db.prepare(`SELECT COUNT(*) AS n FROM midias WHERE caminho IS NOT NULL AND apagada_em IS NULL AND expira_em <> ?`).get(SEM_VENCIMENTO).n;
    if (restantes) throw new Error(`${restantes} anexo(s) continuam com vencimento.`);
    return { tabela: true, protegidas: antes };
  } finally { db.close(); }
}

if (require.main === module) {
  try {
    const projeto = argumento('projeto') || 'C:\\Web\\iahub';
    const Database = require(require.resolve('better-sqlite3', { paths: [projeto, __dirname] }));
    const r = preservar(argumento('banco'), Database);
    console.log(r.tabela ? `Anexos protegidos contra exclusão automática (${r.protegidas} ajustado(s)).` : 'Banco sem tabela de mídias: nada a proteger.');
  } catch (err) {
    console.error(`Falha ao proteger os anexos: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { preservar, SEM_VENCIMENTO };
