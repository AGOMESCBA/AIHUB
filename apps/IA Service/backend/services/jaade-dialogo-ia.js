'use strict';

// IA no diálogo da abertura de chamado pelo WhatsApp (Fase 3, chave iatalk.jaade.dialogo_ia).
// docs/jaade-whatsapp-prompt-desenvolvimento.md §3.5: dois contratos, nenhum poder sobre o fluxo.
//
// - Classificador: devolve SÓ uma das opções que o código ofereceu para a etapa, ou 'nenhuma'.
//   Resposta fora da lista, JSON inválido, erro ou prazo estourado = 'nenhuma'.
// - Redator: reescreve, de forma curta e natural, a explicação de uma entrada inválida. O código
//   confere o texto (sem promessa de abertura, protocolo, ambiente, senha ou dado inventado, até
//   700 caracteres) e acrescenta o bloco fixo de opções. Qualquer falha = texto fixo do código.
//
// A resposta ao cliente nunca depende da IA estar no ar. A etapa, a confirmação, o cancelamento e a
// abertura do chamado continuam 100% no código (jaade-maquina-v2.js).
const {protegerTexto}=require('./jaade-protecao');

const PRAZO_MS=8000;
let prazoMs=PRAZO_MS; // só os testes mudam (_definirPrazo)
const LIMITE_REDACAO=700;

function ligado(empresa) {
  try {
    const v=require('../../../IAHUB/backend/parametros/store').valores(empresa)||{};
    return v['iatalk.jaade.dialogo_ia']===true && v['iatalk.jaade.maquina_v2']===true;
  } catch { return false; }
}

// Prazo rígido, independente do cliente HTTP: o que passar disso é descartado.
function comPrazo(promessa,ms) {
  let timer;
  return Promise.race([
    Promise.resolve(promessa).finally(()=>clearTimeout(timer)),
    new Promise((_,rej)=>{ timer=setTimeout(()=>rej(new Error('prazo da IA excedido')),ms); }),
  ]);
}

async function chamar(empresa,system,user,{json=false,maxTokens=200}={}) {
  const aiCfg=require('./ai-config-service');
  const aiCli=require('./ai-provider-client');
  const {keys,cfg}=aiCfg.resolverKeysEOrdem(empresa);
  if (!aiCli.candidatosElegiveis(keys,cfg).length) return null;
  const r=await comPrazo(aiCli.chamarIA(keys,cfg,system,user,[],
    {maxTokens,timeoutMs:prazoMs,totalTimeoutMs:prazoMs,maxProviderRounds:1,temperature:json?0:0.3,...(json?{json:true}:{})}),prazoMs+200);
  return String(r?.texto||'').trim()||null;
}

const SYSTEM_CLASSIFICADOR=[
  'Você classifica UMA mensagem de cliente numa etapa de abertura de chamado de suporte.',
  'Responda APENAS um JSON no formato {"opcao":"<id>"}, onde <id> é exatamente um dos ids da lista recebida, ou "nenhuma".',
  'Use "nenhuma" se a mensagem não corresponder com clareza a uma única opção. Nunca invente ids.',
].join(' ');

/**
 * @param {object} p
 * @param {number} p.empresa
 * @param {string} p.etapa
 * @param {{id:string,descricao:string}[]} p.opcoes
 * @param {string} p.mensagem
 * @returns {Promise<string>} um id de p.opcoes ou 'nenhuma'
 */
async function classificar({empresa,etapa,opcoes,mensagem}) {
  const ids=(opcoes||[]).map(o=>o.id);
  const texto=protegerTexto(String(mensagem||'')).trim().slice(0,500);
  if (!ids.length || !texto) return 'nenhuma';
  try {
    const bruto=await chamar(empresa,SYSTEM_CLASSIFICADOR,JSON.stringify({etapa,opcoes,mensagem:texto}),{json:true,maxTokens:40});
    if (!bruto) return 'nenhuma';
    const json=JSON.parse(bruto.replace(/^```(?:json)?\s*|\s*```$/g,''));
    const opcao=typeof json?.opcao==='string' ? json.opcao.trim() : '';
    return ids.includes(opcao) ? opcao : 'nenhuma';
  } catch { return 'nenhuma'; }
}

const SYSTEM_REDATOR=[
  'Você é a Jaade, assistente de suporte que abre chamados pelo WhatsApp, em português do Brasil.',
  'Escreva UMA resposta curta (no máximo 3 frases), empática e natural, explicando ao cliente o que é esperado na etapa atual.',
  'Regras obrigatórias:',
  '- Nunca diga que o chamado foi aberto, registrado ou criado, e nunca cite número de chamado ou protocolo.',
  '- Nunca pergunte sobre ambiente (produção/homologação) e nunca peça senha, token ou credencial.',
  '- Não invente dados: use só o que veio em "dados" e "mensagem".',
  '- Não liste as opções numeradas: o sistema acrescenta as opções depois do seu texto.',
  '- Formatação de WhatsApp: *negrito* com um asterisco, sem títulos, sem listas longas, sem links.',
  '- Não cite os comandos (voltar, corrigir, mudar sistema, cancelar): o sistema já acrescenta esse lembrete.',
].join('\n');

// Conferência do texto da IA (código). Devolve o texto limpo ou null (usar o texto fixo).
function conferirRedacao(texto,{mensagem='',dados={}}={}) {
  let t=String(texto||'').replace(/\r/g,'').trim();
  if (!t) return null;
  t=t.replace(/\*\*(.+?)\*\*/g,'*$1*').replace(/^#{1,6}\s*/gm,'').replace(/^["“]+|["”]+$/g,'').trim();
  if (t.length>LIMITE_REDACAO) return null;
  const s=t.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  if (/chamado\s+(?:\w+\s+){0,2}(?:aberto|registrado|criado|gerado|cadastrado)/.test(s)) return null;
  if (/\b(?:abri|registrei|criei|gerei)\s+(?:o\s+|seu\s+|um\s+)?chamado/.test(s)) return null;
  if (/protocolo|\bja-\d/.test(s)) return null;
  if (/ambiente|homologa|producao/.test(s)) return null;
  if (/senha|password|token|credencia/.test(s)) return null;
  if (/https?:\/\/|www\.|[\w.+-]+@[\w-]+\.[\w.]+/.test(s)) return null;
  // Lembrete de comandos escrito pela IA sai (o sistema já acrescenta o dele): só o trecho que os cita.
  const trechos=t.split(/(?<=[.!?;])\s+/);
  const mantidos=trechos.filter(trecho=>{
    const x=trecho.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    return !(/\b(?:digitar|digite|escrever|escreva)\b/.test(x) && /\b(?:voltar|corrigir|cancelar)\b/.test(x));
  });
  if (mantidos.length!==trechos.length) t=mantidos.join(' ').replace(/;\s*$/,'.').trim();
  if (!t) return null;
  // Números com 3+ dígitos que não vieram do cliente nem dos dados = dado inventado.
  const conhecidos=`${mensagem} ${JSON.stringify(dados)}`;
  for (const num of t.match(/\d{3,}/g)||[]) if (!conhecidos.includes(num)) return null;
  return t;
}

/**
 * Reescreve a explicação de uma entrada inválida. Nunca lança.
 * @returns {Promise<string|null>} texto conferido (sem o bloco de opções) ou null para usar o texto fixo
 */
async function redigir({empresa,etapa,motivo,dados={},opcoes='',mensagem=''}) {
  const msg=protegerTexto(String(mensagem||'')).trim().slice(0,500);
  const dadosSeguros={
    sistema:dados.sistema||null,
    relato:dados.relato?protegerTexto(String(dados.relato)).slice(0,300):null,
    anexo:dados.anexo||null,
  };
  try {
    const bruto=await chamar(empresa,SYSTEM_REDATOR,
      JSON.stringify({etapa,motivo,dados:dadosSeguros,opcoes_que_o_sistema_vai_mostrar:String(opcoes||'').slice(0,600),mensagem:msg}),
      {maxTokens:220});
    return conferirRedacao(bruto,{mensagem:msg,dados:dadosSeguros});
  } catch { return null; }
}

module.exports={ligado,classificar,redigir,conferirRedacao,PRAZO_MS,LIMITE_REDACAO,
  _definirPrazo:ms=>{ prazoMs=Number(ms)>0?Number(ms):PRAZO_MS; }};
