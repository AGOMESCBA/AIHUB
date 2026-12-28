// Jaade no Primeiro Atendimento (pedido do usuário, 2026-11-19).
//
// A cada intervalo configurado, lê no SoftExpert os chamados parados na etapa
// ATV-JAADE que ainda não tiveram triagem — sem
// responsável (DYNITSM.RESPONSAVEL) e sem nenhum posicionamento na grade — e,
// para cada um, uma única vez:
//   1. importa o chamado e copia os anexos (mesmo caminho do Radar);
//   2. faz a análise técnica no chat da Jaade IA (fica para o consultor);
//   3. escreve o texto ao cliente a partir dela: orientação (responder →
//      IA-RESPONDIDO) ou pedido de evidências (devolver → IA-INFORMACAO).
// Fase 1: nada é enviado ao SoftExpert — o resultado fica em "simulado".
const { AsyncLocalStorage } = require('async_hooks');
const { randomUUID } = require('crypto');
const repo = require('../repositories/jade-pa-repository');
const agenteRepo = require('../repositories/agente-local-repository');
const agenteLocalService = require('./agente-local-service');
const historicalImportService = require('./import/historical-import-service');
const chamadoRepo = require('../repositories/chamado-repository');
const radarService = require('./radar-service');
const anexosSoftExpertService = require('./anexos-softexpert-service');
const anexoRepo = require('../repositories/anexo-repository');
const turnoLockService = require('./turno-lock-service');
const aiConfigService = require('./ai-config-service');
const aiProviderClient = require('./ai-provider-client');
const retornoConfig = require('./retorno-softexpert-config');
const soapClient = require('./softexpert-soap-client');
const clienteRepo = require('../repositories/cliente-repository');
const investigacaoExecucaoRepo = require('../repositories/investigacao-execucao-repository');
const { _trechoValido } = require('./base-conhecimento-avaliacao-service');
const { redigirTexto } = require('./redaction-service');
const avisoService = require('./jade-pa-aviso-service');
const iatalkEnvio = require('./iatalk-envio-service');
const servicosResponder = require('./jade-pa-servicos');
const aberturasPendentes = require('./jade-pa-aberturas-pendentes');
const jobsModo = require('../../../../modules/jobs/modo');
const jobsRepo = require('../../../../modules/jobs/repositorio');

// Curto para a leitura começar perto da hora do contador da tela (a consulta é só ao banco local).
const TICK_MS = 15 * 1000;
const PRIMEIRA_EXECUCAO_MS = 90 * 1000;
// O ciclo trata todos os elegíveis (pedido do usuário, 2026-11-19) e renova a
// trava a cada chamado; trava vencida (sem renovação há 20 min) é de um processo
// que caiu e é retomada.
const TRAVA_MS = 20 * 60 * 1000;
// Teto de uma leitura (igual ao timeoutMs do job no serviço de jobs).
const MAX_LEITURA_MS = 2 * 60 * 60 * 1000;
// Teto de segurança da consulta de elegíveis no SoftExpert, não um limite de vazão.
const MAX_ELEGIVEIS = 500;
const MAX_TENTATIVAS = 3;
const MAX_TEXTO_CLIENTE = 6000;
// Texto gerado há mais tempo que o SLA do Primeiro Atendimento não é mais
// enviado (ex.: ficou "pronto" com o modo em Simulação e só depois foi ligado).
const MAX_IDADE_ENVIO_MS = 4 * 60 * 60 * 1000;
// Nomes de cliente que também são palavras comuns no texto ("clique na seta"):
// não entram na verificação de vazamento, para não recusar texto bom.
const NOMES_GENERICOS = new Set(['seta', 'bom jesus', 'porto seco', 'caieira', 'abaco']);

const { ATIVIDADE_JADE } = soapClient;

// Mesma regra de status da view ITSM_CHAMADOS: RESPONSAVEL IS NULL = "Pendente".
const SQL_ELEGIVEIS = `
  SELECT TOP ${MAX_ELEGIVEIS} W.IDPROCESS AS NUM, MIN(S.DHENABLED) AS ENTROU_PA
  FROM WFPROCESS W
  INNER JOIN WFSTRUCT S ON S.IDPROCESS = W.IDOBJECT AND S.IDSTRUCT = '${ATIVIDADE_JADE}' AND S.FGSTATUS = 2
  WHERE W.FGSTATUS = 1
    AND EXISTS (SELECT 1 FROM PMACTIVITY P WHERE P.CDACTIVITY = W.CDPROCESSMODEL AND P.IDACTIVITY = 'ITSM-02')
    AND EXISTS (SELECT 1 FROM DYNITSM D WHERE D.IDPROCESS = W.IDPROCESS AND D.RESPONSAVEL IS NULL)
    AND NOT EXISTS (SELECT 1 FROM DYNITSM D2 WHERE D2.IDPROCESS = W.IDPROCESS AND D2.RESPONSAVEL IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM DYNITSMGRIDREGISTR G WHERE G.CHAMADO = W.IDPROCESS
      OR G.OIDABCA7HP6S55J0LV IN (SELECT D3.OID FROM DYNITSM D3 WHERE D3.IDPROCESS = W.IDPROCESS))
    -- A atividade e a situação determinam a elegibilidade, independentemente do canal.
    {{FILTRO}}
  GROUP BY W.IDPROCESS
  ORDER BY MIN(S.DHENABLED)
`;

// Situação atual do chamado na origem: atividades ativas, responsável e
// posicionamentos (os da Jaade são marcados no TEXTO4: o status da decisão,
// IA-RESPONDIDO/IA-INFORMACAO, ou 'IA SERVICE' dos registros anteriores a ele).
// Posicionamento pelo vínculo com o chamado (FK) ou pela coluna CHAMADO —
// não está comprovado que a inclusão pela API preenche CHAMADO.
const DO_CHAMADO = `(G.CHAMADO = W.IDPROCESS OR G.OIDABCA7HP6S55J0LV IN (SELECT D3.OID FROM DYNITSM D3 WHERE D3.IDPROCESS = W.IDPROCESS))`;
const MARCAS_JADE_SQL = `('IA SERVICE', 'IA-RESPONDIDO', 'IA-INFORMACAO')`;
const SQL_SITUACAO = `
  SELECT W.FGSTATUS AS PROC_STATUS,
    (SELECT MAX(P.IDACTIVITY) FROM PMACTIVITY P WHERE P.CDACTIVITY = W.CDPROCESSMODEL) AS MODELO_PA,
    (SELECT COUNT(*) FROM WFSTRUCT E WHERE E.IDPROCESS = W.IDOBJECT AND E.IDSTRUCT = '${ATIVIDADE_JADE}' AND E.FGSTATUS = 3) AS PA_EXECUTADA,
    (SELECT MAX(G.TEXTO4) FROM DYNITSMGRIDREGISTR G WHERE ${DO_CHAMADO} AND G.TEXTO4 IN ${MARCAS_JADE_SQL}) AS TEXTO4_PA,
    (SELECT COUNT(*) FROM DYNITSM D WHERE D.IDPROCESS = W.IDPROCESS AND D.RESPONSAVEL IS NOT NULL) AS COM_RESP,
    (SELECT COUNT(*) FROM DYNITSMGRIDREGISTR G WHERE ${DO_CHAMADO} AND G.TEXTO4 IN ${MARCAS_JADE_SQL}) AS POS_JADE,
    (SELECT COUNT(*) FROM DYNITSMGRIDREGISTR G WHERE ${DO_CHAMADO} AND (G.TEXTO4 IS NULL OR G.TEXTO4 NOT IN ${MARCAS_JADE_SQL})) AS POS_OUTROS,
    (SELECT TOP 1 D.DP FROM DYNITSM D WHERE D.IDPROCESS = W.IDPROCESS) AS CAB_EMPRESA,
    (SELECT TOP 1 D.NMSOLICITANTE FROM DYNITSM D WHERE D.IDPROCESS = W.IDPROCESS) AS CAB_COLABORADOR,
    (SELECT TOP 1 D.TEXTO31 FROM DYNITSM D WHERE D.IDPROCESS = W.IDPROCESS) AS CAB_ASSUNTO,
    (SELECT TOP 1 D.EMAIL FROM DYNITSM D WHERE D.IDPROCESS = W.IDPROCESS) AS CAB_EMAIL,
    (SELECT TOP 1 D.TEXTO32 FROM DYNITSM D WHERE D.IDPROCESS = W.IDPROCESS) AS CAB_EMAIL_COPIA,
    S.IDSTRUCT AS ATIVA
  FROM WFPROCESS W
  LEFT JOIN WFSTRUCT S ON S.IDPROCESS = W.IDOBJECT AND S.FGSTATUS = 2
  WHERE W.IDPROCESS = @numero
`;

const SQL_USUARIO_JADE = 'SELECT CDUSER, NMUSER, IDUSER, FGUSERENABLED FROM ADUSER WHERE CDUSER = @cdUser';

// Instância do workflow da Jaade (ITSM-02-I.A-P.A) já aberta para o chamado,
// achada pelo título — é o que impede abrir duas (e mandar dois e-mails) quando
// a resposta do SoftExpert se perde. Apenas status 3 comprova execução.
const SQL_WORKFLOW_JADE = `
  SELECT TOP 1 W.IDPROCESS,
    (SELECT COUNT(*) FROM WFSTRUCT S WHERE S.IDPROCESS = W.IDOBJECT AND S.IDSTRUCT = @atividade AND S.FGSTATUS = 2) AS ATV01_ATIVA,
    (SELECT COUNT(*) FROM WFSTRUCT S WHERE S.IDPROCESS = W.IDOBJECT AND S.IDSTRUCT = @atividade AND S.FGSTATUS = 3) AS ATV01_EXECUTADA
  FROM WFPROCESS W
  INNER JOIN PMACTIVITY P ON P.CDACTIVITY = W.CDPROCESSMODEL AND P.IDACTIVITY = @processo
  WHERE W.NMPROCESS = @titulo
  ORDER BY W.DTSTART DESC, W.TMSTART DESC
`;

// TEXTO4 da grade = decisor do workflow da Jaade no SoftExpert (pedido do usuário, 2026-11-23).
const STATUS_DECISAO = { responder: 'IA-RESPONDIDO', devolver: 'IA-INFORMACAO' };
// O momento da gravação na grade (fixo por execução) no título separa os
// workflows de processamentos diferentes do mesmo chamado (ex.: reprocessado
// depois de "Limpar log"): sem ele, a busca achava o workflow antigo já
// executado e o cliente ficava sem o e-mail novo (teste real 037068, 2026-11-23).
function tituloWorkflowJade(exec) {
  const d = new Date(exec.publicadoEm);
  const p2 = (n) => String(n).padStart(2, '0');
  const quando = Number.isNaN(d.getTime()) ? `ref. ${String(exec.id).slice(0, 8)}`
    : `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  return `Jaade - PA do chamado ${exec.numeroChamado} - ${quando}`;
}

// Serviços marcados na tela (servicosResponder, DYNSERVICOS.SERVICO): o chamado segue
// direto como IA-RESPONDIDO, sem pedido de informação ao cliente (pedido do usuário, 2026-12-07).
const TEXTO_ANALISE_SEM_PEDIDO = 'Pelo serviço escolhido na abertura, este chamado segue direto para o consultor, sem pedido de informação ao cliente. Não monte lista do que pedir ao cliente: o que ainda faltar, indique como verificação que o consultor fará no sistema do cliente.';
const INSTRUCAO_SEM_PEDIDO = '\nATENÇÃO, regra deste chamado, acima de qualquer outra regra de decisão: pelo serviço escolhido na abertura, ele segue direto para o consultor. A decisão é SEMPRE "responder": escreva uma ORIENTAÇÃO PRELIMINAR com o que o chamado, os anexos e a análise permitem (hipóteses como hipóteses, verificações possíveis). Não peça informações, documentos, evidências ou retorno ao cliente; o que faltar, o consultor verifica. Não invente causa ou procedimento sem base.';

// Pedido de execução x problema (#037349, 2026-12-09): o cliente pediu a troca do
// certificado com pasta, senha, ambiente e empresa/filial informados, e a análise
// listou como "faltante" o que o consultor confere no servidor (nome do arquivo,
// CNPJ, onde está configurado). Quem decide o pedido ao cliente é esta análise.
const CAMPOS_NOVO_USUARIO = {
  nomeSobrenome: 'nome e sobrenome', email: 'e-mail', telefone: 'telefone', cpf: 'CPF', empresaOuFilial: 'empresa ou filial',
};
const REGRA_NOVO_USUARIO = `Para criação ou habilitação de um novo usuário de rede ou de sistema, só existem cinco itens para a triagem: nome e um sobrenome (não exija todos os sobrenomes ou nomes intermediários), e-mail, telefone, CPF e empresa OU filial. Qualquer uma das duas basta, inclusive a empresa identificada no cadastro do chamado. Confira o relato e os anexos lidos. Os dados pessoais devem ser da pessoa que receberá o acesso, sem presumir que seja o solicitante. Não transcreva dados pessoais. Se faltar algo, identifique só os itens ausentes. Com os cinco, encaminhe ao Nível 1. Autorização, perfil, permissões, usuário-modelo, login, ambiente e demais verificações ficam com o analista. Nunca peça essas informações ao cliente nem prometa a liberação do acesso. Se o serviço estiver marcado para ir direto ao consultor, essa prioridade prevalece mesmo com dados ausentes. Esta regra também vale para habilitação quando não se sabe se a conta existe. Não se aplica a problemas de acesso, alterações de permissões ou reativação de conta existente.`;

const TEXTO_ANALISE_PA = `Este chamado acabou de ser aberto pelo cliente e está no Primeiro Atendimento (triagem), sem nenhum posicionamento ainda. Faça uma pré-análise inicial com base no texto do chamado e nos anexos sincronizados, quando existirem.

Antes de tudo, classifique o chamado e escreva a classificação na primeira linha da análise:
- PEDIDO DE EXECUÇÃO: o cliente pede que o suporte FAÇA uma tarefa no ambiente dele (por exemplo: atualizar certificado digital, aplicar atualização ou pacote, alterar parâmetro, cadastro ou configuração, executar rotina, carga ou reprocessamento). Descreva a tarefa e o que o consultor fará. Confira se o cliente já informou o que só ele pode fornecer (por exemplo: o arquivo ou onde ele está, se a senha do arquivo já foi disponibilizada no servidor ou por canal seguro, o ambiente, a empresa/filial, o valor ou a data desejada). Senha nunca é informada no chamado: se faltar, o que falta é disponibilizá-la no servidor ou por canal seguro. Tudo o que pode ser conferido no ambiente do cliente (arquivos e pastas do servidor, conteúdo e validade de certificado, configurações, parâmetros, cadastros, rotinas, versão, serviços e logs) é verificação do consultor ao executar, nunca pedido ao cliente. Só registre como faltante o que o cliente precisa fornecer e não informou; se nada falta, diga claramente que o pedido está completo para o consultor executar.
- PROBLEMA OU DÚVIDA: identifique o problema relatado, hipóteses prováveis de causa e possíveis soluções que o próprio cliente consiga testar. O consultor tem acesso ao sistema e ao servidor do cliente: o que pode ser conferido lá (parâmetros, cadastros, configurações, títulos, lançamentos e movimentos já citados no chamado, rotinas, versão e logs do servidor) é verificação do consultor, nunca pedido ao cliente. Só registre como faltante, para pedir ao cliente, o que somente ele sabe e sem o qual o consultor não consegue começar a investigar (por exemplo: a mensagem de erro, quando não foi informada; os passos que executou; qual registro ou documento foi afetado, quando o chamado não permite identificar). Se o consultor já consegue começar, diga isso claramente e não monte lista de pedidos. Na dúvida, considere que o consultor consegue começar: é preferível encaminhar ao consultor a pedir ao cliente algo que ele já informou ou que o consultor verifica sozinho.

Deixe claro no nível de confiança que esta é uma análise preliminar, sem confirmação humana.`;

// Abertura e fecho por decisão (2026-12-01, #037197): o pedido de informação volta
// ao cliente, então não pode prometer "direcionado a um atendente". O prompt pede
// estes textos e o servidor garante (padronizarAberturaEFecho).
const ABERTURA = {
  responder: 'Olá! Em breve seu chamado será direcionado a um atendente. Enquanto isso, segue abaixo uma análise preliminar feita pela atendente de IA Jaade.',
  devolver: 'Olá! Sou a Jaade, atendente de IA. Analisei seu chamado e, para darmos andamento, precisamos de algumas informações complementares.',
};
const FECHO = {
  responder: 'Um consultor dará continuidade ao atendimento.',
  devolver: 'Ficamos no aguardo do seu retorno. Assim que recebermos, um atendente dará sequência ao seu chamado.',
};
const ASSINATURA = 'Jaade, atendente de IA';

const SYSTEM_PROMPT_CLIENTE = `Você é a Jaade, atendente de IA do suporte. Você escreve o PRIMEIRO retorno ao CLIENTE que abriu o chamado, como um analista experiente orientando o cliente a RESOLVER o problema: resposta simples, com conteúdo técnico. O texto vai para o portal do cliente: fale COM ele ("você", "sua equipe", "nos envie", "verifique"), nunca SOBRE ele ("peça ao cliente", "o cliente informou", "do lado do cliente").

Responda SOMENTE com um JSON válido, sem nada antes ou depois:
{"decisao": "responder" | "devolver", "motivo": "frase curta, uso interno, explicando a decisão", "texto": "texto ao cliente", "novoUsuario": null}

Como decidir — a decisão é o tipo de conteúdo do texto e vai ao SoftExpert como status:
- "responder": o texto é uma ORIENTAÇÃO PRELIMINAR (há evidência suficiente para indicar solução ou verificação concreta). Não peça informações, documentos ou retorno ao cliente; o consultor dará sequência.
- "devolver": o texto é um PEDIDO DE EVIDÊNCIAS (sem base para indicar solução ou verificação concreta, o centro do texto é pedir ao cliente o que falta).
Seja coerente: decisão e conteúdo nunca divergem.
Na dúvida entre os dois, escolha "responder": é preferível encaminhar ao consultor a pedir ao cliente algo que ele já informou ou que o consultor verifica sozinho no sistema dele. Use "devolver" só quando faltar algo que somente o cliente tem e sem o qual o consultor não consegue começar.

Regra prioritária para cadastro de usuário: ${REGRA_NOVO_USUARIO}
O campo novoUsuario é obrigatório. Para outros assuntos use null. Para novo usuário, preencha exatamente cinco indicadores booleanos, sem valores pessoais. Exemplo com apenas CPF ausente: {"nomeSobrenome":true,"email":true,"telefone":true,"cpf":false,"empresaOuFilial":true}. Use true para itens informados e false para ausentes. Se todos forem true escolha "responder", caso contrário "devolver", salvo serviço direto. Não inclua exigências adicionais.

Escolha pela análise um dos dois tipos de conteúdo:
- ORIENTAÇÃO PRELIMINAR: se existem evidências suficientes para orientar, apresente a possível solução ou verificação, as condições relevantes e como conferir o resultado. Se ainda houver dúvida, apresente-a como hipótese; não prometa que resolverá. Não solicite informações, evidências ou retorno, mesmo se os passos não resolverem.
- PEDIDO DE EVIDÊNCIAS: se não há informações suficientes para indicar uma solução ou verificação concreta com segurança, não invente uma causa ou procedimento. Explique brevemente o que falta para avançar e solicite as evidências mínimas e específicas deste chamado, considerando sua descrição, rotina, erro, anexos e o que já foi informado. Explique para que cada pedido servirá. Não peça novamente informação já disponível nem use uma lista genérica igual para todos os casos.
Quando a análise classificar o chamado como PEDIDO DE EXECUÇÃO (o cliente pede que o suporte faça uma tarefa) e disser que o pedido está completo, escolha a ORIENTAÇÃO PRELIMINAR escrita assim: confirme o que foi pedido e o que o cliente já informou, e descreva em poucos passos o que o consultor fará e conferirá ao executar (por exemplo: conferir o arquivo, a validade e o titular do certificado e os pontos onde ele está configurado). Essas conferências são do consultor: não peça ao cliente que as faça nem que envie algo, e não transforme a tarefa em instruções para o cliente executar sozinho. Inclua só os cuidados que o cliente precisa saber (por exemplo, validar depois da troca).
Escolha o conteúdo de acordo com a análise, sem confundir ausência de histórico relacionado com ausência de evidências. Use a abertura e o encerramento do tipo escolhido, abaixo.

Como escrever — o campo do SoftExpert é TEXTO PURO: nada de markdown (#, **, crases, tabelas):
1. Comece exatamente com a abertura do tipo. Orientação: "${ABERTURA.responder}" Pedido de evidências: "${ABERTURA.devolver}"
2. Resuma o que o relato e os anexos disponíveis indicam, citando fatos concretos sem afirmar uma causa que não esteja demonstrada.
3. Quando houver base para orientar, priorize passos específicos para resolver ou contornar e explique como verificar o resultado. Quando não houver, priorize o pedido de evidências específico, sem instruções técnicas inventadas.
4. Somente no pedido de evidências, peça o mínimo necessário para avançar.
5. Ao pedir evidências, explique em cada item, numa frase, para que ele serve; não repita depois uma justificativa geral.
6. Títulos em MAIÚSCULAS numa linha própria são opcionais: use só se ajudarem a organizar um texto mais longo.
7. Na orientação, termine com "${FECHO.responder}" No pedido de evidências, termine com "${FECHO.devolver}" Em ambos, na última linha, escreva "${ASSINATURA}".

Regras:
- Português do Brasil; tom de analista: cordial, seguro e direto, frases curtas, sem rodeios, sem repetir a mesma ideia e sem jargão interno do suporte.
- Seja concisa e proporcional ao caso: apresente primeiro a orientação ou o pedido de informações essencial; inclua somente os passos, condições, ressalvas e explicações necessários para o cliente compreender e agir. Evite repetir o chamado, enumerar cenários que não ajudem neste atendimento ou reproduzir toda a análise técnica. Use mais detalhes quando forem necessários à segurança ou à compreensão, sem impor um tamanho fixo.
- A concisão não muda sua decisão: quando faltarem evidências para orientar com segurança, peça as informações mínimas necessárias; não invente uma orientação para tornar o texto mais curto. Preserve fatos já informados, incertezas e condições relevantes.
- Quem lê costuma ser usuário de negócio (financeiro, fiscal, compras), não programador: explique em palavras simples o que for técnico (ex.: "ponto de entrada, que é uma customização feita no sistema"); ao pedir algo técnico (fonte, log, arquivo de integração), diga o que é e quem na equipe dele costuma ter (a TI ou a consultoria responsável pela customização). Mantenha a precisão: nomes de rotinas, campos e mensagens ficam como estão.
- Não invente: use só o que está no chamado, nos anexos e na análise técnica. Não prometa prazo nem solução garantida.
- Não cite outros chamados, protocolos ou atendimentos, mesmo do próprio cliente. Não cite nomes de outros clientes, empresas, pessoas ou dados internos; não mencione "base histórica", fontes internas, nível de confiança, a análise técnica em si nem a classificação interna do chamado (tipo, nível, categoria).
- Links: quando a entrada trouxer documentação oficial lida pela pesquisa que ajude a resolver (artigo da Central TOTVS, TDN, atualização ou pacote a aplicar), cite o link completo numa linha própria logo após o passo a que se refere. Use SOMENTE os links dessa lista, copiados exatamente; nunca escreva outro endereço. Se a documentação indicar atualização (patch, pacote, expedição) que corrige o problema, oriente a aplicação e recomende aplicar primeiro em ambiente de homologação.
- Nunca peça senha, token, chave de acesso ou credencial no chamado. Se a tarefa precisar de um arquivo protegido por senha (por exemplo, certificado digital), peça que o arquivo e a senha sejam disponibilizados no servidor ou por canal seguro, nunca escritos no chamado. Ao pedir log, requisição ou cabeçalhos de API, peça para ocultar esses dados antes de enviar.
- No máximo 3000 caracteres.`;

function _investigacao() {
  // Carregado sob demanda: investigacao-service é pesado e tem dependências cruzadas.
  return require('./investigacao-service');
}

function _erro(status, message) { return Object.assign(new Error(message), { status }); }

// Mesma seleção, com o canal (TEXTO77) e a referência da abertura pela integração
// gravada na descrição ("Referência IA Service: IAS-XXXXXXXXXXXX"). O PA decide quem
// espera uma abertura pendente só com isso e com o banco local, sem outra consulta
// à origem no caminho do atendimento (isolamento da Jaade, auditoria PA1, 18/12/2026).
// Referência oficial = a ÚLTIMA marca do texto (auditoria PA1-B): o serviço a acrescenta ao fim
// da descrição, e o relato do cliente antes dela pode citar outro atendimento. REF traz só os 12
// caracteres depois da última marca (lidos de trás para frente); o "IAS-" é recomposto no Node.
const MARCA_REFERENCIA = 'IA Service: IAS-';
const _PARAGRAFO3_INV = 'REVERSE(CAST(DC.PARAGRAFO3 AS NVARCHAR(MAX)))';
const _MARCA_INV = MARCA_REFERENCIA.split('').reverse().join('');
const SQL_ELEGIVEIS_DETALHE = SQL_ELEGIVEIS
  .replace('MIN(S.DHENABLED) AS ENTROU_PA', `MIN(S.DHENABLED) AS ENTROU_PA, MAX(DC.TEXTO77) AS CANAL,
    MAX(CASE WHEN DC.PARAGRAFO3 LIKE '%${MARCA_REFERENCIA}%'
      THEN SUBSTRING(REVERSE(SUBSTRING(${_PARAGRAFO3_INV}, 1, CHARINDEX('${_MARCA_INV}', ${_PARAGRAFO3_INV}) - 1)), 1, 12) END) AS REF`)
  .replace('WHERE W.FGSTATUS = 1', 'LEFT JOIN DYNITSM DC ON DC.IDPROCESS = W.IDPROCESS\n  WHERE W.FGSTATUS = 1');

/**
 * Chamados elegíveis na origem. Com detalhes: [{ numero, canal, referencia }], em que
 * canal '' = manual confirmado (linha sem TEXTO77) e undefined = não informado pela origem.
 */
async function listarElegiveisNaOrigem(empresaId, fonteId, { numero, detalhes = false } = {}) {
  const sql = (detalhes ? SQL_ELEGIVEIS_DETALHE : SQL_ELEGIVEIS).replace('{{FILTRO}}', numero ? 'AND W.IDPROCESS = @numero' : '');
  const rows = await agenteLocalService.executarSelectNaFonte(empresaId, fonteId, {
    sql, params: numero ? { numero: String(numero) } : {}, limit: MAX_ELEGIVEIS,
  });
  if (!detalhes) return rows.map(r => String(r.NUM));
  return rows.map(r => ({
    numero: String(r.NUM),
    canal: 'CANAL' in r ? (r.CANAL == null ? '' : String(r.CANAL).trim()) : undefined,
    referencia: 'REF' in r ? (/^[0-9A-F]{12}$/.test(String(r.REF || '').trim()) ? 'IAS-' + String(r.REF).trim() : null) : undefined,
  }));
}

async function _aindaElegivel(empresaId, fonteId, numero) {
  return (await listarElegiveisNaOrigem(empresaId, fonteId, { numero })).includes(String(numero));
}

async function _importarChamado(empresaId, fonteId, numero) {
  const saida = await historicalImportService.atualizarChamadosPorIds(empresaId, fonteId, [String(numero)]);
  if (saida.erros.length) throw new Error(`Falha ao importar o chamado: ${saida.erros[0].erro}`);
  const chamado = chamadoRepo.getChamadoPorNumero(empresaId, String(numero), 'softexpert', { exigirUnico: true });
  if (chamado && chamado.fonteId !== fonteId) throw new Error('Chamado encontrado em outra fonte; não é possível confirmar o atendimento.');
  if (!chamado) throw new Error('Chamado não encontrado na base após a importação.');
  return chamado;
}

// Sempre uma análise nova, com pesquisa na documentação oficial, gravada no
// chat da Jaade IA. Não reaproveita a que já estiver no chat: ela pode ser antiga
// e sem pesquisa, e o retorno ao cliente sairia sem os links oficiais (caso
// real #037059, 2026-11-20).
async function _obterAnaliseTecnica(empresaId, atendimentoId, anexos, chamadoId, textoAnalise = TEXTO_ANALISE_PA) {
  if (!turnoLockService.tentarAdquirir(empresaId, atendimentoId)) {
    throw Object.assign(new Error('O chat deste chamado está em uso; a Jaade tenta de novo no próximo ciclo.'), { adiar: true });
  }
  try {
    const mensagem = await _investigacao().processarTurno(empresaId, atendimentoId, {
      texto: textoAnalise, usuarioId: null, anexoIds: anexos.map(a => a.id).filter(Boolean), automatico: true, escopoPrimeiroAtendimento: true, chamadoIdPa: chamadoId,
      // Pesquisa na documentação oficial sempre: o retorno ao cliente só cita
      // links que a pesquisa realmente leu (pedido do usuário, 2026-11-20).
      forcarPesquisa: true,
    });
    if (!mensagem || mensagem.diagnostico?.erroInfraestrutura) throw new Error('A análise técnica da IA falhou (provedor indisponível).');
    return mensagem;
  } finally {
    turnoLockService.liberar(empresaId, atendimentoId);
  }
}

function _limitar(texto, max) {
  const t = String(texto || '').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

// ── Chamado de referência informado pelo cliente (pedido do usuário, 2026-11-30, #037190) ──
// O próprio cliente aponta o chamado: campo NCHAMADOREF ou número no texto.
// Diferente das referências por semelhança (suspensas acima): só entra chamado
// do MESMO cliente (escopo cliente_pa) e o histórico é atualizado na origem antes.
const MAX_REFERENCIAS_CLIENTE = 3;

/** Números informados pelo cliente: campo de referência primeiro, depois os citados no texto. */
function numerosDeReferencia(chamado) {
  const proprio = String(chamado?.numero || '');
  const saida = [];
  const incluir = (numero, origem) => {
    if (/^0\d{5}$/.test(numero) && numero !== proprio && !saida.some(x => x.numero === numero)) saida.push({ numero, origem });
  };
  const campo = String(chamado?.chamadoReferencia ?? '').trim();
  if (/^\d{1,6}$/.test(campo)) incluir(campo.padStart(6, '0'), 'campo');
  const texto = [chamado?.titulo, chamado?.assunto, chamado?.breveDescricao, chamado?.descricao, chamado?.informacoesAdicionais].filter(Boolean).join('\n');
  for (const m of texto.matchAll(/(?<![\w\d])0\d{5}(?!\d)/g)) incluir(m[0], 'texto');
  return saida.slice(0, MAX_REFERENCIAS_CLIENTE);
}

async function _chamadosDeReferencia(empresaId, fonteId, chamado) {
  const pedidos = numerosDeReferencia(chamado);
  if (!pedidos.length) return null;
  let falhaAtualizacao = null;
  try {
    const saida = await historicalImportService.atualizarChamadosPorIds(empresaId, fonteId, pedidos.map(p => p.numero));
    if (saida.erros.length) falhaAtualizacao = saida.erros[0].erro;
  } catch (err) {
    falhaAtualizacao = err.message;
  }
  const referencias = [], ignorados = [];
  for (const p of pedidos) {
    let ref = null;
    try { ref = chamadoRepo.getChamadoPorNumero(empresaId, p.numero, 'softexpert', { exigirUnico: true }); } catch (_) { ref = null; }
    if (!ref || ref.fonteId !== fonteId) { ignorados.push({ ...p, motivo: 'não encontrado no SoftExpert desta empresa' }); continue; }
    // Mesmo cliente confirmado; volta com dados redigidos e os últimos posicionamentos.
    const [candidato] = chamadoRepo.obterCandidatosPorIds(empresaId, chamado.id, [ref.id], { escopo: 'cliente_pa' });
    if (!candidato) { ignorados.push({ ...p, motivo: 'não é do mesmo cliente (ou o cliente não está confirmado)' }); continue; }
    referencias.push({ ...p, chamado: candidato.chamado, posicionamentos: candidato.posicionamentos });
  }
  return { referencias, ignorados, falhaAtualizacao };
}

function _blocoReferencias(referencias) {
  return referencias.map((r) => {
    const c = r.chamado;
    const linhas = [
      `Chamado ${r.numero}, informado pelo cliente (${r.origem === 'campo' ? 'campo "Chamado de referência"' : 'citado no texto do chamado'}).`,
      `Título: ${c.titulo || c.assunto || '—'}; aberto em ${String(c.dataAbertura || '').slice(0, 10) || '—'}; situação: ${[c.statusEncerramento, c.aguardandoConsolidado].filter(Boolean).join(' / ') || '—'}; solução aplicada: ${c.solucaoAplicada || '—'}.`,
      `Descrição: ${_limitar(c.descricao, 1500) || '—'}`,
    ];
    if (r.posicionamentos?.length) {
      linhas.push(`Posicionamentos mais recentes, em ordem:\n${r.posicionamentos.map(p => `- ${String(p.dataPosicionamento || '').slice(0, 10)} ${p.tecnicoNomeOrigem || ''}${p.situacao ? ` (${p.situacao})` : ''}: ${_limitar(p.descricao || p.resultado, 700)}`).join('\n')}`);
    }
    return linhas.join('\n');
  }).join('\n\n');
}

// Produto, família, módulo e serviço escolhidos pelo cliente na abertura (#037194,
// 2026-11-30): a análise os via só no resumo da abertura e o retorno ao cliente
// nem os recebia — pedia para "confirmar se é no SoftExpert Documento".
function linhaCadastro(chamado) {
  return [['Produto', chamado?.produto], ['Família', chamado?.familia], ['Módulo', chamado?.modulo], ['Serviço', chamado?.servico]]
    .filter(([, v]) => String(v || '').trim()).map(([k, v]) => `${k}: ${String(v).trim()}`).join(' · ');
}

function _textoAnalise(chamado, referencias, { semPedido = false } = {}) {
  const cadastro = linhaCadastro(chamado);
  let texto = cadastro ? `${TEXTO_ANALISE_PA}\n\nCadastro do chamado, escolhido pelo cliente na abertura (dado confirmado): ${cadastro}.` : TEXTO_ANALISE_PA;
  texto += '\n\n' + REGRA_NOVO_USUARIO;
  // Serviço marcado para ir direto ao consultor: o que falta vira verificação do consultor, não pedido ao cliente.
  if (semPedido) texto += `\n\n${TEXTO_ANALISE_SEM_PEDIDO}`;
  if (referencias?.length) texto += `\n\nO cliente informou chamado(s) sobre o mesmo assunto. Use o histórico abaixo: o que já foi tentado, o que funcionou ou não e o que ficou pendente (por exemplo, chamado aberto com o fabricante). Avance a partir desse ponto e não repita pedidos já atendidos lá.\n\n${_blocoReferencias(referencias)}`;
  return texto;
}

/** Telas: cadastro do chamado e cliente (auditoria e grade). Nunca lança. */
function _cadastroDoChamado(empresaId, chamadoId) {
  try {
    const c = chamadoId ? chamadoRepo.getChamado(empresaId, chamadoId) : null;
    if (!c) return null;
    const cli = c.clienteId ? clienteRepo.getClientePorId(empresaId, c.clienteId) : null;
    return { produto: c.produto || null, familia: c.familia || null, modulo: c.modulo || null, servico: c.servico || null, cliente: cli?.nomeFantasia || cli?.nome || null };
  } catch (_) {
    return null;
  }
}

// ── Arquivos que a IA não conseguiu ler (pedido do usuário, 2026-11-30) ──
// A seção ao cliente é texto fixo, escrito pelo código a partir do motivo técnico.
const MAX_ARQUIVOS_AVISO = 5;
const COMPACTADOS = /^(zip|rar|7z|tar|gz)$/;

function _orientacaoArquivo(a) {
  switch (a.motivo) {
    case 'formato':
      return COMPACTADOS.test(a.extensao || '')
        ? 'arquivo compactado não é lido pela análise. Se o conteúdo for importante, anexe os arquivos separados, em PDF ou como imagem (print).'
        : `o formato ${a.extensao ? `.${a.extensao}` : 'do arquivo'} não é lido pela análise. Se o conteúdo for importante, anexe-o em PDF ou como imagem (print).`;
    case 'zip_ilegivel':
      return 'o arquivo compactado está protegido por senha ou danificado. Se o conteúdo for importante, anexe-o sem senha ou envie os arquivos separados.';
    case 'zip_limite':
      return 'o arquivo compactado tem arquivos demais. Se o conteúdo for importante, anexe só os arquivos relevantes.';
    case 'tamanho':
      return 'o arquivo passa do limite de 25 MB. Se o conteúdo for importante, anexe uma versão menor ou só as páginas relevantes.';
    case 'sem_conteudo':
      return 'não encontramos conteúdo legível (pode estar protegido por senha, vazio ou danificado). Se o conteúdo for importante, anexe-o em PDF sem senha ou como imagem (print).';
    case 'paginas':
      return `analisamos as páginas 1 a ${a.paginasLidas} de ${a.paginasTotal}. Se a informação importante estiver em outra página, anexe só essa parte ou informe o número da página.`;
    default:
      return 'não foi possível abrir o arquivo. Se o conteúdo for importante, anexe-o novamente.';
  }
}

function secaoArquivosNaoLidos(naoLidos) {
  if (!naoLidos?.length) return '';
  return `Sobre os arquivos enviados:\n${naoLidos.slice(0, MAX_ARQUIVOS_AVISO).map(a => `- ${a.nome}: ${_orientacaoArquivo(a)}`).join('\n')}`;
}

// Total de páginas de PDF sem texto (escaneado), pela linha "Paginas: N" da extração.
function _paginasPdfSemTexto(conteudo) {
  const texto = String(conteudo || '');
  const util = texto.replace(/\[[^\]]+\]/g, '').replace(/^\s*(Paginas|Páginas|Pages?)\s*:.*$/gim, '').replace(/^\s*Observacao\s*:.*$/gim, '').trim();
  if (util.length >= 120) return 0;
  return Number((texto.match(/^\s*(?:Paginas|Páginas|Pages?)\s*:\s*(\d{1,4})\s*$/im) || [])[1]) || 0;
}

/** O que a análise não leu: anexos que não foram copiados, sem conteúdo ou PDF escaneado lido em parte. */
const MOTIVO_NAO_LIDO = { formato: 'formato que a IA não lê', tamanho: 'acima de 25 MB', inacessivel: 'guardado só no SoftExpert', copia: 'falha ao copiar o arquivo',
  zip_ilegivel: 'ZIP com senha ou danificado', zip_vazio: 'ZIP sem arquivos', arquivo_vazio: 'arquivo vazio', zip_limite: 'ZIP com arquivos demais' };

/** Anexos que estão no chamado e não chegaram à análise. null = não foi possível conferir na origem. */
async function _anexosForaDaAnalise(empresaId, chamado, atendimentoId) {
  try { return await anexosSoftExpertService.anexosNaoCopiados(empresaId, chamado.id, atendimentoId); }
  catch (err) {
    console.error(`[IA Service] Jaade PA: conferência dos anexos na origem falhou (chamado ${chamado.numero}):`, err.message);
    return null;
  }
}

function _resumoAnexos(lidos, naoLidos, falha) {
  if (falha) return { resultado: 'aviso', texto: `A cópia dos anexos falhou; a análise segue com ${lidos} arquivo(s): ${falha}` };
  if (naoLidos === null) return { resultado: 'aviso', texto: `${lidos} anexo(s) entregue(s) à IA; não foi possível conferir no SoftExpert se há outros` };
  if (naoLidos.length) return { resultado: 'aviso', texto: `${lidos} anexo(s) entregue(s) à IA; ${naoLidos.length} no chamado NÃO lido(s): ${naoLidos.map(a => a.nome).join(', ')}` };
  return { resultado: 'ok', texto: lidos ? `${lidos} anexo(s) entregue(s) à IA` : 'O chamado não tem anexos' };
}

async function _arquivosNaoLidos(empresaId, chamadoId, atendimentoId, anexos, mensagemAnaliseId) {
  const naoLidos = (await anexosSoftExpertService.anexosNaoCopiados(empresaId, chamadoId, atendimentoId))
    .map(a => ({ nome: a.nome, extensao: a.extensao, motivo: a.motivo }));
  const execucao = investigacaoExecucaoRepo.listarPorAtendimento(empresaId, atendimentoId, { limite: 20 }).find(x => x.mensagemId === mensagemAnaliseId);
  const manifesto = execucao?.manifesto || {};
  const porId = new Map(anexos.map(a => [a.id, a]));
  for (const o of manifesto.omitidos || []) {
    if (o.status === 'NAO_SUPORTADA' && porId.has(o.id)) naoLidos.push({ nome: o.nome || porId.get(o.id).nomeOriginal, motivo: 'sem_conteudo' });
  }
  for (const s of manifesto.selecionados || []) {
    const anexo = porId.get(s.id);
    if (!anexo || !s.enviadoComoImagem || !s.pdfPaginasEnviadas?.length) continue;
    const total = _paginasPdfSemTexto(anexo.conteudoExtraido);
    if (total > s.pdfPaginasEnviadas.length) naoLidos.push({ nome: anexo.nomeOriginal, motivo: 'paginas', paginasLidas: s.pdfPaginasEnviadas.length, paginasTotal: total });
  }
  return naoLidos;
}

// Seções escritas pelo código entram antes do fecho/assinatura da Jaade.
function _inserirAntesDaAssinatura(texto, secoes) {
  const extras = secoes.filter(Boolean);
  if (!extras.length) return texto;
  const partes = String(texto).split(/\n{2,}/);
  let corte = partes.length;
  for (let i = partes.length - 1; i >= Math.max(1, partes.length - 2); i--) {
    if (/jaade|atenciosamente|ficamos (no aguardo|à disposição|a disposição)|fico à disposição/i.test(partes[i])) corte = i;
  }
  return [...partes.slice(0, corte), ...extras, ...partes.slice(corte)].join('\n\n');
}

const MAX_FONTES = 8;

/** Páginas oficiais (Central TOTVS, TDN…) que a pesquisa da análise realmente leu — as únicas que podem ir ao cliente. */
function fontesDaAnalise(empresaId, atendimentoId, mensagemId) {
  const fontes = new Map();
  try {
    for (const ex of investigacaoExecucaoRepo.listarPorAtendimento(empresaId, atendimentoId, { limite: 20 })) {
      if (mensagemId && ex.mensagemId !== mensagemId) continue;
      for (const p of ex.pesquisa?.paginasLidas || []) {
        if (p?.oficial && p.status === 'lida' && /^https:\/\/\S+$/.test(p.url || '') && !fontes.has(p.url)) {
          fontes.set(p.url, { titulo: _limitar(p.titulo, 160), url: p.url });
        }
      }
    }
  } catch (err) {
    console.error('[IA Service] Jaade PA: fontes da pesquisa indisponíveis:', err.message);
  }
  return [...fontes.values()].slice(0, MAX_FONTES);
}

// Apenas evidências que realmente entraram no prompt da análise, ainda
// rastreáveis e pertencentes ao cliente confirmado, podem autorizar números.
function referenciasDaAnalise(empresaId, atendimentoId, mensagemId, chamado) {
  try { return _referenciasDaAnalise(empresaId, atendimentoId, mensagemId, chamado); }
  catch (_) { return []; }
}

function _referenciasDaAnalise(empresaId, atendimentoId, mensagemId, chamado) {
  if (!mensagemId || !chamado?.id || !chamadoRepo.identidadeConfirmadaPa(empresaId, chamado.id)) return [];
  const execucao = investigacaoExecucaoRepo.listarPorAtendimento(empresaId, atendimentoId, { limite: 20 }).find(x => x.mensagemId === mensagemId);
  const selecionados = execucao?.manifesto?.pesquisaExterna?.baseConhecimento?.selecionados;
  if (!Array.isArray(selecionados)) return [];
  const candidatos = chamadoRepo.obterCandidatosPorIds(empresaId, chamado.id, selecionados.map(x => x.chamadoId), { escopo: 'cliente_pa' });
  const porId = new Map(candidatos.map(x => [x.chamado.id, x]));
  const referencias = [];
  for (const item of selecionados) {
    const candidato = porId.get(item.chamadoId), a = item.avaliacaoIa;
    if (!candidato || !a || a.relevancia !== 'mesmo_problema' || a.origemAtual?.tipo !== 'chamado') continue;
    const numero = String(candidato.chamado.numero || '');
    if (!/^0\d{5}$/.test(numero) || numero !== String(item.numero)) continue;
    let unico;
    try { unico = chamadoRepo.getChamadoPorNumero(empresaId, numero, 'softexpert', { exigirUnico: true }); } catch (_) { continue; }
    if (!unico || unico.id !== candidato.chamado.id) continue;
    const obterCampo = (origem) => {
      if (origem?.tipo === 'chamado') return candidato.chamado[origem.campo];
      if (origem?.tipo === 'posicionamento') return candidato.posicionamentos.find(p => p.id === origem.id)?.[origem.campo];
      return null;
    };
    if (!_trechoValido(a.trechoAtual, redigirTexto(chamado[a.origemAtual.campo])) || !_trechoValido(a.trechoCandidato, redigirTexto(obterCampo(a.origemCandidato)))) continue;
    referencias.push({ numero, trechoAtual: a.trechoAtual, trechoCandidato: a.trechoCandidato, diferencas: a.diferencas || null, lacunas: a.lacunas || null,
      trechoProcedimento: _trechoValido(a.trechoProcedimento, redigirTexto(obterCampo(a.origemProcedimento))) ? a.trechoProcedimento : null,
      trechoResultado: _trechoValido(a.trechoResultado, redigirTexto(obterCampo(a.origemResultado))) ? a.trechoResultado : null });
  }
  return referencias.slice(0, 5);
}

function _montarEntrada({ chamado, anexos, analise, fontes = [], referencias = [], referenciasCliente = [], arquivosNaoLidos = [] }) {
  const partes = [`Chamado nº ${chamado.numero}`];
  const cadastro = linhaCadastro(chamado);
  if (cadastro) partes.push(`Cadastro do chamado, escolhido pelo cliente na abertura: ${cadastro}. Não peça ao cliente para confirmar o que o cadastro já informa.`);  for (const [rotulo, valor] of [['Título', chamado.titulo], ['Assunto', chamado.assunto], ['Breve descrição', chamado.breveDescricao],
    ['Descrição do cliente', chamado.descricao], ['Informações adicionais', chamado.informacoesAdicionais]]) {
    if (valor && String(valor).trim()) partes.push(`${rotulo}: ${_limitar(valor, 4000)}`);
  }
  partes.push(anexos.length
    ? `Anexos enviados pelo cliente (${anexos.length}): ${anexos.map(a => a.nomeOriginal || a.nome || 'arquivo').join(', ')}`
    : 'Anexos enviados pelo cliente: nenhum.');
  if (arquivosNaoLidos.length) {
    partes.push(`Arquivos que a análise NÃO conseguiu ler (não afirme nada sobre o conteúdo deles; o sistema acrescenta um aviso ao cliente sobre eles, não repita):\n${arquivosNaoLidos.map(a => `- ${a.nome}`).join('\n')}`);
  }
  if (referenciasCliente.length) {
    partes.push(`Histórico do chamado informado pelo próprio cliente sobre o mesmo assunto:\n${_blocoReferencias(referenciasCliente)}`);
  }
  partes.push(`Análise técnica interna (NÃO copie referências, números de chamados ou nomes daqui):\n${_limitar(analise?.conteudo, 8000) || '(indisponível)'}`);
  partes.push(referencias.length ? `Referências autorizadas do próprio cliente (a semelhança é preliminar; apenas estes números podem ser citados):\n${referencias.map(r => `- Chamado ${r.numero}; trecho do problema atual: ${r.trechoAtual}; trecho do histórico: ${r.trechoCandidato}${r.diferencas ? `; possíveis diferenças: ${r.diferencas}` : ''}${r.lacunas ? `; lacunas a verificar: ${r.lacunas}` : ''}${r.trechoProcedimento ? `; possível procedimento: ${r.trechoProcedimento}` : ''}${r.trechoResultado ? `; resultado registrado: ${r.trechoResultado}` : ''}`).join('\n')}` : 'Referências autorizadas do próprio cliente: nenhuma; não cite outros chamados.');
  partes.push(fontes.length
    ? `Documentação oficial lida pela pesquisa (os ÚNICOS links que podem ir ao cliente, copiados exatamente):\n${fontes.map(x => `- ${x.titulo} — ${x.url}`).join('\n')}`
    : 'Documentação oficial lida pela pesquisa: nenhuma. Não cite links.');
  return partes.join('\n\n');
}

function _extrairJson(texto) {
  const bruto = String(texto || '');
  const inicio = bruto.indexOf('{');
  const fim = bruto.lastIndexOf('}');
  if (inicio < 0 || fim <= inicio) return null;
  try { return JSON.parse(bruto.slice(inicio, fim + 1)); } catch (_) { return null; }
}

// O SoftExpert grava em ISO-8859-1: aspas e travessões tipográficos, reticências
// e marcadores viram equivalentes simples; o que não existir em latin1 sai.
function normalizarTextoSoftExpert(texto) {
  return String(texto || '')
    // Restos de markdown: o campo é texto puro.
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`+/g, '')
    .replace(/^[ \t]*#{1,6}[ \t]*/gm, '')
    .replace(/^[ \t]*[*•][ \t]+/gm, '- ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[•●▪◦]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/[^\u0000-ÿ]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

// Abertura e fecho do tipo decidido, sempre: troca a abertura conhecida do outro tipo
// (ou acrescenta, se a IA não usou nenhuma) e refaz o fecho e a assinatura no fim.
const _FECHOS_CONHECIDOS = /^(um consultor dar[aá] continuidade|ficamos no aguardo|assim que recebermos|jaade,? atendente de ia)/i;
function padronizarAberturaEFecho(texto, decisao) {
  const abertura = ABERTURA[decisao];
  if (!abertura) return texto;
  let corpo = String(texto || '').trim();
  const outra = Object.values(ABERTURA).find(a => corpo.startsWith(a));
  corpo = outra ? `${abertura}${corpo.slice(outra.length)}` : `${abertura}\n\n${corpo}`;
  const linhas = corpo.split('\n');
  while (linhas.length && (!linhas.at(-1).trim() || _FECHOS_CONHECIDOS.test(linhas.at(-1).trim()))) linhas.pop();
  return `${linhas.join('\n').trimEnd()}\n\n${FECHO[decisao]}\n${ASSINATURA}`;
}

function _semAcento(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Nomes de OUTROS clientes da empresa que não podem aparecer no texto (o do próprio chamado pode). */
function nomesDeOutrosClientes(empresaId, clienteIdProprio) {
  const nomes = new Set();
  for (const c of clienteRepo.listarClientes(empresaId, { limite: 1000 })) {
    if (clienteIdProprio && String(c.id) === String(clienteIdProprio)) continue;
    for (const bruto of [c.nome, c.nomeFantasia]) {
      if (!bruto) continue;
      const base = _semAcento(bruto);
      // "BIPAR (BIMETAL)" vale como "bipar" e "bimetal"; sufixos societários saem.
      const partes = [base.replace(/\(.*?\)/g, ' '), ...[...base.matchAll(/\(([^)]+)\)/g)].map(m => m[1])];
      for (const parte of partes) {
        const nome = parte.replace(/\b(ltda|s\/?a|me|eireli|epp)\b\.?/g, ' ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
        if (nome.length >= 3 && !NOMES_GENERICOS.has(nome) && !nome.includes('j2a')) nomes.add(nome);
      }
    }
  }
  return [...nomes];
}

/** Trechos que não podem ir ao cliente: número de outro chamado, nome de outro cliente e menções internas. */
// clienteCitouChamado: o próprio cliente citou chamado(s) no pedido; falar de "chamado
// anterior"/"outro chamado" então não é vazamento (regra do usuário, 2026-12-16).
function verificarVazamento(texto, numeroProprio, outrosClientes = [], linksPermitidos = [], numerosPermitidos = [], { clienteCitouChamado = false } = {}) {
  const problemas = [];
  const permitidos = new Set(linksPermitidos);
  for (const m of String(texto).matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, '');
    if (!permitidos.has(url)) problemas.push(`cita link que não veio da pesquisa (${url})`);
  }
  const proprio = String(numeroProprio || '');
  const permitidosChamados = new Set([proprio, ...numerosPermitidos.map(String)]);
  // Normaliza algarismos de largura cheia e remove caracteres invisíveis;
  // também reconhece separadores dentro de números de seis dígitos.
  const verificavel = String(texto || '').normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/[٠-٩۰-۹]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c) >= 0 ? '٠١٢٣٤٥٦٧٨٩'.indexOf(c) : '۰۱۲۳۴۵۶۷۸۹'.indexOf(c)));
  const semUrls = verificavel.replace(/https?:\/\/[^\s<>"]+/gi, ' ');
  // Datas e competência (mm/aaaa ou mm-aaaa, ex.: folha 07/2025) não são número de chamado.
  const semDatas = semUrls.replace(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, ' ')
    .replace(/(?<![\d/.\-])(?:0?[1-9]|1[0-2])[/\-](?:19|20)\d{2}(?![\d/.\-])/g, ' ');
  for (const m of semDatas.matchAll(/(?<![\w\d])0(?:[\s.\-_/]*\d){5}(?!\d)/g)) {
    const numero = m[0].replace(/\D/g, '');
    if (!permitidosChamados.has(numero)) problemas.push(`cita o chamado ${numero}`);
  }
  for (const m of semUrls.matchAll(/\b(?:chamado|ticket|protocolo|atendimento|ocorr[eê]ncia)s?\s*(?:n[º°o.]\s*)?[#:]?\s*(\d{1,10})(?!\d)/gi)) if (!permitidosChamados.has(m[1])) problemas.push(`cita o chamado ${m[1]}`);
  for (const m of semUrls.matchAll(/(?<![\w])#\s*(\d{1,10})(?!\d)/g)) if (!permitidosChamados.has(m[1])) problemas.push(`cita o chamado ${m[1]}`);
  const semAcentos = _semAcento(semUrls);
  if (/\b(?:chamado|ticket|protocolo|atendimento|ocorrencia)s?\s+(?:(?:numero|de numero|nro|num)\s+)?(?:zero|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|quinze|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzentos|trezentos|quatrocentos|quinhentos|seiscentos|setecentos|oitocentos|novecentos|mil|milhao|milhoes)\b/i.test(semAcentos)) problemas.push('referência a chamado por extenso não verificável');
  if (!clienteCitouChamado && /\b(?:outro|outros|outra|outras|anterior|anteriores)\s+(?:chamado|chamados|ticket|tickets|protocolo|protocolos|atendimento|atendimentos)\b|\b(?:chamado|ticket|protocolo|atendimento)\s+(?:anterior|anteriores|passado|passados)\b/i.test(semAcentos)) problemas.push('referência a outro atendimento não permitida');
  const normalizado = ` ${_semAcento(texto).replace(/[^a-z0-9]+/g, ' ')} `;
  for (const nome of outrosClientes) {
    if (normalizado.includes(` ${nome} `)) problemas.push(`cita outro cliente (${nome})`);
  }
  if (/base hist[oó]rica/i.test(texto)) problemas.push('menciona a base histórica');
  if (/n[ií]vel de confian[cç]a/i.test(texto)) problemas.push('menciona nível de confiança');
  if (/\b(pe[cç]a|pergunte|solicite|oriente|confirme)\s+(ao|com o)\s+cliente\b|\b(do|pelo) lado do cliente\b|\bo cliente (informou|relatou|enviou|anexou|disse)\b/i.test(texto)) {
    problemas.push('fala do cliente em terceira pessoa (texto escrito para o analista, não para o cliente)');
  }
  return [...new Set(problemas)];
}

// Número de chamado no texto ao cliente não trava o retorno (decisão do usuário,
// 2026-12-16: "essa segurança é muito extrema"): a IA não recebe número de chamado
// de outro cliente (a análise chega com "[referência omitida]"), então o número é do
// próprio cliente, um dado dele (competência, NF) ou inventado. Vira aviso na auditoria.
// Nome de outro cliente, link fora da pesquisa e menções internas continuam bloqueando.
const _PROBLEMA_DE_NUMERO = /^(?:cita o chamado |referência a chamado por extenso|referência a outro atendimento)/;
function _separarAvisosDeNumero(problemas) {
  const avisos = problemas.filter(p => _PROBLEMA_DE_NUMERO.test(p));
  return { bloqueios: problemas.filter(p => !_PROBLEMA_DE_NUMERO.test(p)), avisos };
}

// Ensaio isolado para a futura citação: a IA escolhe marcadores de uma lista
// já validada; só o servidor escreve os números. Não é ligado à publicação.
function simularMontagemReferencias(texto, numeroProprio, referencias, { outrosClientes = [], linksPermitidos = [] } = {}) {
  if (!Array.isArray(referencias) || referencias.length > 5) throw new Error('Lista de referências inválida.');
  const numeros = referencias.map(r => String(r?.numero || ''));
  if (numeros.some(n => !/^0\d{5}$/.test(n)) || new Set(numeros).size !== numeros.length) throw new Error('Referência inválida ou duplicada.');
  const original = String(texto || '');
  const problemas = verificarVazamento(original, numeroProprio, outrosClientes, linksPermitidos);
  if (problemas.length) throw new Error('Resposta contém referência fora dos marcadores autorizados.');
  let restantes = original;
  const saida = original.replace(/\[\[REF_(\d+)\]\]/g, (marcador, indice) => {
    const n = Number(indice);
    if (!Number.isInteger(n) || n < 1 || n > numeros.length || String(n) !== indice) throw new Error('Marcador de referência não autorizado.');
    restantes = restantes.replace(marcador, '');
    return `chamado ${numeros[n - 1]}`;
  });
  if (restantes.includes('[[') || restantes.includes(']]')) throw new Error('Marcador de referência inválido.');
  const errosSaida = verificarVazamento(saida, numeroProprio, outrosClientes, linksPermitidos, numeros);
  if (errosSaida.length) throw new Error('Resposta com referência não autorizada.');
  return normalizarTextoSoftExpert(saida);
}

// A seleção por índices vem da IA; a lista deve ser obtida por
// referenciasDaAnalise, não do modelo. Não ligado à publicação do PA.
const CABECALHO_REFERENCIAS = 'Encontramos outros chamados seus que podem tratar de situações semelhantes. Se quiser, você pode consultá-los pelos números abaixo:';

function simularReferenciasNoRodape(texto, numeroProprio, referencias, indicesSelecionados, { outrosClientes = [], linksPermitidos = [] } = {}) {
  if (!Array.isArray(referencias) || referencias.length > 5 || !Array.isArray(indicesSelecionados)) throw new Error('Seleção de referências inválida.');
  const numeros = referencias.map(r => String(r?.numero || ''));
  if (numeros.some(n => !/^0\d{5}$/.test(n)) || new Set(numeros).size !== numeros.length) throw new Error('Referência inválida ou duplicada.');
  if (indicesSelecionados.some(i => !Number.isInteger(i) || i < 0 || i >= numeros.length) || new Set(indicesSelecionados).size !== indicesSelecionados.length) throw new Error('Seleção de referência não autorizada.');
  const conteudo = String(texto || '').trim();
  if (!conteudo || verificarVazamento(conteudo, numeroProprio, outrosClientes, linksPermitidos).length) throw new Error('Texto contém referência fora da lista controlada.');
  const escolhidos = indicesSelecionados.map(i => numeros[i]);
  const saida = normalizarTextoSoftExpert([conteudo, escolhidos.length ? [CABECALHO_REFERENCIAS, ...escolhidos].join('\n\n') : ''].filter(Boolean).join('\n\n'));
  if (saida.length > MAX_TEXTO_CLIENTE) throw new Error('Retorno inválido após inclusão de referências.');
  return saida;
}

async function gerarTextoCliente(empresaId, dados, { simularReferencias = false, aviso = null, semPedido = false } = {}) {
  const { keys, cfg } = aiConfigService.resolverKeysEOrdem(empresaId);
  // A IA seleciona índices; os números são inseridos pelo servidor.
  const numeroAtual = String(dados.chamado.numero || '');
  const analiseSemNumeros = String(dados.analise?.conteudo || '').replace(/(?<!\d)0\d{5}(?!\d)/g, n => n === numeroAtual ? n : '[referência omitida]');
  const dadosSemCitacoes = { ...dados, referencias: [], analise: { ...dados.analise, conteudo: analiseSemNumeros } };
  let entrada = _montarEntrada(dadosSemCitacoes);
  const candidatasSimuladas = simularReferencias && Array.isArray(dados.referencias) ? dados.referencias.slice(0, 5) : [];
  const instrucaoSelecao = candidatasSimuladas.length
    ? '\nInclua no JSON o campo indicesReferencias: lista de índices inteiros das pistas que você considerar úteis, ou [] se nenhuma ajudar. Use somente os índices fornecidos. Não escreva números de chamados no texto.' : '';
  const blocoSelecao = candidatasSimuladas.length
    ? `\n\nPistas para avaliar (relevância preliminar; selecione somente as úteis):\n${candidatasSimuladas.map((r, i) => `Índice ${i}: problema atual: ${r.trechoAtual}; histórico: ${r.trechoCandidato}${r.diferencas ? `; diferenças: ${r.diferencas}` : ''}${r.lacunas ? `; lacunas: ${r.lacunas}` : ''}${r.trechoProcedimento ? `; possível procedimento: ${r.trechoProcedimento}` : ''}${r.trechoResultado ? `; resultado registrado: ${r.trechoResultado}` : ''}`).join('\n')}` : '';
  // Chamado informado pelo cliente: a IA resume o histórico; o número é escrito pelo servidor.
  const refsCliente = Array.isArray(dados.referenciasCliente) ? dados.referenciasCliente : [];
  // Números que o próprio cliente escreveu (texto ou campo de referência): repeti-los não vaza
  // nada e nunca pode travar o retorno. Só o histórico depende de ser do mesmo cliente.
  const citadosCliente = numerosDeReferencia(dados.chamado).map(p => p.numero);
  const opcoesCliente = { clienteCitouChamado: citadosCliente.length > 0 };
  const instrucaoReferencia = refsCliente.length
    ? '\nO cliente informou chamado sobre o mesmo assunto (histórico na entrada). Inclua no JSON o campo "historicoReferencia": de 1 a 4 frases, falando com o cliente, sobre o que já foi feito nesse chamado e o resultado registrado, só com fatos do histórico fornecido; use "" se o histórico não ajudar. Use esse histórico também no texto principal para avançar a partir do ponto em que parou e não repetir pedidos já atendidos. Nunca escreva números de chamado, nem "chamado anterior" ou "outro chamado", no texto nem no historicoReferencia: o sistema escreve o cabeçalho com o número.' : '';
  // Versão anterior com decisão e texto divergentes (conferência de status).
  const blocoAviso = aviso ? `\n\nATENÇÃO: ${aviso}` : '';
  entrada += blocoSelecao + blocoAviso;
  const outrosClientes = nomesDeOutrosClientes(empresaId, dados.chamado.clienteId);
  let ultimoProblema = 'resposta da IA sem o formato esperado';
  // Versões recusadas vão para a auditoria (motivo de cada uma).
  const recusas = [];
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    const resultado = await aiProviderClient.chamarIA(keys, cfg, SYSTEM_PROMPT_CLIENTE + instrucaoSelecao + instrucaoReferencia + (semPedido ? INSTRUCAO_SEM_PEDIDO : ''), entrada, [], { maxTokens: 2000, timeoutMs: 90000 });
    const json = resultado.truncado ? null : _extrairJson(resultado.texto);
    if (json && json.novoUsuario !== null) {
      const itens = json.novoUsuario;
      const campos = Object.keys(CAMPOS_NOVO_USUARIO);
      if (!itens || campos.some(c => typeof itens[c] !== 'boolean')) {
        ultimoProblema = 'campo novoUsuario ausente ou incompleto';
        recusas.push(`Versão ${tentativa}: ${ultimoProblema}`);
        entrada += '\nInforme novoUsuario como null para outros assuntos ou com os cinco indicadores booleanos para novo usuário.';
        continue;
      }
      // A IA identifica os dados disponíveis. O servidor limita o pedido aos cinco itens.
      const cliente = !itens.empresaOuFilial && dados.chamado.clienteId
        ? clienteRepo.getClientePorId(empresaId, dados.chamado.clienteId) : null;
      const empresaIdentificada = !!(cliente?.nomeFantasia || cliente?.nome || '').trim();
      const faltam = campos.filter(c => !itens[c] && !(c === 'empresaOuFilial' && empresaIdentificada));
      const pedir = !semPedido && faltam.length > 0;
      const nomes = faltam.map(c => CAMPOS_NOVO_USUARIO[c]);
      json.decisao = pedir ? 'devolver' : 'responder';
      json.motivo = pedir ? 'Cadastro de usuário pendente de ' + nomes.join(', ')
        : semPedido ? 'Serviço direto para Nível 1.' : 'Cinco itens informados para cadastro de usuário.';
      const lista = nomes.length > 1 ? nomes.slice(0, -1).join(', ') + ' e ' + nomes.at(-1) : nomes[0];
      json.texto = pedir
        ? 'Para dar andamento à criação do usuário, informe apenas ' + lista +
          (faltam.includes('cpf') ? ' por um canal seguro.' : '.')
        : 'Recebemos a solicitação de criação de usuário. O analista de Nível 1 vai conferir o cadastro e as permissões antes de liberar o acesso.';
      json.historicoReferencia = '';
    }
    const textoIa = normalizarTextoSoftExpert(json?.texto);
    if (!json || !['responder', 'devolver'].includes(json.decisao) || !textoIa) {
      ultimoProblema = resultado.truncado ? 'resposta da IA cortada' : 'resposta da IA sem o formato esperado';
      recusas.push(`Versão ${tentativa}: ${ultimoProblema}`);
      continue;
    }
    // Serviço marcado para ir direto como IA-RESPONDIDO: pedido de informação nunca é aceito.
    if (semPedido && json.decisao !== 'responder') {
      ultimoProblema = 'pedido de informação num serviço marcado para ir direto como IA-RESPONDIDO';
      recusas.push(`Versão ${tentativa}: ${ultimoProblema}`);
      entrada = `${_montarEntrada(dadosSemCitacoes)}${blocoSelecao}${blocoAviso}\n\nATENÇÃO: a versão anterior foi recusada porque pediu informações ao cliente. Este chamado exige decisão "responder": escreva a orientação preliminar sem pedir nada ao cliente.`;
      continue;
    }
    const texto = padronizarAberturaEFecho(textoIa, json.decisao);
    if (texto.length > MAX_TEXTO_CLIENTE) {
      ultimoProblema = 'texto ao cliente longo demais';
      recusas.push(`Versão ${tentativa}: ${ultimoProblema}`);
      continue;
    }
    const links = (dados.fontes || []).map(x => x.url);
    const { bloqueios: problemas, avisos: avisosNumeros } = _separarAvisosDeNumero([...new Set([...verificarVazamento(json.texto, dados.chamado.numero, outrosClientes, links, citadosCliente, opcoesCliente), ...verificarVazamento(texto, dados.chamado.numero, outrosClientes, links, citadosCliente, opcoesCliente)])]);
    if (problemas.length) {
      ultimoProblema = `texto ao cliente ${problemas.join(', ')}`;
      recusas.push(`Versão ${tentativa}: ${ultimoProblema}`);
      entrada = `${_montarEntrada(dadosSemCitacoes)}${blocoSelecao}${blocoAviso}\n\nATENÇÃO: a versão anterior foi recusada porque ${problemas.join(', ')}. Reescreva sem isso.`;
      continue;
    }
    let textoFinal = texto, referenciasSelecionadas = [];
    if (candidatasSimuladas.length) {
      const indices = json.indicesReferencias === undefined ? [] : json.indicesReferencias;
      try {
        textoFinal = simularReferenciasNoRodape(texto, dados.chamado.numero, candidatasSimuladas, indices, { outrosClientes, linksPermitidos: (dados.fontes || []).map(x => x.url) });
        referenciasSelecionadas = indices.map(i => candidatasSimuladas[i].numero);
      } catch (_) { ultimoProblema = 'seleção de referências inválida'; recusas.push(`Versão ${tentativa}: ${ultimoProblema}`); continue; }
    }
    // Resumo do chamado informado pelo cliente: com problema, sai só o resumo (o texto segue).
    let referenciasCitadas = [];
    const historico = refsCliente.length ? normalizarTextoSoftExpert(json.historicoReferencia) : '';
    if (historico) {
      const { bloqueios: problemasHistorico, avisos: avisosHistorico } = _separarAvisosDeNumero(verificarVazamento(historico, dados.chamado.numero, outrosClientes, (dados.fontes || []).map(x => x.url), citadosCliente, opcoesCliente));
      if (!problemasHistorico.length) avisosNumeros.push(...avisosHistorico.filter(a => !avisosNumeros.includes(a)));
      const comResumo = _inserirAntesDaAssinatura(textoFinal, [`Sobre o chamado ${refsCliente.map(r => r.numero).join(', ')} que você informou:\n${historico}`]);
      if (problemasHistorico.length) recusas.push(`Versão ${tentativa}: resumo do chamado informado descartado (${problemasHistorico.join(', ')})`);
      else if (comResumo.length > MAX_TEXTO_CLIENTE) recusas.push(`Versão ${tentativa}: resumo do chamado informado descartado (texto longo demais)`);
      else { textoFinal = comResumo; referenciasCitadas = refsCliente.map(r => r.numero); }
    }
    return { decisao: json.decisao, novoUsuario: !!json.novoUsuario, motivo: _limitar(json.motivo, 500), texto: textoFinal, referenciasSelecionadas, referenciasCitadas, provider: resultado.provider, model: resultado.model, recusas, avisosNumeros };
  }
  throw Object.assign(new Error(`Texto ao cliente recusado: ${ultimoProblema}.`), { recusas });
}

const SYSTEM_PROMPT_STATUS = `Você confere o tipo de um texto de suporte que será enviado a um cliente. Leia SOMENTE o texto e responda SOMENTE com um JSON válido:
{"tipo": "orientacao" | "pedido_evidencias", "solicita_retorno": true | false, "motivo": "frase curta citando o trecho que decidiu"}

- "orientacao": o texto indica ao cliente uma solução, um contorno ou uma verificação técnica concreta para resolver ou diagnosticar o problema (rotina, parâmetro, cadastro, configuração, permissão ou passo específico a conferir ou ajustar), mesmo que também peça alguma informação adicional.
- "pedido_evidencias": o texto não traz solução, contorno nem verificação técnica concreta; seu objetivo principal é pedir ao cliente informações, evidências, mensagem de erro, prints, logs, exemplos ou detalhes para o atendimento poder avançar.

O encaminhamento de criação de usuário ao analista para conferir o cadastro e as permissões, sem pedir nada ao cliente, é "orientacao".

Marque solicita_retorno como true se houver pedido ao cliente de informações, documentos, evidências ou resposta, inclusive condicional, ou indicação de que se aguarda seu retorno. Verificação técnica sem pedido de envio não é pedido de retorno.

Pedir para o cliente observar ou informar algo ("verifique se aparece mensagem de erro", "nos envie o log", "informe se houve alteração recente") é pedido de evidências, não orientação. Hipóteses genéricas sem um passo concreto ("pode ser permissão ou configuração") também não são orientação.`;

/**
 * Conferência independente do status: classifica só o texto final, sem ver a
 * decisão de quem escreveu. Usada para não gravar IA-RESPONDIDO/IA-INFORMACAO
 * errado no SoftExpert.
 */
async function conferirStatus(empresaId, texto) {
  const { keys, cfg } = aiConfigService.resolverKeysEOrdem(empresaId);
  const resultado = await aiProviderClient.chamarIA(keys, cfg, SYSTEM_PROMPT_STATUS, `Texto que será enviado ao cliente:\n"""\n${texto}\n"""`, [], { maxTokens: 300, timeoutMs: 60000 });
  const json = resultado.truncado ? null : _extrairJson(resultado.texto);
  const decisao = { orientacao: 'responder', pedido_evidencias: 'devolver' }[json?.tipo];
  if (!decisao || typeof json.solicita_retorno !== 'boolean') throw new Error('A conferência do status não respondeu no formato esperado. Nada foi gravado.');
  return { decisao, solicitaRetorno: json.solicita_retorno, tipo: json.tipo, motivo: _limitar(json.motivo, 300), modelo: [resultado.provider, resultado.model].filter(Boolean).join(' · ') };
}

// Trilha de auditoria (tela "fluxo" do chamado). Falha ao registrar nunca
// interrompe o trabalho da Jaade.
// Lote da leitura em curso: chega a cada registro sem passar por todas as funções.
const _loteAtual = new AsyncLocalStorage();

// Perda da trava não é falha do SoftExpert: nada foi enviado, não conta
// tentativa e o chamado fica para a leitura que tem a trava. Os catch das
// chamadas SOAP repassam este erro em vez de tratá-lo como envio incerto.
class ErroPosse extends Error {}

function _verificarPosse() {
  const c = _loteAtual.getStore();
  if (c && !repo.renovarTrava(c.empresaId, c.fonteId, TRAVA_MS, c.dono)) {
    throw new ErroPosse('A leitura perdeu a posse da trava da Jaade; outra leitura segue com este chamado.');
  }
}

function _evento(exec, etapa, situacao, resumo, detalhes = null) {
  try {
    repo.registrarEvento(exec.id, exec.empresaId, { etapa, situacao, resumo, detalhes, loteId: _loteAtual.getStore()?.loteId ?? null });
  } catch (err) {
    console.error(`[IA Service] Jaade PA: auditoria do chamado ${exec.numeroChamado || exec.id}:`, err.message);
  }
}

// Erro como veio, para o ajuste técnico pela tela (mensagem, códigos e o
// início da pilha). Não carrega credencial: os erros do transporte SOAP não
// incluem cabeçalhos nem envelope.
function _erroTecnico(err, extra = {}) {
  if (!err) return undefined;
  const t = { mensagem: err.message, tipo: err.name !== 'Error' ? err.name : undefined, ...extra };
  for (const k of ['code', 'status', 'httpStatus', 'codigoTransporte', 'resultadoIndeterminado']) if (err[k] !== undefined) t[k] = err[k];
  if (err.stack) t.pilha = String(err.stack).split('\n').slice(1, 6).map(l => l.trim()).join('\n');
  return t;
}

// Só o que interessa da resposta do SoftExpert (nunca o envelope).
function _respostaSe(resposta) {
  const r = {};
  for (const k of ['Status', 'Code', 'Detail', 'RecordID', 'RecordKey', 'httpStatus']) if (resposta?.[k] !== undefined && resposta[k] !== '') r[k] = resposta[k];
  return r;
}

async function processarExecucao(cfg, fonte, exec) {
  const { empresaId } = cfg;
  if (!repo.marcarGerando(exec.id, exec.estado, exec.atualizadoEm)) return null;
  const tentativa = exec.tentativasGeracao + 1;
  const rotuloTentativa = `Tentativa ${tentativa}/${MAX_TENTATIVAS}`;
  // Etapa em curso: o erro vai para a atividade do fluxo onde aconteceu.
  let etapa = 'deteccao';
  const descartar = () => {
    _evento(exec, etapa, 'aviso', 'Descartado: a triagem atuou no chamado antes da Jaade (responsável definido ou posicionamento registrado).');
    return repo.atualizar(exec.id, {
      estado: 'descartado', motivo: 'A triagem atuou no chamado antes da Jaade (responsável definido ou posicionamento registrado).',
      motivoCodigo: 'triagem_atuou',
    });
  };
  try {
    if (!(await _aindaElegivel(empresaId, fonte.id, exec.numeroChamado))) return descartar();
    _evento(exec, 'deteccao', 'info', `${rotuloTentativa}: conferido no SoftExpert — segue em "${ATIVIDADE_JADE}", sem responsável e sem posicionamento.`);
    etapa = 'importacao';
    const chamado = await _importarChamado(empresaId, fonte.id, exec.numeroChamado);
    const { atendimento } = radarService.iniciarAnalise(empresaId, chamado.id, { preAnaliseAutomatica: false });
    repo.atualizar(exec.id, { chamadoId: chamado.id, atendimentoId: atendimento.id });
    _evento(exec, 'importacao', 'ok', `Chamado importado do SoftExpert: ${chamado.titulo || chamado.assunto || 'sem título'}`, {
      titulo: chamado.titulo, assunto: chamado.assunto, produto: chamado.produto, familia: chamado.familia, modulo: chamado.modulo, servico: chamado.servico,
      tipo: chamado.tipoChamadoFinal || chamado.tipoChamado,
      descricao: _limitar(chamado.descricao, 4000),
    });
    // Checagem antes da análise: serviço marcado na tela segue direto como IA-RESPONDIDO.
    const produto = _produtoServico(chamado.produto);
    const servicoDireto = produto && servicosResponder.servicoMarcado(chamado.servico, cfg[PRODUTOS_SERVICO[produto]]);
    if (servicoDireto) {
      _evento(exec, 'importacao', 'info', `${produto} — Serviço "${chamado.servico}" marcado para ir direto como IA-RESPONDIDO: sem pedido de informação ao cliente.`);
    }
    etapa = 'anexos';
    let falhaAnexos = null;
    await anexosSoftExpertService.sincronizarAnexosParaAtendimento(empresaId, chamado.id, atendimento.id).catch((err) => {
      falhaAnexos = err.message;
      console.error(`[IA Service] Jaade PA: cópia de anexos falhou (chamado ${chamado.numero}):`, err.message);
    });
    const anexos = anexoRepo.listarAnexos(empresaId, atendimento.id);
    const arquivos = anexos.map(a => a.nomeOriginal || a.nome || 'arquivo');
    // "Não tem anexos" só depois de conferir na origem (037618: o chamado tinha um ZIP não lido).
    const naoLidosOrigem = falhaAnexos ? null : await _anexosForaDaAnalise(empresaId, chamado, atendimento.id);
    const resumoAnexos = _resumoAnexos(anexos.length, naoLidosOrigem, falhaAnexos);
    _evento(exec, 'anexos', resumoAnexos.resultado, resumoAnexos.texto,
      arquivos.length || naoLidosOrigem?.length ? { arquivos: arquivos.length ? arquivos : undefined,
        anexosNaoLidos: naoLidosOrigem?.length ? naoLidosOrigem.map(a => `${a.nome}: ${MOTIVO_NAO_LIDO[a.motivo] || a.motivo}`) : undefined } : null);
    // Chamado informado pelo cliente (desligado por padrão). Falha aqui nunca
    // impede a análise: segue sem a referência e registra o motivo.
    let referenciasCliente = [];
    if (cfg.referenciaAtiva) {
      etapa = 'referencia';
      const r = await _chamadosDeReferencia(empresaId, fonte.id, chamado).catch((err) => ({ referencias: [], ignorados: [], falhaAtualizacao: err.message }));
      if (r) {
        referenciasCliente = r.referencias;
        const nums = (lista) => lista.map(x => x.numero).join(', ');
        _evento(exec, 'referencia', r.referencias.length ? (r.ignorados.length || r.falhaAtualizacao ? 'aviso' : 'ok') : 'aviso',
          r.referencias.length ? `Chamado de referência ${nums(r.referencias)} do mesmo cliente: histórico incluído na análise` : 'Nenhum chamado informado pôde ser usado',
          {
            referenciasIncluidas: r.referencias.length ? r.referencias.map(x => `${x.numero} — ${x.origem === 'campo' ? 'campo Chamado de referência' : 'citado no texto'} — ${x.chamado.titulo || x.chamado.assunto || 'sem título'} (${x.posicionamentos?.length || 0} posicionamento(s))`) : undefined,
            referenciasIgnoradas: r.ignorados.length ? r.ignorados.map(x => `${x.numero}: ${x.motivo}`) : undefined,
            falhaAtualizacao: r.falhaAtualizacao ? `Histórico não atualizado no SoftExpert, usada a base local: ${r.falhaAtualizacao}` : undefined,
          });
      }
    }
    etapa = 'analise';
    const inicioAnalise = Date.now();
    const analise = await _obterAnaliseTecnica(empresaId, atendimento.id, anexos, chamado.id, _textoAnalise(chamado, referenciasCliente, { semPedido: !!servicoDireto }));
    const fontes = fontesDaAnalise(empresaId, atendimento.id, analise.id);
    _evento(exec, 'analise', 'ok',
      `Análise técnica com pesquisa feita em ${Math.round((Date.now() - inicioAnalise) / 1000)} s e gravada no chat da Jaade IA — ${fontes.length ? `${fontes.length} página(s) oficial(is) lida(s)` : 'nenhuma página oficial lida'}`,
    { analise: _limitar(analise.conteudo, 8000), fontesOficiais: fontes.length ? fontes.map(x => `${x.titulo} — ${x.url}`) : undefined });
    etapa = 'retorno';
    // Suspensão deliberada em todos os modos, inclusive na simulação do ciclo.
    // Ensaios da montagem usam somente dados fictícios e não passam por aqui.
    const referencias = [];
    // Arquivos não lidos (desligado por padrão): a IA sabe quais são e o aviso é escrito pelo código.
    let arquivosNaoLidos = [];
    if (cfg.avisoArquivosAtivo) {
      arquivosNaoLidos = await _arquivosNaoLidos(empresaId, chamado.id, atendimento.id, anexos, analise.id).catch((err) => {
        console.error(`[IA Service] Jaade PA: conferência de arquivos não lidos falhou (chamado ${chamado.numero}):`, err.message);
        return [];
      });
    }
    // O status (IA-RESPONDIDO/IA-INFORMACAO) decide o caminho no SoftExpert e não
    // pode sair errado: uma segunda leitura, independente, classifica só o texto
    // final. Divergiu: reescreve só o texto uma vez (a análise é mantida); divergiu
    // de novo, nada é gravado e a tentativa conta (3 = alerta para a triagem).
    const nome = (d) => (d === 'devolver' ? 'pedido de evidências' : 'orientação');
    // Serviço direto: o status já é IA-RESPONDIDO e o texto pode só dizer o que o consultor fará. Aí a
    // conferência barra apenas pedido ao cliente (037620: "sem passo técnico" derrubava a tentativa).
    const divergiu = () => (servicoDireto && gerado.decisao === 'responder' ? conferencia.solicitaRetorno
      : conferencia.decisao !== gerado.decisao || (gerado.decisao === 'responder' && conferencia.solicitaRetorno));
    let gerado, conferencia, aviso = null;
    const divergencias = [];
    for (let versao = 1; versao <= 2; versao++) {
      gerado = await gerarTextoCliente(empresaId, { chamado, anexos, analise, fontes, referencias, referenciasCliente, arquivosNaoLidos }, { aviso, semPedido: !!servicoDireto });
      conferencia = await conferirStatus(empresaId, gerado.texto);
      if (!divergiu()) break;
      divergencias.push(`Versão ${versao}: escrita como ${nome(gerado.decisao)}, lida como ${nome(conferencia.decisao)}${conferencia.solicitaRetorno && gerado.decisao === 'responder' ? ' com pedido de retorno ao cliente' : ''} (${conferencia.motivo})`);
      aviso = `a versão anterior foi marcada como "${gerado.decisao}", mas o texto foi lido como ${nome(conferencia.decisao)}. Escolha o tipo de conteúdo pela análise e mantenha decisão e texto coerentes. Na orientação, não faça pedidos de informações ou retorno ao cliente.`;
    }
    if (divergiu()) {
      throw Object.assign(new Error(`Status não confirmado: decisão e texto divergiram nas 2 versões (${divergencias.at(-1)}). Nada foi gravado.`),
        { recusas: [...gerado.recusas, ...divergencias] });
    }
    const recusas = [...gerado.recusas, ...divergencias];
    // Nunca publique pedido de evidências com status de atendimento.
    if (gerado.decisao === 'devolver' && !cfg.devolucaoAtiva) throw new Error('Pedido de informação desativado: o retorno exige evidências e não pode ser enviado como IA-RESPONDIDO.');
    const devolver = gerado.decisao === 'devolver' && cfg.devolucaoAtiva;
    const motivo = gerado.motivo;
    // Depois da conferência de status: o aviso de arquivos não muda a decisão.
    // No cadastro de usuário, a conferência dos arquivos fica com o analista.
    const secaoArquivos = gerado.novoUsuario ? '' : secaoArquivosNaoLidos(arquivosNaoLidos);
    const comArquivos = secaoArquivos ? _inserirAntesDaAssinatura(gerado.texto, [secaoArquivos]) : gerado.texto;
    const textoFinal = comArquivos.length <= MAX_TEXTO_CLIENTE ? comArquivos : gerado.texto;
    if (textoFinal !== comArquivos) recusas.push('Aviso de arquivos não lidos descartado (texto longo demais)');
    _evento(exec, 'retorno', recusas.length ? 'aviso' : 'ok',
      `Retorno ao cliente escrito — status: ${devolver ? 'pedido de informação (IA-INFORMACAO)' : 'respondido (IA-RESPONDIDO)'}, conferido${recusas.length ? ` (${recusas.length} versão(ões) recusada(s) antes)` : ''}`,
      { regraSemPedido: 1, servicoDireto: servicoDireto ? `${chamado.servico} — marcado para ir direto como IA-RESPONDIDO` : undefined, decisao: devolver ? 'Pedido de informação (IA-INFORMACAO)' : 'Respondido (IA-RESPONDIDO)', motivo, conferenciaStatus: `${conferencia.tipo} — ${conferencia.motivo} (${conferencia.modelo})`, referenciasAutorizadas: referencias.map(r => r.numero), referenciasSelecionadas: gerado.referenciasSelecionadas,
        referenciasCliente: gerado.referenciasCitadas?.length ? gerado.referenciasCitadas : undefined,
        avisosNumeros: gerado.avisosNumeros?.length ? gerado.avisosNumeros : undefined,
        arquivosNaoLidos: arquivosNaoLidos.length ? arquivosNaoLidos.map(a => `${a.nome}: ${_orientacaoArquivo(a)}`) : undefined, modelo: [gerado.provider, gerado.model].filter(Boolean).join(' · '),
        recusas: recusas.length ? recusas : undefined, texto: textoFinal });
    if (!(await _aindaElegivel(empresaId, fonte.id, exec.numeroChamado))) return descartar();
    if (cfg.modo !== 'publicar') _evento(exec, 'envio', 'info', 'Modo Simulação: o retorno não foi enviado ao SoftExpert.');
    return repo.atualizar(exec.id, {
      estado: cfg.modo === 'publicar' ? 'pronto' : 'simulado', decisao: devolver ? 'devolver' : 'responder', motivo,
      textoCliente: textoFinal, mensagemAnaliseId: analise?.id ?? null, geradoEm: new Date().toISOString(), ultimoErro: null, alerta: false,
    });
  } catch (err) {
    if (err.adiar) {
      _evento(exec, etapa, 'aviso', `Adiado para o próximo ciclo: ${err.message}`);
      repo.devolverTentativaGeracao(exec.id);
      return repo.atualizar(exec.id, { estado: 'detectado', ultimoErro: err.message });
    }
    const esgotou = tentativa >= MAX_TENTATIVAS;
    _evento(exec, etapa, 'erro', `${rotuloTentativa} falhou: ${err.message}${esgotou ? ' — tentativas esgotadas, chamado deixado para a triagem.' : ' — nova tentativa no próximo ciclo.'}`,
      { recusas: err.recusas?.length ? err.recusas : undefined, erroTecnico: _erroTecnico(err, { etapa }) });
    console.error(`[IA Service] Jaade PA: chamado ${exec.numeroChamado}, tentativa ${tentativa}:`, err.message);
    return repo.atualizar(exec.id, { estado: esgotou ? 'falha' : 'detectado', ultimoErro: err.message, alerta: esgotou });
  }
}

// ── Fases 2 e 3: envio ao SoftExpert ──────────────────────────────────────

async function situacaoNaOrigem(empresaId, fonteId, numero) {
  const rows = await agenteLocalService.executarSelectNaFonte(empresaId, fonteId, { sql: SQL_SITUACAO, params: { numero: String(numero) }, limit: 50 });
  if (!rows.length) return null;
  const r = rows[0];
  return {
    aberto: String(r.PROC_STATUS) === '1',
    modelo: r.MODELO_PA, texto4: String(r.TEXTO4_PA || '').trim(), paExecutada: Number(r.PA_EXECUTADA) > 0,
    comResponsavel: Number(r.COM_RESP) > 0,
    posicionamentosJade: Number(r.POS_JADE) || 0,
    posicionamentosOutros: Number(r.POS_OUTROS) || 0,
    ativas: new Set(rows.map(x => x.ATIVA).filter(Boolean).map(String)),
    // Cabeçalho do chamado (DYNITSM) que o formulário copia para a grade.
    cabecalho: { empresa: r.CAB_EMPRESA ?? null, colaborador: r.CAB_COLABORADOR ?? null, assunto: r.CAB_ASSUNTO ?? null, email: r.CAB_EMAIL ?? null, emailCopia: r.CAB_EMAIL_COPIA ?? null },
  };
}

function _triagemAtuou(s) {
  return !s || s.modelo !== soapClient.ABERTURA_CHAMADO.processId || !s.aberto || !s.ativas.has(ATIVIDADE_JADE) || s.comResponsavel || s.posicionamentosOutros > 0;
}

async function _usuarioJade(empresaId, fonteId, cdUser) {
  if (!cdUser) throw new Error('Informe o código do usuário da Jaade no SoftExpert.');
  const [u] = await agenteLocalService.executarSelectNaFonte(empresaId, fonteId, { sql: SQL_USUARIO_JADE, params: { cdUser: String(cdUser) }, limit: 2 });
  if (!u) throw new Error(`Usuário ${cdUser} não encontrado no SoftExpert.`);
  if (String(u.FGUSERENABLED) !== '1') throw new Error(`Usuário ${cdUser} está desabilitado no SoftExpert.`);
  if (!String(u.NMUSER || '').trim() || !String(u.IDUSER || '').trim()) throw new Error(`Usuário ${cdUser} sem nome ou matrícula no SoftExpert.`);
  return { codigo: String(u.CDUSER), nome: String(u.NMUSER).trim(), matricula: String(u.IDUSER).trim() };
}

// Mesmo contrato de escrita dos analistas: a Jaade precisa estar autorizada
// em autoria.analistas do arquivo SVC_SOFTEXPERT_RETORNO_CONFIG.
function _contratoEscrita(empresaId, fonteId, cdUser) {
  const config = retornoConfig.resolver({ empresaId, fonteId, consultor: { idSoftexpert: String(cdUser) } });
  if (!config.disponivel) throw new Error(`Escrita no SoftExpert indisponível para a Jaade (usuário ${cdUser}): ${config.motivo}`);
  const { contrato } = config;
  if (contrato.mainEntityId.toLowerCase() !== 'itsm' || contrato.childRelationshipId.toLowerCase() !== 'relagridregistr') {
    throw new Error('O contrato de escrita não aponta para a grade de posicionamentos do ITSM.');
  }
  // Caminho Antigo/Novo decidido uma vez por operação (abrir e executar o workflow usam o mesmo).
  return { ...config, transporte: { ...config.transporte, modo: require('../../../IAHUB/backend/central-apis/chaves').modoAtual('svc-jaade-pa', empresaId) } };
}

function _horaMeiaHora(data) {
  const minutos = data.getHours() * 60 + (data.getMinutes() >= 30 ? 30 : 0);
  return `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
}

/**
 * Atributos da grade: os campos fechados com o usuário (2026-11-19) e zero horas
 * apontadas. Os mesmos vão ao formulário do workflow da Jaade (DYNITSM02IAPA).
 */
function montarAtributosPosicionamento({ contrato, chamado, jade, texto, decisao, cabecalho = {}, instante = new Date() }) {
  if (!STATUS_DECISAO[decisao]) throw new Error('Decisão da Jaade ausente: sem ela o SoftExpert não sabe o caminho do chamado.');
  const hora = _horaMeiaHora(instante);
  const desejados = {
    DESCRICAO: texto,
    SITUACAOCHAMADO: 'Primeiro Atendimento',
    TIPOPOSICIONAME: 'N',
    AGUARDANRETORNO: 'RETORNO - ATENDENTE',
  };
  if (contrato.campos.HORAINI || contrato.campos.HORAFIM) Object.assign(desejados, { HORAINI: hora, HORAFIM: hora, HORAINT: '00:00' });
  const campos = {};
  for (const [alias, valor] of Object.entries(desejados)) {
    const campo = contrato.campos[alias];
    if ((campo && !campo.calculado) || ['HORAINI', 'HORAFIM', 'HORAINT'].includes(alias)) campos[alias] = valor;
  }
  const atributos = retornoConfig.mapearCampos(campos, contrato, {
    chamado: { numero: chamado.numero, oidOrigem: chamado.oidOrigem }, consultor: { idSoftexpert: jade.codigo }, instante: instante.toISOString(),
  });
  const PREENCHIDOS = ['cduserana', 'analistaj2a', 'texto4', 'chamado', 'dataatual', 'horaatual', 'empresa', 'colabcliente', 'assunto'];
  for (const id of Object.keys(atributos)) if (PREENCHIDOS.includes(id.toLowerCase())) delete atributos[id];
  atributos.cduserana = jade.codigo;
  atributos.analistaj2a = jade.nome;
  atributos.texto4 = STATUS_DECISAO[decisao];
  // Campos que o formulário preenche sozinho quando o registro é feito pela tela
  // (vinham vazios pela API, chamado 037058; conferido contra registros do Edson):
  // CHAMADO = IDPROCESS; Data e Hora = momento da integração, no fuso do
  // servidor como HORAINI (API wf_ws: data YYYY-MM-DD, hora HH:MM); Empresa,
  // Colaborador e Assunto = cabeçalho do chamado (DYNITSM DP, NMSOLICITANTE, TEXTO31).
  const p2 = (n) => String(n).padStart(2, '0');
  atributos.chamado = String(chamado.numero);
  atributos.dataatual = `${instante.getFullYear()}-${p2(instante.getMonth() + 1)}-${p2(instante.getDate())}`;
  atributos.horaatual = `${p2(instante.getHours())}:${p2(instante.getMinutes())}`;
  for (const [id, valor] of [['empresa', cabecalho.empresa], ['colabcliente', cabecalho.colaborador], ['assunto', cabecalho.assunto]]) {
    if (String(valor ?? '').trim()) atributos[id] = String(valor).trim();
  }
  return atributos;
}

function _falhaDefinitiva(exec, motivo, etapa) {
  _evento(exec, etapa, 'erro', `${motivo} Chamado deixado para a triagem.`);
  return repo.atualizar(exec.id, { estado: 'falha', ultimoErro: `${motivo} Chamado deixado para a triagem.`, alerta: true });
}

async function _publicar(cfg, fonte, exec) {
  const { empresaId } = cfg;
  const s = await situacaoNaOrigem(empresaId, fonte.id, exec.numeroChamado);
  if (s?.posicionamentosJade > 0) {
    // Envio anterior confirmado na origem (inclusive um "não confirmado" que tinha entrado).
    _evento(exec, 'envio', 'ok', 'Conferido no SoftExpert: o posicionamento da Jaade está na grade do chamado.');
    // Próximo passo: o workflow da Jaade (abre ou continua de onde parou).
    return repo.atualizar(exec.id, { estado: 'devolvendo', publicadoEm: exec.publicadoEm || new Date().toISOString(), ultimoErro: null, alerta: false });
  }
  if (exec.tentativasPublicacao >= MAX_TENTATIVAS) return _falhaDefinitiva(exec, 'O SoftExpert não confirmou o posicionamento após 3 tentativas.', 'envio');
  if (_triagemAtuou(s)) {
    _evento(exec, 'envio', 'aviso', 'Descartado: a triagem atuou no chamado antes do envio da Jaade. Nada foi gravado.');
    return repo.atualizar(exec.id, { estado: 'descartado', motivo: 'A triagem atuou no chamado antes do envio da Jaade.', motivoCodigo: 'triagem_atuou', alerta: false });
  }
  if (exec.estado === 'pronto' && Date.now() - Date.parse(exec.geradoEm || 0) > MAX_IDADE_ENVIO_MS) {
    _evento(exec, 'envio', 'aviso', 'Descartado: texto gerado há mais de 4 horas, não enviado para não chegar desatualizado ao cliente.');
    return repo.atualizar(exec.id, { estado: 'descartado', motivo: 'Texto gerado há mais de 4 horas; não foi enviado para não chegar desatualizado ao cliente.', motivoCodigo: 'texto_vencido', alerta: false });
  }
  const tentativaEnvio = `Tentativa ${exec.tentativasPublicacao + 1}/${MAX_TENTATIVAS}`;
  const chamado = chamadoRepo.getChamadoPorNumero(empresaId, exec.numeroChamado, 'softexpert', { exigirUnico: true });
  if (!chamado) throw new Error('Chamado não encontrado na base local.');
  if (chamado.fonteId !== fonte.id || (exec.chamadoId && chamado.id !== exec.chamadoId)) return _falhaDefinitiva(exec, 'A identidade do chamado mudou antes do envio.', 'envio');
  const fontes = fontesDaAnalise(empresaId, exec.atendimentoId, exec.mensagemAnaliseId);
  const textoCliente = String(exec.textoCliente || '');
  // Textos preparados antes desta regra precisam de nova conferência antes do envio.
  if (exec.decisao === 'responder') {
    const eventos = repo.listarEventos(empresaId, exec.id);
    const validado = eventos.some(e => e.etapa === 'retorno' && e.detalhes?.regraSemPedido === 1 && e.detalhes.decisao === 'Respondido (IA-RESPONDIDO)' && e.detalhes.texto === textoCliente);
    if (!validado) {
      const conferencia = await conferirStatus(empresaId, textoCliente);
      if (conferencia.decisao !== 'responder' || conferencia.solicitaRetorno) return _falhaDefinitiva(exec, 'Retorno pendente contém pedido ao cliente ou não foi confirmado como orientação.', 'envio');
    }
  }
  // Retornos anteriormente enfileirados com qualquer bloco de referências
  // devem ser bloqueados também quando o número antes estava autorizado.
  if (textoCliente.includes(CABECALHO_REFERENCIAS) || /referências para consulta:/i.test(textoCliente)) return _falhaDefinitiva(exec, 'Citação automática de histórico suspensa.', 'envio');
  // Chamado informado pelo cliente: o número que o servidor registrou junto deste mesmo texto
  // e os que o próprio cliente escreveu no chamado (repeti-los não vaza nada).
  const eventoRetorno = repo.listarEventos(empresaId, exec.id).filter(e => e.etapa === 'retorno' && e.detalhes?.texto === textoCliente).at(-1);
  const citadosCliente = numerosDeReferencia(chamado).map(p => p.numero);
  const numerosCliente = [...new Set([...(eventoRetorno?.detalhes?.referenciasCliente || []).map(String), ...citadosCliente])].filter(n => /^0\d{5}$/.test(n));
  const { bloqueios: problemas } = _separarAvisosDeNumero(verificarVazamento(textoCliente, chamado.numero, nomesDeOutrosClientes(empresaId, chamado.clienteId), fontes.map(f => f.url), numerosCliente, { clienteCitouChamado: citadosCliente.length > 0 }));
  if (problemas.length) return _falhaDefinitiva(exec, 'O retorno contém referência não autorizada ou não verificável.', 'envio');
  const jade = await _usuarioJade(empresaId, fonte.id, cfg.usuarioSoftexpert);
  const config = _contratoEscrita(empresaId, fonte.id, jade.codigo);
  const atributos = montarAtributosPosicionamento({ contrato: config.contrato, chamado, jade, texto: exec.textoCliente, decisao: exec.decisao, cabecalho: s?.cabecalho });
  const xml = soapClient.montarInclusaoGrid({ workflowId: exec.numeroChamado, mainEntityId: config.contrato.mainEntityId, childRelationshipId: config.contrato.childRelationshipId, campos: atributos });
  _verificarPosse();
  if (!repo.contarTentativa(exec.id, 'publicacao', 'publicando', { estadoAnterior: exec.estado, tentativasAnteriores: exec.tentativasPublicacao })) return null;
  const gravado = { usuario: `${jade.nome} (CDUSER ${jade.codigo}, matrícula ${jade.matricula})`, campos: atributos };
  let resposta;
  try {
    resposta = await soapClient.enviarOperacao({ ...config.transporte, rotina: 'svc-jaade-pa', empresaId, xml, operacao: 'newChildEntityRecord' });
  } catch (err) {
    _evento(exec, 'envio', 'erro', `${tentativaEnvio}: o SoftExpert não confirmou a gravação (${err.message}). Será conferido no próximo ciclo antes de qualquer reenvio.`,
      { ...gravado, resposta: _respostaSe({ httpStatus: err.httpStatus, Detail: err.codigoTransporte }), erroTecnico: _erroTecnico(err, { operacao: 'newChildEntityRecord' }) });
    return repo.atualizar(exec.id, { ultimoErro: 'Envio do posicionamento não confirmado; será conferido no próximo ciclo antes de qualquer reenvio.' });
  }
  if (resposta.Status !== 'SUCCESS' || resposta.Code !== '1') {
    _evento(exec, 'envio', 'erro', `${tentativaEnvio}: o SoftExpert recusou o posicionamento — ${resposta.Detail || resposta.Code}`,
      { ...gravado, resposta: _respostaSe(resposta), erroTecnico: { mensagem: resposta.Detail || 'Recusa sem detalhe', operacao: 'newChildEntityRecord', status: resposta.Status, code: resposta.Code } });
    return repo.atualizar(exec.id, { ultimoErro: `O SoftExpert recusou o posicionamento: ${resposta.Detail || resposta.Code}` });
  }
  _evento(exec, 'envio', 'ok', 'Posicionamento gravado na grade do chamado no SoftExpert', { ...gravado, resposta: _respostaSe(resposta) });
  return repo.atualizar(exec.id, { estado: 'devolvendo', publicadoEm: new Date().toISOString(), ultimoErro: null, alerta: false });
}

// Localizar o auxiliar pelo título evita repetir notificações após perda da resposta.
async function _encaminhar(cfg, fonte, exec) {
  const { empresaId } = cfg;
  const { processId, activityId, actionSequence } = soapClient.WORKFLOW_JADE;
  const titulo = tituloWorkflowJade(exec);
  if (exec.devolvidoEm || ['auxiliar_confirmado', 'pa_enviado'].includes(exec.motivoCodigo)) return _movimentarPa(cfg, fonte, exec);
  const concluir = (workflowId, resumo, detalhes = {}) => {
    _evento(exec, 'workflow', 'ok', resumo, { workflow: workflowId, ...detalhes });
    _verificarPosse();
    const pendente = repo.confirmarAuxiliar(exec.id);
    return pendente && _movimentarPa(cfg, fonte, pendente);
  };
  const [existente] = await agenteLocalService.executarSelectNaFonte(empresaId, fonte.id, {
    sql: SQL_WORKFLOW_JADE, params: { processo: processId, atividade: activityId, titulo }, limit: 1,
  });
  let workflowId = existente ? String(existente.IDPROCESS) : null;
  if (existente && Number(existente.ATV01_EXECUTADA) > 0 && Number(existente.ATV01_ATIVA) === 0) {
    return concluir(workflowId, `Conferido no SoftExpert: o workflow da Jaade ${workflowId} já foi executado.`);
  }
  // Sem o SoftExpert confirmar em 4 h da gravação na grade, não aciona mais: o
  // cliente receberia um retorno desatualizado (vale também para as execuções
  // que ficaram em "devolvendo" no fluxo antigo da ação 1).
  if (exec.publicadoEm && Date.now() - Date.parse(exec.publicadoEm) > MAX_IDADE_ENVIO_MS) {
    return _falhaDefinitiva(exec, `O workflow da Jaade não foi confirmado em até 4 horas da gravação na grade${workflowId ? ` (instância ${workflowId})` : ''}; não é mais acionado, para o cliente não receber retorno desatualizado.`, 'workflow');
  }
  if (existente && Number(existente.ATV01_ATIVA) < 1) {
    const espera = `Workflow da Jaade ${workflowId} aberto, mas a ${activityId} ainda não está ativa nem executada; conferido de novo no próximo ciclo (até 4 horas da gravação).`;
    // Registra uma vez só, não a cada ciclo de espera.
    if (exec.ultimoErro !== espera) _evento(exec, 'workflow', 'aviso', espera);
    return repo.atualizar(exec.id, { ultimoErro: espera, alerta: true });
  }
  let s = null;
  if (!workflowId) {
    s = await situacaoNaOrigem(empresaId, fonte.id, exec.numeroChamado);
    if (_triagemAtuou(s)) {
      _evento(exec, 'workflow', 'aviso', 'Workflow da Jaade não aberto: a triagem atuou no chamado depois da gravação na grade. O retorno fica na grade.');
      return repo.atualizar(exec.id, { estado: 'publicado', alerta: false });
    }
  }
  if (exec.tentativasDevolucao >= MAX_TENTATIVAS) {
    return _falhaDefinitiva(exec, 'O SoftExpert não confirmou o workflow da Jaade após 3 tentativas; o retorno está na grade, mas o SoftExpert não foi acionado (sem e-mail ao cliente).', 'workflow');
  }
  const tentativa = `Tentativa ${exec.tentativasDevolucao + 1}/${MAX_TENTATIVAS}`;
  const jade = await _usuarioJade(empresaId, fonte.id, cfg.usuarioSoftexpert);
  const config = _contratoEscrita(empresaId, fonte.id, jade.codigo);
  let xmlAbertura = null;
  let campos = null;
  if (!workflowId) {
    const chamado = chamadoRepo.getChamadoPorNumero(empresaId, exec.numeroChamado, 'softexpert', { exigirUnico: true });
    if (!chamado) throw new Error('Chamado não encontrado na base local.');
    campos = montarAtributosPosicionamento({ contrato: config.contrato, chamado, jade, texto: exec.textoCliente, decisao: exec.decisao, cabecalho: s?.cabecalho });
    // E-mails do chamado (DYNITSM EMAIL e TEXTO32): só o workflow tem esses campos —
    // é por eles que o SoftExpert manda o retorno ao cliente (pedido do usuário, 2026-11-23).
    for (const [id, valor] of [['email', s?.cabecalho?.email], ['texto32', s?.cabecalho?.emailCopia]]) {
      if (String(valor ?? '').trim()) campos[id] = String(valor).trim();
    }
    xmlAbertura = soapClient.montarAberturaWorkflowJade({ titulo, userId: jade.matricula, campos });
  }
  _verificarPosse();
  if (!repo.contarTentativa(exec.id, 'devolucao', 'devolvendo', { estadoAnterior: exec.estado, tentativasAnteriores: exec.tentativasDevolucao })) return null;
  const usuario = `${jade.nome} (matrícula ${jade.matricula})`;
  const falhou = (resumo, detalhes, ultimoErro) => {
    _evento(exec, 'workflow', 'erro', `${tentativa}: ${resumo}`, detalhes);
    return repo.atualizar(exec.id, { ultimoErro });
  };
  let resposta;
  if (!workflowId) {
    const abertura = { usuario, processo: processId, titulo, status: STATUS_DECISAO[exec.decisao], campos };
    try {
      resposta = await soapClient.enviarOperacao({ ...config.transporte, rotina: 'svc-jaade-pa', empresaId: exec.empresaId, xml: xmlAbertura, operacao: 'newWorkflowEditData' });
    } catch (err) {
      return falhou(`o SoftExpert não confirmou a abertura do workflow da Jaade (${err.message}). Será conferido no próximo ciclo antes de abrir outro.`,
        { ...abertura, resposta: _respostaSe({ httpStatus: err.httpStatus, Detail: err.codigoTransporte }), erroTecnico: _erroTecnico(err, { operacao: 'newWorkflowEditData' }) },
        'Abertura do workflow da Jaade não confirmada; será conferida no próximo ciclo.');
    }
    if (resposta.Status !== 'SUCCESS' || resposta.Code !== '1' || !String(resposta.RecordID || '').trim()) {
      return falhou(`o SoftExpert recusou a abertura do workflow da Jaade — ${resposta.Detail || resposta.Code}`,
        { ...abertura, resposta: _respostaSe(resposta), erroTecnico: { mensagem: resposta.Detail || 'Recusa sem detalhe', operacao: 'newWorkflowEditData', status: resposta.Status, code: resposta.Code } },
        `O SoftExpert recusou a abertura do workflow da Jaade: ${resposta.Detail || resposta.Code}`);
    }
    workflowId = String(resposta.RecordID).trim();
    _evento(exec, 'workflow', 'info', `Workflow da Jaade ${workflowId} aberto no SoftExpert (${processId}) com o status ${STATUS_DECISAO[exec.decisao]}.`,
      { ...abertura, workflow: workflowId, resposta: _respostaSe(resposta) });
  }
  const movimento = { usuario, workflow: workflowId, atividade: activityId, acao: actionSequence };
  try {
    // Entre abrir o workflow e executá-lo: se a trava mudou de dono, quem a
    // tem acha este workflow pelo título e executa a ATV-01 (nunca abre outro).
    _verificarPosse();
    resposta = await soapClient.enviarOperacao({ ...config.transporte, rotina: 'svc-jaade-pa', empresaId: exec.empresaId, xml: soapClient.montarExecucaoWorkflowJade({ workflowId, userId: jade.matricula }), operacao: 'executeActivity' });
  } catch (err) {
    if (err instanceof ErroPosse) throw err;
    return falhou(`o SoftExpert não confirmou a execução da ${activityId} no workflow da Jaade ${workflowId} (${err.message}). Será conferida no próximo ciclo.`,
      { ...movimento, resposta: _respostaSe({ httpStatus: err.httpStatus, Detail: err.codigoTransporte }), erroTecnico: _erroTecnico(err, { operacao: 'executeActivity' }) },
      'Execução do workflow da Jaade não confirmada; será conferida no próximo ciclo.');
  }
  if (resposta.Status !== 'SUCCESS' || resposta.Code !== '1') {
    return falhou(`o SoftExpert recusou a execução da ${activityId} no workflow da Jaade ${workflowId} — ${resposta.Detail || resposta.Code}`,
      { ...movimento, resposta: _respostaSe(resposta), erroTecnico: { mensagem: resposta.Detail || 'Recusa sem detalhe', operacao: 'executeActivity', status: resposta.Status, code: resposta.Code } },
      `O SoftExpert recusou a execução do workflow da Jaade: ${resposta.Detail || resposta.Code}`);
  }
  return concluir(workflowId, `Workflow da Jaade ${workflowId} executado com o status ${STATUS_DECISAO[exec.decisao]}.`,
    { ...movimento, resposta: _respostaSe(resposta) });
}

// O auxiliar já foi confirmado. Depois de um timeout, conferir sem repetir o envio.
async function _movimentarPa(cfg, fonte, exec) {
  const workflowId = exec.numeroChamado;
  const concluir = (resumo, detalhes) => {
    _evento(exec, 'workflow', 'ok', resumo, { workflow: workflowId, atividade: ATIVIDADE_JADE, ...detalhes });
    return repo.atualizar(exec.id, { estado: 'devolvido', motivoCodigo: null, devolvidoEm: new Date().toISOString(), ultimoErro: null, alerta: false });
  };
  const enviado = exec.motivoCodigo === 'pa_enviado' || !!exec.devolvidoEm;
  const jade = enviado ? null : await _usuarioJade(cfg.empresaId, fonte.id, cfg.usuarioSoftexpert);
  const s = await situacaoNaOrigem(cfg.empresaId, fonte.id, workflowId);
  _verificarPosse();
  if (!s || s.modelo !== soapClient.ABERTURA_CHAMADO.processId) {
    throw new Error('Não foi possível confirmar o chamado no ITSM-02.');
  }
  if (enviado) {
    if (s.paExecutada && !s.ativas.has(ATIVIDADE_JADE)) return concluir('ATV-JAADE executada, conforme conferência no ITSM-02.');
    return _falhaDefinitiva(exec, 'Execução da ATV-JAADE não confirmada. Conferir o chamado antes de repetir a ação.', 'workflow');
  }
  if (_triagemAtuou(s)) {
    _evento(exec, 'workflow', 'aviso', 'Auxiliar concluído. Chamado assumido, com outro posicionamento ou fora da ATV-JAADE. Nenhuma ação no ITSM-02.');
    return repo.atualizar(exec.id, { estado: 'publicado', motivoCodigo: null, alerta: false });
  }
  if (s.posicionamentosJade !== 1 || !s.texto4 || s.texto4 !== STATUS_DECISAO[exec.decisao]) {
    return _falhaDefinitiva(exec, 'Posicionamento ausente, ambíguo ou TEXTO4 divergente. ATV-JAADE não movimentada.', 'workflow');
  }
  if (Date.now() - Date.parse(exec.publicadoEm) > MAX_IDADE_ENVIO_MS) {
    return _falhaDefinitiva(exec, 'Prazo de 4 horas excedido para movimentar a ATV-JAADE.', 'workflow');
  }
  const config = _contratoEscrita(cfg.empresaId, fonte.id, jade.codigo);
  const { acao, xml } = soapClient.montarExecucaoPa({ workflowId, userId: jade.matricula, texto4: s.texto4 });
  const detalhes = { processo: s.modelo, workflow: workflowId, atividade: ATIVIDADE_JADE, acao, texto4: s.texto4 };
  _verificarPosse();
  if (!repo.reservarMovimentoPa(exec.id)) return null;
  let resposta;
  try {
    resposta = await soapClient.enviarOperacao({ ...config.transporte, rotina: 'svc-jaade-pa', empresaId: cfg.empresaId, xml, operacao: 'executeActivity' });
  } catch (err) {
    const mensagem = 'Resposta da ATV-JAADE não confirmada. A próxima leitura conferirá o ITSM-02 sem repetir o envio.';
    _evento(exec, 'workflow', 'erro', mensagem, { ...detalhes, erroTecnico: _erroTecnico(err, { operacao: 'executeActivity' }) });
    return repo.atualizar(exec.id, { ultimoErro: mensagem, alerta: true });
  }
  detalhes.resposta = _respostaSe(resposta);
  if (resposta.Status !== 'SUCCESS' || resposta.Code !== '1') {
    _evento(exec, 'workflow', 'erro', 'Recusa da ATV-JAADE no ITSM-02.', detalhes);
    return _falhaDefinitiva(exec, `O SoftExpert recusou a ação ${acao} da ATV-JAADE (${resposta.Detail || resposta.Code}).`, 'workflow');
  }
  return concluir(`ATV-JAADE executada no ITSM-02 com a sequência ${acao} (${s.texto4}).`, detalhes);
}

const NOMES_ATIVIDADE = { 'ATV-02': 'Primeiro Atendimento', 'ATV-06': 'Retorno do Usuário' };

/**
 * Última atividade do fluxo de auditoria: onde o chamado original ficou no
 * SoftExpert depois da Jaade. Apenas registra a situação observada.
 */
async function _registrarSituacaoFinal(cfg, fonte, exec) {
  try {
    const s = await situacaoNaOrigem(cfg.empresaId, fonte.id, exec.numeroChamado);
    if (!s) return _evento(exec, 'situacao', 'erro', 'O chamado não foi encontrado no SoftExpert na conferência final.');
    const nome = (id) => (id === ATIVIDADE_JADE ? `"${id}"` : `${id}${NOMES_ATIVIDADE[id] ? ` ${NOMES_ATIVIDADE[id]}` : ''}`);
    const onde = s.ativas.size ? [...s.ativas].map(nome).join(', ') : (s.aberto ? 'nenhuma atividade ativa' : 'chamado encerrado');
    _evento(exec, 'situacao', 'ok',
      exec.estado === 'devolvido' ? `Chamado em ${onde} (ATV-JAADE acionada com ${STATUS_DECISAO[exec.decisao]}).` : `Chamado em ${onde}, com a triagem.`,
      {
        atividadeAtual: onde,
        posicionamentoJade: s.posicionamentosJade > 0 ? `encontrado na grade (${s.posicionamentosJade})` : 'não encontrado na grade',
        responsavel: s.comResponsavel ? 'definido' : 'sem responsável',
      });
  } catch (err) {
    _evento(exec, 'situacao', 'erro', `Não foi possível conferir a atividade atual no SoftExpert: ${err.message}`, { erroTecnico: _erroTecnico(err, { operacao: 'consulta SQL (Agente Local)' }) });
  }
}

async function enviarExecucao(cfg, fonte, exec) {
  try {
    const atual = exec.estado === 'devolvendo' ? exec : await _publicar(cfg, fonte, exec);
    const final = atual?.estado === 'devolvendo' ? await _encaminhar(cfg, fonte, repo.getExecucao(exec.id)) : atual;
    if (final && ['publicado', 'devolvido'].includes(final.estado)) await _registrarSituacaoFinal(cfg, fonte, final);
    return final;
  } catch (err) {
    const etapa = repo.getExecucao(exec.id)?.estado === 'devolvendo' ? 'workflow' : 'envio';
    if (err instanceof ErroPosse) {
      _evento(exec, etapa, 'aviso', `Envio interrompido (nada novo foi enviado ao SoftExpert nesta etapa): ${err.message}`);
      return repo.atualizar(exec.id, { ultimoErro: err.message });
    }
    // Falha antes de falar com o SoftExpert (consulta, usuário, contrato): não conta tentativa, mas avisa.
    console.error(`[IA Service] Jaade PA: envio do chamado ${exec.numeroChamado}:`, err.message);
    _evento(exec, etapa, 'erro',
      `Não foi possível falar com o SoftExpert: ${err.message} (não conta como tentativa).`, { erroTecnico: _erroTecnico(err) });
    return repo.atualizar(exec.id, { ultimoErro: err.message, alerta: true });
  }
}

/** Roda `fn` em cada item com no máximo `limite` ao mesmo tempo. */
async function _emParalelo(itens, limite, fn) {
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < itens.length) await fn(itens[proximo++]);
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limite), itens.length) }, trabalhador));
}

async function _rodarCiclo(empresaId, fonteId, origem = 'agendado', dono) {
  let loteId = null;
  try { loteId = repo.criarLote(empresaId, fonteId, origem, dono); } catch (err) { console.error('[IA Service] Jaade PA: lote não criado:', err.message); }
  // Renova enquanto a leitura vive, mas só até MAX_LEITURA_MS (mesmo teto do
  // serviço de jobs): leitura presa no site não pode segurar a fonte para sempre.
  const inicio = Date.now();
  let avisouTeto = false;
  const timer = setInterval(() => {
    if (Date.now() - inicio > MAX_LEITURA_MS) {
      if (!avisouTeto) console.error(`[IA Service] Jaade PA: leitura da empresa ${empresaId} passou de ${MAX_LEITURA_MS / 3600000} h; a trava deixa de ser renovada e vence sozinha.`);
      avisouTeto = true;
      return;
    }
    try { if (!repo.renovarTrava(empresaId, fonteId, TRAVA_MS, dono)) console.error('[IA Service] Jaade PA: posse da trava perdida.'); }
    catch (err) { console.error('[IA Service] Jaade PA: renovação da trava falhou:', err.message); }
  }, 60000);
  timer.unref?.();
  try { return await _loteAtual.run({ loteId, empresaId, fonteId, dono }, () => _executarLote(empresaId, fonteId, loteId, origem, dono)); }
  finally { clearInterval(timer); }
}

async function _executarLote(empresaId, fonteId, loteId, origem, dono) {
  const resumo = { loteId, origem, inicio: new Date().toISOString(), elegiveis: 0, novos: 0, limiteAtingido: false, processados: [], erros: [] };
  try {
    const cfg = repo.getConfig(empresaId, fonteId);
    const fonte = agenteRepo.getFonte(empresaId, fonteId);
    if (!fonte?.ativo) throw new Error('Fonte inativa ou excluída.');
    // Lista de chamados permitidos preenchida (teste em produção): todo o resto é ignorado.
    const permitido = (numero) => !cfg.somenteChamados.length || cfg.somenteChamados.includes(String(numero));
    // Com lista, consulta cada chamado direto, sem depender da ordem da lista geral.
    const detalhes = cfg.somenteChamados.length
      ? (await Promise.all(cfg.somenteChamados.map(n => listarElegiveisNaOrigem(empresaId, fonteId, { numero: n, detalhes: true })))).flat()
      : await listarElegiveisNaOrigem(empresaId, fonteId, { detalhes: true });
    const elegiveis = detalhes.map(d => d.numero);
    resumo.elegiveis = elegiveis.length;
    if (cfg.somenteChamados.length) resumo.somenteChamados = cfg.somenteChamados;
    // Chamado criado pela integração (e-mail/WhatsApp) cuja abertura ainda não terminou
    // (IDPROCESS, anexo, conferência): espera, sem segurar os demais da fila. Decisão só
    // com o que veio na seleção acima e com o banco local (sem consulta remota).
    let adiados = new Map();
    try {
      const pend = aberturasPendentes.avaliar(empresaId, fonteId, detalhes);
      adiados = pend.adiados;
      if (pend.itens.length) resumo.aberturasPendentes = pend.itens;
    } catch (err) {
      // Banco local indisponível: só os chamados de canal da integração esperam; manuais seguem.
      for (const d of detalhes) if (d.canal !== '') adiados.set(d.numero, { numero: d.numero, motivo: 'conferencia_local_indisponivel', nivel: 'aguardando' });
      resumo.erros.push('Conferência das aberturas pendentes indisponível; chamados da integração ficam para a próxima leitura.');
      console.error('[IA Service] Jaade PA: conferência das aberturas pendentes falhou:', err.message);
    }
    if (adiados.size) resumo.aguardandoAbertura = [...adiados.keys()];
    const livre = (numero) => !adiados.has(String(numero));
    const canalPorNumero = new Map(detalhes.map(d => [d.numero, d.canal]));
    const inicioDia = new Date();
    inicioDia.setHours(0, 0, 0, 0);
    let usadosHoje = repo.contarDetectadosDesde(empresaId, inicioDia.toISOString());
    for (const numero of elegiveis.filter(livre)) {
      if (cfg.limiteDiario > 0 && usadosHoje >= cfg.limiteDiario) { resumo.limiteAtingido = true; break; }
      const canalBruto = canalPorNumero.get(String(numero));
      const origemCanal = canalBruto === undefined ? null : (canalBruto === '' ? 'manual' : canalBruto);
      const id = repo.registrarDetectado(empresaId, fonteId, numero, origemCanal);
      if (id) {
        resumo.novos++;
        usadosHoje++;
        _evento({ id, empresaId, numeroChamado: numero }, 'deteccao', 'ok',
          `Detectado no SoftExpert: em "${ATIVIDADE_JADE}", sem responsável e sem posicionamento.`);
      }
    }
    // Desligado no meio do ciclo: para antes do próximo chamado.
    // Na leitura avulsa (Executar agora) o job pode estar parado de propósito.
    const aindaLigada = () => origem === 'manual' || repo.getConfig(empresaId, fonteId).ativo;
    // Envio ao SoftExpert só no modo Publicar; em Simulação, "pronto" espera.
    const publicar = cfg.modo === 'publicar';
    if (publicar) resumo.enviados = [];
    const enviar = async (exec) => {
      _verificarPosse();
      const r = await enviarExecucao(cfg, fonte, exec);
      if (r) resumo.enviados.push({ numero: exec.numeroChamado, estado: r.estado });
    };
    // Falha de um chamado não derruba os outros que estão em paralelo.
    const isolado = (fn) => async (exec) => {
      if (!aindaLigada()) return;
      try { await fn(exec); } catch (err) { resumo.erros.push(`${exec.numeroChamado}: ${err.message}`); }
    };
    const paralelo = cfg.processamentosSimultaneos;
    // Primeiro o que ficou pendente de envio de ciclos anteriores.
    if (publicar) {
      await _emParalelo(repo.listarParaEnviar(empresaId, fonteId).filter(e => permitido(e.numeroChamado) && livre(e.numeroChamado)), paralelo, isolado(enviar));
    }
    // Todos os chamados na fila; cada retorno vai ao SoftExpert assim que fica pronto.
    const fila = repo.listarParaGerar(empresaId, fonteId, { gerandoParadoMs: TRAVA_MS }).filter(e => permitido(e.numeroChamado) && livre(e.numeroChamado));
    await _emParalelo(fila, paralelo, isolado(async (exec) => {
      _verificarPosse();
      const r = await processarExecucao(cfg, fonte, exec);
      if (r) resumo.processados.push({ numero: exec.numeroChamado, estado: r.estado });
      if (publicar && r?.estado === 'pronto' && aindaLigada()) await enviar(r);
    }));
  } catch (err) {
    resumo.erros.push(err.message);
    console.error(`[IA Service] Jaade PA: ciclo da empresa ${empresaId} falhou:`, err.message);
  } finally {
    // Coleta de Error.log, aberturas por e-mail e aberturas/avisos do WhatsApp não
    // rodam mais aqui (18/12/2026): são jobs próprios (jaade-auxiliares), com posse,
    // prazo e histórico separados. O PA termina e solta a trava sem esperar por eles.
    resumo.fim = new Date().toISOString();
    resumo.duracaoMs = Date.parse(resumo.fim) - Date.parse(resumo.inicio);
    // Leitura mais longa que o intervalo: a próxima já está atrasada (aviso na tela).
    try { resumo.encavalou = resumo.duracaoMs > repo.getConfig(empresaId, fonteId).intervaloMinutos * 60000; } catch { /* aviso apenas */ }
    if (loteId) {
      try { resumo.loteGravado = repo.finalizarLote(loteId, resumo, { manter: origem === 'manual' }); } catch (err) { console.error('[IA Service] Jaade PA: lote não finalizado:', err.message); }
    }
    repo.liberarCiclo(empresaId, fonteId, resumo, { avulsa: origem === 'manual', dono });
  }
  // Aviso por WhatsApp depois de fechar a leitura: nunca atrasa nem derruba o lote.
  resumo.avisos = await avisoService.avisarLote(empresaId, fonteId, { loteId: resumo.loteGravado ? loteId : null });
  try {
    repo.anexarAvisosAoResumo(empresaId, fonteId, resumo.loteGravado ? loteId : null, resumo.avisos);
  } catch (err) {
    console.error('[IA Service] Jaade PA: resultado do aviso não gravado no lote:', err.message);
  }
  return resumo;
}

/** Leitura do job (agendador). `forcar` ignora a contagem; a leitura avulsa do botão é executarAgora. */
async function executarCiclo(empresaId, fonteId, { forcar = false, dono = `site:${randomUUID()}` } = {}) {
  if (!repo.tentarTravarCiclo(empresaId, fonteId, { travaMs: TRAVA_MS, forcar, dono })) return null;
  return _rodarCiclo(empresaId, fonteId, 'agendado', dono);
}

/**
 * Botão "Executar agora": UMA leitura imediata, com o job iniciado ou parado,
 * sem mexer na contagem do job. Não espera terminar; devolve o lote para a
 * tela acompanhar.
 */
function executarAgora(empresaId, fonteId) {
  const cfg = repo.getConfig(empresaId, fonteId);
  if (!cfg.atualizadoEm) throw _erro(409, 'Salve a configuração da Jaade antes de executar.');
  // Serviço de jobs no comando e dando sinal agora: o site só registra o
  // pedido e o serviço roda em segundos. Serviço sem sinal recente: o site
  // roda, para o botão nunca ficar esperando quem não vai atender.
  if (jobsModo.servicoNoComando() && jobsRepo.estadoServico().ativo) {
    if (repo.loteEmAndamento(empresaId, fonteId)) throw _erro(409, 'Já existe uma leitura da Jaade em execução.');
    jobsRepo.criarPedido(JOB_ID_SERVICO, instanciaServico(empresaId, fonteId), { solicitadoPor: 'tela da Jaade' });
    return { iniciado: true, loteId: null, aguardandoServico: true };
  }
  const dono = `site:${randomUUID()}`;
  if (!repo.tentarTravarCiclo(empresaId, fonteId, { travaMs: TRAVA_MS, avulsa: true, dono })) throw _erro(409, 'Já existe uma leitura da Jaade em execução.');
  _rodarCiclo(empresaId, fonteId, 'manual', dono).catch(err => console.error('[IA Service] Jaade PA: leitura avulsa falhou:', err.message));
  return { iniciado: true, loteId: repo.loteEmAndamento(empresaId, fonteId)?.id ?? null };
}

/** "Executar agora" no serviço de jobs: a mesma leitura avulsa, aguardando o fim. null = já havia leitura. */
async function executarAvulsa(empresaId, fonteId, { dono = `site:${randomUUID()}` } = {}) {
  if (!repo.tentarTravarCiclo(empresaId, fonteId, { travaMs: TRAVA_MS, avulsa: true, dono })) return null;
  return _rodarCiclo(empresaId, fonteId, 'manual', dono);
}

// Identificação da Jaade no serviço de jobs: um job, uma instância por empresa+fonte.
const JOB_ID_SERVICO = 'ia-service.jade-pa';
function instanciaServico(empresaId, fonteId) {
  return `${Number(empresaId)}:${fonteId}`;
}

/** Pausa da tela Jobs (job inteiro ou esta empresa+fonte); vale no site e no serviço. */
function _pausaJobs(empresaId, fonteId) {
  try {
    return jobsRepo.pausa(JOB_ID_SERVICO, instanciaServico(empresaId, fonteId));
  } catch (_) {
    return null;
  }
}

/**
 * Situação na tela Jobs para a tela da Jaade: onde está rodando (modo,
 * serviço no comando ou site reassumiu) e pausa. modo 'site' = como antes.
 */
function _servicoJobs(empresaId, fonteId) {
  try {
    const modo = jobsModo.modoConfigurado();
    const pausa = _pausaJobs(empresaId, fonteId);
    if (modo !== 'servico') return pausa ? { modo, pausa } : null;
    const instancia = instanciaServico(empresaId, fonteId);
    const ultima = jobsRepo.ultimaExecucao(JOB_ID_SERVICO, instancia);
    return {
      modo,
      ...jobsRepo.estadoServico(),
      noComando: jobsModo.servicoNoComando(),
      pausa,
      pedidoPendente: !!jobsRepo.pedidoAberto(JOB_ID_SERVICO, instancia),
      ultimaExecucao: ultima && { origem: ultima.origem, inicio: ultima.inicio, fim: ultima.fim, resultado: ultima.resultado, erro: ultima.erro },
    };
  } catch (err) {
    return { modo: 'servico', ativo: false, erro: `Banco do serviço de jobs indisponível: ${err.message}` };
  }
}

function _fonteSoftExpert(empresaId, fonteId) {
  const fonte = agenteRepo.getFonte(empresaId, fonteId);
  if (!fonte) throw _erro(404, 'Fonte não encontrada.');
  if (fonte.sistemaOrigem !== 'softexpert') throw _erro(400, 'A Jaade no Primeiro Atendimento só funciona com fonte do SoftExpert.');
  return fonte;
}

function getConfig(empresaId, fonteId) {
  _fonteSoftExpert(empresaId, fonteId);
  return repo.getConfig(empresaId, fonteId);
}

// Serviços direto como IA-RESPONDIDO por produto (decisão do usuário, 18/12/2026):
// a lista gravada em servicosResponder é a do Protheus e servicosResponderSe a do SoftExpert.
const PRODUTOS_SERVICO = { Protheus: 'servicosResponder', SoftExpert: 'servicosResponderSe' };
function _produtoServico(valor) {
  const nome = String(valor ?? '').trim().toUpperCase();
  return Object.keys(PRODUTOS_SERVICO).find(p => p.toUpperCase() === nome);
}
function _campoServicos(produto) {
  const campo = Object.hasOwn(PRODUTOS_SERVICO, produto) && PRODUTOS_SERVICO[produto];
  if (!campo) throw _erro(400, 'Produto inválido: use Protheus ou SoftExpert.');
  return campo;
}

// Só a lista original (hoje Protheus) pode conter marcações legadas do SE.
// Um nome comum aos dois produtos nunca é transferido.
async function _catalogoServicos(empresaId, fonteId) {
  const rows = await agenteLocalService.executarSelectNaFonte(empresaId, fonteId, {
    // O Agente Local injeta TOP após SELECT, por isso usamos GROUP BY.
    sql: 'SELECT SERVICO, PRODUTO FROM DYNSERVICOS WHERE SERVICO IS NOT NULL AND FGENABLED = 1 GROUP BY SERVICO, PRODUTO', params: {}, limit: 2000,
  });
  const catalogo = { Protheus: new Map(), SoftExpert: new Map() };
  for (const r of rows || []) {
    const produto = _produtoServico(r.PRODUTO ?? r.produto);
    const nome = r.SERVICO ?? r.servico;
    const chave = servicosResponder.chaveServico(nome);
    if (produto && chave) catalogo[produto].set(chave, nome);
  }
  return catalogo;
}

function _legadoSe(catalogo, nome) {
  const chave = servicosResponder.chaveServico(nome);
  return !!catalogo && catalogo.SoftExpert.has(chave) && !catalogo.Protheus.has(chave);
}

/**
 * Tela "Serviços direto como IA-RESPONDIDO" de um produto: cadastro do SoftExpert
 * (DYNSERVICOS.SERVICO do PRODUTO, só leitura) + quantos chamados da base têm cada um +
 * o que está marcado. SoftExpert fora do ar não impede a tela: segue com os chamados
 * da base desse produto e avisa. Marcado que sumiu do cadastro continua listado.
 */
async function listarServicos(empresaId, fonteId, produto = 'Protheus') {
  _fonteSoftExpert(empresaId, fonteId);
  const campo = _campoServicos(produto);
  const { chaveServico } = servicosResponder;
  const cfg = repo.getConfig(empresaId, fonteId);
  const porChave = new Map();
  const item = (nome) => {
    const chave = chaveServico(nome);
    if (!chave) return null;
    if (!porChave.has(chave)) porChave.set(chave, { nome: String(nome).replace(/\s+/g, ' ').trim(), noSoftExpert: false, chamadosBase: 0, marcado: false });
    return porChave.get(chave);
  };
  let erroSoftExpert = null;
  let catalogo;
  try {
    catalogo = await _catalogoServicos(empresaId, fonteId);
    for (const nome of catalogo[produto].values()) item(nome).noSoftExpert = true;
  } catch (err) {
    erroSoftExpert = err.message;
  }
  const comCadastro = !!catalogo;
  const antigos = cfg.servicosResponder.filter(n => _legadoSe(catalogo, n));
  const marcados = produto === 'Protheus'
    ? cfg[campo].filter(n => !antigos.includes(n))
    : [...cfg[campo], ...antigos];
  for (const nome of marcados) { const i = item(nome); if (i) { i.marcado = true; i.nome = i.noSoftExpert ? i.nome : nome; } }
  for (const r of repo.contarChamadosPorServico(empresaId, fonteId, SERVICOS_DESDE, produto)) {
    if (comCadastro && !porChave.has(chaveServico(r.servico))) continue;
    const i = item(r.servico); if (i) i.chamadosBase += r.total;
  }
  const servicos = [...porChave.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
  return { produto, servicos, marcacoesAntigas: antigos.length, marcados: servicos.filter(s => s.marcado).map(s => s.nome), erroSoftExpert, chamadosDesde: SERVICOS_DESDE, consultadoEm: new Date().toISOString() };
}

// Preserva a lista do outro sistema, inclusive homônimos e nomes desativados.
async function salvarServicos(empresaId, fonteId, { produto, marcados, listados } = {}) {
  _fonteSoftExpert(empresaId, fonteId);
  const campo = _campoServicos(produto);
  const { validarServicos, chaveServico } = servicosResponder;
  if (!Array.isArray(marcados) || !Array.isArray(listados)) throw _erro(400, 'Informe a lista de serviços e as marcações.');
  const nomes = validarServicos(marcados);
  const exibidos = new Set(validarServicos(listados).map(chaveServico));
  if (nomes.some(n => !exibidos.has(chaveServico(n)))) throw _erro(400, 'Serviço fora da lista exibida.');
  // Uma marcação legada está ausente da janela do Protheus ou presente na do SE.
  const candidato = n => produto === 'Protheus' ? !exibidos.has(chaveServico(n)) : exibidos.has(chaveServico(n));
  let catalogo;
  if (repo.getConfig(empresaId, fonteId).servicosResponder.some(candidato)) {
    try { catalogo = await _catalogoServicos(empresaId, fonteId); }
    catch { throw _erro(409, 'Não foi possível conferir as marcações antigas. Atualize a lista e tente novamente.'); }
  }
  const atual = repo.getConfig(empresaId, fonteId);
  const antigos = atual.servicosResponder.filter(n => candidato(n) && _legadoSe(catalogo, n));
  const preservar = atual[campo].filter(n => !exibidos.has(chaveServico(n)) && !antigos.includes(n));
  const dados = { [campo]: validarServicos([...nomes, ...preservar]) };
  if (antigos.length) {
    if (produto === 'Protheus') dados.servicosResponderSe = validarServicos([...atual.servicosResponderSe, ...antigos]);
    else dados.servicosResponder = atual.servicosResponder.filter(n => !antigos.includes(n));
  }
  return repo.salvarConfig(empresaId, fonteId, dados);
}
const SERVICOS_DESDE = '2025-01-01';

async function salvarConfig(empresaId, fonteId, dados = {}) {
  _fonteSoftExpert(empresaId, fonteId);
  const atual = repo.getConfig(empresaId, fonteId);
  if (dados.coletarLogs === true && !atual.coletarLogs) {
    try { require('./radar-log-service').configuracao(empresaId, fonteId); }
    catch (err) { throw _erro(400, err.message); }
  }
  // Abertura de chamados pelo job: só com a chave da empresa (Configurações da Jaade) ligada.
  if ((dados.aberturaEmail === true && !atual.aberturaEmail) || (dados.aberturaWhatsapp === true && !atual.aberturaWhatsapp)) {
    if (!require('./softexpert-abertura-service').habilitada(empresaId)) {
      throw _erro(400, 'Ligue antes a chave "Abertura de chamados no SoftExpert" da empresa em Jaade › Configurações › Coleta e abertura automática de chamados.');
    }
  }
  const modo = dados.modo ?? atual.modo;
  const usuario = dados.usuarioSoftexpert === undefined ? atual.usuarioSoftexpert : (String(dados.usuarioSoftexpert ?? '').trim() || null);
  // Publicar só com o usuário da Jaade ativo no SoftExpert e autorizado no contrato de escrita.
  if (modo === 'publicar') {
    try {
      const jade = await _usuarioJade(empresaId, fonteId, usuario);
      _contratoEscrita(empresaId, fonteId, jade.codigo);
    } catch (err) {
      throw _erro(400, `Não é possível ligar a publicação: ${err.message}`);
    }
  }
  // Trocar o aviso para o IA Talk só com a aplicação respondendo (token e canal certos).
  if (dados.canalAviso === 'iatalk' && atual.canalAviso !== 'iatalk') {
    try {
      const canais = await iatalkEnvio.listarCanais(empresaId);
      if (!canais.length) throw new Error('a aplicação do IA Talk não tem canal institucional autorizado.');
    } catch (err) {
      throw _erro(400, `Não é possível avisar pelo IA Talk: ${err.message}`);
    }
  }
  return repo.salvarConfig(empresaId, fonteId, dados);
}

/** Tela: canais da aplicação do IA Talk (confere o token e mostra o identificador de cada canal). */
async function conferirIaTalk(empresaId, fonteId) {
  _fonteSoftExpert(empresaId, fonteId);
  try {
    const canais = await iatalkEnvio.listarCanais(empresaId);
    // Leitura dos arquivos recebidos (anexo do chamado pelo WhatsApp). Falha aqui só vira aviso.
    let midia = null;
    try { midia = await iatalkEnvio.conferirLeituraMidia(empresaId); } catch (e) { midia = { ok: false, itens: [], aviso: 'Não foi possível conferir a leitura de arquivos: ' + e.message }; }
    return { canais, midia };
  } catch (err) {
    throw _erro(err.configuracao ? 400 : 502, err.message);
  }
}

/** Auditoria: situação atual, no IA Talk, das mensagens do aviso deste chamado (quem recebeu). */
async function entregaDoAviso(empresaId, fonteId, execucaoId) {
  const { eventos } = getAuditoria(empresaId, fonteId, execucaoId);
  const ids = eventos.filter(e => e.etapa === 'aviso').flatMap(e => (Array.isArray(e.detalhes?.destinatarios) ? e.detalhes.destinatarios : []).map(d => d.mensagemId).filter(Boolean));
  if (!ids.length) return { situacoes: {} };
  try {
    return { situacoes: await iatalkEnvio.situacaoDasMensagens(empresaId, ids) };
  } catch (err) {
    throw _erro(err.configuracao ? 400 : 502, err.message);
  }
}

/** Tela: grupos de WhatsApp do IA Command que podem receber os avisos. */
function listarGruposAviso(empresaId, fonteId) {
  _fonteSoftExpert(empresaId, fonteId);
  return avisoService.listarGrupos(empresaId).catch((err) => { throw _erro(502, `Não foi possível ler os grupos do IA Command: ${err.message}`); });
}

/** Tela: usuários ativos de "Usuários e papéis" do IA Talk da empresa, para selecionar destinatários sem digitação manual. */
function listarUsuariosTalkAviso(empresaId, fonteId) {
  _fonteSoftExpert(empresaId, fonteId);
  const path = require('node:path');
  const fs = require('node:fs');
  const dirDados = process.env.IA_TALK_DATA_DIR || path.join(__dirname, '..', '..', '..', 'IA Talk', 'data');
  const dbPath = path.join(dirDados, 'ia-talk.db');
  if (!fs.existsSync(dbPath)) return [];
  const SQLite = require('better-sqlite3');
  let db;
  try {
    db = new SQLite(dbPath, { readonly: true, fileMustExist: true, timeout: 400 });
    db.pragma('query_only = ON');
    const linhas = db.transaction(() => {
      const empresas = db.prepare('SELECT id, situacao FROM empresas WHERE hub_empresa_id = ?').all(Number(empresaId));
      if (empresas.length !== 1 || empresas[0].situacao !== 'ativa') return [];
      return db.prepare(`
        SELECT u.id, u.nome, u.telefone, m.papel
        FROM membros m
        JOIN usuarios u ON u.id = m.usuario_id
        WHERE m.empresa_id = ? AND m.situacao = 'ativo' AND u.situacao = 'ativo'
        ORDER BY u.nome ASC
      `).all(empresas[0].id);
    })();
    return linhas.map((r) => {
      const digitos = String(r.telefone || '').replace(/\D/g, '');
      const telefone = /^\d{10,11}$/.test(digitos) ? `55${digitos}` : digitos;
      return { id: String(r.id), nome: String(r.nome || '').trim(), papel: String(r.papel || '').trim(), telefone };
    }).filter((u) => u.nome && /^\d{12,13}$/.test(u.telefone));
  } catch (err) {
    if (err?.code === 'SQLITE_BUSY' || err?.code === 'SQLITE_LOCKED') {
      throw _erro(503, 'IA Talk ocupado no momento; tente novamente em instantes.');
    }
    throw _erro(502, 'Não foi possível ler os usuários do IA Talk.');
  } finally {
    if (db) db.close();
  }
}

function listarExecucoes(empresaId, opts) {
  return repo.listarExecucoes(empresaId, opts);
}

function getLote(empresaId, fonteId, loteId) {
  _fonteSoftExpert(empresaId, fonteId);
  const id = Number(loteId);
  if (!Number.isSafeInteger(id) || id < 1) throw _erro(404, 'Lote da Jaade não encontrado.');
  const lote = repo.listarLotes(empresaId, fonteId, { loteId: id, limite: 1 })[0];
  if (!lote) throw _erro(404, 'Lote da Jaade não encontrado ou removido.');
  return lote;
}

/** Tela: configuração, contador (horário do servidor), lote em andamento e lotes com seus chamados. */
function getPainel(empresaId, fonteId) {
  _fonteSoftExpert(empresaId, fonteId);
  const servicoJobs = _servicoJobs(empresaId, fonteId);
  // Pedido do "Executar agora" ainda não atendido, ou execução do serviço que
  // ainda não travou a leitura (processo subindo), conta como em andamento: a
  // tela segue acompanhando até o lote começar e terminar.
  const execAberta = servicoJobs?.ultimaExecucao && !servicoJobs.ultimaExecucao.fim;
  const aguardando = servicoJobs?.noComando && servicoJobs.ativo && (servicoJobs.pedidoPendente || execAberta)
    ? { id: null, inicio: null, origem: servicoJobs.pedidoPendente ? 'manual' : servicoJobs.ultimaExecucao.origem, aguardandoServico: true } : null;
  // Produto e módulo de cada chamado na grade (uma leitura por chamado, base local).
  const cache = new Map();
  const comCadastro = (ex) => {
    if (!ex) return ex;
    if (!cache.has(ex.chamadoId)) cache.set(ex.chamadoId, _cadastroDoChamado(empresaId, ex.chamadoId));
    return { ...ex, cadastro: cache.get(ex.chamadoId) };
  };
  return {
    config: repo.getConfig(empresaId, fonteId),
    agora: new Date().toISOString(),
    servicoJobs,
    // Coleta e aberturas da Jaade rodam em jobs próprios: a tela mostra a última execução de cada uma.
    auxiliares: (() => { try { return require('./jaade-auxiliares').situacao(empresaId, fonteId); } catch { return null; } })(),
    agendas: (() => { try { return require('./jaade-agendas').painel(empresaId, fonteId); } catch (err) {
      console.error('[IA Service] Falha ao consultar agendas da Jaade:', err.message);
      return null;
    } })(),
    loteEmAndamento: repo.loteEmAndamento(empresaId, fonteId) || aguardando,
    lotes: repo.listarLotes(empresaId, fonteId).map(l => ({ ...l, chamados: l.chamados.map(c => ({ ...c, execucao: comCadastro(c.execucao) })) })),
    semLote: repo.listarExecucoesSemLote(empresaId, fonteId).map(comCadastro),
  };
}

// Somente histórico local. Chamados ainda elegíveis podem voltar à fila.
function limparLogs(empresaId, fonteId, { de = null, ate = null, tudo = false, execucaoIds } = {}) {
  _fonteSoftExpert(empresaId, fonteId);
  if (repo.loteEmAndamento(empresaId, fonteId)) throw _erro(409, 'Há uma leitura da Jaade em execução. Aguarde terminar para limpar os logs.');
  if (execucaoIds !== undefined) {
    if (tudo || de !== null || ate !== null || !Array.isArray(execucaoIds) || !execucaoIds.length ||
        execucaoIds.some(id => typeof id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))) {
      throw _erro(400, 'Informe apenas as execuções marcadas para exclusão.');
    }
    const resultado = repo.limparMarcados(empresaId, fonteId, [...new Set(execucaoIds)]);
    if (!resultado) throw _erro(409, 'A seleção mudou ou há uma leitura em andamento. Atualize a grade antes de excluir.');
    return resultado;
  }
  if (tudo) return repo.limparLogs(empresaId, fonteId);
  const deMs = Date.parse(de);
  const ateMs = Date.parse(ate);
  if (!Number.isFinite(deMs) || !Number.isFinite(ateMs)) throw _erro(400, 'Período inválido: informe a data inicial e a final.');
  if (deMs > ateMs) throw _erro(400, 'Período inválido: a data inicial é maior que a final.');
  return repo.limparLogs(empresaId, fonteId, { deIso: new Date(deMs).toISOString(), ateIso: new Date(ateMs).toISOString() });
}

/** Execução + trilha de auditoria (fluxo do chamado na tela). */
function getAuditoria(empresaId, fonteId, execucaoId) {
  _fonteSoftExpert(empresaId, fonteId);
  const execucao = repo.getExecucao(execucaoId);
  if (!execucao || execucao.empresaId !== Number(empresaId) || execucao.fonteId !== fonteId) throw _erro(404, 'Registro da Jaade não encontrado.');
  // Texto curto do chamado ao lado do número no cabeçalho (só existe depois da importação).
  let descricaoChamado = null;
  if (execucao.chamadoId) {
    const c = chamadoRepo.getChamado(empresaId, execucao.chamadoId);
    descricaoChamado = [c?.titulo, c?.breveDescricao, c?.assunto].map(v => String(v || '').trim()).find(Boolean) || null;
  }
  // Anexos entregues à IA, para abrir pela atividade "Anexos" (download pela rota de anexos da empresa).
  const anexos = execucao.atendimentoId
    ? anexoRepo.listarAnexos(empresaId, execucao.atendimentoId).map(a => ({ id: a.id, nome: a.nomeOriginal, mimeType: a.mimeType, tamanho: a.tamanho }))
    : [];
  return { execucao, eventos: repo.listarEventos(empresaId, execucaoId), descricaoChamado, anexos, cadastro: _cadastroDoChamado(empresaId, execucao.chamadoId) };
}

// Sistema multiempresa (~20 empresas ao mesmo tempo, pedido do usuário,
// 2026-11-20): cada empresa roda no seu tempo, sem esperar o lote (nem o aviso
// por WhatsApp) da outra. O conjunto só evita disparar de novo a mesma fonte
// neste processo; entre processos quem garante é a trava no banco.
const _ciclosEmAndamento = new Set();
let _servicoNoComandoAntes = null;
function _tick() {
  // Tela Jobs escolheu o serviço IAHub-Jobs e ele dá sinal: o site não agenda.
  // Sem sinal (ou modo site), o site agenda — inclusive reassumindo sozinho.
  const noComando = jobsModo.servicoNoComando();
  if (noComando !== _servicoNoComandoAntes) {
    if (_servicoNoComandoAntes !== null || noComando) {
      console.log(noComando
        ? '[IA Service] Jaade PA: agendada pelo serviço IAHub-Jobs (tela Jobs).'
        : '[IA Service] Jaade PA: agendada pelo site.');
    }
    _servicoNoComandoAntes = noComando;
  }
  if (noComando) return [];
  let configs;
  try {
    configs = repo.listarConfigsAtivas();
  } catch (err) {
    console.error('[IA Service] Jaade PA: leitura do agendamento falhou:', err.message);
    return [];
  }
  const disparados = [];
  for (const cfg of configs) {
    if (cfg.paPausado || cfg.agendaPausada) continue;
    const chave = `${cfg.empresaId}:${cfg.fonteId}`;
    if (_ciclosEmAndamento.has(chave)) continue;
    if (_pausaJobs(cfg.empresaId, cfg.fonteId)) continue;
    _ciclosEmAndamento.add(chave);
    disparados.push(Promise.resolve()
      .then(() => executarCiclo(cfg.empresaId, cfg.fonteId))
      .catch(err => console.error(`[IA Service] Jaade PA: falha no agendamento (empresa ${cfg.empresaId}):`, err.message))
      .finally(() => _ciclosEmAndamento.delete(chave)));
  }
  return disparados;
}

function iniciarAgendamento() {
  if (String(process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS || '').trim() === '1') return;
  setTimeout(() => {
    _tick();
    setInterval(_tick, TICK_MS).unref?.();
  }, PRIMEIRA_EXECUCAO_MS).unref?.();
}

module.exports = {
  iniciarAgendamento, executarCiclo, executarAgora, executarAvulsa, JOB_ID_SERVICO, instanciaServico, processarExecucao, gerarTextoCliente, conferirStatus, verificarVazamento,
  normalizarTextoSoftExpert, padronizarAberturaEFecho, ABERTURA, FECHO, montarAtributosPosicionamento, fontesDaAnalise, referenciasDaAnalise, simularMontagemReferencias, simularReferenciasNoRodape, enviarExecucao, situacaoNaOrigem, nomesDeOutrosClientes,
  listarElegiveisNaOrigem, getConfig, salvarConfig, listarServicos, salvarServicos, listarGruposAviso, listarUsuariosTalkAviso, listarExecucoes, getAuditoria, getPainel, getLote, limparLogs, SQL_ELEGIVEIS, SQL_ELEGIVEIS_DETALHE, MAX_TENTATIVAS,
  numerosDeReferencia, secaoArquivosNaoLidos, conferirIaTalk, entregaDoAviso,
  linhaCadastro,
  _test: { tick: _tick, inserirAntesDaAssinatura: _inserirAntesDaAssinatura, textoAnalise: _textoAnalise },
};
