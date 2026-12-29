'use strict';

// Máquina de estados da abertura de chamado pelo WhatsApp (Fase 2, chave iatalk.jaade.maquina_v2).
// Só roda com a chave ligada e depois da identidade confirmada (a identificação continua no consumidor).
//
// Regras (docs/jaade-whatsapp-prompt-desenvolvimento.md §3.1–3.3):
// - A etapa fica no banco (jaade_conversa_estado): reinício e cache vazio não perdem nada.
// - Uma etapa só avança com entrada válida para ela ou com um comando geral. Entrada inválida
//   nunca apaga a etapa e nunca chega ao relato.
// - O resumo (prévia com versão) só nasce ao entrar em CONFIRMACAO; "1"/"sim" antes disso nunca
//   confirma nada (B2). Na confirmação, texto solto nunca é somado ao relato sem o cliente dizer
//   que sim (decisão do usuário 23/12: "Quer que eu acrescente isto ao relato?").
// - Ambiente sempre Produção (D-4). No máximo 1 anexo (D-5): um arquivo novo substitui o anterior.
// - Nenhuma decisão de etapa vem de IA.
// - Fase 3 (chave iatalk.jaade.dialogo_ia, parâmetro `ia`): o classificador só mapeia frase livre para
//   uma opção que o código ofereceu (SISTEMA, ANEXO sem troca, CORRIGIR_CAMPO) — nunca confirma,
//   cancela ou encerra; o redator só reescreve a explicação de entrada inválida, conferido pelo
//   código e com o bloco fixo de opções. Sem a chave (ia=null) os textos são exatamente os fixos.
const estadoRepo=require('./jaade-conversa-estado');
const {protegerTexto}=require('./jaade-protecao');
const {pedidoDeChamado,confirmaAbertura}=require('../../../../packages/frases-chamado');
const {normalizarTexto,extrairEntidadesBasicas,temConteudoDeRelato,identificarIntencao,soCitaSistema,INTENCOES}=require('./jaade-conversa/intencoes');

const PERGUNTA_SISTEMA='Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert';
const PERGUNTA_RELATO='Agora me conte com suas palavras o que está acontecendo. 😊';
const PERGUNTA_RELATO_NOVO='Pode me enviar o relato completo de novo? Ele *substitui* o anterior.';
const PERGUNTA_ANEXO='Entendi! 😊\n\nAntes de eu montar o resumo, você gostaria de enviar um arquivo (print, log, vídeo ou documento) para ajudar na análise? (máximo de 1 arquivo)\n\nEnvie o arquivo por aqui ou responda *1* (ou *não*) para seguir direto para a confirmação.';
const PERGUNTA_TROCAR_ANEXO='Envie o novo arquivo (ele substitui o atual) ou responda *1* para ficar sem anexo.\nPara manter como está, digite *voltar*.';
const MENU_CORRECAO='O que você quer corrigir?\n1 - *Sistema*\n2 - *Relato*\n3 - *Anexo*\n\nPara ver o resumo de novo, digite *voltar*.';
const OPCOES_ANEXO_FALHOU='1 - *Seguir sem anexo* (o arquivo poderá ser enviado depois ao analista)\n2 - *Encerrar*\n\nSe preferir, envie outro arquivo.';
const DICA='\n\n_A qualquer momento você pode digitar *voltar*, *corrigir* ou *cancelar*._';
const TIPOS_ACEITOS='qualquer tipo de arquivo';
const CANCELADO='Tudo bem, cancelei esta solicitação. Nenhum chamado foi aberto.\n\nSe precisar, é só mandar *1* para abrir um novo chamado. 😊';
const EXPIRADO='Esse atendimento ficou parado por mais de 15 minutos, então recomecei por segurança. ';
const CONSULTA='Assim que o chamado for aberto no SoftExpert, o número chega para você por aqui. 😊';

const n=t=>normalizarTexto(String(t||'')).replace(/[.!?]+$/,'').trim();
// Tolerância a erro de digitação nos comandos de uma palavra (distância 1 a partir de 5 letras).
function quase(a,b) {
  if (a===b) return true;
  if (b.length<5 || Math.abs(a.length-b.length)>1) return false;
  const d=Array.from({length:a.length+1},(_,i)=>[i]);
  for (let j=1;j<=b.length;j++) d[0][j]=j;
  for (let i=1;i<=a.length;i++) for (let j=1;j<=b.length;j++)
    d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
  return d[a.length][b.length]<=1;
}
const umaDe=(t,lista)=>lista.some(p=>quase(t,p));

/** Comando geral reconhecido de forma determinística, ou null. */
function comandoGeral(texto) {
  const t=n(texto);
  if (!t) return null;
  if (umaDe(t,['cancelar','cancela','cancelar chamado','cancelar solicitacao','sair','menu','opcoes','opcao','encerrar','desistir'])) return 'cancelar';
  if (umaDe(t,['voltar','volta','voltar etapa','anterior','etapa anterior'])) return 'voltar';
  if (umaDe(t,['corrigir','correcao','editar','alterar','corrigir dados'])) return 'corrigir';
  if (/^(?:quero\s+)?(?:mudar|trocar|alterar|corrigir)\s+(?:o\s+)?sistema$/.test(t)) return 'sistema';
  if (/^(?:quero\s+)?(?:mudar|trocar|alterar|corrigir|refazer|reescrever)\s+(?:o\s+)?(?:relato|descricao|problema)$/.test(t)) return 'relato';
  if (/^(?:quero\s+)?(?:trocar|mudar|alterar|corrigir|substituir|remover|tirar)\s+(?:o\s+)?(?:anexo|arquivo)$/.test(t)) return 'anexo';
  // Mensagem curta: um relato que cita "meus chamados" no meio não é consulta.
  if (t.length<=80 && /(?:meus chamados|cade (?:o )?(?:meu )?(?:chamado|protocolo|numero)|numero do (?:meu )?chamado|status do (?:meu )?chamado|situacao do (?:meu )?chamado)/.test(t)) return 'consulta';
  return null;
}
function sistemaDe(texto,livre) {
  const t=n(texto);
  if (/^(?:1|protheus|totvs|totvs protheus|protheus totvs|protheus 12|p12)$/.test(t)) return 'TOTVS Protheus';
  if (/^(?:2|softexpert|soft expert|se|se suite|sesuite)$/.test(t)) return 'SoftExpert';
  if (!livre) return null;
  const s=extrairEntidadesBasicas(String(texto||'')).sistema;
  return /protheus/i.test(s||'') ? 'TOTVS Protheus' : /softexpert/i.test(s||'') ? 'SoftExpert' : null;
}
const SIM=/^(?:sim|s|isso|pode|pode sim|acrescenta|acrescentar|acrescente|claro)$/, NAO=/^(?:nao|n|nao precisa|deixa|deixa assim|nao obrigad[oa])$/;
// Na confirmação a pergunta do complemento lista 1/2; no anexo, só sim/não ("1" lá é "sem anexo").
const ehSim=(t,comNumero)=>SIM.test(n(t)) || (comNumero && n(t)==='1');
const ehNao=(t,comNumero)=>NAO.test(n(t)) || (comNumero && n(t)==='2');
const AGRADECIMENTO=/^(?:obrigad[oa]|muito obrigad[oa]|obg|valeu|ok|okay|blz|beleza|show|perfeito|certo|ta bom|tudo bem|entendi)(?:\s.*)?$/;
const semAnexo=t=>/^(?:1|nao|n|sem anexos?|sem arquivo|nenhum|nao tenho|nao precisa|nao obrigad[oa]|continuar|prosseguir|seguir|pular|ok)$/.test(n(t));
const querEnviar=t=>/^(?:sim|s|quero|tenho|claro|pode ser|vou|vou sim|quero sim|tenho sim)\b/.test(n(t)) || /\b(?:enviar|mandar|anexar|envio|mando)\b/.test(n(t));
// Mensagens de identificação (e-mail sozinho, "e-mail | empresa", código numérico) nunca são relato.
const ehIdentificacao=texto=>/^\s*[\w.+-]+@[\w.-]+\.[a-z]{2,63}\s*(?:\|.*)?$/i.test(String(texto||'')) || /^\s*\d{4,8}\s*$/.test(String(texto||''));
function relatoValido(texto) {
  const t=n(texto);
  if (ehIdentificacao(texto)) return false;
  if (!temConteudoDeRelato(t) || comandoGeral(texto) || sistemaDe(texto,false)) return false;
  return identificarIntencao({texto:String(texto||'')}).intencao!==INTENCOES.SAUDACAO;
}
// Complemento: 3 ou mais palavras, com conteúdo, sem ser pergunta.
const ehComplemento=texto=>relatoValido(texto) && !/\?\s*$/.test(String(texto||'')) && n(texto).split(/\s+/).length>=3;
// Só o arquivo que o IA Talk não conseguiu guardar: nenhum tipo é recusado.
function recusaMidia() { return 'Não consegui receber esse arquivo pelo WhatsApp.'; }

// Conversa livre: as perguntas não ensinam comando nem formato (a pessoa responde do jeito dela).
const TEXTOS_LIVRES=[
  [/Entendi! 😊\n\nAntes de eu montar o resumo, você gostaria/,'Antes de eu montar o resumo, você gostaria'],
  ['Envie o arquivo por aqui ou responda *1* (ou *não*) para seguir direto para a confirmação.','Pode mandar por aqui, ou me diga que seguimos sem arquivo.'],
  ['Envie o novo arquivo (ele substitui o atual) ou responda *1* para ficar sem anexo.\nPara manter como está, digite *voltar*.','Pode mandar o novo arquivo, que ele substitui o atual. Se preferir, me diga para tirar o anexo ou deixar como está.'],
  [DICA,''],
  ['é só mandar *1* para abrir um novo chamado','é só me chamar'],
  [/\n1 - \*Confirmar abertura\*\n2 - \*Cancelar\*(?:\n3 - \*Corrigir\*)?/,'\nEstá tudo certo? Posso abrir o chamado?\n1 - *Sim, pode abrir*\n2 - *Cancelar*\n\nSe quiser mudar ou acrescentar algo, é só me dizer.'],
];
const textoLivre=t=>TEXTOS_LIVRES.reduce((s,[de,para])=>s.replace(de,para),String(t||''));

/**
 * Trata uma mensagem com a identidade já confirmada.
 * @param {object} p
 * @param {object} p.ctx           contexto do evento (empresa, aplicacao, canal, conversa, evento, responsavel_versao, texto, midia, tipo)
 * @param {string} p.telefone
 * @param {object} p.id            identidade verificada (fonte, cliente, solicitante)
 * @param {string|null} p.tipoMidia 'valido' | 'indisponivel' | null (voz já foi tratada antes)
 * @param {object} p.local         jaade-solicitacoes
 * @param {function} p.entregar    async texto → boolean
 * @param {boolean} p.inicio       true quando a mensagem é o pedido de chamado ("1", "quero abrir um chamado")
 * @param {boolean} p.confirmadoAgora identidade confirmada nesta mensagem (código)
 */
// consulta (Fase 5, chave iatalk.jaade.consulta): {pede(texto), texto()} — lista real no lugar do texto fixo.
async function tratar({ctx,telefone,id,tipoMidia,local,entregar,inicio=false,confirmadoAgora=false,ia=null,entendimento=null,consulta=null}) {
  if (entendimento) { const enviar=entregar; entregar=t=>enviar(textoLivre(t)); }
  const agora=Date.now();
  const lido=estadoRepo.ler(ctx,agora);
  const identidade=JSON.stringify([id.fonte,id.solicitante.id,id.solicitante.cddepartment]);
  const vigente=lido && !lido.vazio && lido.dados?.identidade===identidade;
  // Reenvio do mesmo evento (a entrega anterior falhou depois de gravar): mesma resposta.
  if (vigente && lido.dados.ultimoEvento===ctx.evento && lido.dados.ultimaResposta) return entregar(lido.dados.ultimaResposta);

  let etapa=vigente ? lido.etapa : null;
  const d=vigente ? {...lido.dados} : {identidade,pilha:[],rascunhoVersao:0};
  let prefixo='';
  if (!vigente && lido?.expirou && lido.etapa!=='MENU') prefixo=EXPIRADO;
  const entradaCtx={...ctx,telefone};
  let textoBruto=String(ctx.texto||'');
  const texto=protegerTexto(textoBruto);

  const ir=(nova)=>{ if (etapa && etapa!==nova) d.pilha=[...(d.pilha||[]),etapa].slice(-10); etapa=nova; };
  const limparPendencias=()=>{ delete d.complementoPendente; };

  async function descartarRascunhoAnterior() {
    // Rascunho de outro fluxo (chave recém-ligada) ou de um atendimento expirado: descartado.
    if (typeof local.descartarRascunho==='function') local.descartarRascunho(entradaCtx,id);
  }
  async function emitirResumo(intro='') {
    if (!d.rascunhoVersao) await descartarRascunhoAnterior();
    d.rascunhoVersao=(d.rascunhoVersao||0)+1;
    const resumo=await local.registrar({...entradaCtx,texto,anexosDefinidos:d.anexo?[d.anexo]:[]},id,{
      rascunhoVersao:d.rascunhoVersao,
      dadosConhecidos:{sistema:d.sistema,ambiente:'producao',relato:d.relato},
      respostaTexto:'',proximoPasso:'apresentar_previa_para_confirmacao'},{maquinaV2:true});
    d.previaEmitidaEm=Date.now();
    ir('CONFIRMACAO');
    limparPendencias();
    return (intro?intro+'\n\n':'')+resumo;
  }
  // Próxima etapa da coleta depois de um dado novo; com retorno à confirmação (correção), o resumo.
  async function seguir(intro='') {
    if (d.retorno==='CONFIRMACAO' && d.sistema && d.relato) { delete d.retorno; return emitirResumo(intro); }
    if (!d.sistema) { ir('SISTEMA'); return (intro?intro+'\n\n':'')+PERGUNTA_SISTEMA; }
    if (!d.relato) { ir('RELATO'); return (intro?intro+'\n\n':'')+PERGUNTA_RELATO; }
    if (d.anexo || d.etapaAnexoConcluida) return emitirResumo(intro);
    ir('ANEXO');
    return (intro?intro+'\n\n':'')+PERGUNTA_ANEXO;
  }
  // Rodapé conforme o destino do "voltar": o resumo (veio da confirmação) ou a etapa em que parou.
  function menuCorrecao() {
    const anterior=(d.pilha||[]).slice(-1)[0];
    if (!anterior || anterior==='CONFIRMACAO') return MENU_CORRECAO;
    return MENU_CORRECAO.replace('Para ver o resumo de novo, digite *voltar*.','Para continuar de onde parou, digite *voltar*.');
  }
  function pergunta(et) {
    if (et==='SISTEMA') return PERGUNTA_SISTEMA;
    if (et==='RELATO') return d.substituirRelato ? PERGUNTA_RELATO_NOVO : PERGUNTA_RELATO;
    if (et==='ANEXO') return d.trocandoAnexo ? PERGUNTA_TROCAR_ANEXO : PERGUNTA_ANEXO;
    if (et==='ANEXO_FALHOU') return OPCOES_ANEXO_FALHOU;
    if (et==='CORRIGIR_CAMPO') return menuCorrecao();
    if (et==='CONFIRMACAO') return local.resumoPrevia(entradaCtx,id) || 'Responda *1* para confirmar a abertura, *2* para cancelar ou *3* para corrigir.';
    return PERGUNTA_SISTEMA;
  }
  // Entrada inválida: sem IA, o texto fixo de sempre; com IA, texto redigido + bloco fixo de opções.
  async function reexplicar(motivo,textoFixo,bloco) {
    if (ia) {
      const red=await ia.redigir({empresa:ctx.empresa,etapa,motivo,opcoes:bloco,mensagem:textoBruto,
        dados:{sistema:d.sistema||null,relato:d.relato||null,anexo:d.anexo?.nome||null}}).catch(()=>null);
      if (red) return red+(bloco?'\n\n'+bloco:'')+DICA;
    }
    return textoFixo;
  }
  // Classificador: só vale uma das opções oferecidas; qualquer outra coisa = 'nenhuma'.
  async function classificar(opcoes) {
    if (!ia || !textoBruto.trim()) return 'nenhuma';
    const r=await ia.classificar({empresa:ctx.empresa,etapa,opcoes,mensagem:textoBruto}).catch(()=>'nenhuma');
    return opcoes.some(o=>o.id===r) ? r : 'nenhuma';
  }
  async function cancelar() {
    let resposta=CANCELADO;
    if (d.rascunhoVersao) {
      resposta=await local.registrar({...entradaCtx,texto},id,{rascunhoVersao:d.rascunhoVersao,
        dadosConhecidos:{sistema:d.sistema,ambiente:'producao',relato:d.relato},respostaTexto:CANCELADO,proximoPasso:'encerrar_fluxo_atual'},null);
    }
    return {resposta,fim:true};
  }

  // Entendimento livre (chave iatalk.jaade.entendimento_ia): a IA lê a mensagem com a pergunta em aberto.
  // null = chave desligada, resposta direta (número, "sim") ou IA fora do ar: regras de sempre.
  const OPCOES={SISTEMA:['TOTVS Protheus','SoftExpert'],CONFIRMACAO:['Confirmar abertura','Cancelar','Corrigir'],
    CORRIGIR_CAMPO:['Sistema','Relato','Anexo'],ANEXO_FALHOU:['Seguir sem anexo','Encerrar']};
  const NOME_ETAPA={CONFIRMACAO:'confirmar'};
  async function entender() {
    if (!entendimento || tipoMidia || !textoBruto.trim() || /^\s*(?:\d{1,3}|sim|s|ok|cancelar|voltar)\s*[.!]?\s*$/i.test(textoBruto)) return null;
    return entendimento.entender({empresa:ctx.empresa,etapa:etapa?(NOME_ETAPA[etapa]||etapa.toLowerCase()):'inicio',
      pergunta:!etapa ? 'Como posso ajudar? (a pessoa pode pedir um chamado, já contando tudo ou não)'
        : d.complementoPendente ? 'Quer que eu acrescente isto ao relato do chamado? '+d.complementoPendente : pergunta(etapa),
      opcoes:d.complementoPendente ? [] : (OPCOES[etapa]||[]),mensagem:textoBruto,porAudio:!!ctx.viaVoz,
      dados:{cliente:id.cliente||null,usuario:id.solicitante?.nome||null,sistema:d.sistema||null,relato:d.relato||null,anexo:d.anexo?.nome||null},
      conversa:d.ultimaResposta?[{jaade:String(d.ultimaResposta).slice(0,400)}]:[]}).catch(()=>null);
  }
  function guardarDados(u) {
    let mudou=false;
    if (u.sistema && u.sistema!==d.sistema) { d.sistema=u.sistema; mudou=true; }
    if (u.relato) {
      const novo=protegerTexto(u.relato).trim();
      if (d.relato) d.relatosAnteriores=[...(d.relatosAnteriores||[]),d.relato].slice(-5);
      d.relato=(d.relato && !d.substituirRelato && u.modoRelato!=='substituir' ? d.relato+'\n'+novo : novo).slice(0,6000);
      delete d.substituirRelato; mudou=true;
    }
    if (u.anexo==='remover' && d.anexo) { delete d.anexo; mudou=true; }
    return mudou;
  }
  // Devolve a resposta pronta, {cmd} ou {texto} para o caminho de sempre, ou null.
  async function conduzir(u) {
    const com=(t)=>(u.comentario?u.comentario+'\n\n':'')+t;
    if (u.acao==='cancelar' && !u.relato) return u.certeza==='alta' ? {cmd:'cancelar'} : com(pergunta(etapa));
    if (u.acao==='voltar') return {cmd:'voltar'};
    if (u.acao==='consultar' && !u.relato) return {cmd:'consulta'};
    if (d.complementoPendente && !u.trouxeDado && ['sim','nao'].includes(u.acao)) return {texto:u.acao==='sim'?'sim':'não'};
    if (etapa==='CONFIRMACAO' && u.acao==='confirmar' && !u.trouxeDado) return u.certeza==='alta' ? {texto:'1'} : com(pergunta(etapa));
    if (etapa==='SISTEMA' && u.opcao && !u.sistema) u.sistema=OPCOES.SISTEMA[u.opcao-1];
    limparPendencias();
    if (guardarDados(u)) {
      if (['CONFIRMACAO','CORRIGIR_CAMPO'].includes(etapa) && d.sistema && d.relato) d.retorno='CONFIRMACAO';
      if (u.anexo==='sem') d.etapaAnexoConcluida=true;
      return seguir(u.comentario);
    }
    if (u.opcao && OPCOES[etapa]) return u.certeza==='alta' || etapa==='CORRIGIR_CAMPO' ? {texto:String(u.opcao)} : com(pergunta(etapa));
    if (u.anexo==='sem' && ['ANEXO','ANEXO_FALHOU'].includes(etapa)) return {texto:'1'};
    if (u.anexo==='vai_enviar') return com('Pode enviar o arquivo por aqui mesmo. 😊');
    const campo=u.corrigir.find(c=>c!=='cliente');
    if (campo) return {cmd:campo};
    if (u.acao==='corrigir') return {cmd:'corrigir'};
    // 29/12: o cliente é identificado pelo celular; nome de cliente/usuário ou "para quem é" não servem
    // nesta rota. Sem dado aproveitável, o texto segue pelas regras de sempre (nunca repete a pergunta).
    // J2A Consultoria.
    // No resumo nada muda: confirmação só com "confirmar" de certeza alta (nunca pelas regras de texto).
    const aproveitavel=!!(u.opcao || u.sistema || u.relato || u.anexo);
    if (etapa!=='CONFIRMACAO' && !aproveitavel) {
      // Repetiu "quero abrir um chamado" no meio: nunca vira relato.
      if (u.acao==='abrir') return com('Seu chamado já está em andamento. 😊\n\n'+pergunta(etapa));
      if (['responder','sim','nao'].includes(u.acao)) return null;
      // Relato é o problema, mesmo em forma de pergunta; sistema dito do jeito da pessoa: as regras leem.
      if (etapa==='RELATO' && u.acao!=='consultar' && relatoValido(textoBruto)) return null;
      if (['SISTEMA','ANEXO','ANEXO_FALHOU'].includes(etapa) && ['conversa','nao_entendi'].includes(u.acao)) return null;
    }
    if (u.acao==='responder' && !u.trouxeDado) return null;
    if (u.acao==='nao_entendi') return com('Desculpe, não entendi bem. 🙏\n\n'+pergunta(etapa));
    return com(pergunta(etapa));
  }

  let resposta, fim=false;
  try {
    // Início: sem estado vigente.
    if (etapa==='MENU') etapa=null;
    if (!etapa && !inicio && !confirmadoAgora && !tipoMidia && AGRADECIMENTO.test(n(textoBruto))) {
      // Fim de conversa ("obrigado", "ok"): não abre fluxo novo.
      resposta='Por nada! 😊 Se precisar abrir um novo chamado, é só mandar *1*.';
      etapa='MENU';
    } else if (!etapa) {
      d.rascunhoVersao=0;
      if (tipoMidia==='valido') { d.anexo={id:ctx.midia.id,nome:ctx.midia.nome||'anexo',mime:ctx.midia.mime||null}; prefixo+=`Recebi o arquivo *${d.anexo.nome}*. Ele vai junto no chamado.\n\n`; }
      else if (tipoMidia) prefixo+=recusaMidia(tipoMidia)+'\n\n';
      const primeiroNome=String(id.solicitante?.nome||'').trim().split(/\s+/)[0];
      const saud=(inicio || confirmadoAgora) ? `${primeiroNome?`Perfeito, ${primeiroNome}! `:'Perfeito! '}Já identifiquei seu cadastro${id.cliente?` (${id.cliente})`:''}.` : '';
      const u=confirmadoAgora ? null : await entender();
      if (u && guardarDados(u)) {
        resposta=prefixo+await seguir([saud,u.comentario].filter(Boolean).join('\n'));
      } else if (!inicio && !confirmadoAgora && relatoValido(textoBruto)) {
        // O cliente já começou contando o problema: guardado como relato (nunca soma depois).
        d.relato=texto.trim().slice(0,6000);
        d.sistema=sistemaDe(textoBruto,true);
        resposta=prefixo+await seguir(d.sistema?'Anotei o que você me contou. 😊':'Anotei o que você me contou. 😊 Só preciso saber uma coisa:');
      } else {
        const s=!inicio ? sistemaDe(textoBruto,false) : null;
        if (s) d.sistema=s;
        resposta=prefixo+await seguir(saud);
      }
    } else {
      const u=await entender();
      const c=u ? await conduzir(u) : null;
      if (c?.texto) textoBruto=c.texto;
      let cmd=c?.cmd || (!u && (ctx.tipo==='texto' || textoBruto) ? comandoGeral(textoBruto) : null);
      if (!cmd && consulta && !tipoMidia && consulta.pede(textoBruto)) cmd='consulta';
      const complemento=d.complementoPendente;
      const comNumero=etapa==='CONFIRMACAO';
      const respondeComplemento=complemento && !cmd && ['ANEXO','CONFIRMACAO'].includes(etapa) && !tipoMidia && (ehSim(textoBruto,comNumero) || ehNao(textoBruto,comNumero));
      // Respondeu outra coisa: a pergunta do complemento é descartada (nada é somado).
      if (complemento && !respondeComplemento) delete d.complementoPendente;
      if (typeof c==='string') {
        resposta=c;
      } else if (respondeComplemento) {
        delete d.complementoPendente;
        if (ehSim(textoBruto,comNumero)) {
          d.relato=[d.relato,complemento].filter(Boolean).join('\n').slice(0,6000);
          resposta=etapa==='CONFIRMACAO' ? await emitirResumo('Acrescentei ao relato. 😊') : 'Acrescentei ao relato. 😊\n\n'+PERGUNTA_ANEXO;
        } else {
          resposta=etapa==='CONFIRMACAO' ? 'Tudo bem, deixei o relato como estava.\n\n'+pergunta('CONFIRMACAO') : 'Tudo bem, deixei o relato como estava.\n\n'+PERGUNTA_ANEXO;
        }
      } else if (!u && !cmd && !tipoMidia && !(etapa==='CONFIRMACAO' && confirmaAbertura(textoBruto)) && pedidoDeChamado(textoBruto)==='puro' && !/ja{1,2}de/i.test(textoBruto)) {
        // Repetiu "quero abrir um chamado" no meio da abertura: nunca vira relato nem complemento.
        resposta='Seu chamado já está em andamento. 😊\n\n'+pergunta(etapa);
      } else if (cmd==='cancelar') {
        ({resposta,fim}=await cancelar());
      } else if (cmd==='consulta') {
        limparPendencias();
        resposta=(consulta ? await consulta.texto(textoBruto) : CONSULTA)+'\n\n'+pergunta(etapa);
      } else if (cmd==='voltar') {
        limparPendencias();
        const anterior=(d.pilha||[]).pop();
        delete d.substituirRelato; delete d.trocandoAnexo;
        if (!anterior) resposta='Esse já é o primeiro passo. 😊\n\n'+pergunta(etapa);
        else if (anterior==='CONFIRMACAO' && d.rascunhoVersao) { delete d.retorno; etapa='CONFIRMACAO'; resposta=pergunta('CONFIRMACAO'); }
        else { etapa=anterior; resposta=pergunta(etapa); }
      } else if (cmd==='corrigir' || (etapa==='CONFIRMACAO' && /^3$/.test(n(textoBruto)) && !tipoMidia)) {
        limparPendencias();
        if (!d.sistema && !d.relato) resposta='Ainda não há dados para corrigir. 😊\n\n'+pergunta(etapa);
        else if (!d.relato) resposta='Ainda não há resumo para corrigir: falta o relato. Para trocar o sistema, digite *voltar*. 😊\n\n'+pergunta(etapa);
        else { ir('CORRIGIR_CAMPO'); resposta=menuCorrecao(); }
      } else if (cmd==='sistema' || cmd==='relato' || cmd==='anexo') {
        limparPendencias();
        resposta=irParaCampo(cmd);
      } else if (etapa==='SISTEMA') {
        resposta=await etapaSistema();
      } else if (etapa==='RELATO') {
        resposta=await etapaRelato();
      } else if (etapa==='ANEXO') {
        resposta=await etapaAnexo();
      } else if (etapa==='ANEXO_FALHOU') {
        resposta=await etapaAnexoFalhou();
      } else if (etapa==='CORRIGIR_CAMPO') {
        const t=n(textoBruto);
        if (tipoMidia==='valido') { ir('ANEXO'); d.trocandoAnexo=true; resposta=await etapaAnexo(); }
        else if (/^(?:1|sistema)$/.test(t)) resposta=irParaCampo('sistema');
        else if (/^(?:2|relato|descricao|problema)$/.test(t)) resposta=irParaCampo('relato');
        else if (/^(?:3|anexo|arquivo)$/.test(t)) resposta=irParaCampo('anexo');
        else {
          const c=tipoMidia ? 'nenhuma' : await classificar([
            {id:'sistema',descricao:'corrigir o sistema (TOTVS Protheus ou SoftExpert)'},
            {id:'relato',descricao:'corrigir o relato/descrição do problema'},
            {id:'anexo',descricao:'trocar, incluir ou remover o arquivo anexo'}]);
          resposta=c!=='nenhuma' ? irParaCampo(c) : await reexplicar('entrada_invalida','Não entendi qual campo. 😊\n\n'+menuCorrecao(),menuCorrecao());
        }
      } else if (etapa==='CONFIRMACAO') {
        resposta=await etapaConfirmacao();
        if (resposta && typeof resposta==='object') ({resposta,fim}=resposta);
      } else {
        resposta=await seguir();
      }
    }
  } catch (err) {
    if (err?.message==='Responsável alterado.') return false;
    throw err;
  }

  function irParaCampo(campo) {
    if (d.sistema && d.relato) d.retorno='CONFIRMACAO';
    if (campo==='sistema') { ir('SISTEMA'); return PERGUNTA_SISTEMA; }
    if (campo==='relato') { ir('RELATO'); d.substituirRelato=true; return PERGUNTA_RELATO_NOVO; }
    ir('ANEXO'); d.trocandoAnexo=true;
    return (d.anexo?`Anexo atual: *${d.anexo.nome}*.\n\n`:'Ainda não há anexo.\n\n')+PERGUNTA_TROCAR_ANEXO;
  }
  async function etapaSistema() {
    if (tipoMidia==='valido') { d.anexo={id:ctx.midia.id,nome:ctx.midia.nome||'anexo',mime:ctx.midia.mime||null}; return `Recebi o arquivo *${d.anexo.nome}*. Ele vai junto no chamado.\n\n`+PERGUNTA_SISTEMA; }
    if (tipoMidia) return recusaMidia(tipoMidia)+'\n\n'+PERGUNTA_SISTEMA;
    const s=sistemaDe(textoBruto,true);
    if (s) {
      d.sistema=s;
      // Relato junto com o sistema ("no protheus a nota não sai"): aproveita só sem relato ainda.
      // "é no protheus" responde só o sistema: não vira relato (bateria real 23/12).
      if (!d.relato && relatoValido(textoBruto) && !/^(?:1|2)$/.test(n(textoBruto)) && !soCitaSistema(textoBruto)) d.relato=texto.trim().slice(0,6000);
      return seguir('Perfeito!');
    }
    const c=await classificar([{id:'TOTVS Protheus',descricao:'TOTVS Protheus (ERP)'},{id:'SoftExpert',descricao:'SoftExpert (SE Suite: workflow, documentos, processos)'}]);
    if (c!=='nenhuma') { d.sistema=c; return seguir('Perfeito!'); }
    return reexplicar('entrada_invalida','Para eu registrar certinho, escolha o sistema. 😊\n\n'+PERGUNTA_SISTEMA+DICA,PERGUNTA_SISTEMA);
  }
  async function etapaRelato() {
    if (tipoMidia==='valido') {
      d.anexo={id:ctx.midia.id,nome:ctx.midia.nome||'anexo',mime:ctx.midia.mime||null};
      if (textoBruto.trim() && relatoValido(textoBruto)) return gravarRelato();
      return `Recebi o arquivo *${d.anexo.nome}*. Ele vai junto no chamado.\n\n`+pergunta('RELATO');
    }
    if (tipoMidia) return recusaMidia(tipoMidia)+'\n\n'+pergunta('RELATO');
    if (relatoValido(textoBruto)) return gravarRelato();
    return reexplicar('relato_insuficiente','Ainda preciso que você me conte o problema com um pouco mais de detalhe (o que estava fazendo e o que aconteceu). 😊'+DICA,'');
  }
  async function gravarRelato() {
    if (d.substituirRelato && d.relato) d.relatosAnteriores=[...(d.relatosAnteriores||[]),d.relato].slice(-5);
    d.relato=texto.trim().slice(0,6000);
    delete d.substituirRelato;
    return seguir(d.retorno==='CONFIRMACAO'?'Relato atualizado.':'');
  }
  async function etapaAnexo() {
    if (tipoMidia==='valido') {
      const trocou=!!d.anexo && d.anexo.id!==ctx.midia.id;
      d.anexo={id:ctx.midia.id,nome:ctx.midia.nome||'anexo',mime:ctx.midia.mime||null};
      d.etapaAnexoConcluida=true; delete d.trocandoAnexo; delete d.retorno;
      return emitirResumo(trocou?`Troquei o anexo anterior por: *${d.anexo.nome}*.`:`Anexo recebido: *${d.anexo.nome}*.`);
    }
    if (tipoMidia) { ir('ANEXO_FALHOU'); return recusaMidia(tipoMidia)+'\n\n'+OPCOES_ANEXO_FALHOU; }
    if (semAnexo(textoBruto)) {
      if (d.trocandoAnexo) delete d.anexo;
      d.etapaAnexoConcluida=true; delete d.trocandoAnexo; delete d.retorno;
      return emitirResumo();
    }
    if (querEnviar(textoBruto)) return 'Pode enviar o arquivo aqui mesmo ('+TIPOS_ACEITOS+'). Se mudar de ideia, responda *1* para seguir sem anexo.';
    if (!d.trocandoAnexo) {
      // Na troca de anexo "sem anexo" remove o arquivo atual: ali só o texto determinístico decide.
      const c=await classificar([{id:'sem_anexo',descricao:'o cliente não quer ou não tem arquivo para enviar agora'},
        {id:'quer_enviar',descricao:'o cliente quer enviar um arquivo'}]);
      if (c==='sem_anexo') { d.etapaAnexoConcluida=true; delete d.retorno; return emitirResumo(); }
      if (c==='quer_enviar') return 'Pode enviar o arquivo aqui mesmo ('+TIPOS_ACEITOS+'). Se mudar de ideia, responda *1* para seguir sem anexo.';
    }
    if (!d.trocandoAnexo && ehComplemento(textoBruto)) {
      d.complementoPendente=texto.trim().slice(0,2000);
      return `Quer que eu acrescente isto ao relato do chamado?\n\n_${d.complementoPendente}_\n\n*sim* - acrescentar\n*não* - deixar como está`;
    }
    return reexplicar('entrada_invalida','Ainda estou aguardando o arquivo. 😊 Envie por aqui ou responda *1* (ou *não*) para seguir sem anexo.'+DICA,
      'Envie o arquivo por aqui ou responda *1* (ou *não*) para seguir sem anexo.');
  }
  async function etapaAnexoFalhou() {
    if (tipoMidia==='valido') { ir('ANEXO'); return etapaAnexo(); }
    if (tipoMidia) return recusaMidia(tipoMidia)+'\n\n'+OPCOES_ANEXO_FALHOU;
    const t=n(textoBruto);
    if (/^(?:1|sim|s|seguir|seguir sem anexo|continuar|pode seguir)$/.test(t)) {
      d.etapaAnexoConcluida=true; delete d.trocandoAnexo; delete d.retorno;
      return emitirResumo('Certo, vou seguir sem o anexo. Se precisar, o arquivo poderá ser enviado depois ao analista.');
    }
    if (/^(?:2|nao|n|encerrar|encerra)$/.test(t)) { const c=await cancelar(); fim=true; return c.resposta; }
    return reexplicar('entrada_invalida','Escolha uma das opções, por favor. 😊\n\n'+OPCOES_ANEXO_FALHOU,OPCOES_ANEXO_FALHOU);
  }
  async function etapaConfirmacao() {
    if (tipoMidia==='valido') {
      const trocou=!!d.anexo && d.anexo.id!==ctx.midia.id;
      d.anexo={id:ctx.midia.id,nome:ctx.midia.nome||'anexo',mime:ctx.midia.mime||null};
      return emitirResumo(trocou?`Troquei o anexo anterior por: *${d.anexo.nome}*.`:`Anexo recebido: *${d.anexo.nome}*.`);
    }
    if (tipoMidia) return recusaMidia(tipoMidia)+' O resumo continua o mesmo.\n\n'+pergunta('CONFIRMACAO');
    const t=n(textoBruto);
    if (t==='1' || /^(?:sim|s|isso|pode sim|sim pode|sim pode abrir|confirmo|confirmar|confirma|pode abrir|pode confirmar)$/.test(t) || confirmaAbertura(textoBruto)) {
      const r=await local.confirmar(entradaCtx,id,{empresa:ctx.empresa,fonte:id.fonte,conversa:ctx.conversa,
        rascunhoVersao:d.rascunhoVersao,dados:{sistema:d.sistema,ambiente:'producao',relato:d.relato}});
      if (r?.sucesso) return {resposta:r.resposta,fim:true};
      // Resumo vencido ou divergente: um resumo novo, nunca confirmação às cegas.
      return emitirResumo('O resumo precisou ser atualizado. Confira de novo, por favor:');
    }
    if (t==='2' || /^(?:nao|nao quero)$/.test(t)) return cancelar();
    if (ehComplemento(textoBruto)) {
      d.complementoPendente=texto.trim().slice(0,2000);
      return `Quer que eu acrescente isto ao relato do chamado?\n\n_${d.complementoPendente}_\n\n1 - *Sim, acrescentar*\n2 - *Não*`;
    }
    return reexplicar('entrada_invalida','Para seguir, responda *1* para confirmar a abertura, *2* para cancelar ou *3* para corrigir. 😊\n\n'+pergunta('CONFIRMACAO'),pergunta('CONFIRMACAO'));
  }

  if (fim) {
    estadoRepo.limpar(ctx);
    // O evento repetido depois do fim cai no registro local (idempotente por evento).
    return entregar(resposta);
  }
  d.ultimoEvento=ctx.evento;
  d.ultimaResposta=resposta;
  if (!estadoRepo.gravar(ctx,{etapa:etapa||'SISTEMA',dados:d},lido?.versaoLinha ?? null,Date.now())) return false;
  try { estadoRepo.limparVencidos(); } catch { /* limpeza oportunista */ }
  return entregar(resposta);
}

/** Etapa gravada (para o consumidor decidir o "2" do menu e o aviso de áudio). */
function etapaAtual(ctx) {
  try { const l=estadoRepo.ler(ctx); return l && !l.vazio ? l.etapa : null; } catch { return null; }
}
function limpar(ctx) { try { return estadoRepo.limpar(ctx); } catch { return 0; } }

module.exports={tratar,etapaAtual,limpar,comandoGeral,sistemaDe,_textos:{PERGUNTA_SISTEMA,PERGUNTA_ANEXO,MENU_CORRECAO,CANCELADO,CONSULTA}};
