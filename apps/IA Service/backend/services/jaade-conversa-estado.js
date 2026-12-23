'use strict';

// Etapa da conversa da Jaade gravada no banco (Fase 2, chave iatalk.jaade.maquina_v2).
// Uma linha por conversa do IA Talk. Os dados (sistema, relato, anexo, pilha do "voltar",
// versão do resumo, última resposta) ficam cifrados com crypto-envelope. Troca de dono da
// conversa (responsavel_versao diferente) ou prazo vencido valem como conversa nova.
// Gravação com controle otimista: quem leu a versão N só grava se ainda for N.
const {getDB}=require('../database');
const {encryptSecret,decryptSecret}=require('./crypto-envelope');

const ETAPAS=new Set(['MENU','SISTEMA','RELATO','ANEXO','ANEXO_FALHOU','CONFIRMACAO','CORRIGIR_CAMPO']);
const VALIDADE_MS=15*60000;

const escopo=c=>[c.empresa,String(c.aplicacao),String(c.canal),String(c.conversa)];
const SQL_ESCOPO='empresa=? AND aplicacao=? AND canal=? AND conversa=?';

/**
 * Estado vigente da conversa ou null (sem linha, outra versão do dono, prazo vencido ou
 * conteúdo ilegível). Com expirou:true quando havia estado e o prazo venceu.
 */
function ler(ctx,agora=Date.now()) {
  const r=getDB().prepare('SELECT * FROM jaade_conversa_estado WHERE '+SQL_ESCOPO).get(...escopo(ctx));
  if (!r) return null;
  if (r.responsavel_versao!==ctx.responsavel_versao) return {vazio:true,versaoLinha:r.versao};
  let dados;
  try { dados=JSON.parse(decryptSecret(r.dados)); } catch { return {vazio:true,versaoLinha:r.versao,ilegivel:true}; }
  if (r.expira<=agora) return {vazio:true,versaoLinha:r.versao,expirou:true,dados,etapa:r.etapa};
  return {etapa:r.etapa,dados,versaoLinha:r.versao,atualizado:r.atualizado};
}

/**
 * Grava a etapa e os dados. versaoLida: a versão da linha lida (null quando não havia linha).
 * Devolve false se outra gravação passou na frente (o evento é reprocessado pela fila).
 */
function gravar(ctx,{etapa,dados},versaoLida,agora=Date.now()) {
  if (!ETAPAS.has(etapa)) throw new Error('Etapa inválida: '+etapa);
  const db=getDB(), cifrado=encryptSecret(JSON.stringify(dados||{}));
  if (versaoLida==null) {
    const r=db.prepare(`INSERT INTO jaade_conversa_estado (empresa,aplicacao,canal,conversa,responsavel_versao,etapa,dados,versao,criado,atualizado,expira)
      VALUES (?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(empresa,aplicacao,canal,conversa) DO NOTHING`)
      .run(...escopo(ctx),ctx.responsavel_versao,etapa,cifrado,agora,agora,agora+VALIDADE_MS);
    return r.changes===1;
  }
  return db.prepare(`UPDATE jaade_conversa_estado SET responsavel_versao=?,etapa=?,dados=?,versao=versao+1,atualizado=?,expira=?
    WHERE ${SQL_ESCOPO} AND versao=?`).run(ctx.responsavel_versao,etapa,cifrado,agora,agora+VALIDADE_MS,...escopo(ctx),versaoLida).changes===1;
}

/** Apaga o estado da conversa (fim do atendimento, troca de dono). */
function limpar(ctx) {
  return getDB().prepare('DELETE FROM jaade_conversa_estado WHERE '+SQL_ESCOPO).run(...escopo(ctx)).changes;
}

/** Limpeza de estados vencidos há mais de 1 dia (chamada oportunista, consulta pelo índice). */
function limparVencidos(agora=Date.now()) {
  return getDB().prepare('DELETE FROM jaade_conversa_estado WHERE expira<?').run(agora-86400000).changes;
}

module.exports={ler,gravar,limpar,limparVencidos,ETAPAS,VALIDADE_MS};
