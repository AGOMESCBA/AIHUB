'use strict';

// Consultas prontas ao banco do cliente, pelo Agente Local. Quem escreve o SQL é o administrador, na aba
// Consultas; o sistema de fora só informa o nome da consulta e os valores dos campos. Nunca recebe SQL.
const platform = require('../platform-store');
const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });
const TIPOS = { texto: 'Texto', numero: 'Número', data: 'Data' };
let _db = null;

function db() {
  const d = platform.getDB();
  if (_db !== d) {
    d.exec(`CREATE TABLE IF NOT EXISTS central_apis_consultas (
      id INTEGER PRIMARY KEY AUTOINCREMENT, empresa_id INTEGER NOT NULL, codigo TEXT NOT NULL, nome TEXT NOT NULL, conexao TEXT NOT NULL, sql TEXT NOT NULL,
      campos TEXT NOT NULL DEFAULT '[]', ativa INTEGER NOT NULL DEFAULT 0, atualizado_em TEXT NOT NULL, atualizado_por TEXT, UNIQUE (empresa_id, codigo))`);
    _db = d;
  }
  return d;
}

// Separa o que está entre aspas do resto: palavra proibida e @campo só contam fora das aspas.
const partes = (sql) => sql.split(/('(?:[^']|'')*')/);
const PROIBIDAS = /\b(insert|update|delete|drop|alter|truncate|exec|execute|merge|create|grant|revoke|deny|into|openrowset|openquery|opendatasource|waitfor|shutdown|declare|set|use|go|backup|restore|dbcc|xp_\w+|sp_\w+)\b/i;

function conferirSql(sql, campos) {
  const texto = String(sql || '').trim();
  if (!/^(select|with)\b/i.test(texto)) throw erro('A consulta precisa começar com SELECT ou WITH.');
  if (texto.length > 20000) throw erro('A consulta aceita até 20.000 caracteres.');
  const fora = partes(texto).filter((_, i) => i % 2 === 0), junto = fora.join(' ');
  if (junto.includes("'")) throw erro('Há uma aspa sem par na consulta.');
  if (/;|--|\/\*|@@/.test(junto)) throw erro('Escreva uma consulta só, sem ponto e vírgula, comentário ou variável do servidor.');
  const ruim = PROIBIDAS.exec(junto);
  if (ruim) throw erro(`A consulta é só de leitura. Tire "${ruim[0]}".`);
  if (partes(texto).some((p, i) => i % 2 && campos.some(c => new RegExp(`@${c.nome}\\b`, 'i').test(p)))) throw erro('Escreva o campo sem aspas em volta. As aspas entram sozinhas.');
  const usados = new Set([...junto.matchAll(/@(\w+)/g)].map(m => m[1])), nomes = new Set(campos.map(c => c.nome));
  const faltou = [...usados].find(n => !nomes.has(n)), sobrou = [...nomes].find(n => !usados.has(n));
  if (faltou) throw erro(`Inclua o campo "${faltou}" na lista de campos.`);
  if (sobrou) throw erro(`O campo "${sobrou}" não aparece na consulta. Use @${sobrou}.`);
  return texto;
}
function conferirCampos(campos) {
  const vistos = new Set();
  return (Array.isArray(campos) ? campos : []).map(c => {
    const nome = String(c?.nome || '').trim();
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(nome)) throw erro('Nome de campo: letras minúsculas, números e _, começando com letra.');
    if (vistos.has(nome)) throw erro(`O campo "${nome}" está repetido.`);
    vistos.add(nome);
    if (!Object.hasOwn(TIPOS, c.tipo)) throw erro(`Escolha o tipo do campo "${nome}".`);
    return { nome, tipo: c.tipo };
  });
}

const _ler = (l) => ({ ...l, ativa: !!l.ativa, campos: JSON.parse(l.campos) });
const listar = (empresaId) => db().prepare('SELECT * FROM central_apis_consultas WHERE empresa_id = ? ORDER BY nome').all(Number(empresaId)).map(_ler);
function salvar(empresaId, e, usuario) {
  const nome = String(e.nome || '').trim(), codigo = String(e.codigo || '').trim(), conexao = String(e.conexao || '').trim(), id = Number(e.id) || 0;
  if (nome.length < 3 || nome.length > 80) throw erro('Dê um nome à consulta, de 3 a 80 letras.');
  if (!/^[a-z0-9][a-z0-9-]{2,59}$/.test(codigo)) throw erro('Código: letras minúsculas, números e hífen, de 3 a 60.');
  if (!conexao || conexao.length > 100) throw erro('Informe a conexão do Agente Local.');
  const campos = conferirCampos(e.campos), sql = conferirSql(e.sql, campos), d = db();
  if (d.prepare('SELECT 1 FROM central_apis_consultas WHERE empresa_id = ? AND codigo = ? AND id <> ?').get(Number(empresaId), codigo, id)) throw erro('Já existe uma consulta com este código.', 409);
  const v = [codigo, nome, conexao, sql, JSON.stringify(campos), e.ativa === true ? 1 : 0, new Date().toISOString(), usuario];
  if (id) {
    if (!d.prepare('UPDATE central_apis_consultas SET codigo=?, nome=?, conexao=?, sql=?, campos=?, ativa=?, atualizado_em=?, atualizado_por=? WHERE id=? AND empresa_id=?').run(...v, id, Number(empresaId)).changes) throw erro('Consulta não encontrada.', 404);
  } else d.prepare('INSERT INTO central_apis_consultas (codigo, nome, conexao, sql, campos, ativa, atualizado_em, atualizado_por, empresa_id) VALUES (?,?,?,?,?,?,?,?,?)').run(...v, Number(empresaId));
  return _ler(d.prepare('SELECT * FROM central_apis_consultas WHERE empresa_id = ? AND codigo = ?').get(Number(empresaId), codigo));
}
function excluir(empresaId, id) {
  if (!db().prepare('DELETE FROM central_apis_consultas WHERE id = ? AND empresa_id = ?').run(Number(id), Number(empresaId)).changes) throw erro('Consulta não encontrada.', 404);
}

function _valor(campo, v) {
  if (v === undefined || v === null || v === '') throw erro(`Informe "${campo.nome}".`);
  if (campo.tipo === 'numero') {
    const n = typeof v === 'number' ? v : /^-?\d+(\.\d+)?$/.test(String(v)) ? Number(v) : NaN;
    if (!Number.isFinite(n) || Math.abs(n) > 1e15) throw erro(`"${campo.nome}" precisa ser um número.`);
    return /e/i.test(String(n)) ? n.toFixed(10) : String(n);
  }
  const t = String(v);
  if (typeof v === 'object' || t.length > 200 || /[\u0000-\u001f]/.test(t)) throw erro(`"${campo.nome}" aceita até 200 caracteres, sem quebra de linha.`);
  if (campo.tipo === 'data') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(t)) || new Date(t).toISOString().slice(0, 10) !== t) throw erro(`"${campo.nome}" precisa ser uma data no formato AAAA-MM-DD.`);
    return `'${t.replaceAll('-', '')}'`; // aceito pelo SQL Server como data e pelo Protheus como texto
  }
  return `'${t.replaceAll("'", "''")}'`;
}
/** Consulta ativa com os valores já no lugar. Troca tudo em uma passada: valor nunca é lido como campo. */
function montar(empresaId, codigo, valores = {}) {
  const l = db().prepare('SELECT * FROM central_apis_consultas WHERE empresa_id = ? AND codigo = ? AND ativa = 1').get(Number(empresaId), String(codigo || ''));
  if (!l) throw erro('Consulta não encontrada ou desligada nesta empresa.');
  const c = _ler(l), extra = Object.keys(valores).find(k => !c.campos.some(x => x.nome === k));
  if (extra) throw erro(`Campo desconhecido: "${extra}".`);
  const prontos = new Map(c.campos.map(x => [x.nome, _valor(x, valores[x.nome])]));
  return { conexao: c.conexao, sql: partes(conferirSql(c.sql, c.campos)).map((p, i) => (i % 2 ? p : p.replace(/@(\w+)/g, (_, n) => prontos.get(n)))).join('') };
}

module.exports = { TIPOS, listar, salvar, excluir, montar, conferirSql };
