'use strict';
// Política compartilhada de coleta por empresa e avaliação das datas das notícias.
const database=require('../database');
const PERIODOS=Object.freeze([5,10,15,20,30]);

/** Devolve os períodos configurados; empresas sem configuração usam 30 dias na coleta e 10 no Chat. */
function obter(empresa) {
  const r=database.getDB().prepare('SELECT periodo_dias, periodo_chat_dias FROM noticias_configuracao WHERE empresa_id=?').get(empresa);
  return {periodoDias:r?.periodo_dias ?? 30, periodoChatDias:r?.periodo_chat_dias ?? 10};
}

/** Salva a política e devolve à fila as páginas antes ignoradas, para reavaliá-las. */
function salvar(empresa,periodoDias,periodoChatDias) {
  if(!Number.isSafeInteger(periodoDias)||!PERIODOS.includes(periodoDias)) throw Object.assign(new Error('Selecione um período válido.'),{status:400});
  const db=database.getDB(); return db.transaction(()=>{
    if(db.prepare('SELECT 1 FROM noticias_travas WHERE empresa_id=? AND expira_em>? LIMIT 1').get(empresa,new Date().toISOString())) throw Object.assign(new Error('Aguarde a coleta em andamento antes de alterar o período.'),{status:409});
    const antes=obter(empresa);
    const chatDias=periodoChatDias===undefined ? antes.periodoChatDias : periodoChatDias;
    if(!Number.isSafeInteger(chatDias)||!PERIODOS.includes(chatDias)) throw Object.assign(new Error('Selecione um período válido para o Chat.'),{status:400});
    db.prepare('INSERT INTO noticias_configuracao (empresa_id,periodo_dias,periodo_chat_dias,atualizado_em) VALUES (?,?,?,?) ON CONFLICT(empresa_id) DO UPDATE SET periodo_dias=excluded.periodo_dias,periodo_chat_dias=excluded.periodo_chat_dias,atualizado_em=excluded.atualizado_em').run(empresa,periodoDias,chatDias,new Date().toISOString());
    if(periodoDias>antes.periodoDias) db.prepare('UPDATE noticias_fila SET verificado_em=NULL,ultimo_erro=NULL,ignorado_periodo=0 WHERE empresa_id=? AND ignorado_periodo=1').run(empresa);
    return {periodoDias, periodoChatDias:chatDias};
  }).immediate();
}

/** Compara datas de calendário em UTC; sem data exige a opção explícita da fonte. */
function avaliar(publicadaEm,periodoDias,enviarSemData,agora=new Date()) {
  if(!publicadaEm) return enviarSemData?'permitida':'sem_data';
  const hoje=Date.UTC(agora.getUTCFullYear(),agora.getUTCMonth(),agora.getUTCDate());
  const data=Date.parse(`${publicadaEm}T00:00:00Z`);
  if(!Number.isFinite(data)) return enviarSemData?'permitida':'sem_data';
  return data>=hoje-periodoDias*86400000?'permitida':'antiga';
}
module.exports={obter,salvar,avaliar,PERIODOS};
