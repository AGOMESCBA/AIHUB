'use strict';

const fila=require('./jaade-talk-fila');
const contatos=require('./jaade-talk-contatos');
const {protegerTexto}=require('./jaade-protecao');
const {pedidoDeAtendimento,identificarIntencao,normalizarTexto,extrairEntidadesBasicas,temConteudoDeRelato,INTENCOES}=require('./jaade-conversa/intencoes');

// Anexo do chamado (D-1/D-5): 1 arquivo de até 16 MB, imagem, PDF, .zip, Word, Excel, .txt, .log ou vídeo .mp4.
const LIMITE_ANEXO=16*1024*1024;
const MIME_ANEXO=/^(?:image\/(?:jpeg|png|webp|gif|bmp|heic|heif)|application\/(?:pdf|zip|x-zip-compressed|msword|vnd\.ms-excel|vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|spreadsheetml\.sheet))|text\/plain|video\/mp4)$/i;
const EXT_ANEXO=/\.(?:jpe?g|png|webp|gif|bmp|heic|heif|pdf|zip|docx?|xlsx?|txt|log|mp4)$/i;
// 'voz' (áudio nunca vira anexo), 'indisponivel' (o Talk não guardou), 'invalido' (tipo ou tamanho),
// 'valido', ou null quando não há mídia.
function classificarMidia(ctx) {
  const m=ctx.midia;
  if (ctx.tipo==='audio' || m?.voz===true || /^audio\//i.test(String(m?.mime||''))) return 'voz';
  if (!m?.id) return ctx.tipo && ctx.tipo!=='texto' ? 'indisponivel' : null;
  if (m.disponivel===false) return 'indisponivel';
  if (Number(m.tamanho)>LIMITE_ANEXO) return 'invalido';
  const mime=String(m.mime||'').split(';')[0].trim();
  if (mime && !MIME_ANEXO.test(mime) && !EXT_ANEXO.test(String(m.nome||''))) return 'invalido';
  return 'valido';
}
const TIPOS_ACEITOS='print/imagem, PDF, .zip, Word, Excel, .txt, .log ou vídeo .mp4, até 16 MB';
// Fase 4 (áudio, §3.6): nota de voz com transcrição 'ok' do IA Talk entra como texto digitado (a mídia
// sai: voz nunca vira anexo). Sem transcrição, nada muda.
function comTranscricao(ctx) {
  const t=ctx?.transcricao;
  if (classificarMidia(ctx)!=='voz' || t?.status!=='ok' || !String(t.texto||'').trim()) return ctx;
  return {...ctx,tipo:'texto',texto:String(t.texto).trim(),midia:null,viaVoz:true};
}
const TEXTO_AUDIO_NAO_ENTENDIDO='Não consegui entender o áudio 🙏 Pode repetir ou digitar a sua mensagem, por favor?';
function textoMidiaRecusada(tipo,naEtapaAnexo,comTexto,comTranscricaoTalk=false) {
  const seguir=naEtapaAnexo ? '\n\nSe preferir, responda *1* (ou *não*) para seguir sem anexo.' : '';
  const legenda=comTexto ? '\n\nSe a mensagem que veio junto com o arquivo for importante, pode escrevê-la de novo?' : '';
  // Talk com transcrição (falhou/desligada): pede para repetir ou digitar. Talk antigo: texto de sempre.
  if (tipo==='voz' && comTranscricaoTalk) return TEXTO_AUDIO_NAO_ENTENDIDO+seguir;
  if (tipo==='voz') return 'Ainda não consigo ouvir áudios por aqui 🙏 Pode escrever a sua mensagem, por favor?'+seguir;
  if (tipo==='indisponivel') return 'Não consegui receber esse arquivo pelo WhatsApp. Pode tentar enviar de novo? Aceito '+TIPOS_ACEITOS+'.'+seguir+legenda;
  return 'Esse arquivo não pode ser anexado ao chamado. Aceito '+TIPOS_ACEITOS+'.'+seguir+legenda;
}
const PERGUNTA_ANEXO='Entendi tudo! 😊\n\nAntes de eu montar o resumo, você gostaria de enviar um arquivo (print, log, vídeo ou documento) para ajudar na análise? (máximo de 1 arquivo)\n\nEnvie o arquivo por aqui ou responda *1* (ou *não*) para seguir direto para a confirmação.';
const PERGUNTA_SISTEMA='Em qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert';
const ehCancelamento=texto=>{
  const n=normalizarTexto(texto);
  return n!=='2' && identificarIntencao({texto}).intencao===INTENCOES.CANCELAMENTO;
};

// Mensagem de identificação (formato aceito em jaade-talk-contatos: e-mail sozinho ou "e-mail | empresa").
// Um relato que só cita um e-mail no meio do texto não é identificação e é guardado (protegido).
const ehIdentificacao=texto=>/^[\w.+-]+@[\w.-]+\.[a-z]{2,63}$/i.test(String(texto||'').split('|')[0].trim());
const ehPedidoChamado=texto=>{
  const norm = normalizarTexto(texto);
  if (!norm || norm.length > 65) return false;
  return /^(?:1|(?:(?:oi|ola|bom dia|boa tarde|boa noite)\s+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso)\s+)?(?:abrir\s+(?:um\s+)?)?(?:chamado|chamdo|chmado|ticket|jaade|jade))$/.test(norm);
};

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

// Fase 2: máquina de etapas (jaade-maquina-v2.js), só com a chave iatalk.jaade.maquina_v2 ligada
// para a empresa. Desligada (padrão), tudo segue exatamente pelo fluxo atual.
function maquinaLigada(empresa) {
  try { return require('../../../IAHUB/backend/parametros/store').valores(empresa)['iatalk.jaade.maquina_v2']===true; }
  catch { return false; }
}
const TEXTO_FALHA_EVENTO='Tive um problema ao processar a sua última mensagem. 🙏 Pode enviá-la de novo, por favor?';

// Composição explícita pelo integrador (jaade-talk-execucao.js). Nenhum agendamento ou envio ao importar.
// encaminharHumano/humanoDisponivel são opcionais: sem eles, a identidade inconclusiva só recebe orientação.
function criarConsumidor({OrquestradorJaade, entregar, registrarDecisao, resolver=contatos.resolver,registroLocal=false,
  encaminharHumano=null, humanoDisponivel=null}) {
  if (typeof OrquestradorJaade!=='function' || typeof entregar!=='function' || typeof registrarDecisao!=='function')
    throw new Error('Consumidor sem adaptadores obrigatórios.');
  const sessoes=new Map();
  async function tratar(tipo,ctx,telefone) {
    if (tipo==='mensagem.recebida') ctx=comTranscricao(ctx);
    const {empresa,aplicacao,canal,conversa,contato,evento,responsavel_versao}=ctx;
    const chave=JSON.stringify([empresa,aplicacao,canal,conversa]);
    const agora=Date.now();
    for (const [id,s] of sessoes) if (s.ate<=agora) sessoes.delete(id);
    if (tipo==='consultor.chamado') return require('./jaade-consultor-whatsapp').tratarEvento(ctx);
    if (tipo.startsWith('transferencia.')) return registrarDecisao(tipo,ctx);
    const v2=registroLocal===true && maquinaLigada(empresa);
    if (tipo==='conversa.responsavel_alterado') {
      sessoes.delete(chave);
      if (v2) require('./jaade-maquina-v2').limpar(ctx);
      return true;
    }
    if (tipo!=='mensagem.recebida' || ctx.responsavel!=='jaade' || ctx.donoCanal!=='talk') return false;
    // Etapa gravada da máquina nova (null sem a chave ou sem atendimento em andamento).
    const etapaV2=v2 ? require('./jaade-maquina-v2').etapaAtual(ctx) : null;
    const emEtapaV2=!!etapaV2 && etapaV2!=='MENU';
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
    // B6/A3: nota de voz nunca vira anexo nem relato; a etapa atual é mantida.
    if (classificarMidia(ctx)==='voz') return responder(textoMidiaRecusada('voz',!!s.aguardandoAnexos || etapaV2==='ANEXO',false,!!ctx.transcricao));
    // O Talk já validou a empresa, a aplicação, o contato e a versão da conversa.
    // Pedir uma pessoa não libera dados de cadastro nem cria uma solicitação.
    // Na máquina nova, "2" dentro de uma etapa é resposta da etapa (ex.: SoftExpert), não pedido de atendente.
    if (ctx.tipo==='texto' && (pedidoDeAtendimento(ctx.texto) || (s.saudou && !emEtapaV2 && /^\s*2\s*$/.test(ctx.texto)))) {
      if (humano) return encaminhar('Cliente pediu atendimento humano');
      return responder('Não consigo chamar a equipe por aqui agora. Posso continuar com você e registrar o problema para análise. O que aconteceu?');
    }
    const pedidoChamado = ctx.tipo==='texto' && ((s.saudou && ehPedidoChamado(ctx.texto)) || (!s.saudou && !s.orq && (/^\s*1\s*$/.test(ctx.texto) || ehPedidoChamado(ctx.texto))));
    if (pedidoChamado) s.saudou=false;
    // Fase 5 (consulta, chave iatalk.jaade.consulta): "meus chamados", "cadê o número do chamado"...
    // Sem identidade confirmada, identifica primeiro e mostra a lista logo depois (consultaPendente).
    const consultaSvc=registroLocal===true ? require('./jaade-consulta') : null;
    const consultaOn=!!consultaSvc?.ligada(empresa);
    const pedidoConsulta=consultaOn && ctx.tipo==='texto' && !pedidoChamado && consultaSvc.pedeConsulta(ctx.texto);
    if (pedidoChamado || !consultaOn) delete s.consultaPendente;
    if (pedidoConsulta) s.consultaPendente=true;
    const id=await resolver({...ctx,telefone,fonteSelecionada:s.fonte,tentarPorTelefone:pedidoChamado || pedidoConsulta});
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
      if (pedidoConsulta)
        return responder('Para consultar seus chamados com segurança, preciso confirmar sua identificação primeiro. Qual é o seu *e-mail* cadastrado no suporte da J2A?');
      if (pedidoChamado)
        return responder('Perfeito! Para abrir o seu chamado, qual é o *e-mail* cadastrado no suporte da J2A?');
      // B7: na máquina nova nada dito antes da identificação vira relato.
      if (!v2 && ctx.tipo==='texto' && !codigo && !ehIdentificacao(ctx.texto) && id.status==='verificacao_necessaria' &&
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
    if (consultaOn && s.consultaPendente && !(v2 && emEtapaV2)) {
      delete s.consultaPendente;
      let texto=consultaSvc.responder({empresa,fonte:id.fonte,ctx,telefone,solicitante:id.solicitante});
      // Fluxo atual com pedido em andamento: nada do rascunho muda; o cliente só continua de onde parou.
      if (!v2 && s.orq && s.identidade===identidade)
        texto+='\n\nO pedido que estávamos registrando continua guardado: é só responder a minha última pergunta. 😊';
      return responder(texto);
    }
    if (v2) {
      delete s.consultaPendente;
      s.fonte=id.fonte;
      s.identidade=identidade;
      delete s.relato;
      return require('./jaade-maquina-v2').tratar({ctx,telefone,id,tipoMidia:classificarMidia(ctx),
        local:require('./jaade-solicitacoes'),entregar:responder,
        inicio:!emEtapaV2 && ctx.tipo==='texto' && (pedidoChamado || /^\s*1\s*$/.test(ctx.texto) || ehPedidoChamado(ctx.texto)),
        confirmadoAgora:!emEtapaV2 && !!(id.confirmadoAgora || codigo),
        // Fase 3: IA no diálogo só com iatalk.jaade.dialogo_ia ligada (além da maquina_v2).
        ia:(()=>{ const dlg=require('./jaade-dialogo-ia'); return dlg.ligado(empresa) ? dlg : null; })(),
        // Fase 5: no meio da abertura, a lista sai e a conversa volta para a mesma pergunta.
        consulta:consultaOn ? {pede:t=>consultaSvc.pedeConsulta(t),
          texto:()=>consultaSvc.responder({empresa,fonte:id.fonte,ctx,telefone,solicitante:id.solicitante,emAbertura:true})} : null});
    }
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
      delete s.relatoAntecipado;
      delete s.anexosPendentes;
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
      // B2 (reinício): a etapa do anexo está gravada com o rascunho. Sem ela, "1" depois de um
      // reinício confirmaria um resumo que o cliente nunca viu.
      if (anterior?.snapshot) {
        if (anterior.etapa==='anexo') s.aguardandoAnexos=true;
        else if (anterior.snapshot.estado==='AGUARDANDO_CONFIRMACAO') s.etapaAnexosConcluida=true;
      }
      if (pedidoChamado && !anterior?.snapshot && !s.relato?.texto) {
        const primeiroNome=String(id.solicitante?.nome||'').trim().split(/\s+/)[0];
        const saud=primeiroNome?`Perfeito, ${primeiroNome}! `:'Perfeito! ';
        s.aguardandoSistemaInicial=true;
        return responder(`${saud}Já identifiquei seu cadastro${id.cliente?` (${id.cliente})`:''}.\n\n${PERGUNTA_SISTEMA}`);
      }
    }
    const tipoMidia=classificarMidia(ctx);
    // B3: escolha de sistema inválida NUNCA apaga a etapa. Só sai com 1/2 (ou o nome), cancelamento,
    // ou um relato que já cita o sistema. Relato sem sistema fica guardado até a escolha.
    if (s.aguardandoSistemaInicial && ctx.tipo==='texto') {
      const escolha=normalizarTexto(ctx.texto).replace(/[.!]+$/,'').trim();
      const sistema=/^(?:1|protheus|totvs|totvs protheus|protheus totvs|protheus 12|p12)$/.test(escolha) ? 'TOTVS Protheus'
        : /^(?:2|softexpert|soft expert|se|se suite|sesuite)$/.test(escolha) ? 'SoftExpert' : null;
      if (sistema) {
        delete s.aguardandoSistemaInicial;
        s.sistemaInicial=sistema;
        if (!s.relatoAntecipado)
          return responder('Perfeito! Agora pode me contar com suas palavras o que está acontecendo para abrirmos o seu chamado? 😊');
        ctx={...ctx,texto:s.relatoAntecipado};
        delete s.relatoAntecipado;
      } else if (ehCancelamento(ctx.texto)) {
        delete s.aguardandoSistemaInicial;
        delete s.relatoAntecipado;
      } else {
        const relatoValido=temConteudoDeRelato(normalizarTexto(ctx.texto));
        const citado=relatoValido && extrairEntidadesBasicas(ctx.texto).sistema;
        if (citado) {
          delete s.aguardandoSistemaInicial;
          s.sistemaInicial=citado;
        } else if (relatoValido) {
          const trecho=protegerTexto(ctx.texto).trim();
          s.relatoAntecipado=[s.relatoAntecipado,trecho].filter(Boolean).join('\n').slice(0,6000);
          return responder(`Anotei o que você me contou. 😊 Só preciso saber: ${PERGUNTA_SISTEMA.charAt(0).toLowerCase()+PERGUNTA_SISTEMA.slice(1)}`);
        } else {
          return responder(`Para eu registrar certinho, me diga: ${PERGUNTA_SISTEMA.charAt(0).toLowerCase()+PERGUNTA_SISTEMA.slice(1)}`);
        }
      }
    }
    // B2: a pergunta do anexo é uma etapa própria (o orquestrador já tem o resumo pronto, mas o cliente
    // ainda não o viu). Só sai com arquivo válido, "1"/"não" ou cancelamento. "Sim" pede o arquivo.
    if (local && s.aguardandoAnexos) {
      if (tipoMidia==='valido') {
        const emRascunho=await local.anexarMidia({...ctx,telefone},id);
        if (!emRascunho?.tratado) {
          for (const k of ['orq','aguardandoAnexos','etapaAnexosConcluida','sistemaInicial','anexosPendentes']) delete s[k];
          return responder('Esse atendimento ficou parado por muito tempo e o resumo expirou. Se quiser, me conte de novo o que aconteceu que eu registro para você. 😊');
        }
        delete s.aguardandoAnexos;
        s.etapaAnexosConcluida=true;
        return responder([emRascunho.resposta,emRascunho.resumo].filter(Boolean).join('\n\n'));
      }
      if (tipoMidia) return responder(textoMidiaRecusada(tipoMidia,true,!!String(ctx.texto||'').trim()));
      const respAnexo=normalizarTexto(ctx.texto).replace(/[.!]+$/,'').trim();
      if (/^(?:1|nao|n|sem anexos?|sem arquivo|nenhum|nao tenho|nao precisa|nao obrigad[oa]|continuar|prosseguir|seguir|pular|ok)$/.test(respAnexo)) {
        delete s.aguardandoAnexos;
        s.etapaAnexosConcluida=true;
        const resumo=local.concluirEtapaAnexo({...ctx,telefone},id);
        if (resumo) return responder(resumo);
        for (const k of ['orq','etapaAnexosConcluida','sistemaInicial','anexosPendentes']) delete s[k];
        return responder('Esse atendimento ficou parado por muito tempo e o resumo expirou. Se quiser, me conte de novo o que aconteceu que eu registro para você. 😊');
      }
      if (!ehCancelamento(ctx.texto)) {
        if (/^(?:sim|s|quero|tenho|claro|pode ser|vou|vou sim|quero sim|tenho sim)\b/.test(respAnexo) || /\b(?:enviar|mandar|anexar|envio|mando)\b/.test(respAnexo))
          return responder('Pode enviar o arquivo aqui mesmo (' + TIPOS_ACEITOS + '). Se mudar de ideia, responda *1* para seguir sem anexo.');
        return responder('Ainda estou aguardando o arquivo. 😊 Envie o arquivo por aqui ou responda *1* (ou *não*) para seguir sem anexo e ver o resumo.');
      }
      delete s.aguardandoAnexos;
    }
    // D1/B6: arquivo indisponível ou fora dos tipos aceitos nunca vira anexo (nem pendente).
    if (local && tipoMidia && tipoMidia!=='valido')
      return responder(textoMidiaRecusada(tipoMidia,false,!!String(ctx.texto||'').trim()));
    if (local && tipoMidia==='valido' && !String(ctx.texto||'').trim()) {
      const emRascunho=await local.anexarMidia({...ctx,telefone},id);
      // B4: na confirmação, o resumo completo é reenviado junto.
      if (emRascunho?.tratado) return responder([emRascunho.resposta,emRascunho.resumo].filter(Boolean).join('\n\n'));
      // D5: no máximo 1 arquivo; o mais recente substitui o anterior.
      const trocou=Array.isArray(s.anexosPendentes) && s.anexosPendentes.length>0 && s.anexosPendentes[0].id!==ctx.midia.id;
      s.anexosPendentes=[{id:ctx.midia.id,nome:ctx.midia.nome||'anexo',mime:ctx.midia.mime||null}];
      const nome=ctx.midia.nome||'arquivo';
      return responder(trocou
        ? `Troquei o arquivo anterior por: ${nome}. Agora me descreva em poucas palavras qual é o problema ou solicitação.`
        : `Recebi o anexo: ${nome}. Agora me descreva em poucas palavras qual é o problema ou solicitação.`);
    }
    const relato=id.confirmadoAgora ? s.relato : null;
    if ((codigo || id.confirmadoAgora) && !relato)
      return responder('Tudo certo, confirmei seu cadastro. O que aconteceu?');
    const entrada={...ctx,...relato,...(tipoMidia==='valido'?{}:{midia:null}),...(s.sistemaInicial?{sistema:s.sistemaInicial}:{}),fonte:id.fonte,mensagemEm:relato?.instante||ctx.instante};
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
    // B5: depois de confirmar ou cancelar, nada da solicitação anterior passa para a próxima.
    const limparSolicitacao=()=>{
      for (const k of ['orq','anexosPendentes','aguardandoAnexos','etapaAnexosConcluida','aguardandoSistemaInicial',
        'sistemaInicial','relatoAntecipado']) delete s[k];
    };
    if (local && r.registroLocal===true && r.chamadoSoftExpert===false && s.respostaLocal) {
      resposta=s.respostaLocal;
      delete s.respostaLocal;
      limparSolicitacao();
    } else if (local && r.status==='aceita') {
      s.processando={evento,resultado:r};
      const snapshot=s.orq.exportarEstadoConversa(entrada);
      // A pergunta do anexo só quando ainda não há arquivo; com arquivo, vai direto ao resumo.
      const temArquivo=Array.isArray(s.anexosPendentes) && s.anexosPendentes.length>0 || tipoMidia==='valido';
      const perguntaAnexo=r.proximoPasso==='apresentar_previa_para_confirmacao' && !s.etapaAnexosConcluida && !temArquivo
        ? PERGUNTA_ANEXO : null;
      resposta=await local.registrar({...entrada,telefone,anexosExtras:s.anexosPendentes||[],perguntaAnexo},id,r,snapshot);
      delete s.anexosPendentes;
      delete s.processando;
      if (perguntaAnexo) s.aguardandoAnexos=true;
      else if (r.proximoPasso==='apresentar_previa_para_confirmacao') s.etapaAnexosConcluida=true;
      if (r.fluxo==='cancelamento' || r.proximoPasso==='encerrar_fluxo_atual') {
        limparSolicitacao();
        delete s.saudou;
      }
    }
    delete s.relato;
    return responder(resposta);
  }
  // E1/E2 (só com a máquina nova): reserva de 3 min (IA + anexo cabem nela) e, na falha definitiva
  // de uma mensagem, um aviso fixo ao cliente pedindo para reenviar (a etapa fica como estava).
  function opcoesFila(empresa) {
    if (registroLocal!==true || !maquinaLigada(empresa)) return undefined;
    return {reservaMs:180000,aoFalhar:async c=>entregar({empresa:c.empresa,aplicacao:c.aplicacao,canal:c.canal,conversa:c.conversa,
      responsavel_versao:c.responsavel_versao,idempotencyKey:'falha:'+c.evento,texto:TEXTO_FALHA_EVENTO})};
  }
  return {tratar,processarProximo:empresa=>fila.processarProximo(empresa,tratar,opcoesFila(empresa))};
}

module.exports={criarConsumidor};
