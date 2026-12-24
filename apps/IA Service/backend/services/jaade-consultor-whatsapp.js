'use strict';

const { createHash } = require('node:crypto');
const { getDB } = require('../database');
const { encryptSecret, decryptSecret } = require('./crypto-envelope');
const fontes = require('../repositories/agente-local-repository');
const clientes = require('./radar-clientes-service');
const { protegerTexto } = require('./jaade-protecao');
const parametros = require('../../../IAHUB/backend/parametros/store');

const TTL_MS = 15 * 60000;
const CMD_RE = /^\s*(?:\/?(chamado|itsm)(?:\s+([\s\S]*))?|1|(?:(?:oi|ol[aá]|bom dia|boa tarde|boa noite)[,!\s]+)?(?:(?:eu\s+)?(?:quero|queria|gostaria de|preciso)\s+)?(?:abrir\s+(?:um\s+)?)?(?:chamado|chamdo|chmado|ticket|jaade|jade))\s*[.!?]*$/i;
const CANCELAR_RE = /^\s*(?:cancelar|sair|parar|0)\s*$/i;
const CONFIRMAR_RE = /^\s*(?:1|sim|s|confirmar|confirmo|ok)\s*$/i;

const protocolo = r => (r.estado === 'confirmada' ? 'JA-' + String(r.id).padStart(8, '0') : null);
const ler = r => JSON.parse(decryptSecret(r.conteudo));
const escopo = (empresa, fonte, aplicacao, canal, consultorId) =>
  createHash('sha256').update(JSON.stringify([empresa, fonte, 'consultor', aplicacao, canal, String(consultorId)])).digest('hex');

function normalizar(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

function parseSistema(v) {
  const n = normalizar(v);
  if (n === '1' || n === 'protheus' || n === 'totvs protheus') return 'TOTVS Protheus';
  if (n === '2' || n === 'softexpert' || n === 'se') return 'SoftExpert';
  return null;
}

function parseAmbiente(v) {
  const n = normalizar(v);
  if (n === '1' || n === 'producao' || n === 'prod') return 'producao';
  if (n === '2' || n === 'homologacao' || n === 'homolog') return 'homologacao';
  return null;
}

function ambienteLabel(v) {
  return v === 'producao' ? 'Produção' : v === 'homologacao' ? 'Homologação' : v || '—';
}

function resumoPrevia(salvo, v2 = false) {
  const telAviso = salvo.solicitante?.telefone ? 'sim (WhatsApp cadastrado)' : 'não (sem telefone no SoftExpert)';
  const qtdAnexos = Array.isArray(salvo.anexos) ? salvo.anexos.length : 0;
  return [
    '*Confira os dados para abertura do chamado:*',
    `• *Cliente:* ${salvo.cliente}`,
    `• *Solicitante:* ${salvo.solicitante.nome}`,
    `• *Aviso ao cliente:* ${telAviso}`,
    `• *Sistema:* ${salvo.dados.sistema}`,
    `• *Ambiente:* ${ambienteLabel(salvo.dados.ambiente)}`,
    `• *Relato:* ${salvo.dados.relato}`,
    ...(qtdAnexos ? [`• *Anexos:* ${qtdAnexos} arquivo(s) (${salvo.anexos.map(a => a.nome || 'anexo').join(', ')})`] : []),
    '',
    '1 - *Confirmar abertura*',
    '2 - *Cancelar*',
    ...(v2 ? ['3 - *Corrigir*'] : []),
  ].join('\n');
}

// Fase 2 (chave iatalk.jaade.maquina_v2): comandos gerais do consultor, determinísticos.
const TEXTO_CORRIGIR = 'O que deseja corrigir? Envie uma das opções:\n• *mudar cliente*\n• *mudar sistema*\n• *alterar relato*\n• *trocar anexo*\n\nOu responda *1* para confirmar como está.';
const TEXTO_CONFLITO = 'Recebi duas mensagens ao mesmo tempo e não consegui gravar esta. Por favor, envie a última mensagem novamente.';

function comandoConsultorV2(texto, etapa) {
  const n = normalizar(texto).replace(/[.!?]+$/, '').replace(/\s+/g, ' ').trim();
  if (/^(mudar|trocar|alterar|corrigir) (o )?sistema$/.test(n)) return 'sistema';
  if (/^(mudar|trocar|alterar|corrigir) (o )?relato$/.test(n)) return 'relato';
  if (/^(mudar|trocar|alterar|corrigir) (o )?(cliente|solicitante)$/.test(n)) return 'cliente';
  if (/^(trocar|remover|tirar|excluir) (o )?anexo$/.test(n)) return 'anexo';
  if (n === 'voltar') return 'voltar';
  if (n === 'corrigir' || (etapa === 'confirmar' && n === '3')) return 'corrigir';
  return null;
}

function relatoValidoV2(texto) {
  const t = String(texto || '').trim();
  if (t.length < 5 || !/[a-zA-ZÀ-ÿ]{2,}/.test(t)) return false;
  if (CMD_RE.test(t) || CONFIRMAR_RE.test(t) || CANCELAR_RE.test(t) || parseSistema(t)) return false;
  if (comandoConsultorV2(t, '')) return false;
  return !/^(oi|ola|bom dia|boa tarde|boa noite|obrigad[oa]|valeu|tudo bem|beleza)\W*$/.test(normalizar(t));
}

// Cadastro do próprio consultor no SoftExpert pelo telefone (usuário ativo único com esse número).
// Devolve null se não achar um só: aí a pergunta "para quem" não aparece e segue como sempre.
async function cadastroDoConsultor(empresa, fonte, telefone) {
  try {
    if (!telefone) return null;
    const rows = await require('./jaade-talk-contatos').localizarPorTelefone(empresa, fonte, telefone);
    if (!Array.isArray(rows) || rows.length !== 1) return null;
    const pessoas = await clientes.buscar(empresa, fonte, String(rows[0].CDUSER), true).catch(() => []);
    const p = pessoas?.[0];
    if (!p?.cduser || !p.cddepartment || !p.cliente) return null;
    return { cliente: p.cliente, solicitante: { id: p.cduser, iduser: p.iduser, nome: p.solicitante, cddepartment: p.cddepartment,
      telefone: p.telefone || null, situacaoValidacao: 'validada' } };
  } catch { return null; }
}

// Fim da abertura (cancelada): sessão encerrada no IA Talk e número devolvido ao IA Command com o menu.
function liberarConsultor(empresa, canal, consultor) {
  try { require('./iatalk-envio-service').encerrarSessaoConsultor(empresa, { canal, consultor: consultor?.id }).catch(() => null); }
  catch { /* nunca atrapalha a resposta */ }
}

function fonteUnicaOuPadrao(empresa) {
  const lista = fontes.listarFontes(empresa, { ativo: true })
    .filter(f => String(f.sistemaOrigem || '').toLowerCase() === 'softexpert');
  if (!lista.length) return { erro: 'Nenhuma fonte SoftExpert ativa configurada para esta empresa.' };
  // Pausar o timer não pode redirecionar um consultor para outra fonte.
  const comWhatsapp = lista.filter(f => require('./jaade-whatsapp-se').intervalo(empresa, f.id, { ignorarPausa: true }));
  if (comWhatsapp.length === 1) return { fonte: comWhatsapp[0].id };
  if (lista.length === 1) return { fonte: lista[0].id };
  return { fonte: lista[0].id };
}

async function responderConsultor(empresa, consultor, evento, texto, envioFn) {
  if (!texto) return true;
  const tel = String(consultor?.telefone || '').replace(/^\+/, '').replace(/\D/g, '');
  const enviar = envioFn || (async () => {
    const envio = require('./iatalk-envio-service');
    const r = await envio.enviarParaPessoas(empresa, [{ nome: consultor.nome, telefone: tel }], texto, {
      chaveBase: `consultor-resp-${evento}`,
      origem: 'iaservice-jaade-consultor',
    });
    if (r?.enviados === 0) console.warn(`[Jaade Consultor] aviso não enviado (empresa ${empresa}):`, r?.falhas);
  });
  await enviar(empresa, { ...consultor, telefone: tel }, evento, texto);
  return true;
}

async function tratarEvento(ctx, { envioFn = null } = {}) {
  const { empresa, aplicacao, canal, evento, consultor } = ctx;
  let { mensagem } = ctx;
  const valoresParam = parametros.valores(empresa) || {};
  if (valoresParam['iatalk.jaade.abertura_consultor'] !== true) return true;
  const v2 = valoresParam['iatalk.jaade.maquina_v2'] === true;
  const relatoOk = t => (v2 ? relatoValidoV2(t) : Boolean(t && t.length >= 5));
  // Fase 4 (áudio): voz com transcrição 'ok' do IA Talk entra como texto digitado; sem ela, pede para
  // repetir ou digitar sem mexer no rascunho. Voz nunca vira anexo.
  const ehVoz = mensagem?.tipo === 'audio' || mensagem?.midia?.voz === true || /^audio\//i.test(String(mensagem?.midia?.mime || ''));
  if (ehVoz) {
    const t = mensagem?.transcricao;
    if (t?.status !== 'ok' || !String(t.texto || '').trim()) {
      return responderConsultor(empresa, consultor, evento, 'Não consegui entender o áudio 🙏 Pode repetir ou digitar, por favor?', envioFn);
    }
    mensagem = { ...mensagem, tipo: 'texto', texto: String(t.texto).trim(), midia: null };
  }
  const textoBruto = String(mensagem?.texto || '').trim();
  const cmdMatch = textoBruto.match(CMD_RE);
  const ehComandoExplicito = Boolean(cmdMatch && /^\s*\/(chamado|itsm)(?:\s|$)/i.test(textoBruto));
  const fRes = fonteUnicaOuPadrao(empresa);
  if (fRes.erro) return responderConsultor(empresa, consultor, evento, fRes.erro, envioFn);

  const fonte = fRes.fonte;
  const db = getDB();
  const esc = escopo(empresa, fonte, aplicacao, canal, consultor.id);

  // Deduplicação por evento
  const jaProcessado = db.prepare('SELECT conteudo FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=? AND evento=?')
    .get(empresa, fonte, esc, evento);
  if (jaProcessado) {
    const resp = ler(jaProcessado).resposta;
    if (resp) await responderConsultor(empresa, consultor, evento, resp, envioFn);
    return true;
  }

  let r = db.prepare("SELECT * FROM jaade_solicitacoes WHERE empresa=? AND fonte=? AND escopo=? AND estado='rascunho'")
    .get(empresa, fonte, esc);
  const agora = Date.now();

  if (r && (ler(r).expiraEmMs <= agora || ehComandoExplicito)) {
    const antigo = ler(r);
    db.prepare("UPDATE jaade_solicitacoes SET estado='cancelada', conteudo=?, atualizado=? WHERE id=? AND estado='rascunho'")
      .run(encryptSecret(JSON.stringify({ ...antigo, expirado: ler(r).expiraEmMs <= agora })), agora, r.id);
    r = null;
  }

  if (!r && !cmdMatch) {
    return responderConsultor(empresa, consultor, evento,
      'Nenhuma abertura emergencial em andamento. Para iniciar uma, envie `/itsm` ou `/chamado`.', envioFn);
  }

  if (r && CANCELAR_RE.test(textoBruto)) {
    const antigo = ler(r);
    const resp = 'Abertura emergencial cancelada.';
    antigo.historico = [...(antigo.historico || []), { em: agora, texto: protegerTexto(textoBruto), resposta: resp, versao: r.versao }];
    antigo.resposta = resp;
    db.prepare("UPDATE jaade_solicitacoes SET evento=?, estado='cancelada', atualizado=?, conteudo=? WHERE id=? AND estado='rascunho'")
      .run(evento, agora, encryptSecret(JSON.stringify(antigo)), r.id);
    const respondido = await responderConsultor(empresa, consultor, evento, resp, envioFn);
    liberarConsultor(empresa, canal, consultor);
    return respondido;
  }

  let salvo = r ? ler(r) : {
    origem: 'consultor_whatsapp',
    consultor: { id: String(consultor.id), nome: String(consultor.nome || ''), telefone: String(consultor.telefone || '') },
    cliente: null,
    solicitante: null,
    conversa: 'consultor:' + consultor.id,
    canal,
    rota: { tipo: 'consultor', aplicacao, consultor: { id: String(consultor.id), nome: String(consultor.nome || ''), telefone: String(consultor.telefone || '') } },
    dados: { sistema: '', ambiente: '', relato: '', urgencia: '', chamadoRelacionado: '' },
    anexos: [],
    etapa: 'identificar_pessoa',
    opcoesPessoa: null,
    historico: [],
    previa: false,
    expiraEmMs: agora + TTL_MS,
  };

  const ehNovoComando = Boolean((!r && cmdMatch) || ehComandoExplicito);
  let entrada = ehNovoComando ? String(cmdMatch[2] || '').trim() : textoBruto;
  let resposta = '';
  let novoEstado = 'rascunho';
  let prefixo = '';

  // Fase 2 (chave ligada): voltar, corrigir, mudar cliente/sistema, alterar relato, trocar anexo.
  const comandoV2 = v2 && r && !ehNovoComando ? comandoConsultorV2(textoBruto, salvo.etapa) : null;
  if (comandoV2) {
    entrada = '';
    let alvo = comandoV2;
    if (alvo === 'voltar') {
      alvo = salvo.etapa === 'confirmar' ? 'relato'
        : salvo.etapa === 'relato' ? 'sistema'
          : salvo.etapa === 'sistema' ? 'cliente' : 'inicio';
    }
    if (alvo === 'corrigir') {
      resposta = salvo.etapa === 'confirmar' ? TEXTO_CORRIGIR
        : 'Ainda não há resumo para corrigir. Continue respondendo a pergunta anterior ou digite *cancelar*.';
    } else if (alvo === 'inicio') {
      salvo.etapa = 'identificar_pessoa';
      salvo.opcoesPessoa = null;
      resposta = 'Você já está no início. Informe o *cliente* (parte do nome ou `Cliente | Usuário`) ou digite *cancelar*.';
    } else if (alvo === 'cliente') {
      salvo.cliente = null;
      salvo.solicitante = null;
      salvo.opcoesPessoa = null;
      salvo.etapa = 'identificar_pessoa';
      resposta = 'Certo. Para qual *cliente* deseja abrir o chamado? (digite parte do nome ou informe `Cliente | Usuário`)';
    } else if (alvo === 'sistema') {
      salvo.dados.sistema = '';
      if (salvo.solicitante) salvo.etapa = 'sistema';
    } else if (alvo === 'relato') {
      if (salvo.dados.relato) {
        salvo.relatosAnteriores = [...(salvo.relatosAnteriores || []), salvo.dados.relato].slice(-5);
      }
      salvo.dados.relato = '';
      if (salvo.solicitante && salvo.dados.sistema) {
        salvo.etapa = 'relato';
        resposta = 'Certo. Envie o *novo relato* do problema/solicitação (ele substitui o anterior):';
      }
    } else if (alvo === 'anexo') {
      salvo.anexos = [];
      prefixo = 'Anexo removido. Se quiser, envie outro arquivo agora.\n\n';
      if (salvo.etapa === 'confirmar' && salvo.solicitante) {
        resposta = prefixo + resumoPrevia(salvo, true);
        prefixo = '';
      }
    }
  }

  // Se veio comando com dados estruturados separados por |
  if (ehNovoComando && entrada) {
    const partes = entrada.split('|').map(p => p.trim()).filter(Boolean);
    if (partes.length >= 2) {
      const cliTermo = partes[0];
      const usuTermo = partes[1];
      if (partes[2]) salvo.dados.sistema = parseSistema(partes[2]) || '';
      if (partes[3]) salvo.dados.ambiente = parseAmbiente(partes[3]) || '';
      if (partes[4]) salvo.dados.relato = protegerTexto(partes.slice(4).join(' | ').trim());
      const achados = await clientes.buscarPorClienteEUsuario(empresa, fonte, cliTermo, usuTermo, { aberturaRadar: true });
      if (!achados.length) {
        resposta = `Não encontrei usuário ativo *"${usuTermo}"* vinculado ao cliente *"${cliTermo}"* no SoftExpert.\nInforme novamente no formato: \`Cliente | Usuário\` (ex.: \`Caieira | Elson\`).`;
      } else if (achados.length > 1) {
        salvo.etapa = 'escolher_pessoa';
        salvo.opcoesPessoa = achados.slice(0, 10).map(p => ({
          cduser: p.cduser, iduser: p.iduser, solicitante: p.solicitante,
          cddepartment: p.cddepartment, cliente: p.cliente, telefone: p.telefone || null,
        }));
        resposta = 'Encontrei mais de um cadastro. Responda com o **número** desejado:\n' +
          salvo.opcoesPessoa.map((p, i) => `${i + 1} - ${p.solicitante} (${p.cliente})`).join('\n');
      } else {
        const p = achados[0];
        salvo.cliente = p.cliente;
        salvo.solicitante = { id: p.cduser, iduser: p.iduser, nome: p.solicitante, cddepartment: p.cddepartment, telefone: p.telefone || null, situacaoValidacao: 'validada' };
      }
      entrada = '';
    }
  }

  if (!resposta) {
    if (salvo.etapa === 'escolher_destino' && salvo.proprio) {
      // 24/12: consultor escolhe abrir para o próprio cadastro (1) ou para outro cliente (2).
      const n = normalizar(entrada);
      if (n === '1' || (salvo.proprio.cliente && n === normalizar(salvo.proprio.cliente))) {
        salvo.cliente = salvo.proprio.cliente;
        salvo.solicitante = { ...salvo.proprio.solicitante };
        salvo.etapa = 'sistema';
        entrada = '';
      } else if (n === '2' || /^outro( cliente)?$/.test(n)) {
        salvo.etapa = 'identificar_pessoa';
        resposta = 'Certo. Para qual *cliente* deseja abrir o chamado? (digite parte do nome ou informe `Cliente | Usuário`)';
      } else {
        resposta = `Responda *1* para abrir para *${salvo.proprio.cliente}* (seu cadastro) ou *2* para outro cliente. Para desistir, digite \`cancelar\`.`;
      }
    } else if (salvo.etapa === 'escolher_pessoa' && Array.isArray(salvo.opcoesPessoa)) {
      const idx = Number(entrada) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= salvo.opcoesPessoa.length) {
        resposta = 'Opção inválida. Responda com o número da lista ou digite `cancelar`.';
      } else {
        const p = salvo.opcoesPessoa[idx];
        salvo.cliente = p.cliente;
        salvo.solicitante = { id: p.cduser, iduser: p.iduser, nome: p.solicitante, cddepartment: p.cddepartment, telefone: p.telefone || null, situacaoValidacao: 'validada' };
        salvo.opcoesPessoa = null;
        entrada = '';
      }
    } else if (!salvo.solicitante && salvo.etapa === 'identificar_pessoa') {
      if (!entrada) {
        const primeiroNome = String(consultor?.nome || '').trim().split(/\s+/)[0];
        const saud = primeiroNome ? `Perfeito, ${primeiroNome}! ` : 'Perfeito! ';
        // 24/12: com o cadastro do consultor no SoftExpert, pergunta antes para quem é o chamado.
        const proprio = salvo.destinoPerguntado ? null : await cadastroDoConsultor(empresa, fonte, consultor?.telefone);
        salvo.destinoPerguntado = true;
        if (proprio) {
          salvo.proprio = proprio;
          salvo.etapa = 'escolher_destino';
          resposta = `${saud}Identifiquei que você é consultor.\n\nPara quem é o chamado?\n1 - *${proprio.cliente}* (seu cadastro)\n2 - *Outro cliente*`;
        } else {
          resposta = `${saud}Identifiquei que você é consultor.\n\nPara qual *cliente* deseja abrir o chamado? (digite parte do nome ou informe \`Cliente | Usuário\`)`;
        }
      } else if (entrada.includes('|')) {
        const partes = entrada.split('|').map(p => p.trim()).filter(Boolean);
        if (partes.length < 2) {
          resposta = 'Informe os dois nomes separados por `|` (ex.: `Caieira | Elson`):';
        } else {
          const achados = await clientes.buscarPorClienteEUsuario(empresa, fonte, partes[0], partes[1], { aberturaRadar: true });
          if (!achados.length) {
            resposta = `Não encontrei *"${partes[1]}"* ativo em *"${partes[0]}"* no SoftExpert. Tente outro trecho dos nomes (ex.: \`Caieira | Elson\`):`;
          } else if (achados.length > 1) {
            salvo.etapa = 'escolher_pessoa';
            salvo.opcoesPessoa = achados.slice(0, 10).map(p => ({
              cduser: p.cduser, iduser: p.iduser, solicitante: p.solicitante,
              cddepartment: p.cddepartment, cliente: p.cliente, telefone: p.telefone || null,
            }));
            resposta = 'Encontrei mais de um cadastro. Responda com o **número** desejado:\n' +
              salvo.opcoesPessoa.map((p, i) => `${i + 1} - ${p.solicitante} (${p.cliente})`).join('\n');
          } else {
            const p = achados[0];
            salvo.cliente = p.cliente;
            salvo.solicitante = { id: p.cduser, iduser: p.iduser, nome: p.solicitante, cddepartment: p.cddepartment, telefone: p.telefone || null, situacaoValidacao: 'validada' };
            entrada = '';
          }
        }
      } else {
        const vinculos = clientes.buscarVinculosPorCliente(empresa, fonte, entrada);
        if (!vinculos.length) {
          resposta = `Não encontrei cliente ativo com *"${entrada}"* em Clientes e remetentes.\nDigite outro trecho do nome ou informe \`Cliente | Usuário\`:`;
        } else if (vinculos.length > 1) {
          salvo.etapa = 'escolher_pessoa';
          salvo.opcoesPessoa = vinculos.slice(0, 10).map(v => ({
            cduser: v.cduser, iduser: v.iduser, solicitante: v.solicitante,
            cddepartment: v.cddepartment, cliente: v.cliente, telefone: null,
          }));
          resposta = 'Encontrei mais de um cliente. Responda com o **número** desejado:\n' +
            salvo.opcoesPessoa.map((p, i) => `${i + 1} - ${p.cliente} (Solicitante: ${p.solicitante})`).join('\n');
        } else {
          const v = vinculos[0];
          const sePessoa = await clientes.buscar(empresa, fonte, v.cduser, true).catch(() => []);
          const telSe = sePessoa?.[0]?.telefone || null;
          salvo.cliente = v.cliente;
          salvo.solicitante = { id: v.cduser, iduser: v.iduser, nome: v.solicitante, cddepartment: v.cddepartment, telefone: telSe, situacaoValidacao: 'validada' };
          entrada = '';
        }
      }
    }
  }

  if (!resposta && salvo.solicitante) {
    if (!salvo.dados.ambiente) salvo.dados.ambiente = 'producao';
    if (!salvo.dados.sistema) {
      const sis = entrada ? parseSistema(entrada) : null;
      if (sis) { salvo.dados.sistema = sis; entrada = ''; }
      else {
        salvo.etapa = 'sistema';
        resposta = `Cliente: *${salvo.cliente}* (Solicitante: ${salvo.solicitante.nome}).\nEm qual *sistema* isso aconteceu?\n1 - TOTVS Protheus\n2 - SoftExpert`;
      }
    }
    if (!resposta && !salvo.dados.relato) {
      if (mensagem?.midia?.id) {
        if (!Array.isArray(salvo.anexos)) salvo.anexos = [];
        const limiteAtingido = !v2 && salvo.anexos.length >= 1;
        if (v2) salvo.anexos = [{ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null }];
        else if (!limiteAtingido && !salvo.anexos.some(a => a.id === mensagem.midia.id)) {
          salvo.anexos.push({ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null });
        }
        if (relatoOk(entrada)) {
          salvo.dados.relato = protegerTexto(entrada);
          entrada = '';
        } else {
          salvo.etapa = 'relato';
          resposta = limiteAtingido
            ? 'Já recebi 1 anexo para este chamado; agora informe o *relato* do problema/solicitação:'
            : `Anexo recebido: ${mensagem.midia.nome || 'arquivo'}. Agora descreva o *relato* do problema/solicitação:`;
        }
      } else if (relatoOk(entrada)) {
        salvo.dados.relato = protegerTexto(entrada);
        entrada = '';
      } else {
        salvo.etapa = 'relato';
        resposta = entrada
          ? 'Descreva o problema com um pouco mais de detalhe (mínimo 5 caracteres):'
          : 'Pode me contar com suas palavras o que está acontecendo para abrirmos o seu chamado? 😊\n_(Opcional: você pode enviar 1 arquivo como anexo antes de confirmar)_';
      }
    }
    if (!resposta && salvo.etapa === 'confirmar') {
      if (mensagem?.midia?.id) {
        if (!Array.isArray(salvo.anexos)) salvo.anexos = [];
        if (v2) {
          const tinha = salvo.anexos.length > 0;
          salvo.anexos = [{ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null }];
          const aviso = entrada && !CONFIRMAR_RE.test(entrada)
            ? '\nO texto enviado junto com o arquivo não foi somado ao relato. Para mudar o relato, envie *alterar relato*.' : '';
          resposta = `Anexo ${tinha ? 'substituído' : 'adicionado'}: ${mensagem.midia.nome || 'arquivo'}.${aviso}\n\n${resumoPrevia(salvo, true)}`;
        }
        const limiteAtingido = salvo.anexos.length >= 1;
        if (v2) { /* já tratado acima */ } else {
        if (!limiteAtingido && !salvo.anexos.some(a => a.id === mensagem.midia.id)) {
          salvo.anexos.push({ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null });
        }
        if (entrada && !CONFIRMAR_RE.test(entrada)) salvo.dados.relato = protegerTexto(`${salvo.dados.relato}\n${entrada}`.trim());
        resposta = limiteAtingido
          ? `Este chamado já possui 1 anexo salvo; pode seguir com a confirmação.\n\n${resumoPrevia(salvo)}`
          : `Anexo adicionado: ${mensagem.midia.nome || 'arquivo'}.\n\n${resumoPrevia(salvo)}`;
        }
      } else if (CONFIRMAR_RE.test(entrada)) {
        novoEstado = 'confirmada';
        salvo.previa = true;
      } else if (/^\s*2\s*$/.test(entrada)) {
        novoEstado = 'cancelada';
        resposta = 'Abertura emergencial cancelada.';
      } else {
        resposta = v2
          ? 'Responda *1* para confirmar, *2* para cancelar ou *3* para corrigir. Você também pode enviar 1 arquivo como anexo.'
          : 'Responda *1* para confirmar, envie mais algum anexo ou digite *2* (`cancelar`) para desistir.';
      }
    } else if (!resposta) {
      salvo.etapa = 'confirmar';
      salvo.previa = true;
      resposta = resumoPrevia(salvo, v2);
    }
  }
  if (prefixo && resposta) resposta = prefixo + resposta;

  const versao = (r?.versao || 0) + 1;
  salvo.expiraEmMs = agora + TTL_MS;
  salvo.historico = [...(salvo.historico || []), { em: agora, texto: protegerTexto(textoBruto), resposta, versao }].slice(-12);

  const intervalo = require('./jaade-whatsapp-se').intervalo(empresa, fonte);
  let idRegistro = r?.id || null;

  // Fase 2 (chave ligada): grava só se o rascunho ainda está na versão lida (G1).
  const condV2 = v2 && r ? " AND estado='rascunho' AND versao=?" : '';
  const argsV2 = v2 && r ? [r.versao] : [];
  const conflito = e => v2 && (e?.code === 'JAADE_CONFLITO' || String(e?.code || '').startsWith('SQLITE_CONSTRAINT'));

  if (novoEstado === 'confirmada') {
    let gravado;
    try {
    gravado = db.transaction(() => {
      if (r) {
        const u = db.prepare('UPDATE jaade_solicitacoes SET evento=?, estado=?, versao=?, atualizado=?, integracao=?, conteudo=? WHERE id=?' + condV2)
          .run(evento, 'confirmada', versao, agora, intervalo ? 'fila' : 'manual', encryptSecret(JSON.stringify(salvo)), r.id, ...argsV2);
        if (v2 && u.changes !== 1) throw Object.assign(new Error('conflito'), { code: 'JAADE_CONFLITO' });
        return r.id;
      }
      const ins = db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,integracao,conteudo)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(empresa, fonte, esc, evento, evento, 'confirmada', versao, agora, agora, intervalo ? 'fila' : 'manual', encryptSecret(JSON.stringify(salvo)));
      return ins.lastInsertRowid;
    }).immediate();
    } catch (e) {
      if (!conflito(e)) throw e;
      return responderConsultor(empresa, consultor, evento, TEXTO_CONFLITO, envioFn);
    }
    idRegistro = gravado;
    // Fase 5 (consulta): o cliente encontra o chamado aberto pelo consultor pela referência do solicitante.
    try {
      const ref = require('./jaade-talk-contatos').referenciaSolicitante(empresa, fonte, salvo.solicitante);
      if (ref) db.prepare('UPDATE jaade_solicitacoes SET solicitante_ref=? WHERE id=?').run(ref, idRegistro);
    } catch (e) { console.warn('[Jaade Consultor] referência da consulta não gravada:', e.message); }
    const prot = protocolo({ id: idRegistro, estado: 'confirmada' });
    resposta = `Solicitação emergencial registrada!\nProtocolo local: *${prot}*` +
      (intervalo
        ? `\nEntrou na fila de abertura. Em instantes o chamado é criado no SoftExpert e você e o cliente (${salvo.solicitante.nome}) receberão o número por aqui.`
        : '\nAbertura automática está desligada; o chamado pode ser integrado manualmente na tela Solicitações WhatsApp.');
    salvo.resposta = resposta;
    salvo.historico[salvo.historico.length - 1].resposta = resposta;
    db.prepare('UPDATE jaade_solicitacoes SET conteudo=? WHERE id=?').run(encryptSecret(JSON.stringify(salvo)), idRegistro);
  } else {
    salvo.resposta = resposta;
    const buf = encryptSecret(JSON.stringify(salvo));
    try {
      if (r) {
        const u = db.prepare('UPDATE jaade_solicitacoes SET evento=?, estado=?, versao=?, atualizado=?, conteudo=? WHERE id=?' + condV2)
          .run(evento, novoEstado, versao, agora, buf, r.id, ...argsV2);
        if (v2 && u.changes !== 1) throw Object.assign(new Error('conflito'), { code: 'JAADE_CONFLITO' });
      } else {
        db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,conteudo)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(empresa, fonte, esc, evento, evento, novoEstado, versao, agora, agora, buf);
      }
    } catch (e) {
      if (!conflito(e)) throw e;
      return responderConsultor(empresa, consultor, evento, TEXTO_CONFLITO, envioFn);
    }
  }

  const respondido = await responderConsultor(empresa, consultor, evento, resposta, envioFn);
  if (novoEstado === 'cancelada') liberarConsultor(empresa, canal, consultor);
  return respondido;
}

module.exports = { tratarEvento, CMD_RE };
