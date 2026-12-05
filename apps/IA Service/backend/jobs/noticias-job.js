'use strict';
const database = require('../database');
function partes(i) { const m=/^(\d+):(\d+)$/.exec(String(i)); return m ? [Number(m[1]),Number(m[2])] : []; }
module.exports = {
  id:'ia-service.noticias', nome:'Notícias de sistemas', descricao:'Busca notícias nas fontes ativas e envia avisos configurados.', idempotente:true, agendarNoModoSite:true, timeoutMs:2*60*60*1000,
  preparar() { try { database.getDB(); } catch (_) { database.abrirDBSemMigrar(); } const pendentes=database.migracoesPendentes(); if(pendentes.length) throw new Error(`Banco do IA Service com migrações pendentes: ${pendentes.join(', ')}.`); },
  instancias() { const agora=new Date().toISOString(); return database.getDB().prepare('SELECT empresa_id,id,proxima_em FROM noticias_agendas WHERE ativa=1 AND excluida=0').all().map(r=>({instancia:`${r.empresa_id}:${r.id}`,devida:!!r.proxima_em&&r.proxima_em<=agora,devidaDesde:r.proxima_em,proximaEm:r.proxima_em})); },
  empresaDaInstancia(i) { return partes(i)[0]||null; },
  instanciaValida(i) { const [empresa,id]=partes(i); return !!empresa&&!!id&&!!database.getDB().prepare('SELECT 1 FROM noticias_agendas WHERE empresa_id=? AND id=? AND excluida=0').get(empresa,id); },
  async executar(i,{origem}={}) { const [empresa,id]=partes(i); if(!this.instanciaValida(i)) throw new Error('Agendamento inválido.'); const service=require('../services/noticias-agendas-service'), antes=service.obter(empresa,id), resultado=await service.executar(empresa,id); if(origem!=='manual'&&antes.ativa) database.getDB().prepare('UPDATE noticias_agendas SET proxima_em=? WHERE empresa_id=? AND id=? AND ativa=1 AND excluida=0 AND proxima_em=?').run(require('../services/noticias-horarios').calcular(antes),empresa,id,antes.proximaEm); return {resultado:resultado.erros.length||resultado.observacoes?.length?'aviso':'ok',resumo:{fontes:resultado.fontes,erros:resultado.erros,observacoes:resultado.observacoes||[],enviosProcessados:resultado.processados}}; },
};
