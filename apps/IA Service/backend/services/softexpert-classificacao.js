'use strict';

// Classificação automática do chamado aberto pelo IA Service (decisões do usuário, 18/12/2026).
// Serviço por produto/caso, módulo pelo fonte do erro na pilha do error.log do Protheus.
// O nome gravado no chamado é sempre o do cadastro (DYNSERVICOS / DYNITSM01), buscado pelo OID.

const SERVICOS = Object.freeze({
  // Protheus · erro em rotina padrão de sistema, tecnologia ou fonte padrão.
  protheusPadrao: '4f5a5f33ae61455d8b11c7879ec2e44c', // Apoio nas Rotinas Padrões (ESP)
  // Protheus · erro em customização (função U_*).
  protheusCustomizacao: 'fc3b57fd48d54d99a4f4a833bfc839f8', // Ajuste/Correção de Customização (FSW)
  // SoftExpert · produto SoftExpert (canal WhatsApp, quando houver).
  softexpert: '8814cb72be704c10a4131292588f9a3d', // Erro Crítico (Alto)
});

// Prefixo do fonte (ou da função) → módulo e família exatamente como em DYNITSM01 (PRODUTO='Protheus').
// O mais longo vence (MATA9 antes de MATA). Módulo ausente aqui = escolha manual na prévia.
const PREFIXOS = [
  ['MATA1', 'Compras', 'Materiais'], ['COM', 'Compras', 'Materiais'],
  ['MATA2', 'Estoque', 'Materiais'], ['MATA3', 'Estoque', 'Materiais'], ['EST', 'Estoque', 'Materiais'],
  ['MATA4', 'Faturamento', 'Materiais'], ['MATA5', 'Faturamento', 'Materiais'], ['FAT', 'Faturamento', 'Materiais'],
  ['LOJ', 'Sigaloja', 'Materiais'], ['LJ', 'Sigaloja', 'Materiais'], ['FRT', 'Sigaloja', 'Materiais'],
  ['CNT', 'Gestão de Contratos', 'Materiais'],
  ['AGR', 'AGR - UBA - UBS', 'Materiais'], ['UBA', 'AGR - UBA - UBS', 'Materiais'], ['UBS', 'AGR - UBA - UBS', 'Materiais'],
  ['FIN', 'Financeiro', 'Controladoria'],
  ['CTB', 'Contabilidade Ger', 'Controladoria'],
  ['ATF', 'Ativo Fixo', 'Controladoria'],
  ['PCO', 'PCO', 'Controladoria'],
  ['MATA9', 'Livros Fiscais', 'Controladoria'], ['FIS', 'Livros Fiscais', 'Controladoria'],
  ['GPE', 'Folha de Pagamento', 'Recursos Humanos'],
  ['PON', 'Ponto Eletrônico', 'Recursos Humanos'],
  ['MDT', 'MDT', 'Recursos Humanos'],
  ['TAF', 'TAF', 'Recursos Humanos'],
  ['MNT', 'MNT / FROTA', 'Verticais'],
  ['CFG', 'Configurador', 'Tecnologia'], ['FW', 'Configurador', 'Tecnologia'], ['MP', 'Configurador', 'Tecnologia'],
].sort((a, b) => b[0].length - a[0].length);

const norm = v => String(v ?? '').trim().toUpperCase();
const customizada = p => norm(p?.funcao).startsWith('U_');
// Fonte sem extensão (LOJXFUNC.PRW → LOJXFUNC); método de classe usa o nome antes de ':'.
const base = v => norm(v).replace(/\.[A-Z0-9]+$/, '').split(/[:.]/)[0];

function moduloDoQuadro(p) {
  for (const nome of [base(p?.fonte), base(p?.funcao)]) {
    if (!nome) continue;
    const achado = PREFIXOS.find(([prefixo]) => nome.startsWith(prefixo));
    if (achado) return { nome: achado[1], familia: achado[2], origem: String(p.fonte || p.funcao).trim() };
  }
  return null;
}

// Módulo em execução gravado no error.log (variável CMODULO, sigla do SIGA: FAT, COM...).
// Só sigla exata: é o 2º critério, quando nenhum fonte padrão da pilha indica o módulo.
const SIGLAS_MODULO = Object.freeze({
  COM: ['Compras', 'Materiais'], EST: ['Estoque', 'Materiais'], FAT: ['Faturamento', 'Materiais'],
  LOJ: ['Sigaloja', 'Materiais'], FRT: ['Sigaloja', 'Materiais'], GCT: ['Gestão de Contratos', 'Materiais'],
  AGR: ['AGR - UBA - UBS', 'Materiais'], FIN: ['Financeiro', 'Controladoria'], CTB: ['Contabilidade Ger', 'Controladoria'],
  ATF: ['Ativo Fixo', 'Controladoria'], PCO: ['PCO', 'Controladoria'], FIS: ['Livros Fiscais', 'Controladoria'],
  GPE: ['Folha de Pagamento', 'Recursos Humanos'], PON: ['Ponto Eletrônico', 'Recursos Humanos'],
  MDT: ['MDT', 'Recursos Humanos'], TAF: ['TAF', 'Recursos Humanos'], MNT: ['MNT / FROTA', 'Verticais'],
  CFG: ['Configurador', 'Tecnologia'],
});

function moduloEmExecucao(meta) {
  const sigla = norm(meta?.CMODULO).replace(/^SIGA/, '');
  const achado = SIGLAS_MODULO[sigla];
  return achado ? { nome: achado[0], familia: achado[1], origem: 'módulo em execução ' + sigla, via: 'cmodulo' } : null;
}

/**
 * Pilha do error.log (pilha[0] = onde o erro ocorreu) e variáveis do log.
 * Serviço: função U_* no ponto do erro → customização; senão rotina padrão.
 * Módulo: 1º fonte padrão da pilha com prefixo conhecido (pula funções U_*);
 * sem ele, o módulo em execução (CMODULO). Nenhum dos dois = escolha/padrão.
 */
function classificarProtheus(pilha, meta = {}) {
  const quadros = Array.isArray(pilha) ? pilha : [];
  const customizacao = customizada(quadros[0]);
  let modulo = null;
  for (const p of quadros) {
    if (customizada(p)) continue;
    modulo = moduloDoQuadro(p);
    if (modulo) break;
  }
  if (modulo) modulo.via = 'fonte';
  else modulo = moduloEmExecucao(meta);
  return {
    produto: 'Protheus', customizacao,
    servicoOid: customizacao ? SERVICOS.protheusCustomizacao : SERVICOS.protheusPadrao,
    pontoDoErro: String(quadros[0]?.funcao || quadros[0]?.fonte || '').trim() || null,
    modulo,
  };
}

// O SoftExpert só aceita ISO-8859-1 no texto: caractere fora dele chega como "?".
// Troca os comuns por equivalentes e remove o resto (emoji, símbolos).
const TROCAS = [[/[‘’‚′]/g, "'"], [/[“”„″]/g, '"'], [/[–—−]/g, '-'],
  [/…/g, '...'], [/[→⇒➜]/g, '->'], [/[←⇐]/g, '<-'], [/•/g, '-'], [/[   ]/g, ' ']];
function textoIso(v) {
  let s = String(v ?? '');
  for (const [de, para] of TROCAS) s = s.replace(de, para);
  return s.normalize('NFC').replace(/[^\x00-\xff]/gu, '');
}

const MAX_PILHA = 20;
// "...\logs\console_appserver_slv01.log" → "appserver_slv01": a instância (serviço) que gerou o log.
const instancia = meta => (String(meta['totvs environment general consolefile'] || '').split(/[\\/]/).pop()
  .match(/^console_?(.+?)\.log$/i) || [])[1] || '';
const valor = v => String(v ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();

/**
 * Título e descrição do chamado a partir do error.log: tudo que o N1 precisa para
 * começar a análise sem abrir o arquivo. Fatos do log separados da análise da IA,
 * que vai marcada como preliminar e não confirmada.
 */
function textoErroProtheus({ ocorrencia, meta = {}, pilha = [], incidente = {}, cliente, solicitante, classe, servico, modulo, arquivoNome, analise, prefixoTitulo = '', outrosErros = [], moduloNota = '', reincidenciaDe = null }) {
  const p0 = pilha[0] || {};
  const rotina = valor(p0.funcao || p0.fonte);
  const mensagem = valor(ocorrencia.mensagem);
  const primeira = mensagem.split('\n')[0];
  const titulo = valor(prefixoTitulo + 'Erro Protheus ' + valor(ocorrencia.ambiente) + (rotina ? ' em ' + rotina : '') + ': ' + primeira).slice(0, 200);
  const linha = (rotulo, v) => valor(v) ? rotulo + ': ' + valor(v) : null;
  const secao = (nome, linhas) => { const l = linhas.filter(Boolean); return l.length ? ['', nome, ...l] : []; };
  const quadro = (p, i) => (i + 1) + '. ' + valor(p.funcao) + (p.fonte ? ' (' + valor(p.fonte) + ')' : '') +
    (p.linha ? ' linha ' + p.linha : '') + (p.dataFonte ? ' · fonte de ' + valor(p.dataFonte) : '') + (/^U_/i.test(valor(p.funcao)) ? ' [CUSTOMIZAÇÃO]' : '');
  const a = analise || {};
  const descricao = [
    'Chamado aberto automaticamente pela J2A (IA Service) a partir do log de erros (error.log) recebido por e-mail do ambiente Protheus do cliente.',
    'O error.log original está na grade "Anexar Documentos"' + (arquivoNome ? ', com o número deste chamado no nome do arquivo' : '') + '. O cliente não precisa enviar evidências.',
    ...secao('RESUMO', [
      linha('Reincidência', reincidenciaDe ? 'o mesmo erro deste cliente já gerou o chamado ' + valor(reincidenciaDe) + ', que está finalizado no SoftExpert' : ''),
      linha('Cliente', cliente), linha('Solicitante de referência', solicitante),
      linha('Tipo de erro', classe?.customizacao ? 'Customização (função U_ no ponto do erro)' : 'Rotina padrão'),
      linha('Módulo', modulo ? valor(modulo.nome) + (moduloNota ? ' (' + valor(moduloNota) + ')' : '') : ''),
      linha('Serviço', servico ? valor(servico.nome) + ' · SLA ' + valor(servico.sla) + (servico.horas ? ' · ' + servico.horas + ' h' : '') : ''),
      linha('Ocorrências', incidente.quantidade ? incidente.quantidade + ' (de ' + valor(incidente.primeira) + ' a ' + valor(incidente.ultima) + ')' : ''),
    ]),
    ...secao('ERRO', [mensagem || 'Mensagem não identificada no log.']),
    ...secao('OUTROS ERROS NO MESMO E-MAIL (detalhes no error.log anexado)', outrosErros.slice(0, 10).map((e, i) => (i + 1) + '. ' + valor(e))
      .concat(outrosErros.length > 10 ? ['... e mais ' + (outrosErros.length - 10) + ' erro(s) diferente(s).'] : [])),
    ...secao('ONDE OCORREU', [
      linha('Data/hora no log', ocorrencia.ocorrido_em_local),
      linha('Rotina/função', rotina + (p0.fonte && p0.funcao ? ' (' + valor(p0.fonte) + (p0.linha ? ' linha ' + p0.linha : '') + ')' : '')),
      linha('Módulo em execução', meta.CMODULO), linha('Empresa/filial', [meta.CEMPANT, meta.CFILANT].filter(Boolean).join(' / ')),
      linha('Usuário Protheus', [meta.CUSERNAME, meta.__CUSERID ? 'código ' + meta.__CUSERID : ''].filter(Boolean).join(' · ')),
      linha('Usuário do sistema operacional', meta.usuarioThread), linha('Máquina (estação)', meta.estacaoThread),
      linha('Tipo de thread', meta.threadtype),
    ]),
    ...secao('SERVIDOR E RPO', [
      linha('Ambiente', ocorrencia.ambiente),
      linha('Serviço Protheus', meta['totvs service name'] || meta['service name'] || meta.servicename || meta.CSERVICENAME || instancia(meta)),
      linha('Tipo do servidor', meta['totvs server type']),
      linha('Servidor', [meta['totvs server name'] || meta['server name'] || meta['appserver name'] || meta.CSERVERNAME || meta.CCOMPUTERNAME || meta.CMACHINE,
        meta['totvs server ip'] || meta['server ip'] || meta.serverip || meta['appserver ip'] || meta.CSERVERIP].filter(Boolean).join(' / ')),
      linha('Porta', meta['totvs server port'] || meta['server port'] || meta.NSERVERPORT || meta.NPORT),
      linha('Log de console', meta['totvs environment general consolefile']),
      linha('License Server', meta['totvs license server version']),
      linha('RPO', meta.rpo || meta['rpo version']), linha('Release do RPO', meta.CRELEASERPO || meta['totvs rpo release']),
      linha('Banco do RPO', meta.rpodb), linha('Arquivos locais', meta.localfiles),
      linha('Build do servidor', meta.build || meta['totvs server build']), linha('Versão do servidor', meta['totvs server version'] || meta.appversion),
      linha('Framework', meta['totvs framework version']), linha('Plataforma', meta.platform),
      linha('DBAccess', [meta.dbapibuild, meta.dbapiversion].filter(Boolean).join(' · ')),
      linha('Banco de dados', [meta.dbversion, meta.dbso, meta.dbarch].filter(Boolean).join(' · ')),
      linha('Memória', [meta.memory, meta['peak memory'] ? 'pico ' + meta['peak memory'] : ''].filter(Boolean).join(' · ')),
    ]),
    ...secao('PILHA DE CHAMADAS' + (pilha.length > MAX_PILHA ? ' (primeiras ' + MAX_PILHA + ' de ' + pilha.length + ')' : ''), pilha.slice(0, MAX_PILHA).map(quadro)),
    ...secao('ANÁLISE PRELIMINAR DA IA (não confirmada; validar antes de agir)', [
      linha('Explicação', a.explicacao), linha('Causa provável', a.causaProvavel), linha('Ações sugeridas', a.solucoes),
      linha('Como validar', a.validacao), linha('Informações a confirmar', a.informacoesFaltantes),
    ]),
    ...secao('ORIENTAÇÃO AO N1', [
      'Analisar a pilha e o ambiente informados, com o error.log anexado. As hipóteses não foram confirmadas: validar antes de contatar o cliente.',
    ]),
  ].join('\n');
  return { titulo, descricao };
}

module.exports = { SERVICOS, PREFIXOS, SIGLAS_MODULO, classificarProtheus, textoIso, textoErroProtheus };
