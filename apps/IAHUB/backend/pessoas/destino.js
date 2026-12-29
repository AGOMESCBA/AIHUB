'use strict';
const sqlite = require('better-sqlite3');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Nunca recebe caminho de banco do chamador. Cada laboratório é descartável.
function abrirDestino(persistente=false) {
  const dir = persistente ? path.join(__dirname,'../../data') : fs.mkdtempSync(path.join(os.tmpdir(),'hub-pessoas-'));
  const arquivo = path.join(dir,persistente?'pessoas-homologacao.db':'teste.sqlite');
  const comandos=new Map();
  function conectar(){
    const conexao=new sqlite(arquivo,{timeout:2000});
    try{
      conexao.pragma('journal_mode = WAL');
      conexao.pragma('foreign_keys = ON');
      return conexao;
    }catch(err){conexao.close();throw err;}
  }
  let db;
  function abrir() {
    db = conectar();
    db.exec(`
      CREATE TABLE IF NOT EXISTS HUB_Lote (
        id TEXT PRIMARY KEY, empresa TEXT NOT NULL, anterior TEXT REFERENCES HUB_Lote,
        referencia TEXT NOT NULL, assinatura TEXT NOT NULL, operador TEXT NOT NULL,
        estado TEXT NOT NULL, checkpoint INTEGER DEFAULT 0, instante TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS preparando ON HUB_Lote(empresa) WHERE estado='preparando';
      CREATE UNIQUE INDEX IF NOT EXISTS vigente ON HUB_Lote(empresa) WHERE estado='vigente';
      CREATE TABLE IF NOT EXISTS HUB_Pessoa (
        empresa TEXT, chave TEXT, uuid TEXT UNIQUE, PRIMARY KEY(empresa,chave));
      CREATE TABLE IF NOT EXISTS HUB_Vinculo (
        lote TEXT REFERENCES HUB_Lote, pessoa TEXT REFERENCES HUB_Pessoa(uuid), tipo TEXT,
        PRIMARY KEY(lote,pessoa,tipo));
      CREATE TABLE IF NOT EXISTS HUB_Titularidade (
        lote TEXT REFERENCES HUB_Lote, pessoa TEXT REFERENCES HUB_Pessoa(uuid),
        telefone TEXT, inicio TEXT, fim TEXT, PRIMARY KEY(lote,pessoa));
      CREATE TABLE IF NOT EXISTS HUB_Origem (
        lote TEXT REFERENCES HUB_Lote, origem TEXT, pessoa TEXT REFERENCES HUB_Pessoa(uuid),
        versao INTEGER, justificativa TEXT, espelho TEXT, PRIMARY KEY(lote,origem));
      CREATE TABLE IF NOT EXISTS HUB_Evento (
        seq INTEGER PRIMARY KEY, empresa TEXT, operador TEXT, tipo TEXT, alvo TEXT, instante TEXT, dados TEXT);
      CREATE TABLE IF NOT EXISTS HUB_OperacaoNome (
        id TEXT PRIMARY KEY, empresa TEXT NOT NULL, operador TEXT NOT NULL, chave INTEGER NOT NULL,
        ficha TEXT NOT NULL, conta TEXT NOT NULL, lote TEXT NOT NULL, origem TEXT NOT NULL,
        referencia TEXT NOT NULL, antes TEXT NOT NULL, depois TEXT NOT NULL, retorno TEXT,
        estado TEXT NOT NULL, expira INTEGER NOT NULL, proposta TEXT, ordem_aplicacao INTEGER);
      CREATE INDEX IF NOT EXISTS HUB_OperacaoNomeEstado ON HUB_OperacaoNome(empresa,estado,conta);
      CREATE UNIQUE INDEX IF NOT EXISTS HUB_OperacaoNomePendente ON HUB_OperacaoNome(conta) WHERE estado='aplicando';
      CREATE TABLE IF NOT EXISTS HUB_OperacaoSistema (
        id TEXT PRIMARY KEY, empresa TEXT NOT NULL, sistema TEXT NOT NULL, operador TEXT NOT NULL,
        chave INTEGER NOT NULL, ficha TEXT NOT NULL, alvo TEXT NOT NULL, acao TEXT NOT NULL,
        lote TEXT NOT NULL, referencia TEXT NOT NULL, antes_hash TEXT NOT NULL, depois_hash TEXT NOT NULL,
        proposta_hash TEXT, payload_reversao TEXT, retorno TEXT, estado TEXT NOT NULL,
        expira INTEGER NOT NULL, ordem_aplicacao INTEGER);
      CREATE INDEX IF NOT EXISTS HUB_OperacaoSistemaEstado ON HUB_OperacaoSistema(empresa,sistema,estado,alvo);
      CREATE UNIQUE INDEX IF NOT EXISTS HUB_OperacaoSistemaPendente ON HUB_OperacaoSistema(sistema,alvo) WHERE estado='aplicando';
      CREATE INDEX IF NOT EXISTS HUB_EventoEmpresaSeq ON HUB_Evento(empresa,seq);
    `);
    try{db.exec('ALTER TABLE HUB_OperacaoNome ADD COLUMN ordem_aplicacao INTEGER');}catch{}
  }
  abrir();
  const sql = s=>{
    if(!comandos.has(s)){
      if(comandos.size>=128) comandos.delete(comandos.keys().next().value);
      comandos.set(s,db.prepare(s));
    }
    return comandos.get(s);
  };
  const atomico = fn=>db.transaction(fn).immediate();
  const agora = ()=>new Date().toISOString();
  const lote = (empresa,estado='vigente')=>sql('SELECT * FROM HUB_Lote WHERE empresa=? AND estado=?').get(empresa,estado);
  // Log somente de acréscimo. Reutilize os eventos já lidos sem manter empresas ilimitadas na memória.
  const cacheEventos=new Map();
  function eventos(empresa){
    const anteriores=cacheEventos.get(empresa)||[];
    const novos=sql('SELECT * FROM HUB_Evento WHERE empresa=? AND seq>? ORDER BY seq')
      .all(empresa,anteriores.at(-1)?.seq||0).map(e=>({...e,dados:JSON.parse(e.dados)}));
    const lista=novos.length?anteriores.concat(novos):anteriores;
    if(!db.inTransaction){
      cacheEventos.delete(empresa);
      if(cacheEventos.size>=8) cacheEventos.delete(cacheEventos.keys().next().value);
      if(lista.length<=10000) cacheEventos.set(empresa,lista);
    }
    return lista;
  }
  const evento = (empresa,autor,tipo,alvo,dados={})=>sql('INSERT INTO HUB_Evento VALUES(NULL,?,?,?,?,?,?)')
    .run(empresa,autor,tipo,alvo,agora(),JSON.stringify(dados));
  function estado(empresa) {
    const atual=lote(empresa), historico=eventos(empresa), separados=new Set();
    for(const e of historico) {
      if(e.tipo==='Manter separados') separados.add(e.alvo);
      if(e.tipo==='Desfazer separação') separados.delete(e.alvo);
    }
    const anteriores=new Map(sql('SELECT origem,espelho FROM HUB_Origem WHERE lote=?').all(atual?.id || null)
      .map(r=>[r.origem,JSON.parse(r.espelho)]));
    return {atual,historico,separados,anteriores,versao:historico.findLast(e=>e.tipo!=='Uso da rotina')?.seq || 0};
  }

  function gravar(item,p,registros,provas) {
    sql('INSERT INTO HUB_Pessoa VALUES(?,?,?) ON CONFLICT(empresa,chave) DO NOTHING')
      .run(item.empresa,p.id,randomUUID());
    const {uuid}=sql('SELECT uuid FROM HUB_Pessoa WHERE empresa=? AND chave=?').get(item.empresa,p.id);
    for(const tipo of p.tipos) sql('INSERT INTO HUB_Vinculo VALUES(?,?,?)').run(item.id,uuid,tipo);
    const anterior=sql('SELECT * FROM HUB_Titularidade WHERE lote=? AND pessoa=?').get(item.anterior,uuid);
    const inicio=anterior?.telefone===p.telefone && !anterior.fim ? anterior.inicio : item.instante;
    sql('INSERT INTO HUB_Titularidade VALUES(?,?,?,?,?)').run(item.id,uuid,p.telefone,inicio,p.ativo?null:item.instante);
    for(const origem of p.chaves) {
      const r=registros.get(origem);
      sql('INSERT INTO HUB_Origem VALUES(?,?,?,?,?,?)').run(item.id,origem,uuid,r.versao,
        provas.get(origem)?.justificativa || 'Registro independente, sem fusão',JSON.stringify(r));
    }
  }

  // O processo local é o único proprietário do arquivo. Uma queda deixa apenas
  // linhas em preparação. Só o ponteiro vigente participa das leituras.
  function confirmar(ctx,validar,aposCheckpoint) {
    const {empresa,autor,referencia,assinatura,pessoas,registros,provas}=ctx;
    const item=atomico(()=>{
      validar();
      const atual=lote(empresa);
      let emCurso=lote(empresa,'preparando');
      if(emCurso && (emCurso.referencia!==referencia || emCurso.operador!==autor)) {
        sql("UPDATE HUB_Lote SET estado='descartado' WHERE id=?").run(emCurso.id);
        evento(empresa,autor,'Preparação invalidada',emCurso.id);
        return null;
      }
      if(atual?.assinatura===assinatura) return atual;
      if(!emCurso) {
        sql("INSERT INTO HUB_Lote VALUES(?,?,?,?,?,?,'preparando',0,?)")
          .run(randomUUID(),empresa,atual?.id || null,referencia,assinatura,autor,agora());
        emCurso=lote(empresa,'preparando');
      }
      return emCurso;
    });
    if(!item) return 'Preparação invalidada. Gere nova prévia.';
    if(item.estado==='vigente') return 'Sem diferenças. Nenhuma duplicata.';
    const passo=pessoas.length>100?250:4;
    for(let i=item.checkpoint;i<pessoas.length;i+=passo) {
      const fim=Math.min(i+passo,pessoas.length);
      atomico(()=>{
        for(const p of pessoas.slice(i,fim)) gravar(item,p,registros,provas);
        sql('UPDATE HUB_Lote SET checkpoint=? WHERE id=?').run(fim,item.id);
      });
      aposCheckpoint?.(fim);
    }
    atomico(()=>{
      validar();
      sql("UPDATE HUB_Lote SET estado='anterior' WHERE id=?").run(item.anterior);
      sql("UPDATE HUB_Lote SET estado='vigente' WHERE id=?").run(item.id);
      evento(empresa,autor,'Lote confirmado',item.id,{registros:registros.size,checkpoint:pessoas.length});
    });
    return 'Lote confirmado no destino isolado.';
  }

  function gravarLote({empresa,autor,referencia,assinatura,pessoas,registros,provas,eventoTipo,eventoDados}) {
    return atomico(()=>{
      const atual=lote(empresa);
      if(atual?.assinatura===assinatura) return 'Sem diferenças. Nenhuma duplicata.';
      const id=randomUUID();
      const inst=agora();
      if(atual) sql("UPDATE HUB_Lote SET estado='anterior' WHERE id=?").run(atual.id);
      sql("INSERT INTO HUB_Lote VALUES(?,?,?,?,?,?,'vigente',?,?)")
        .run(id,empresa,atual?.id || null,referencia,assinatura,autor,pessoas.length,inst);
      const item={id,empresa,anterior:atual?.id || null,instante:inst};
      for(const p of pessoas) gravar(item,p,registros,provas);
      evento(empresa,autor,eventoTipo,id,eventoDados || {registros:registros.size});
      return null;
    });
  }

  function reverter(empresa,autor,id) {
    const atual=lote(empresa);
    if(!atual || atual.id!==id) throw Error('Lote divergente.');
    sql("UPDATE HUB_Lote SET estado='revertido' WHERE id=?").run(id);
    sql("UPDATE HUB_Lote SET estado='vigente' WHERE id=?").run(atual.anterior);
    evento(empresa,autor,'Lote revertido',id,{restaurado:atual.anterior});
  }

  return {registroSimulacoes:()=>require('./registro-simulacoes').registroSimulacoes(conectar()),
    estado,evento,atomico,confirmar,gravarLote,reverter:(...args)=>atomico(()=>reverter(...args)),lote,
    gravarSql:(consulta,...args)=>sql(consulta).run(...args),
    consultar:(consulta,...args)=>sql(consulta).all(...args),
    reabrir(){comandos.clear();cacheEventos.clear();db.close();abrir();},
    fechar(){
      db.close();
      if(persistente) return;
      fs.unlinkSync(arquivo);
      fs.rmdirSync(dir);
    }};
}
module.exports={abrirDestino};
