'use strict';

const { createHash } = require('node:crypto');
const { getDB } = require('../database');
const clientes = require('./radar-clientes-service');
const JANELA_MS = 24 * 60 * 60 * 1000;

// As ocorrências originais continuam individuais. Recalcular pelo vínculo vigente
// permite que um remetente cadastrado depois da coleta também tenha histórico.
function consultar(empresa, fonte, id) {
  const db = getDB();
  const base = db.prepare(`SELECT o.assinatura FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`).get(empresa,fonte,id);
  if (!base) throw Object.assign(new Error('Ocorrência indisponível.'), { radar:true });
  const rows = db.prepare(`SELECT o.id, o.ambiente, o.ocorrido_em_local data, o.metadados_json,
    json_extract(o.pilha_json,'$[0].linha') linha, json_extract(o.pilha_json,'$[0].dataFonte') dataFonte,
    json_array(o.ambiente) ambientes_json, m.remetente, m.id email, o.thread, o.diagnostico_json IS NOT NULL analisado
    FROM radar_log_ocorrencias o JOIN radar_log_anexos a ON a.id=o.anexo_id
    JOIN radar_log_emails m ON m.id=a.email_id
    WHERE o.assinatura=? AND m.empresa_id=? AND m.fonte_id=?
    ORDER BY o.ocorrido_em_local,o.id`).all(base.assinatura,empresa,fonte);
  clientes.associar(empresa,fonte,rows);
  const atual = rows.find(r=>r.id===Number(id));
  function contexto(r) {
    const m = JSON.parse(r.metadados_json);
    const build = m.build || m['totvs server build'] || m.appversion || m['totvs server version'];
    // Uma estação ou um IP de slave não identificam o cliente.
    if (!r.cddepartment || !r.ambiente || !build || !Number.isFinite(Date.parse(r.data?.replace(' ','T')+'Z'))) return null;
    return JSON.stringify([empresa,fonte,r.cddepartment,r.ambiente.toLowerCase(),base.assinatura,r.linha,r.dataFonte,
      build,m.appversion,m['totvs server version'],m.rpo,m.CRELEASERPO,m['totvs rpo release'],m['rpo version'],m.CEMPANT,m.CFILANT]);
  }
  const chave = contexto(atual);
  const candidatos = chave ? rows.filter(r=>contexto(r)===chave) : [atual];
  const instante = r=>Date.parse(r.data.replace(' ','T')+'Z');
  let inicio = candidatos.indexOf(atual), fim = inicio;
  while (inicio>0 && instante(candidatos[inicio])-instante(candidatos[inicio-1])<JANELA_MS) inicio--;
  while (fim+1<candidatos.length && instante(candidatos[fim+1])-instante(candidatos[fim])<JANELA_MS) fim++;
  const grupo = candidatos.slice(inicio,fim+1);
  const principal = grupo.reduce((a,b)=>a.id<b.id?a:b);
  const codigo = createHash('sha256').update(JSON.stringify([chave,principal.id])).digest('hex');
  return { codigo, agrupavel:!!chave, cliente:atual.cliente, principal:principal.id, quantidade:grupo.length,
    vinculo: atual.cliente ? {
      identificacao:atual.identificacao, cddepartment:atual.cddepartment, solicitante:atual.solicitante,
      cduser:atual.cduser, iduser:atual.iduser, documento:atual.documento, email:atual.emailSolicitante
    } : null,
    emails:new Set(grupo.map(r=>r.email)).size, primeira:grupo[0].data, ultima:grupo.at(-1).data,
    analisadas:grupo.filter(r=>r.analisado).map(r=>r.id),
    historico:grupo.slice(-50).reverse().map(({id,email,data,thread})=>({id,email,data,thread})) };
}

async function conferirAbertura(empresa, fonte, id) {
  const inicial = consultar(empresa,fonte,id);
  const falha = mensagem => { throw Object.assign(new Error(mensagem), { radar:true }); };
  if (!inicial.vinculo) falha('Confira o vínculo do cliente antes de consultar a abertura.');
  const lista = await clientes.buscar(empresa,fonte,inicial.vinculo.cduser,true,{aberturaRadar:true});
  const { vinculo:v, cliente } = consultar(empresa,fonte,id);
  const c = lista[0];
  if (!v || v.cduser !== inicial.vinculo.cduser || v.cddepartment !== inicial.vinculo.cddepartment)
    falha('O vínculo mudou durante a consulta. Reabra a prévia.');
  if (!lista.length || !['52','53'].includes(c.area))
    falha('Solicitante indisponível para abertura. Confira usuário ativo, posição padrão 71 ou 77 e departamento ativo da área 52 ou 53.');
  if (lista.length !== 1 || c.cduser !== v.cduser || c.cddepartment !== v.cddepartment)
    falha('Solicitante inativo, ambíguo ou com departamento diferente. Revise Clientes e remetentes.');
  const campos = {cliente:'cliente', documento:'identificador do departamento', solicitante:'solicitante', iduser:'IDUSER', email:'e-mail'};
  const divergentes = Object.keys(campos).filter(k=>!c[k] || c[k] !== (k==='cliente' ? cliente : v[k]));
  if (divergentes.length) falha('Revise os dados ausentes ou divergentes em Clientes e remetentes ('+
    divergentes.map(k=>campos[k]).join(', ')+').');
  // Valores iniciais apenas. O workflow pode alterar as matrículas nas atividades seguintes.
  return { cliente, vinculo:v, telefone:c.telefone, area:c.area, areaNome:c.areaNome, funcao:c.funcao, abertura:{
    TEXTO77:'IA-EMAIL', IDSLAPA:'PA',
    MATRILOGADO:c.iduser, CDUSAT:c.iduser, CODIGOUSUARIO:c.solicitante+' - '+c.cliente, FUNC:c.cargo || null
  }};
}

module.exports = { consultar, conferirAbertura };
