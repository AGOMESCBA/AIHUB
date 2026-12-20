'use strict';

const fila=require('./jaade-talk-fila');
const contatos=require('./jaade-talk-contatos');
const {protegerTexto}=require('./jaade-protecao');
const {pedidoDeAtendimento,identificarIntencao,INTENCOES}=require('./jaade-conversa/intencoes');

// Mensagem de identificação (formato aceito em jaade-talk-contatos: e-mail sozinho ou "e-mail | empresa").
// Um relato que só cita um e-mail no meio do texto não é identificação e é guardado (protegido).
const ehIdentificacao=texto=>/^[\w.+-]+@[\w.-]+\.[a-z]{2,63}$/i.test(String(texto||'').split('|')[0].trim());

// J2A Consultoria — helpers para escolha de setor pelo cliente na transferência para equipe.
const normalizarSetor=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const formatarListaSetores=setores=>setores.map((x,i)=>`${i+1}) ${x.texto}`).join('\n');
const ehDesistenciaSetor=texto=>/^(?:voltar|cancelar|desistir|deixa)$/.test(normalizarSetor(texto));
function casarSetorEscolhido(texto,setores) {
  const bruto=String(texto||'').trim();
  const m=bruto.match(/^(\d{1,2})\s*[.)]?\s*$/);
  if (m) {
    const idx=Number(m[1])-1;
    if (idx>=0 && idx<setores.length) return setores[idx];
  }
  const norm=normalizarSetor(bruto);
  if (!norm) return null;
  return setores.find(s=>normalizarSetor(s.texto)===norm || normalizarSetor(s.codigo)===norm) || null;
}
// Palavra de entrada (J2A Consultoria): "suporte", "chamado" ou "abrir chamado" sozinha é só o pedido para
// falar com o suporte (o IA Command usa as mesmas palavras para passar o autorizado ao Talk). A Jaade
// cumprimenta normalmente, mas a palavra não entra no relato do problema.
const ehPalavraSuporte=texto=>/^(?:suporte|chamado|abrir chamado)$/.test(String(texto||'').normalize('NFD')
  .replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim());

// Identidade inconclusiva (piloto 1.0): depois deste número de tentativas de identificação sem sucesso
// (e-mail ou código), ou quando a fonte é ambígua, a conversa vai para a equipe (setor humano configurado).
// RC1: a Jaade renuncia primeiro à conversa nesta versão (gravado no banco, vale após reinício) e só então
// pede a transferência, sem prometer nada ao cliente. Aceita, a conversa vai ao setor humano; recusada ou
// sem resposta, a Jaade fica em silêncio e a contingência do IA Talk devolve a conversa à fila do setor.
const LIMITE_IDENTIFICACAO=4;
// Prazo para o cliente escolher o setor na lista; vencido, vai ao setor reserva.
const PRAZO_ESCOLHA_MS=15*60000;

// Composição explícita pelo integrador (jaade-talk-execucao.js). Nenhum agendamento ou envio ao importar.
// encaminharHumano/humanoDisponivel são opcionais: sem eles, a identidade inconclusiva só recebe orientação.
function criarConsumidor({OrquestradorJaade, entregar, registrarDecisao, resolver=contatos.resolver,registroLocal=false,
  encaminharHumano=null, humanoDisponivel=null, listarSetores=null}) {
  if (typeof OrquestradorJaade!=='function' || typeof entregar!=='function' || typeof registrarDecisao!=='function')
    throw new Error('Consumidor sem adaptadores obrigatórios.');
  const sessoes=new Map();
  async function tratar(tipo,ctx,telefone) {
    const {empresa,aplicacao,canal,conversa,contato,evento,responsavel_versao}=ctx;
    const chave=JSON.stringify([empresa,aplicacao,canal,conversa]);
    const agora=Date.now();
    for (const [id,s] of sessoes) if (s.ate<=agora) sessoes.delete(id);
    if (tipo.startsWith('transferencia.')) return registrarDecisao(tipo,ctx);
    if (tipo==='conversa.responsavel_alterado') {
      sessoes.delete(chave);
      return true;
    }
    if (tipo!=='mensagem.recebida' || ctx.responsavel!=='jaade' || ctx.donoCanal!=='talk') return false;
    let s=sessoes.get(chave);
    if (!s || s.contato!==contato || s.versao!==responsavel_versao) {
      s={contato,versao:responsavel_versao};
      sessoes.set(chave,s);
    }
    s.ate=agora+15*60000;
    const destino={empresa,aplicacao,canal,conversa,responsavel_versao,idempotencyKey:'msg:'+evento};
    async function responder(texto) {
      if (!texto) return true;
      s.pendente={evento,texto};
      if (await entregar({...destino,texto})!==true) return false;
      delete s.pendente;
      return true;
    }
    async function encaminhar(motivo, setor=null) {
      sessoes.delete(chave);
      if (!fila.renunciar({empresa,aplicacao,canal,conversa},responsavel_versao)) return true;
      try {
        const ok=await encaminharHumano({...destino,idempotencyKey:'trf:'+evento,motivo,...(setor?{setor}:{})});
        // J2A Consultoria (auditoria 20/12): setor escolhido recusado pelo Talk (ex.: ficou sem atendente depois da
        // lista) → tenta o setor reserva, com outra chave, para a conversa não ficar sem ninguém.
        if (ok===false && setor) await encaminharHumano({...destino,idempotencyKey:'trf:'+evento+':reserva',motivo});
      } catch { /* contingência do Talk */ }
      return true;
    }
    const humano=typeof encaminharHumano==='function' && typeof humanoDisponivel==='function' && humanoDisponivel(empresa)===true;
    const escopoCv={empresa,aplicacao,canal,conversa};
    async function iniciarEncaminhamento(motivo,{responderSemSetor=true}={}) {
      const elegiveis=typeof listarSetores==='function' ? await listarSetores(empresa).catch(()=>[]) : [];
      if (Array.isArray(elegiveis) && elegiveis.length===1) return encaminhar(motivo,elegiveis[0].codigo);
      if (Array.isArray(elegiveis) && elegiveis.length>=2) {
        fila.gravarEscolha(escopoCv,responsavel_versao,{setores:elegiveis,tentativas:0,motivo},agora);
        return responder('Vou te passar para a equipe. Com qual área você quer falar?\n'+formatarListaSetores(elegiveis));
      }
      if (humano) return encaminhar(motivo);
      if (responderSemSetor)
        return responder('Não consigo chamar a equipe por aqui agora. Posso continuar com você e registrar o problema para análise. O que aconteceu?');
      return null;
    }
    if (s.pendente?.evento===evento) {
      if (s.identidade && s.fonte) {
        const atual=await resolver({...ctx,telefone,fonteSelecionada:s.fonte,texto:''});
        if (atual.status!=='verificado' || JSON.stringify([atual.fonte,atual.solicitante.id,atual.solicitante.cddepartment])!==s.identidade) {
          sessoes.delete(chave);
          return true;
        }
      }
      return responder(s.pendente.texto);
    }
    // Escolha de setor pendente: gravada no banco (sobrevive a reinício; o prazo também é vencido pelo laço).
    const pend=ctx.tipo==='texto' ? fila.lerEscolha(escopoCv,responsavel_versao) : null;
    if (pend) {
      if (agora-pend.abertoEm>PRAZO_ESCOLHA_MS) {
        fila.apagarEscolha(escopoCv);
        if (humano) return encaminhar(pend.motivo);
        return responder('Não consigo chamar a equipe por aqui agora. Posso continuar com você e registrar o problema para análise. O que aconteceu?');
      }
      if (ehDesistenciaSetor(ctx.texto)) {
        fila.apagarEscolha(escopoCv);
        return responder('Tudo bem, continuamos por aqui. Como posso ajudar?');
      }
      const escolhido=casarSetorEscolhido(ctx.texto,pend.setores);
      if (escolhido) {
        fila.apagarEscolha(escopoCv);
        await responder(`Pronto, passei para o ${escolhido.texto}. Um atendente vai continuar com você por aqui.`);
        return encaminhar(pend.motivo,escolhido.codigo);
      }
      pend.tentativas+=1;
      if (pend.tentativas===1) {
        fila.gravarEscolha(escopoCv,responsavel_versao,pend,pend.abertoEm);
        return responder('Não entendi qual área você escolheu. Responda com o número ou o nome:\n'+formatarListaSetores(pend.setores));
      }
      fila.apagarEscolha(escopoCv);
      if (humano) return encaminhar(pend.motivo);
      return responder('Não consegui encaminhar agora. Posso continuar com você por aqui. O que aconteceu?');
    }
    // O Talk já validou a empresa, a aplicação, o contato e a versão da conversa.
    // Pedir uma pessoa não libera dados de cadastro nem cria uma solicitação.
    if (ctx.tipo==='texto' && pedidoDeAtendimento(ctx.texto)) {
      return iniciarEncaminhamento('Cliente pediu atendimento humano',{responderSemSetor:true});
    }
    const id=await resolver({...ctx,telefone,fonteSelecionada:s.fonte});
    const codigo=/^\s*\d{6}\s*$/.test(ctx.texto);
    if (id.confirmadoAgora) s.exigirCodigo=false;
    if (id.status==='codigo_solicitado' || id.status==='aguardando_codigo' || id.status==='selecao_necessaria')
      s.exigirCodigo=true;
    if (id.status!=='verificado' && (codigo || ehIdentificacao(ctx.texto))) s.tentativasId=(s.tentativasId||0)+1;
    const inconclusiva=id.status==='selecao_necessaria' || (id.status==='verificado' && s.exigirCodigo) ||
      (id.status!=='verificado' && s.tentativasId>=LIMITE_IDENTIFICACAO);
    if (inconclusiva) {
      const tentou=await iniciarEncaminhamento('Identidade não confirmada pela Jaade',{responderSemSetor:false});
      if (tentou!==null) return tentou;
    }
    if (id.status==='verificado' && s.exigirCodigo)
      return responder('Não foi possível concluir a verificação. Informe novamente o e-mail cadastrado ou procure a equipe de atendimento.');
    if (id.status!=='verificado') {
      delete s.orq;
      delete s.fonte;
      delete s.processando;
      if (id.status==='aguardando_codigo' && codigo)
        return responder('Não consegui validar esse código. Pode conferir o e-mail mais recente e me enviar os seis números?');
      if (id.status==='codigo_solicitado' || id.status==='aguardando_codigo')
        return responder('Se houver um único cadastro, você receberá um código por e-mail. Pode me enviar os seis números?\n\nSe não chegar, confira a pasta de spam ou envie o e-mail junto com a empresa, assim: nome@empresa.com.br | Nome da empresa.');
      if (ctx.tipo==='texto' && !codigo && !ehIdentificacao(ctx.texto) && !ehPalavraSuporte(ctx.texto) && id.status==='verificacao_necessaria' &&
          identificarIntencao({texto:ctx.texto}).intencao!==INTENCOES.SAUDACAO) {
        const trecho=protegerTexto(ctx.texto).trim();
        if (trecho && !s.relato?.texto.split('\n').includes(trecho))
          s.relato={texto:[s.relato?.texto,trecho].filter(Boolean).join('\n').slice(0,6000),instante:ctx.instante};
      }
      if (s.saudou) return responder('Vou levar em conta o que você me contou. Pode me passar o e-mail que usa no suporte da J2A?');
      s.saudou=true;
      return responder('Olá! Sou a Jaade, assistente virtual da J2A. Para começarmos, qual é o seu e-mail cadastrado no suporte?');
    }
    delete s.tentativasId;
    const identidade=JSON.stringify([id.fonte,id.solicitante.id,id.solicitante.cddepartment]);
    const local=registroLocal===true?require('./jaade-solicitacoes'):null;
    const anterior=local?.recuperar(ctx,id);
    if (anterior?.expirado || (s.fonte && s.fonte!==id.fonte) || (s.identidade && s.identidade!==identidade)) {
      delete s.orq;
      delete s.processando;
      delete s.relato;
    }
    if (anterior?.repetido) {
      s.fonte=id.fonte;
      s.identidade=identidade;
      return responder(anterior.resposta);
    }
    if (!s.orq || s.identidade!==identidade) {
      s.fonte=id.fonte;
      s.identidade=identidade;
      delete s.processando;
      const orq=new OrquestradorJaade({agoraProvider:Date.now,rascunhoTtlMs:15*60000,
        interpretarMensagem:local ? require('./jaade-conversa/interpretacao').interpretar : null,
        capacidades:{identificarContatoReal:true,abrirChamadoReal:!!local},
        adaptadores:{identificarContato:async()=>id,abrirChamado:async pedido=>{
          if (!local || !s.entradaAtual) return {sucesso:false};
          const retorno=await local.confirmar(s.entradaAtual,id,pedido);
          if (retorno.sucesso) s.respostaLocal=retorno.resposta;
          return retorno;
        }}});
      if (anterior?.snapshot && !orq.restaurarEstadoConversa(anterior.snapshot,{...ctx,fonte:id.fonte}).restaurado)
        throw new Error('Não foi possível recuperar o atendimento.');
      s.orq=orq;
    }
    const relato=id.confirmadoAgora ? s.relato : null;
    if ((codigo || id.confirmadoAgora) && !relato)
      return responder('Tudo certo, confirmei seu cadastro. O que aconteceu?');
    const entrada={...ctx,...relato,fonte:id.fonte,mensagemEm:relato?.instante||ctx.instante};
    // P2.2: credenciais nunca chegam ao orquestrador, ao rascunho, ao histórico nem à resposta.
    entrada.texto=protegerTexto(entrada.texto);
    entrada.historicoRecente=anterior?.historico||[];
    let r;
    try {
      if (local) s.entradaAtual={...entrada,telefone};
      r=s.processando?.evento===evento ? s.processando.resultado : await s.orq.processarMensagem(entrada);
    } catch (err) {
      delete s.orq;
      throw err;
    } finally { delete s.entradaAtual; }
    if (r.status==='conflito') return false;
    let resposta=protegerTexto(r.respostaTexto);
    if (local && r.registroLocal===true && r.chamadoSoftExpert===false && s.respostaLocal) {
      resposta=s.respostaLocal;
      delete s.respostaLocal;
      delete s.orq;
    } else if (local && r.status==='aceita') {
      s.processando={evento,resultado:r};
      const snapshot=s.orq.exportarEstadoConversa(entrada);
      resposta=await local.registrar({...entrada,telefone},id,r,snapshot);
      delete s.processando;
    }
    delete s.relato;
    return responder(resposta);
  }
  // J2A Consultoria (20/12) — cliente não respondeu à lista de setores no prazo: o laço da Jaade manda a conversa
  // ao setor reserva sem esperar nova mensagem. Sem reserva, a escolha só é descartada (a Jaade segue na próxima).
  async function vencerEscolhas(empresa,agora=Date.now()) {
    let n=0;
    for (const e of fila.escolhasVencidas(empresa,agora-PRAZO_ESCOLHA_MS)) {
      const escopo={empresa:e.empresa,aplicacao:e.aplicacao,canal:e.canal,conversa:e.conversa};
      if (!fila.apagarEscolha(escopo)) continue; // outro processo já tratou
      n++;
      if (typeof encaminharHumano!=='function' || typeof humanoDisponivel!=='function' || humanoDisponivel(empresa)!==true) continue;
      if (!fila.renunciar(escopo,e.versao)) continue;
      sessoes.delete(JSON.stringify([escopo.empresa,escopo.aplicacao,escopo.canal,escopo.conversa]));
      try {
        await encaminharHumano({...escopo,responsavel_versao:e.versao,idempotencyKey:'trf:prazo:'+e.conversa+':'+e.versao,
          motivo:e.dados?.motivo||'Cliente pediu atendimento humano'});
      } catch { /* contingência do Talk */ }
    }
    return n;
  }
  return {processarProximo:empresa=>fila.processarProximo(empresa,tratar),vencerEscolhas};
}

module.exports={criarConsumidor};
