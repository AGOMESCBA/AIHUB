'use strict';

const fila=require('./jaade-talk-fila');
const contatos=require('./jaade-talk-contatos');
const {protegerTexto}=require('./jaade-protecao');
const {pedidoDeAtendimento,identificarIntencao,normalizarTexto,INTENCOES}=require('./jaade-conversa/intencoes');

// Mensagem de identificação (formato aceito em jaade-talk-contatos: e-mail sozinho ou "e-mail | empresa").
// Um relato que só cita um e-mail no meio do texto não é identificação e é guardado (protegido).
const ehIdentificacao=texto=>/^[\w.+-]+@[\w.-]+\.[a-z]{2,63}$/i.test(String(texto||'').split('|')[0].trim());
const ehPedidoChamado=texto=>/^\s*(?:1|chamado|abrir\s+(?:um\s+)?chamado|(?:eu\s+)?(?:quero|queria|gostaria\s+de|preciso)\s+abrir\s+(?:um\s+)?chamado)\s*[.!?]*$/i.test(String(texto||'').trim());

function saudacaoDoHorario(instante) {
  try {
    const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Cuiaba', hour: 'numeric', hour12: false }).format(new Date(instante || Date.now())));
    if (h >= 5 && h < 12) return 'Bom dia';
    if (h >= 12 && h < 18) return 'Boa tarde';
  } catch {}
  return 'Boa noite';
}

// Identidade inconclusiva (piloto 1.0): depois deste número de tentativas de identificação sem sucesso
// (e-mail ou código), ou quando a fonte é ambígua, a conversa vai para a equipe (setor humano configurado).
// RC1: a Jaade renuncia primeiro à conversa nesta versão (gravado no banco, vale após reinício) e só então
// pede a transferência, sem prometer nada ao cliente. Aceita, a conversa vai ao setor humano; recusada ou
// sem resposta, a Jaade fica em silêncio e a contingência do IA Talk devolve a conversa à fila do setor.
const LIMITE_IDENTIFICACAO=4;

// Composição explícita pelo integrador (jaade-talk-execucao.js). Nenhum agendamento ou envio ao importar.
// encaminharHumano/humanoDisponivel são opcionais: sem eles, a identidade inconclusiva só recebe orientação.
function criarConsumidor({OrquestradorJaade, entregar, registrarDecisao, resolver=contatos.resolver,registroLocal=false,
  encaminharHumano=null, humanoDisponivel=null}) {
  if (typeof OrquestradorJaade!=='function' || typeof entregar!=='function' || typeof registrarDecisao!=='function')
    throw new Error('Consumidor sem adaptadores obrigatórios.');
  const sessoes=new Map();
  async function tratar(tipo,ctx,telefone) {
    const {empresa,aplicacao,canal,conversa,contato,evento,responsavel_versao}=ctx;
    const chave=JSON.stringify([empresa,aplicacao,canal,conversa]);
    const agora=Date.now();
    for (const [id,s] of sessoes) if (s.ate<=agora) sessoes.delete(id);
    if (tipo==='consultor.chamado') return require('./jaade-consultor-whatsapp').tratarEvento(ctx);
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
    async function encaminhar(motivo) {
      sessoes.delete(chave);
      if (!fila.renunciar({empresa,aplicacao,canal,conversa},responsavel_versao)) return true;
      try { await encaminharHumano({...destino,idempotencyKey:'trf:'+evento,motivo}); } catch { /* contingência do Talk */ }
      return true;
    }
    const humano=typeof encaminharHumano==='function' && typeof humanoDisponivel==='function' && humanoDisponivel(empresa)===true;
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
    // O Talk já validou a empresa, a aplicação, o contato e a versão da conversa.
    // Pedir uma pessoa não libera dados de cadastro nem cria uma solicitação.
    if (ctx.tipo==='texto' && (pedidoDeAtendimento(ctx.texto) || (s.saudou && /^\s*2\s*$/.test(ctx.texto)))) {
      if (humano) return encaminhar('Cliente pediu atendimento humano');
      return responder('Não consigo chamar a equipe por aqui agora. Posso continuar com você e registrar o problema para análise. O que aconteceu?');
    }
    const pedidoChamado = ctx.tipo==='texto' && ((s.saudou && ehPedidoChamado(ctx.texto)) || (!s.saudou && !s.orq && (/^\s*1\s*$/.test(ctx.texto) || ehPedidoChamado(ctx.texto))));
    if (pedidoChamado) s.saudou=false;
    const id=await resolver({...ctx,telefone,fonteSelecionada:s.fonte,tentarPorTelefone:pedidoChamado});
    const codigo=/^\s*\d{6}\s*$/.test(ctx.texto);
    if (id.confirmadoAgora) s.exigirCodigo=false;
    if (id.status==='codigo_solicitado' || id.status==='aguardando_codigo' || id.status==='selecao_necessaria')
      s.exigirCodigo=true;
    if (id.status!=='verificado' && (codigo || ehIdentificacao(ctx.texto))) s.tentativasId=(s.tentativasId||0)+1;
    const inconclusiva=id.status==='selecao_necessaria' || (id.status==='verificado' && s.exigirCodigo) ||
      (id.status!=='verificado' && s.tentativasId>=LIMITE_IDENTIFICACAO);
    if (inconclusiva && humano) return encaminhar('Identidade não confirmada pela Jaade');
    if (id.status==='verificado' && s.exigirCodigo)
      return responder('Não foi possível concluir a verificação. Informe novamente o e-mail cadastrado ou procure a equipe de atendimento.');
    if (id.status!=='verificado') {
      delete s.orq;
      delete s.fonte;
      delete s.processando;
      if (id.status==='aguardando_codigo' && codigo)
        return responder('Não consegui validar esse código. Pode conferir o e-mail mais recente e me enviar os seis números?');
      if (id.status==='codigo_solicitado' || id.status==='aguardando_codigo') {
        if (id.emailMascarado) {
          return responder(`Encontrei seu cadastro pelo telefone! Enviei um código de 6 dígitos para o seu e-mail (${id.emailMascarado}). Pode me enviar os seis números aqui?`);
        }
        return responder('Se houver um único cadastro, você receberá um código por e-mail. Pode me enviar os seis números?\n\nSe não chegar, confira a pasta de spam ou envie o e-mail junto com a empresa, assim: nome@empresa.com.br | Nome da empresa.');
      }
      if (pedidoChamado)
        return responder('Perfeito! Para abrir o seu chamado, qual é o *e-mail* cadastrado no suporte da J2A?');
      if (ctx.tipo==='texto' && !codigo && !ehIdentificacao(ctx.texto) && id.status==='verificacao_necessaria' &&
          identificarIntencao({texto:ctx.texto}).intencao!==INTENCOES.SAUDACAO) {
        const trecho=protegerTexto(ctx.texto).trim();
        if (trecho && !s.relato?.texto.split('\n').includes(trecho))
          s.relato={texto:[s.relato?.texto,trecho].filter(Boolean).join('\n').slice(0,6000),instante:ctx.instante};
      }
      if (s.saudou) return responder('Vou levar em conta o que você me contou. Pode me passar o e-mail que usa no suporte da J2A?');
      s.saudou=true;
      const cumprimento = saudacaoDoHorario(ctx.instante);
      return responder(humano
        ? `${cumprimento}! 😊 Tudo bem?\nSou a *Jaade*, assistente virtual da *J2A*. Será um prazer ajudar você hoje!\n\nComo posso te atender?\n1 - *Abrir um chamado*\n2 - *Mandar mensagem para um atendente*`
        : `${cumprimento}! 😊 Tudo bem?\nSou a *Jaade*, assistente virtual da *J2A*. Para começarmos, qual é o seu e-mail cadastrado no suporte?`);
    }
    delete s.tentativasId;
    const identidade=JSON.stringify([id.fonte,id.solicitante.id,id.solicitante.cddepartment]);
    const local=registroLocal===true?require('./jaade-solicitacoes'):null;
    const anterior=local?.recuperar(ctx,id);
    if (anterior?.expirado || (s.fonte && s.fonte!==id.fonte) || (s.identidade && s.identidade!==identidade)) {
      delete s.orq;
      delete s.processando;
      delete s.relato;
      delete s.aguardandoAnexos;
      delete s.etapaAnexosConcluida;
      delete s.aguardandoSistemaInicial;
      delete s.sistemaInicial;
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
      if (pedidoChamado && !anterior?.snapshot && !s.relato?.texto) {
        const primeiroNome=String(id.solicitante?.nome||'').trim().split(/\s+/)[0];
        const saud=primeiroNome?`Perfeito, ${primeiroNome}! `:'Perfeito! ';
        s.aguardandoSistemaInicial=true;
        return responder(`${saud}Já identifiquei seu cadastro${id.cliente?` (${id.cliente})`:''}.\n\nEm qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert`);
      }
    }
    if (s.aguardandoSistemaInicial && ctx.tipo==='texto') {
      const escolha=normalizarTexto(ctx.texto);
      if (/^(1|protheus|totvs|totvs protheus)$/.test(escolha)) {
        delete s.aguardandoSistemaInicial;
        s.sistemaInicial='TOTVS Protheus';
        return responder('Perfeito! Agora pode me contar com suas palavras o que está acontecendo para abrirmos o seu chamado? 😊');
      }
      if (/^(2|softexpert|soft expert|se)$/.test(escolha)) {
        delete s.aguardandoSistemaInicial;
        s.sistemaInicial='SoftExpert';
        return responder('Perfeito! Agora pode me contar com suas palavras o que está acontecendo para abrirmos o seu chamado? 😊');
      }
      delete s.aguardandoSistemaInicial;
    }
    if (local && s.aguardandoAnexos) {
      if (ctx.midia?.id) {
        const emRascunho=await local.anexarMidia(ctx,id);
        if (emRascunho?.tratado) {
          if (emRascunho.limiteAtingido) {
            delete s.aguardandoAnexos;
            s.etapaAnexosConcluida=true;
            return responder(`Limite de 3 anexos atingido para este chamado. Já salvei os 3 primeiros.\n\n${emRascunho.resumo||''}`.trim());
          }
          const nome=ctx.midia.nome||'arquivo';
          return responder(`Anexo recebido (${emRascunho.total}/3): ${nome}. Pode enviar mais (máx. 3) ou responder *1* (ou *não*) para ver o resumo e confirmar.`);
        }
      }
      if (ctx.tipo && ctx.tipo!=='texto') {
        return responder('Não consegui salvar esse arquivo. Verifique se ele tem até 16 MB e formato suportado, tente enviar outro (máx. 3) ou responda *1* (ou *não*) para ver o resumo e confirmar.');
      }
      const respAnexo=normalizarTexto(ctx.texto);
      if (/^(1|nao|n|sem anexos?|nenhum|continuar|prosseguir|seguir|pular|ok)$/.test(respAnexo)) {
        delete s.aguardandoAnexos;
        s.etapaAnexosConcluida=true;
        const resumo=local.resumoPrevia(ctx,id);
        if (resumo) return responder(resumo);
      }
      delete s.aguardandoAnexos;
      s.etapaAnexosConcluida=true;
    }
    if (local && !ctx.midia?.id && ctx.tipo && ctx.tipo!=='texto') {
      return responder('Não consegui salvar esse arquivo. Verifique se ele tem até 16 MB e formato aceito (.txt, .log, .pdf, .doc, .docx, .xls, .xlsx, imagens), tente enviar outro ou descreva o problema por texto.');
    }
    if (local && ctx.midia?.id && !String(ctx.texto||'').trim()) {
      const emRascunho=await local.anexarMidia(ctx,id);
      if (emRascunho?.tratado) return responder(emRascunho.resposta);
      if (!Array.isArray(s.anexosPendentes)) s.anexosPendentes=[];
      const limiteAtingido=s.anexosPendentes.length>=3;
      if (!limiteAtingido && !s.anexosPendentes.some(a=>a.id===ctx.midia.id)) {
        s.anexosPendentes.push({id:ctx.midia.id,nome:ctx.midia.nome||'anexo',mime:ctx.midia.mime||null});
      }
      const nome=ctx.midia.nome||'arquivo';
      return responder(limiteAtingido
        ? 'Limite de 3 anexos atingido para este chamado. Já salvei os 3 primeiros; agora me descreva em poucas palavras qual é o problema.'
        : `Recebi o anexo (${s.anexosPendentes.length}/3): ${nome}. Agora me descreva em poucas palavras qual é o problema ou solicitação.`);
    }
    const relato=id.confirmadoAgora ? s.relato : null;
    if ((codigo || id.confirmadoAgora) && !relato)
      return responder('Tudo certo, confirmei seu cadastro. O que aconteceu?');
    const entrada={...ctx,...relato,...(s.sistemaInicial?{sistema:s.sistemaInicial}:{}),fonte:id.fonte,mensagemEm:relato?.instante||ctx.instante};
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
      resposta=await local.registrar({...entrada,telefone,anexosExtras:s.anexosPendentes||[]},id,r,snapshot);
      delete s.anexosPendentes;
      delete s.processando;
      if (r.proximoPasso==='apresentar_previa_para_confirmacao' && !s.etapaAnexosConcluida) {
        s.aguardandoAnexos=true;
        resposta='Entendi tudo! 😊\n\nAntes de eu montar o resumo, você gostaria de enviar algum print ou documento para ajudar na análise? (máximo de 3 arquivos)\n\nEnvie os arquivos por aqui ou responda *1* (ou *não*) para seguir direto para a confirmação.';
      }
      if (r.fluxo==='cancelamento' || r.proximoPasso==='encerrar_fluxo_atual') {
        delete s.orq;
        delete s.anexosPendentes;
        delete s.aguardandoAnexos;
        delete s.etapaAnexosConcluida;
        delete s.aguardandoSistemaInicial;
        delete s.sistemaInicial;
        delete s.saudou;
      }
    }
    delete s.relato;
    return responder(resposta);
  }
  return {tratar,processarProximo:empresa=>fila.processarProximo(empresa,tratar)};
}

module.exports={criarConsumidor};
