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

function resumoPrevia(salvo) {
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
  ].join('\n');
}

function fonteUnicaOuPadrao(empresa) {
  const lista = fontes.listarFontes(empresa, { ativo: true })
    .filter(f => String(f.sistemaOrigem || '').toLowerCase() === 'softexpert');
  if (!lista.length) return { erro: 'Nenhuma fonte SoftExpert ativa configurada para esta empresa.' };
  const comWhatsapp = lista.filter(f => require('./jaade-whatsapp-se').intervalo(empresa, f.id));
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
  const { empresa, aplicacao, canal, evento, consultor, mensagem } = ctx;
  if (parametros.valores(empresa)['iatalk.jaade.abertura_consultor'] !== true) return true;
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
    return responderConsultor(empresa, consultor, evento, resp, envioFn);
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
    if (salvo.etapa === 'escolher_pessoa' && Array.isArray(salvo.opcoesPessoa)) {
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
        resposta = `${saud}Identifiquei que você é consultor.\n\nPara qual *cliente* deseja abrir o chamado? (digite parte do nome ou informe \`Cliente | Usuário\`)`;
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
        const limiteAtingido = salvo.anexos.length >= 1;
        if (!limiteAtingido && !salvo.anexos.some(a => a.id === mensagem.midia.id)) {
          salvo.anexos.push({ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null });
        }
        if (entrada && entrada.length >= 5) {
          salvo.dados.relato = protegerTexto(entrada);
          entrada = '';
        } else {
          salvo.etapa = 'relato';
          resposta = limiteAtingido
            ? 'Já recebi 1 anexo para este chamado; agora informe o *relato* do problema/solicitação:'
            : `Anexo recebido: ${mensagem.midia.nome || 'arquivo'}. Agora descreva o *relato* do problema/solicitação:`;
        }
      } else if (entrada && entrada.length >= 5) {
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
        const limiteAtingido = salvo.anexos.length >= 1;
        if (!limiteAtingido && !salvo.anexos.some(a => a.id === mensagem.midia.id)) {
          salvo.anexos.push({ id: mensagem.midia.id, nome: mensagem.midia.nome || 'anexo', mime: mensagem.midia.mime || null });
        }
        if (entrada && !CONFIRMAR_RE.test(entrada)) salvo.dados.relato = protegerTexto(`${salvo.dados.relato}\n${entrada}`.trim());
        resposta = limiteAtingido
          ? `Este chamado já possui 1 anexo salvo; pode seguir com a confirmação.\n\n${resumoPrevia(salvo)}`
          : `Anexo adicionado: ${mensagem.midia.nome || 'arquivo'}.\n\n${resumoPrevia(salvo)}`;
      } else if (CONFIRMAR_RE.test(entrada)) {
        novoEstado = 'confirmada';
        salvo.previa = true;
      } else if (/^\s*2\s*$/.test(entrada)) {
        novoEstado = 'cancelada';
        resposta = 'Abertura emergencial cancelada.';
      } else {
        resposta = 'Responda *1* para confirmar, envie mais algum anexo ou digite *2* (`cancelar`) para desistir.';
      }
    } else if (!resposta) {
      salvo.etapa = 'confirmar';
      salvo.previa = true;
      resposta = resumoPrevia(salvo);
    }
  }

  const versao = (r?.versao || 0) + 1;
  salvo.expiraEmMs = agora + TTL_MS;
  salvo.historico = [...(salvo.historico || []), { em: agora, texto: protegerTexto(textoBruto), resposta, versao }].slice(-12);

  const intervalo = require('./jaade-whatsapp-se').intervalo(empresa, fonte);
  let idRegistro = r?.id || null;

  if (novoEstado === 'confirmada') {
    const gravado = db.transaction(() => {
      if (r) {
        db.prepare('UPDATE jaade_solicitacoes SET evento=?, estado=?, versao=?, atualizado=?, integracao=?, conteudo=? WHERE id=?')
          .run(evento, 'confirmada', versao, agora, intervalo ? 'fila' : 'manual', encryptSecret(JSON.stringify(salvo)), r.id);
        return r.id;
      }
      const ins = db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,integracao,conteudo)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(empresa, fonte, esc, evento, evento, 'confirmada', versao, agora, agora, intervalo ? 'fila' : 'manual', encryptSecret(JSON.stringify(salvo)));
      return ins.lastInsertRowid;
    }).immediate();
    idRegistro = gravado;
    const prot = protocolo({ id: idRegistro, estado: 'confirmada' });
    resposta = `Solicitação emergencial registrada!\nProtocolo local: *${prot}*` +
      (intervalo
        ? `\nEntrou na fila de abertura (ciclo a cada ${intervalo} min). Assim que o chamado for criado no SoftExpert, você e o cliente (${salvo.solicitante.nome}) receberão o número por aqui.`
        : '\nAbertura automática está desligada; o chamado pode ser integrado manualmente na tela Solicitações WhatsApp.');
    salvo.resposta = resposta;
    salvo.historico[salvo.historico.length - 1].resposta = resposta;
    db.prepare('UPDATE jaade_solicitacoes SET conteudo=? WHERE id=?').run(encryptSecret(JSON.stringify(salvo)), idRegistro);
  } else {
    salvo.resposta = resposta;
    const buf = encryptSecret(JSON.stringify(salvo));
    if (r) {
      db.prepare('UPDATE jaade_solicitacoes SET evento=?, estado=?, versao=?, atualizado=?, conteudo=? WHERE id=?')
        .run(evento, novoEstado, versao, agora, buf, r.id);
    } else {
      db.prepare(`INSERT INTO jaade_solicitacoes(empresa,fonte,escopo,inicio,evento,estado,versao,criado,atualizado,conteudo)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(empresa, fonte, esc, evento, evento, novoEstado, versao, agora, agora, buf);
    }
  }

  return responderConsultor(empresa, consultor, evento, resposta, envioFn);
}

module.exports = { tratarEvento, CMD_RE };
