'use strict';

const { createHash } = require('node:crypto');
const { getDB } = require('../database');
const clientes = require('./radar-clientes-service');
const softexpertClassificacao = require('./softexpert-classificacao');
const JANELA_MS = 24 * 60 * 60 * 1000;
const MAX_ARQUIVO = 5 * 1024 * 1024;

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
    itens:grupo.map(r=>r.id),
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

const limpar = (v, max) => String(v ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').replace(/\r\n?/g,'\n').trim().slice(0, max);
// Até 80 letras do cliente: com o número do chamado e a data da repetição o nome cabe no limite do SoftExpert.
const nomeArquivo = cliente => 'ERROR_' + (String(cliente || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
  .replace(/[^A-Z0-9]+/g,'_').slice(0,80).replace(/^_|_$/g,'') || 'CLIENTE_PENDENTE') + '.LOG';

// Os mesmos bytes do download. Só segue para o SoftExpert se o arquivo inteiro for
// do cliente do incidente, estiver completo e não trouxer credenciais.
function arquivoDaOcorrencia(empresa, fonte, id, vinculo, cliente) {
  const a = getDB().prepare(`SELECT a.id, a.nome, a.parte, a.original, m.remetente FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`).get(empresa,fonte,id);
  const bloqueios = [];
  if (!a?.original?.length) return { bloqueios:['Arquivo da ocorrência indisponível. Reprocesse o e-mail.'] };
  const conteudo = Buffer.from(a.original);
  if (conteudo.length > MAX_ARQUIVO) bloqueios.push('Arquivo acima de 5 MB. Anexe manualmente no SoftExpert um recorte do log.');
  let blocos = [];
  try { blocos = require('./radar-log-service').extrair(conteudo, a.parte.startsWith('corpo:') ? 'corpo-email.log.txt' : a.nome); } catch { /* tratado abaixo */ }
  if (!blocos.length) bloqueios.push('O arquivo não pôde ser lido por inteiro. Confira o e-mail e reprocesse.');
  else {
    const [parte] = clientes.associar(empresa,fonte,[{ remetente:a.remetente, ambientes_json:JSON.stringify(blocos.map(b=>b.ambiente)) }]);
    if (!parte.cddepartment || parte.cddepartment !== vinculo.cddepartment) {
      bloqueios.push('O arquivo tem erros de outro cliente ou de ambiente sem vínculo. Cadastre o ambiente em Clientes e remetentes ou anexe manualmente só o trecho do cliente.');
    }
  }
  const textoBruto = conteudo.toString('latin1');
  const marcas = t => (t.match(/\[REDACTED\]/g) || []).length;
  if (marcas(require('./redaction-service').redigirTexto(textoBruto)) > marcas(textoBruto)) {
    bloqueios.push('O arquivo contém senha, token ou credencial. Não envie: anexe manualmente uma cópia sem esses dados.');
  }
  return { nome:nomeArquivo(cliente), conteudo, bytes:conteudo.length,
    sha256:createHash('sha256').update(conteudo).digest('hex'), bloqueios };
}

function pilhaDaOcorrencia(empresa, fonte, id) {
  const o = getDB().prepare(`SELECT o.pilha_json FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`).get(empresa,fonte,id);
  try { return JSON.parse(o?.pilha_json) || []; } catch { return []; }
}

function assinaturaDaOcorrencia(empresa, fonte, id) {
  return getDB().prepare(`SELECT o.assinatura FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`).get(empresa,fonte,id)?.assinatura || null;
}

// Chave do problema do cliente: departamento do cliente no SoftExpert + assinatura do erro
// (mensagem padronizada + pilha), sem ambiente. Sem um dos dois, não há como garantir: null.
function chaveProblema(empresa, fonte, cddepartment, assinatura) {
  if (!cddepartment || !assinatura) return null;
  return createHash('sha256').update(JSON.stringify([Number(empresa), fonte, String(cddepartment), assinatura])).digest('hex');
}

function metaDaOcorrencia(empresa, fonte, id) {
  const o = getDB().prepare(`SELECT o.metadados_json FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`).get(empresa,fonte,id);
  try { return JSON.parse(o?.metadados_json) || {}; } catch { return {}; }
}

// Título e descrição completos a partir do log (texto comum em softexpert-classificacao).
function sugestao(empresa, fonte, id, inc, base, extra = {}) {
  const o = getDB().prepare(`SELECT o.ambiente, o.mensagem, o.ocorrido_em_local, o.pilha_json, o.metadados_json, o.diagnostico_json FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id JOIN radar_log_emails m ON m.id=a.email_id
    WHERE m.empresa_id=? AND m.fonte_id=? AND o.id=?`).get(empresa,fonte,id);
  const json = (v, padrao) => { try { return JSON.parse(v) || padrao; } catch { return padrao; } };
  const diag = json(o.diagnostico_json, {});
  const r = softexpertClassificacao.textoErroProtheus({ ocorrencia:o, meta:json(o.metadados_json,{}), pilha:json(o.pilha_json,[]),
    incidente:inc, cliente:base.cliente, solicitante:base.vinculo.solicitante, classe:extra.classe, servico:extra.servico, modulo:extra.modulo,
    arquivoNome:extra.arquivoNome, analise:diag.estado === 'concluido' ? diag.analise : null, outrosErros:extra.outrosErros || [], moduloNota:extra.moduloNota, reincidenciaDe:extra.reincidenciaDe });
  return { titulo:limpar(r.titulo,200), descricao:limpar(r.descricao,15000) };
}

/**
 * Prévia completa do chamado do incidente: só leitura. A assinatura amarra cliente,
 * solicitante, área, coordenador, classificação e arquivo; o clique de confirmação
 * recalcula tudo no servidor e recusa se algo mudou.
 */
async function previaChamado(empresa, fonte, id, selecao = {}) {
  const abertura = require('./softexpert-abertura-service');
  const inc = consultar(empresa,fonte,id);
  const bloqueios = [];
  if (!inc.agrupavel) bloqueios.push('Ocorrência sem ambiente, build ou data válidos: não é possível garantir um único chamado por incidente.');
  const existente = abertura.consultar(empresa,fonte,'IA-EMAIL',inc.codigo);
  if (existente && existente.estado !== 'recusada') bloqueios.push(existente.protocolo
    ? 'Este incidente já tem o chamado ' + existente.protocolo + ' (' + existente.estado + ').' : 'Já existe uma abertura em andamento para este incidente.');
  const outros = abertura.itensEmAbertura(empresa,fonte,'IA-EMAIL',inc.itens).filter(r=>r.id!==existente?.id);
  if (outros.length) bloqueios.push('Parte das ocorrências já pertence a outra abertura' + (outros[0].protocolo ? ' (chamado '+outros[0].protocolo+')' : '') + '.');
  return _previa(empresa,fonte,id,selecao,{ codigo:inc.codigo, itens:inc.itens, inc, existente, bloqueios, manual:true });
}

/**
 * Parte comum da prévia (incidente ou e-mail): solicitante, coordenador, serviço,
 * módulo, arquivo e textos a partir da ocorrência principal. A unidade traz a chave
 * da abertura, as ocorrências que ela cobre e os bloqueios próprios de unicidade.
 */
async function _previa(empresa, fonte, id, selecao, unidade) {
  const abertura = require('./softexpert-abertura-service');
  const base = await conferirAbertura(empresa,fonte,id);
  const { inc, existente } = unidade;
  const bloqueios = [];
  // A chave da empresa vale só para o job; o botão do administrador (manual) abre sem ela.
  if (!unidade.manual && !abertura.habilitada(empresa)) bloqueios.push('Abertura desligada. Ligue em Jaade › Configurações › Coleta e abertura automática de chamados.');
  bloqueios.push(...unidade.bloqueios);
  let coordenador = null;
  try { coordenador = await abertura.coordenador(empresa,fonte,base.area); }
  catch (e) { bloqueios.push(e.radar ? e.message : 'Não foi possível ler a regra do Coordenador (TEXTO62) no SoftExpert.'); }
  // Serviço e módulo automáticos (error.log = produto Protheus). O módulo só é escolhido
  // à mão quando nenhum fonte padrão da pilha está na tabela de prefixos.
  const classe = softexpertClassificacao.classificarProtheus(pilhaDaOcorrencia(empresa,fonte,id), metaDaOcorrencia(empresa,fonte,id));
  const servico = await clientes.servicoPorOid(empresa,fonte,classe.servicoOid,'Protheus');
  if (!servico) bloqueios.push('O serviço '+(classe.customizacao ? 'de customização' : 'de rotinas padrões')+' não está ativo no SoftExpert. Confira o cadastro de serviços.');
  else if (!(servico.horas > 0 && servico.sla && servico.nivel)) bloqueios.push('O serviço '+servico.nome+' não tem SLA em horas no SoftExpert.');
  const cat = await clientes.catalogoProtheus(empresa,fonte);
  const igual = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
  let modulo = classe.modulo
    ? cat.modulos.find(m => igual(m.nome,classe.modulo.nome) && igual(m.familia,classe.modulo.familia)) || null : null;
  const automatico = !!modulo;
  // Sem módulo automático: escolha na prévia ou, no job, o módulo padrão da configuração.
  if (!modulo && selecao.modulo) modulo = cat.modulos.find(m => igual(m.nome,selecao.modulo) && igual(m.familia,selecao.familia)) || null;
  const moduloNota = !modulo ? ''
    : automatico ? (classe.modulo.via === 'cmodulo' ? 'pelo ' + classe.modulo.origem : 'pelo fonte ' + classe.modulo.origem)
      : selecao.padrao === true ? 'módulo padrão do job: o log não identifica o módulo; o N1 deve reclassificar'
        : 'escolhido na prévia';
  if (!modulo) bloqueios.push(selecao.padrao === true
    ? 'O módulo padrão do job ('+selecao.modulo+') não está ativo no SoftExpert. Revise a configuração da Jaade.'
    : classe.modulo
      ? 'O módulo '+classe.modulo.nome+' ('+classe.modulo.origem+') não está ativo no SoftExpert. Escolha o módulo.'
      : 'O fonte do erro não identifica o módulo. Escolha o módulo.');
  else if (!modulo.papel) bloqueios.push('O módulo '+modulo.nome+' não tem papel funcional cadastrado.');
  // Um chamado por problema do cliente (cliente + assinatura do erro, qualquer ambiente).
  // Última abertura do problema em andamento no SoftExpert = repetição (liga o e-mail e anexa o
  // log); finalizada ou inexistente = reincidência (novo chamado citando o anterior). Sem
  // conseguir conferir no SoftExpert, bloqueia: nunca abre no escuro.
  const problema = chaveProblema(empresa, fonte, base.vinculo.cddepartment, assinaturaDaOcorrencia(empresa, fonte, id));
  let mesmoProblema = null, reincidenciaDe = null, anteriorId = null;
  // Gerar outro (repetir, confirmado na tela) também confere o problema: em andamento só avisa; finalizado vira reincidência.
  const ultima = abertura.ultimaDoProblema(empresa, fonte, problema);
  if (ultima && ultima.chave !== unidade.codigo) {
    if (!ultima.protocolo) bloqueios.push('Já existe uma abertura em andamento para o mesmo problema deste cliente. Confira o resultado antes de abrir outra.');
    else {
      try {
        const situacao = await abertura.situacaoChamado(empresa, fonte, ultima.protocolo);
        if (situacao === 'em_andamento') mesmoProblema = { protocolo:ultima.protocolo, aberturaId:ultima.id };
        else { reincidenciaDe = ultima.protocolo; anteriorId = ultima.id; }
      } catch (e) { bloqueios.push(e.radar ? e.message : 'Não foi possível conferir no SoftExpert o chamado do mesmo problema.'); }
    }
  }
  if (mesmoProblema && !unidade.repetir) bloqueios.push('Este problema do cliente já tem o chamado ' + mesmoProblema.protocolo + ' em andamento.');
  const arquivo = arquivoDaOcorrencia(empresa,fonte,id,base.vinculo,base.cliente);
  bloqueios.push(...arquivo.bloqueios);
  const texto = sugestao(empresa,fonte,id,inc,base,{ classe, servico, modulo, moduloNota, arquivoNome:arquivo.nome, outrosErros:unidade.outrosErros, reincidenciaDe });
  const solicitante = { cduser:base.vinculo.cduser, iduser:base.vinculo.iduser, nome:base.vinculo.solicitante,
    email:base.vinculo.email, telefone:base.telefone || '', cargo:base.abertura.FUNC || '' };
  const assinatura = createHash('sha256').update(JSON.stringify([unidade.codigo, solicitante, base.cliente, base.vinculo.documento, base.area,
    coordenador, servico, modulo, arquivo.sha256 || null, problema, mesmoProblema, reincidenciaDe])).digest('hex');
  return { incidente:unidade.codigo, quantidade:inc.quantidade, primeira:inc.primeira, ultima:inc.ultima, itens:unidade.itens.length,
    cliente:base.cliente, documento:base.vinculo.documento, solicitante, area:base.area, areaNome:base.areaNome, funcao:base.funcao,
    coordenador, servico, modulo, sugestao:texto,
    classificacao:{ produto:'Protheus', customizacao:classe.customizacao, pontoDoErro:classe.pontoDoErro,
      moduloAutomatico:automatico, origemModulo:classe.modulo?.origem || null, moduloNota },
    modulos: automatico ? [] : cat.modulos,
    arquivo: arquivo.sha256 ? { nome:arquivo.nome, bytes:arquivo.bytes, sha256:arquivo.sha256 } : null,
    abertura: existente, mesmoProblema, reincidenciaDe, bloqueios, pode: !bloqueios.length, assinatura,
    _interno: { codigo:unidade.codigo, itens:unidade.itens, arquivo, problema, anteriorId, reincidenciaDe } };
}

function _semInterno({ _interno, ...p }) { return p; }

async function abrirChamado(empresa, fonte, id, corpo = {}, autor = null) {
  if (corpo.confirmar !== true) throw Object.assign(new Error('Confirme a abertura na prévia.'), { radar:true });
  const p = await previaChamado(empresa,fonte,id,corpo);
  if (!p.pode) throw Object.assign(new Error('Abertura bloqueada: ' + p.bloqueios.join(' ')), { radar:true });
  if (corpo.assinatura !== p.assinatura) throw Object.assign(new Error('A prévia mudou desde a conferência. Reabra a prévia e confira de novo.'), { radar:true });
  return { abertura: await _abrirDaPrevia(empresa, fonte, p, corpo, autor, { manual:true }) };
}

async function _abrirDaPrevia(empresa, fonte, p, corpo = {}, autor = null, opcoes = {}) {
  const abertura = require('./softexpert-abertura-service');
  const campos = abertura.montarCampos({ canal:'IA-EMAIL', produto:'Protheus', solicitante:p.solicitante, cliente:{ nome:p.cliente, documento:p.documento },
    area:p.area, coordenador:p.coordenador, servico:p.servico, modulo:p.modulo,
    titulo:limpar(corpo.titulo || p.sugestao.titulo, 200), descricao:limpar(corpo.descricao || p.sugestao.descricao, 15000) });
  try {
    const resultado = await abertura.abrir({ empresaId:empresa, fonteId:fonte, canal:'IA-EMAIL', chave:p._interno.codigo,
      itens:p._interno.itens, campos, arquivo:{ nome:p._interno.arquivo.nome, conteudo:p._interno.arquivo.conteudo }, autor,
      repetida:opcoes.repetida === true, problema:p._interno.problema, anteriorId:p._interno.anteriorId, reincidenciaDe:p._interno.reincidenciaDe, manual:opcoes.manual === true });
    registrarNosEmails(empresa, fonte, resultado);
    if (resultado?.estado === 'concluida' && resultado?.protocolo) {
      try {
        const extras = require('./radar-clientes-service').destinatariosWhatsappDoCliente(empresa, fonte, { cddepartment: p.vinculo?.cddepartment });
        if (extras.length) {
          const texto = `Chamado aberto no SoftExpert!\nNúmero: *${resultado.protocolo}*\nCliente: ${p.cliente || '—'}\nSolicitante: ${p.solicitante?.nome || '—'}`;
          await require('./iatalk-envio-service').enviarParaPessoas(empresa, extras, texto, {
            chaveBase: `abertura-email-cli-${fonte}-${resultado.protocolo}`, origem: 'iaservice-radar-email'
          });
        }
      } catch (_) { /* Aviso WhatsApp não bloqueia abertura de chamado do Radar. */ }
    }
    return resultado;
  } finally {
    // Falha depois de criar (anexo, IDPROCESS) também já tem número: grava o que houver.
    const atual = abertura.consultar(empresa, fonte, 'IA-EMAIL', p._interno.codigo);
    if (atual) registrarNosEmails(empresa, fonte, atual);
  }
}

async function retomarChamado(empresa, fonte, id) {
  const inc = consultar(empresa,fonte,id);
  return _retomar(empresa, fonte, id, inc.codigo, 'Nenhuma abertura registrada para este incidente.', true);
}

async function _retomar(empresa, fonte, ocorrencia, chave, semRegistro, manual = false) {
  const abertura = require('./softexpert-abertura-service');
  const atual = abertura.consultar(empresa,fonte,'IA-EMAIL',chave);
  if (!atual) throw Object.assign(new Error(semRegistro), { radar:true });
  const base = await conferirAbertura(empresa,fonte,ocorrencia);
  const arquivo = arquivoDaOcorrencia(empresa,fonte,ocorrencia,base.vinculo,base.cliente);
  const usar = arquivo.sha256 === atual.arquivo?.sha256 && !arquivo.bloqueios.length ? { nome:arquivo.nome, conteudo:arquivo.conteudo } : null;
  try {
    const resultado = await abertura.retomar({ empresaId:empresa, fonteId:fonte, canal:'IA-EMAIL', chave, arquivo:usar, manual });
    registrarNosEmails(empresa, fonte, resultado);
    return { abertura: resultado };
  } finally {
    const depois = abertura.consultar(empresa, fonte, 'IA-EMAIL', chave);
    if (depois) registrarNosEmails(empresa, fonte, depois);
  }
}

/**
 * Grava o número do chamado (IDPROCESS do SoftExpert) nos e-mails cujas ocorrências
 * a abertura cobre. É por essa coluna que a grade sabe que o e-mail já gerou chamado.
 * Sem número (reservada, enviando, sem confirmação) não grava nada.
 */
function registrarNosEmails(empresa, fonte, abertura) {
  if (!abertura?.id || !abertura.protocolo) return 0;
  const db = getDB();
  const r = db.prepare('SELECT itens_json FROM softexpert_aberturas WHERE id=? AND empresa_id=? AND fonte_id=?').get(abertura.id, empresa, fonte);
  let itens = [];
  try { itens = JSON.parse(r?.itens_json || '[]').map(Number).filter(Number.isSafeInteger); } catch { itens = []; }
  if (!itens.length) return 0;
  return db.prepare(`UPDATE radar_log_emails SET chamado_softexpert=?, chamado_softexpert_em=?, chamado_abertura_id=?, chamado_pendencia=NULL
    WHERE empresa_id=? AND fonte_id=? AND (chamado_abertura_id IS NULL OR chamado_abertura_id<=?) AND id IN (SELECT a.email_id FROM radar_log_anexos a
      JOIN radar_log_ocorrencias o ON o.anexo_id=a.id WHERE o.id IN (${itens.map(() => '?').join(',')}))`)
    .run(String(abertura.protocolo), new Date().toISOString(), abertura.id, empresa, fonte, abertura.id, ...itens).changes;
}

/**
 * Aberturas IA-EMAIL com número (inclusive as que a reconciliação do job confirmou) cujos
 * e-mails ainda não mostram o chamado: grava o número neles (auditoria PA4). Lê do banco,
 * então completa na próxima vez o que uma interrupção deixou pela metade. Só local.
 */
const SQL_CHAMADOS_SEM_EMAIL = `SELECT DISTINCT ab.id, ab.protocolo FROM softexpert_aberturas ab, json_each(ab.itens_json) j
    JOIN radar_log_ocorrencias o ON o.id = CAST(j.value AS INTEGER)
    JOIN radar_log_anexos a ON a.id = o.anexo_id
    JOIN radar_log_emails m ON m.id = a.email_id AND m.empresa_id = ab.empresa_id AND m.fonte_id = ab.fonte_id
    WHERE ab.empresa_id=? AND ab.fonte_id=? AND ab.canal='IA-EMAIL' AND ab.protocolo IS NOT NULL AND ab.estado<>'recusada'
      AND m.chamado_softexpert IS NULL AND (m.chamado_abertura_id IS NULL OR m.chamado_abertura_id<=ab.id)`;
function haChamadosSemEmail(empresa, fonte) { return !!getDB().prepare(SQL_CHAMADOS_SEM_EMAIL + ' LIMIT 1').get(empresa, fonte); }
function sincronizarChamadosNosEmails(empresa, fonte) {
  const aberturas = getDB().prepare(SQL_CHAMADOS_SEM_EMAIL + ' ORDER BY ab.id').all(empresa, fonte);
  let emails = 0;
  for (const ab of aberturas) emails += registrarNosEmails(empresa, fonte, ab);
  return emails;
}

// ---------------------------------------------------------------------------
// Chamado por e-mail (botão da grade e job da Jaade): um chamado por e-mail.
// A ocorrência principal é a primeira do e-mail; os outros erros diferentes
// entram listados na descrição e o error.log da principal vai anexado.
// ---------------------------------------------------------------------------

const CHAVE_EMAIL = id => 'email:' + Number(id);

function _email(empresa, fonte, emailId) {
  const id = Number(emailId);
  const falha = m => { throw Object.assign(new Error(m), { radar:true }); };
  if (!Number.isSafeInteger(id) || id <= 0) falha('E-mail inválido.');
  const db = getDB();
  const email = db.prepare(`SELECT id, chamado_softexpert, chamado_abertura_id FROM radar_log_emails WHERE empresa_id=? AND fonte_id=? AND id=?`)
    .get(empresa, fonte, id);
  if (!email) falha('E-mail indisponível. Atualize a lista.');
  const ocorrencias = db.prepare(`SELECT o.id, o.assinatura, o.mensagem, o.ocorrido_em_local data FROM radar_log_ocorrencias o
    JOIN radar_log_anexos a ON a.id=o.anexo_id WHERE a.email_id=? ORDER BY o.ocorrido_em_local IS NULL, o.ocorrido_em_local, o.id`).all(id);
  if (!ocorrencias.length) falha('Este e-mail não tem erro identificado no log. Reprocesse o e-mail ou abra o chamado manualmente.');
  return { email, ocorrencias };
}

/** Aberturas (exceto recusadas) que já cobrem o e-mail: pelo botão do e-mail ou pelo incidente. */
function chamadosDoEmail(empresa, fonte, emailId, itens) {
  const abertura = require('./softexpert-abertura-service');
  const chave = CHAVE_EMAIL(emailId);
  const porChave = getDB().prepare(`SELECT id FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal='IA-EMAIL'
    AND estado<>'recusada' AND (chave=? OR chave LIKE ?)`).all(empresa, fonte, chave, chave + '#%').map(r => r.id);
  const ids = new Set([...porChave, ...abertura.itensEmAbertura(empresa, fonte, 'IA-EMAIL', itens).map(r => r.id)]);
  if (!ids.size) return [];
  return getDB().prepare(`SELECT id, chave, estado, protocolo, atualizado_em FROM softexpert_aberturas WHERE id IN (${[...ids].map(() => '?').join(',')})
    ORDER BY id`).all(...ids);
}

function _chaveLivre(empresa, fonte, emailId) {
  const base = CHAVE_EMAIL(emailId);
  const usadas = new Set(getDB().prepare(`SELECT chave FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal='IA-EMAIL'
    AND estado<>'recusada' AND (chave=? OR chave LIKE ?)`).all(empresa, fonte, base, base + '#%').map(r => r.chave));
  for (let n = 1; ; n++) { const c = n === 1 ? base : base + '#' + n; if (!usadas.has(c)) return c; }
}

/**
 * Prévia do chamado de um e-mail. jaGerado lista os chamados que o e-mail já tem:
 * nesse caso só abre outro com repetir=true (a tela pergunta antes). Abertura sem
 * número (em andamento ou sem confirmação) bloqueia sempre: confira antes.
 */
async function previaEmail(empresa, fonte, emailId, selecao = {}, { repetir = false, manual = false } = {}) {
  const { email, ocorrencias } = _email(empresa, fonte, emailId);
  const itens = ocorrencias.map(o => o.id);
  const existentes = chamadosDoEmail(empresa, fonte, email.id, itens);
  const pendente = existentes.find(r => !r.protocolo);
  const jaGerado = existentes.filter(r => r.protocolo).map(r => ({ protocolo:r.protocolo, estado:r.estado }));
  const bloqueios = [];
  if (pendente) bloqueios.push('Há uma abertura deste e-mail sem número confirmado (' + pendente.estado + '). Confira o resultado antes de gerar outra.');
  if (jaGerado.length && !repetir) bloqueios.push('Este e-mail já gerou o chamado ' + jaGerado.map(r => r.protocolo).join(', ') + '.');
  // Um item por erro diferente, na ordem do log.
  const distintos = [];
  for (const o of ocorrencias) if (!distintos.some(d => d.assinatura === o.assinatura)) distintos.push(o);
  // error.log que acumula erros antigos: o principal é o primeiro erro que ainda não tem chamado
  // em andamento (nem abertura sem número). Todos cobertos = o primeiro, e a prévia trata como
  // repetição. Falha ao conferir no SoftExpert para aqui: a prévia desse erro bloqueia.
  const cobertos = new Map();
  let principal = distintos[0];
  const cdd = consultar(empresa, fonte, distintos[0].id).vinculo?.cddepartment;
  if (cdd) {
    const abertura = require('./softexpert-abertura-service');
    for (const d of distintos.slice(0, 10)) {
      const ultima = abertura.ultimaDoProblema(empresa, fonte, chaveProblema(empresa, fonte, cdd, d.assinatura));
      if (!ultima) { principal = d; break; }
      if (!ultima.protocolo) { cobertos.set(d.assinatura, 'abertura em andamento'); continue; }
      let situacao;
      try { situacao = await abertura.situacaoChamado(empresa, fonte, ultima.protocolo); } catch { principal = d; break; }
      if (situacao !== 'em_andamento') { principal = d; break; }
      cobertos.set(d.assinatura, 'chamado ' + ultima.protocolo + ' em andamento');
    }
    // Até 10 erros conferidos; todos cobertos e há mais = o 11º (ainda não conferido) é o principal.
    if (cobertos.size === Math.min(distintos.length, 10)) principal = distintos.length > 10 ? distintos[10] : distintos[0];
  }
  const vistas = new Set(distintos.map(d => d.assinatura));
  const outrosErros = distintos.filter(d => d !== principal).map(d => String(d.mensagem || '').split('\n')[0].slice(0, 280) +
    (cobertos.has(d.assinatura) ? ' [já no ' + cobertos.get(d.assinatura) + ']' : ''));
  const datas = ocorrencias.map(o => o.data).filter(Boolean);
  const inc = { quantidade:ocorrencias.length, primeira:datas[0] || null, ultima:datas.at(-1) || null };
  const p = await _previa(empresa, fonte, principal.id, selecao, { codigo:_chaveLivre(empresa, fonte, email.id), itens, inc,
    existente:null, bloqueios, outrosErros, repetir, manual });
  // Chamado do incidente gerado antes do botão existir: a coluna do e-mail passa a mostrá-lo.
  if (jaGerado.length && !email.chamado_softexpert) {
    const ultimo = existentes.filter(r => r.protocolo).at(-1);
    registrarNosEmails(empresa, fonte, { id:ultimo.id, protocolo:ultimo.protocolo });
  }
  return { ...p, email:email.id, ocorrenciaPrincipal:principal.id, errosDiferentes:vistas.size, jaGerado, repetir:!!repetir };
}

async function abrirEmail(empresa, fonte, emailId, corpo = {}, autor = null) {
  const falha = (m, extra = {}) => { throw Object.assign(new Error(m), { radar:true, ...extra }); };
  if (corpo.confirmar !== true) falha('Confirme a abertura.');
  const repetir = corpo.repetir === true;
  const p = await previaEmail(empresa, fonte, emailId, { modulo:corpo.modulo, familia:corpo.familia }, { repetir, manual:true });
  if (p.jaGerado.length && !repetir) falha('Este e-mail já gerou o chamado ' + p.jaGerado.map(r => r.protocolo).join(', ') + '. Confirme para gerar outro.', { conflito:true });
  if (!p.pode) falha('Abertura bloqueada: ' + p.bloqueios.join(' '));
  if (corpo.assinatura !== p.assinatura) falha('A prévia mudou desde a conferência. Gere de novo.');
  return { abertura: await _abrirDaPrevia(empresa, fonte, p, {}, autor, { repetida:repetir, manual:true }), email:p.email };
}


/**
 * Repetição do mesmo problema com chamado em andamento: o e-mail passa a apontar para esse
 * chamado (sem abrir outro) e o novo error.log vai anexado nele, no máximo um por dia.
 * Botão (com confirmação) e job usam o mesmo caminho.
 */
async function _ligarRepeticao(empresa, fonte, p, { manual = false } = {}) {
  const abertura = require('./softexpert-abertura-service');
  const { protocolo, aberturaId } = p.mesmoProblema;
  const db = getDB();
  db.transaction(() => {
    // As ocorrências do e-mail passam a pertencer ao chamado (protege a exclusão e o "já gerou").
    const r = db.prepare('SELECT itens_json FROM softexpert_aberturas WHERE id=? AND empresa_id=? AND fonte_id=?').get(aberturaId, empresa, fonte);
    if (!r) throw Object.assign(new Error('Chamado do problema indisponível.'), { radar:true });
    const itens = [...new Set([...JSON.parse(r.itens_json || '[]').map(String), ...p._interno.itens.map(String)])];
    db.prepare('UPDATE softexpert_aberturas SET itens_json=? WHERE id=?').run(JSON.stringify(itens), aberturaId);
    db.prepare(`UPDATE radar_log_emails SET chamado_softexpert=?, chamado_softexpert_em=?, chamado_abertura_id=?, chamado_repeticao=1, chamado_pendencia=NULL
      WHERE empresa_id=? AND fonte_id=? AND id=?`).run(String(protocolo), new Date().toISOString(), aberturaId, empresa, fonte, p.email);
  }).immediate();
  const arq = p._interno.arquivo;
  // Arquivo com credencial, de outro cliente ou incompleto não vai para o SoftExpert.
  let anexo = { anexado:false, motivo:arq.bloqueios?.[0] || null };
  if (!arq.bloqueios?.length) {
    try {
      anexo = await abertura.anexarRepeticao({ empresaId:empresa, fonteId:fonte, aberturaId, manual,
        arquivo:{ nome:arq.nome, conteudo:arq.conteudo }, rotulo:'Nova ocorrência do mesmo erro (e-mail ' + p.email + ', ' + (p.ultima || p.primeira || 'data não informada') + ')' });
    } catch (e) { anexo = { anexado:false, motivo:e.radar ? e.message : 'Anexo da repetição não enviado.' }; }
  }
  return { repeticao:true, chamado:protocolo, email:p.email, anexo };
}

/** Botão: liga o e-mail ao chamado em andamento do mesmo problema (o usuário confirmou na tela). */
async function vincularEmail(empresa, fonte, emailId, corpo = {}) {
  const falha = m => { throw Object.assign(new Error(m), { radar:true }); };
  if (corpo.confirmar !== true) falha('Confirme a ligação ao chamado do mesmo problema.');
  const p = await previaEmail(empresa, fonte, emailId, {}, { manual:true });
  if (!p.mesmoProblema) falha('O problema deste e-mail não tem chamado em andamento. Gere o chamado.');
  if (p.jaGerado.length) falha('Este e-mail já está ligado ao chamado ' + p.jaGerado.map(c => c.protocolo).join(', ') + '.');
  if (corpo.assinatura !== p.assinatura) falha('A prévia mudou desde a conferência. Tente de novo.');
  return _ligarRepeticao(empresa, fonte, p, { manual:true });
}
/** Retoma a última abertura do e-mail que ficou sem concluir (mesma regra do incidente). */
async function retomarEmail(empresa, fonte, emailId) {
  const { email, ocorrencias } = _email(empresa, fonte, emailId);
  const ultima = getDB().prepare(`SELECT chave FROM softexpert_aberturas WHERE empresa_id=? AND fonte_id=? AND canal='IA-EMAIL'
    AND (chave=? OR chave LIKE ?) ORDER BY id DESC LIMIT 1`).get(empresa, fonte, CHAVE_EMAIL(email.id), CHAVE_EMAIL(email.id) + '#%');
  if (!ultima) throw Object.assign(new Error('Nenhuma abertura registrada para este e-mail.'), { radar:true });
  return { ...(await _retomar(empresa, fonte, ocorrencias[0].id, ultima.chave, 'Nenhuma abertura registrada para este e-mail.', true)), email:email.id };
}

const JOB_POR_CICLO = 5;
const JOB_REPETIR_PENDENCIA_MS = 6 * 60 * 60 * 1000;

/**
 * Job da Jaade: ligada a opção, varre todos os e-mails sem chamado e com ocorrência, inclusive os
 * anteriores a ela (decisão do usuário, 23/12: sem corte por data de ligar). Nunca repete chamado.
 * Módulo: fonte da pilha, depois módulo em execução (CMODULO), depois o módulo padrão
 * da configuração (decisão do usuário, 18/12). Outro bloqueio fica como pendência na grade,
 * para o botão. Quantidade por ciclo configurável (aberturaEmailPorCiclo, 1 a 1000); o ciclo para de pegar
 * e-mail novo ao passar de prazoMs (folga antes do tempo-limite de 15 min da tarefa): o resto fica para o
 * próximo ciclo, nunca um chamado cortado no meio. Pendência é reavaliada a cada 6 h.
 * Paralelo (aberturaEmailSimultaneos, 1 a 10): e-mails de problemas diferentes abrem ao mesmo tempo;
 * e-mails que compartilham assinatura de erro ficam no mesmo grupo, em fila (o 2º vira repetição do 1º,
 * nunca chamado duplicado). A reserva atômica por problema (softexpert-abertura) é a 2ª proteção.
 */
const JOB_PRAZO_MS = 12 * 60 * 1000;
async function abrirPendentesDoJob(empresa, fonte, { continuar = () => true, prazoMs = JOB_PRAZO_MS, relogio = Date.now } = {}) {
  const inicioCiclo = relogio();
  const abertura = require('./softexpert-abertura-service');
  const cfg = require('../repositories/jade-pa-repository').getConfig(empresa, fonte);
  if (!cfg.aberturaEmail || !abertura.habilitada(empresa)) return null;
  const padrao = cfg.aberturaModuloPadrao;
  const limite = new Date(Date.now() - JOB_REPETIR_PENDENCIA_MS).toISOString();
  const db = getDB();
  const emails = db.prepare(`SELECT m.id FROM radar_log_emails m WHERE m.empresa_id=? AND m.fonte_id=?
    AND m.chamado_softexpert IS NULL AND (m.chamado_tentativa_em IS NULL OR m.chamado_tentativa_em<?)
    AND (m.chamado_pendencia IS NULL OR m.chamado_pendencia NOT LIKE 'Simulação:%')
    AND EXISTS (SELECT 1 FROM radar_log_anexos a JOIN radar_log_ocorrencias o ON o.anexo_id=a.id WHERE a.email_id=m.id)
    ORDER BY m.id LIMIT ?`).all(empresa, fonte, limite, cfg.aberturaEmailPorCiclo || JOB_POR_CICLO).map(r => r.id);
  // Abertura pelo job segue o modo da Jaade (decisão do usuário, 18/12): só Publicar grava no SoftExpert.
  const simulacao = cfg.modo !== 'publicar';
  const resumo = { modo:simulacao ? 'simulacao' : 'publicar', avaliados:0, abertos:[], repeticoes:[], simulados:0, pendentes:0, erros:0 };
  const marcar = (id, pendencia) => db.prepare('UPDATE radar_log_emails SET chamado_tentativa_em=?, chamado_pendencia=? WHERE id=?')
    .run(new Date().toISOString(), pendencia ? String(pendencia).slice(0, 500) : null, id);
  // Aviso à equipe por WhatsApp (radar-aviso-service.js): só marca com o aviso ligado; nunca derruba o job.
  const aviso = require('./radar-aviso-service');
  const avisar = (id, tipo, dados) => { try { aviso.marcar(empresa, fonte, id, tipo, dados); } catch (e) { console.warn('[IA Service] Radar: aviso não marcado:', e.message); } };
  const simultaneos = Math.max(1, Math.min(10, Number(cfg.aberturaEmailSimultaneos) || 1));
  let parar = false;
  const seguir = () => {
    if (parar) return false;
    if (!continuar()) { parar = true; return false; }
    if (relogio() - inicioCiclo > prazoMs) { resumo.paradoPorTempo = true; parar = true; return false; }
    return true;
  };
  async function tratar(id) {
    resumo.avaliados++;
    let p = null;
    try {
      // Módulo padrão do job só vale quando nem o fonte nem o módulo em execução indicam o módulo.
      p = await previaEmail(empresa, fonte, id, padrao ? { modulo:padrao.nome, familia:padrao.familia, padrao:true } : {});
      // Jaade em Simulação: nada é gravado no SoftExpert; a grade mostra o que o job faria.
      // O e-mail simulado não é aberto depois automaticamente (fica para o botão).
      if (simulacao) {
        const acao = p.jaGerado.length ? null
          : p.mesmoProblema ? 'ligaria ao chamado ' + p.mesmoProblema.protocolo + ' (mesmo problema em andamento) e anexaria o log.'
            : p.pode ? 'abriria o chamado (' + [p.servico?.nome, p.modulo?.nome, p.reincidenciaDe ? 'reincidência do ' + p.reincidenciaDe : ''].filter(Boolean).join(' · ') + ').'
              : 'não abriria: ' + p.bloqueios.join(' ');
        if (acao) { resumo.simulados++; marcar(id, 'Simulação: ' + acao); avisar(id, 'simulacao', aviso.dadosDaPrevia(p, { acao })); } else marcar(id, null);
        return;
      }
      if (p.jaGerado.length) { marcar(id, null); return; }
      // Mesmo problema com chamado em andamento: liga e anexa, nunca abre outro.
      if (p.mesmoProblema) {
        marcar(id, null);
        const v = await _ligarRepeticao(empresa, fonte, p);
        resumo.repeticoes.push({ email:id, chamado:v.chamado, anexado:v.anexo.anexado });
        avisar(id, 'repeticao', aviso.dadosDaPrevia(p, { anexado:v.anexo.anexado === true }));
        return;
      }
      if (!p.pode) { resumo.pendentes++; marcar(id, p.bloqueios.join(' ')); avisar(id, 'pendencia', aviso.dadosDaPrevia(p, { motivo:p.bloqueios.join(' ') })); return; }
      marcar(id, null);
      const r = await _abrirDaPrevia(empresa, fonte, p, {}, null);
      resumo.abertos.push({ email:id, chamado:r.protocolo || null, estado:r.estado });
      // Sem número ainda (abertura em conferência): o aviso espera o número gravado no e-mail.
      avisar(id, 'aberto', aviso.dadosDaPrevia(p));
    } catch (e) {
      resumo.erros++;
      // Só mensagens próprias (sem resposta bruta do SoftExpert nem dados do log).
      const motivo = e.radar ? e.message : 'Falha ao abrir o chamado. Use o botão da grade para conferir.';
      marcar(id, motivo);
      // Falha depois de criar (anexo, conferência) já tem número no e-mail: avisa como aberto.
      const comNumero = !!db.prepare('SELECT chamado_softexpert FROM radar_log_emails WHERE id=?').get(id)?.chamado_softexpert;
      avisar(id, comNumero && p ? 'aberto' : 'pendencia', aviso.dadosDaPrevia(p, comNumero ? {} : { motivo }));
    }
  }
  // Grupos por problema: e-mails com qualquer assinatura de erro em comum ficam juntos e em fila.
  // Com 1 simultâneo, segue exatamente a ordem de chegada de sempre.
  let grupos;
  if (simultaneos === 1) grupos = emails.map(id => [id]);
  else {
    const assinaturas = db.prepare(`SELECT DISTINCT o.assinatura FROM radar_log_ocorrencias o JOIN radar_log_anexos a ON a.id=o.anexo_id
      WHERE a.email_id=? AND o.assinatura IS NOT NULL`);
    const grupoDa = new Map();
    grupos = [];
    for (const id of emails) {
      const chaves = assinaturas.all(id).map(r => r.assinatura);
      const existentes = [...new Set(chaves.map(k => grupoDa.get(k)).filter(Boolean))];
      let g = existentes[0];
      if (!g) { g = []; grupos.push(g); }
      for (const outro of existentes.slice(1)) { g.push(...outro); outro.length = 0; for (const [k, v] of grupoDa) if (v === outro) grupoDa.set(k, g); }
      g.push(id);
      for (const k of chaves) grupoDa.set(k, g);
    }
    grupos = grupos.filter(g => g.length).map(g => g.sort((a, b) => a - b));
  }
  const fila = [...grupos];
  async function trabalhador() {
    while (fila.length) {
      const grupo = fila.shift();
      for (const id of grupo) { if (!seguir()) return; await tratar(id); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(simultaneos, fila.length) }, trabalhador));
  // Ordem estável no resumo (o paralelo termina fora de ordem).
  resumo.abertos.sort((a, b) => a.email - b.email);
  resumo.repeticoes.sort((a, b) => a.email - b.email);
  resumo.simultaneos = simultaneos;
  return resumo;
}

module.exports = { consultar, conferirAbertura, previaChamado, abrirChamado, retomarChamado, arquivoDaOcorrencia, nomeArquivo, _semInterno,
  previaEmail, abrirEmail, vincularEmail, retomarEmail, chamadosDoEmail, registrarNosEmails, sincronizarChamadosNosEmails, haChamadosSemEmail, abrirPendentesDoJob };
