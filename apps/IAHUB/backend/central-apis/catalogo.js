'use strict';

// Central de APIs — o que existe hoje. Só fatos conferidos no código, sem endereço de cliente nem segredo.
// O teste central-apis falha se um arquivo citado sumir ou se surgir chamada externa fora do mapa.

const talk = require('./catalogo-talk.json');

const FORNECEDORES = [
  { id: 'softexpert', nome: 'SoftExpert', icone: '🗂', tipo: 'Externo', protocolo: 'SOAP', resumo: 'Workflows, formulários, grades e anexos do SoftExpert.', autenticacao: 'Chave no cabeçalho Authorization (JWT ou Bearer), por empresa.', onde: 'Na Central: IA Gestão › Parâmetros › SoftExpert. Jaade: configuração do IA Service. IA Recruit: SE Integrações › SE Flow API.' },
  { id: 'iatalk', nome: 'IA Talk', icone: '💬', tipo: 'Nossa', protocolo: 'REST', resumo: 'API oficial de WhatsApp do IAHub: mensagens, lotes, listas, canais e conversas.', autenticacao: 'Authorization: Bearer <token da aplicação>. Envios exigem Idempotency-Key.', onde: 'IA Talk › Aplicações e tokens. Token de cada empresa em IA Gestão › Parâmetros.' },
  { id: 'iacommand', nome: 'IA Command', icone: '🧭', tipo: 'Nossa', protocolo: 'REST', resumo: 'Envio de WhatsApp pelo canal do IA Command e acesso do Protheus ao chat.', autenticacao: 'Cabeçalho x-servico-externo-secret. Só aceita chamada feita no próprio servidor.', onde: 'Segredo no servidor. Canais em IA Command › WhatsApp.' },
  { id: 'iaservice', nome: 'IA Service', icone: '🛠', tipo: 'Nossa', protocolo: 'Webhook', resumo: 'Recebe os eventos de conversa que o IA Talk envia para a Jaade.', autenticacao: 'Assinatura HMAC-SHA256 em X-Talk-Assinatura, com validade de 5 minutos.', onde: 'IA Talk › Aplicações (webhook) e IA Gestão › Parâmetros.' },
  { id: 'iarecruit', nome: 'IA Recruit', icone: '👥', tipo: 'Nossa', protocolo: 'REST', resumo: 'Página pública de vagas e recebimento de currículos.', autenticacao: 'Código público da empresa no endereço. Webhook da Meta usa o código de verificação.', onde: 'IA Recruit › Processo Seletivo e WhatsApp Currículos.' },
  { id: 'agente', nome: 'Agente Local', icone: '🖥', tipo: 'Nossa', protocolo: 'REST', resumo: 'Programa no servidor do cliente que consulta o Protheus e o SoftExpert, só leitura.', autenticacao: 'Bearer token do agente. Conteúdo pode ir cifrado (AES-256-GCM).', onde: 'IA Command › Conexões. IA Service › Base histórica › Agente Local.' },
  { id: 'ia', nome: 'Provedores de IA', icone: '🧠', tipo: 'Externo', protocolo: 'REST', resumo: 'OpenAI, Groq, Gemini, DeepSeek e Claude: texto, transcrição, vetores e pesquisa.', autenticacao: 'Chave do provedor, por empresa.', onde: 'Configurações de IA de cada sistema e IA Gestão › IAHub Platform.' },
  { id: 'busca', nome: 'Pesquisa na internet', icone: '🔎', tipo: 'Externo', protocolo: 'REST', resumo: 'Serper e Bing, usados na pesquisa técnica.', autenticacao: 'Chave do serviço em cabeçalho.', onde: 'IA Gestão › IAHub Platform › Pesquisa.' },
  { id: 'meta', nome: 'Meta e LinkedIn', icone: '📣', tipo: 'Externo', protocolo: 'REST', resumo: 'WhatsApp oficial da Meta, Instagram e LinkedIn.', autenticacao: 'Token de acesso da conta.', onde: 'IA Recruit › WhatsApp. IA Service › Notícias › Redes sociais.' },
  { id: 'avisos', nome: 'E-mail e Telegram', icone: '✉️', tipo: 'Externo', protocolo: 'SMTP, IMAP e REST', resumo: 'Envio e leitura de e-mail e avisos no Telegram.', autenticacao: 'Usuário e senha da caixa ou token do bot.', onde: 'IA Gestão › Parâmetros › Alertas, e as telas de cada sistema.' },
  { id: 'publicos', nome: 'Dados públicos', icone: '🏛', tipo: 'Externo', protocolo: 'REST', resumo: 'Cotações, clima e portais de licitação.', autenticacao: 'Sem chave, exceto DOU (usuário e senha).', onde: 'IA Licita › Fontes. No IA Command é automático.' },
];

const c = (nome, tipo, obrigatorio, descricao) => ({ nome, tipo, obrigatorio, descricao });
const WF = 'urn:workflow', FM = 'urn:form';
const soap = (op, ns, miolo) => `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="${ns}">
  <soapenv:Header/>
  <soapenv:Body>
    <urn:${op}>
${miolo.trim().split('\n').map(l => '      ' + l).join('\n')}
    </urn:${op}>
  </soapenv:Body>
</soapenv:Envelope>`;
const atributo = `<urn:EntityAttribute>
  <urn:EntityAttributeID>{{campo}}</urn:EntityAttributeID>
  <urn:EntityAttributeValue>{{valor}}</urn:EntityAttributeValue>
</urn:EntityAttribute>`;
const recuo = (t, n) => t.split('\n').map(l => ' '.repeat(n) + l).join('\n');
const linhas = (lista, t) => `{{#${lista}}}\n${t}\n{{/${lista}}}`;
const respostaSe = (op, ns, extra = '') => `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="${ns}">
  <soapenv:Body>
    <urn:${op}Response>
      <urn:Status>SUCCESS</urn:Status>
      <urn:Code>1</urn:Code>
      <urn:Detail>Operação realizada com sucesso</urn:Detail>${extra}
    </urn:${op}Response>
  </soapenv:Body>
</soapenv:Envelope>`;
const workflowId = c('workflow_id', 'texto', true, 'Número da instância (chamado, vaga ou processo) no SoftExpert.');
const camposSe = c('campos', 'lista', true, 'Campos do formulário: código do campo e valor.');

function se(op, nome, objetivo, campos, miolo, dados, { ns = WF, leitura = false, quando = '', cuidados = [], extra = '' } = {}) {
  return {
    id: `se-${op}`, fornecedor: 'softexpert', nome, objetivo, quando, metodo: 'POST', leitura, formato: 'xml',
    endereco: `/apigateway/se/ws/${ns === FM ? 'fm_ws.php' : 'wf_ws.php'}`,
    cabecalhos: [{ nome: 'Authorization', valor: '{{segredo.chave}}' }, { nome: 'Content-Type', valor: 'text/xml; charset=utf-8' }, { nome: 'SOAPAction', valor: op }],
    campos, modelo: soap(op, ns, miolo), exemplos: [{ titulo: 'Dados de exemplo', corpo: dados }],
    resposta: { codigo: 200, corpo: respostaSe(op, ns, extra) }, sucesso: { campo: 'Status', valor: 'SUCCESS' },
    cuidados: [...(leitura ? [] : ['Grava no SoftExpert. Se a resposta se perder, confira lá antes de enviar de novo.']), 'HTTP 200 não basta: só vale com Status = SUCCESS.', ...cuidados],
  };
}

const SOFTEXPERT = [
  se('newWorkflowEditData', 'Abrir workflow com formulário preenchido', 'Cria a instância e preenche o formulário em uma única chamada.',
    [c('processo', 'texto', true, 'Código do processo. Ex.: ITSM-02.'), c('titulo', 'texto', true, 'Título da instância.'), c('usuario', 'texto', false, 'Matrícula de quem abre.'), c('entidade', 'texto', true, 'Código do formulário. Ex.: itsm.'), camposSe],
    `<urn:ProcessID>{{processo}}</urn:ProcessID>
<urn:WorkflowTitle>{{titulo}}</urn:WorkflowTitle>
<urn:UserID>{{usuario}}</urn:UserID>
<urn:EntityList>
  <urn:Entity>
    <urn:EntityID>{{entidade}}</urn:EntityID>
    <urn:EntityAttributeList>
${recuo(linhas('campos', atributo), 6)}
    </urn:EntityAttributeList>
  </urn:Entity>
</urn:EntityList>`,
    { processo: 'ITSM-02', titulo: 'Erro ao gerar nota', usuario: '995', entidade: 'itsm', campos: [{ campo: 'texto1', valor: 'Descrição do problema' }] },
    { quando: 'Abrir chamado, vaga, função ou currículo já com os dados.', extra: '\n      <urn:RecordID>037443</urn:RecordID>', cuidados: ['Duas chamadas iguais abrem dois registros.'] }),
  se('executeActivity', 'Executar atividade', 'Conclui uma atividade e faz o processo andar.',
    [workflowId, c('atividade', 'texto', true, 'Código da atividade. Ex.: ATV-01.'), c('acao', 'texto', true, 'Número da ação do botão. Ex.: 2.'), c('usuario', 'texto', false, 'Matrícula de quem executa.')],
    `<urn:WorkflowID>{{workflow_id}}</urn:WorkflowID>
<urn:ActivityID>{{atividade}}</urn:ActivityID>
<urn:ActionSequence>{{acao}}</urn:ActionSequence>
<urn:UserID>{{usuario}}</urn:UserID>`,
    { workflow_id: '037443', atividade: 'ATV-01', acao: '2', usuario: '995' }, { quando: 'Encaminhar, aprovar ou devolver.', cuidados: ['Falha se a atividade não estiver aberta naquele momento.'] }),
  se('editEntityRecord', 'Alterar campos do formulário', 'Atualiza campos do formulário de uma instância que já existe.',
    [workflowId, c('entidade', 'texto', true, 'Código do formulário.'), camposSe],
    `<urn:WorkflowID>{{workflow_id}}</urn:WorkflowID>
<urn:EntityID>{{entidade}}</urn:EntityID>
<urn:EntityAttributeList>
${recuo(linhas('campos', atributo), 2)}
</urn:EntityAttributeList>`,
    { workflow_id: '037443', entidade: 'itsm', campos: [{ campo: 'idprocess', valor: '037443' }] }),
  se('newChildEntityRecord', 'Incluir uma linha em grade', 'Adiciona uma linha em uma grade do formulário, com arquivo se for o caso.',
    [workflowId, c('entidade', 'texto', true, 'Formulário principal.'), c('grade', 'texto', true, 'Código do relacionamento da grade.'), camposSe],
    `<urn:WorkflowID>{{workflow_id}}</urn:WorkflowID>
<urn:MainEntityID>{{entidade}}</urn:MainEntityID>
<urn:ChildRelationshipID>{{grade}}</urn:ChildRelationshipID>
<urn:EntityAttributeList>
${recuo(linhas('campos', atributo), 2)}
</urn:EntityAttributeList>`,
    { workflow_id: '037443', entidade: 'itsm', grade: 'relgridanexos', campos: [{ campo: 'data1', valor: '2026-12-27' }, { campo: 'texto1', valor: 'Observação' }] },
    { quando: 'Posicionamento de chamado e anexo em grade.', cuidados: ['Repetir cria linha duplicada.'] }),
  se('newChildEntityRecordList', 'Incluir várias linhas em grade', 'Adiciona várias linhas de uma vez. É a operação que o IA Recruit usa para levar candidatos à vaga.',
    [workflowId, c('entidade', 'texto', true, 'Formulário principal.'), c('grade', 'texto', true, 'Código do relacionamento da grade.'), c('linhas', 'lista', true, 'Uma entrada por linha, com os valores das colunas.')],
    `<urn:WorkflowID>{{workflow_id}}</urn:WorkflowID>
<urn:MainEntityID>{{entidade}}</urn:MainEntityID>
<urn:ChildRelationshipID>{{grade}}</urn:ChildRelationshipID>
<urn:EntityRecordList>
{{#linhas}}
  <urn:EntityRecord>
    <urn:EntityAttributeList>
      <urn:EntityAttribute>
        <urn:EntityAttributeID>NM_CANDIDATO</urn:EntityAttributeID>
        <urn:EntityAttributeValue>{{NM_CANDIDATO}}</urn:EntityAttributeValue>
      </urn:EntityAttribute>
    </urn:EntityAttributeList>
  </urn:EntityRecord>
{{/linhas}}
</urn:EntityRecordList>`,
    { workflow_id: '000123', entidade: 'vaga', grade: 'relcandidatos', linhas: [{ NM_CANDIDATO: 'Ana Exemplo' }, { NM_CANDIDATO: 'Bruno Exemplo' }] }, { cuidados: ['Repetir duplica todas as linhas.'] }),
  se('editChildEntityRecord', 'Alterar uma linha de grade', 'Corrige uma linha já incluída na grade.',
    [workflowId, c('entidade', 'texto', true, 'Formulário principal.'), c('grade', 'texto', true, 'Código da grade.'), c('linha_oid', 'texto', true, 'Identificador interno da linha.'), camposSe],
    `<urn:WorkflowID>{{workflow_id}}</urn:WorkflowID>
<urn:MainEntityID>{{entidade}}</urn:MainEntityID>
<urn:ChildRelationshipID>{{grade}}</urn:ChildRelationshipID>
<urn:ChildRecordOID>{{linha_oid}}</urn:ChildRecordOID>
<urn:EntityAttributeList>
${recuo(linhas('campos', atributo), 2)}
</urn:EntityAttributeList>`,
    { workflow_id: '037443', entidade: 'itsm', grade: 'relposicionamento', linha_oid: 'exemplo-oid', campos: [{ campo: 'texto1', valor: 'Texto corrigido' }] }),
  se('newAttachment', 'Anexar arquivo em atividade', 'Anexa um arquivo em uma atividade aberta da instância.',
    [workflowId, c('atividade', 'texto', true, 'Atividade que recebe o arquivo.'), c('arquivo', 'texto', true, 'Nome com extensão.'), c('conteudo', 'base64', true, 'Conteúdo do arquivo.'), c('usuario', 'texto', false, 'Matrícula.')],
    `<urn:WorkflowID>{{workflow_id}}</urn:WorkflowID>
<urn:ActivityID>{{atividade}}</urn:ActivityID>
<urn:FileName>{{arquivo}}</urn:FileName>
<urn:FileContent>{{conteudo}}</urn:FileContent>
<urn:UserID>{{usuario}}</urn:UserID>`,
    { workflow_id: '037443', atividade: 'ATV-01', arquivo: 'ERRO.TXT', conteudo: 'RXhlbXBsbw==', usuario: '995' }, { cuidados: ['A Jaade hoje anexa pela grade, porque a ATV-01 é pulada em chamado aberto por integração.'] }),
  se('newComment', 'Comentar na instância', 'Registra um comentário no histórico.',
    [workflowId, c('atividade', 'texto', false, 'Atividade relacionada.'), c('texto', 'texto', true, 'Comentário.'), c('privado', 'texto', true, '1 para privado, 0 para visível ao cliente.')],
    `<urn:WorkflowID>{{workflow_id}}</urn:WorkflowID>
<urn:ActivityID>{{atividade}}</urn:ActivityID>
<urn:Text>{{texto}}</urn:Text>
<urn:Private>{{privado}}</urn:Private>`,
    { workflow_id: '037443', atividade: '', texto: 'Cliente confirmou a solução.', privado: '1' }, { cuidados: ['Com privado = 0, o cliente vê o comentário.'] }),
  se('newTableRecord', 'Incluir registro em tabela', 'Grava em uma tabela de formulário, com arquivo e relacionamento se necessário.',
    [c('tabela', 'texto', true, 'Código da tabela. Ex.: DDCDT.'), c('usuario', 'texto', false, 'Matrícula.'), camposSe],
    `<urn:UserID>{{usuario}}</urn:UserID>
<urn:TableID>{{tabela}}</urn:TableID>
<urn:TableFieldList>
{{#campos}}
  <urn:TableField>
    <urn:TableFieldID>{{campo}}</urn:TableFieldID>
    <urn:TableFieldValue>{{valor}}</urn:TableFieldValue>
  </urn:TableField>
{{/campos}}
</urn:TableFieldList>`,
    { tabela: 'DDCDT', usuario: 'se', campos: [{ campo: 'NM', valor: 'Ana Exemplo' }] }, { ns: FM }),
  se('getWorkflow', 'Consultar instância', 'Lê os dados e a situação de uma instância.', [workflowId],
    '<urn:WorkflowID>{{workflow_id}}</urn:WorkflowID>', { workflow_id: '037443' }, { leitura: true, quando: 'Conferir se algo foi mesmo gravado, antes de repetir.' }),
  se('getTableRecord', 'Consultar tabela', 'Procura registros em uma tabela de formulário por filtro.',
    [c('tabela', 'texto', true, 'Código da tabela.'), c('pagina', 'número', true, 'Página, a partir de 1.'), c('campos', 'lista', true, 'Filtro: campo e valor.')],
    `<urn:TableID>{{tabela}}</urn:TableID>
<urn:Pagination>{{pagina}}</urn:Pagination>
<urn:TableFieldList>
{{#campos}}
  <urn:TableField>
    <urn:TableFieldID>{{campo}}</urn:TableFieldID>
    <urn:TableFieldValue>{{valor}}</urn:TableFieldValue>
  </urn:TableField>
{{/campos}}
</urn:TableFieldList>`,
    { tabela: 'DDCDT', pagina: 1, campos: [{ campo: 'EML', valor: 'ana@exemplo.com' }] }, { ns: FM, leitura: true, cuidados: ['Consulta sem resultado volta com SUCCESS e código 3.'] }),
];

const bearer = [{ nome: 'Authorization', valor: 'Bearer {{segredo.chave}}' }];
const simples = (id, fornecedor, nome, metodo, endereco, objetivo, extra = {}) => ({
  id, fornecedor, nome, metodo, endereco, objetivo, leitura: metodo === 'GET', formato: metodo === 'GET' ? 'nenhum' : 'json', campos: [], exemplos: [], cuidados: [], ...extra,
});
const segredoCommand = [{ nome: 'x-servico-externo-secret', valor: '{{segredo.servico}}' }];
const ex = (corpo, titulo = 'Exemplo') => [{ titulo, corpo }];
const ok = (corpo, codigo = 200) => ({ codigo, corpo });

const DEMAIS = [
  simples('cmd-enviar', 'iacommand', 'Enviar WhatsApp para uma pessoa', 'POST', '/api/ia-command/whatsapp/enviar-servico-externo', 'Envia texto pelo canal do IA Command da empresa.', { cabecalhos: segredoCommand, campos: [c('empresaId', 'número', true, 'Empresa no IAHub.'), c('numero', 'texto', true, 'Telefone com DDI e DDD.'), c('texto', 'texto', true, 'Mensagem.'), c('finalidadeEnvio', 'texto', false, 'Identifica a rotina no monitor.')], exemplos: ex({ empresaId: 1, numero: '5565999990000', texto: 'Mensagem de exemplo', finalidadeEnvio: 'iaservice_aviso_acesso' }), resposta: ok({ ok: true }), cuidados: ['Não tem chave de idempotência: repetir envia de novo.', 'Para rotina nova, prefira a API do IA Talk.'] }),
  simples('cmd-enviar-grupo', 'iacommand', 'Enviar WhatsApp para grupos', 'POST', '/api/ia-command/whatsapp/enviar-grupo-servico-externo', 'Envia texto a grupos cadastrados no IA Command.', { cabecalhos: segredoCommand, campos: [c('empresaId', 'número', true, 'Empresa no IAHub.'), c('grupoIds', 'lista', true, 'Grupos do IA Command.'), c('texto', 'texto', true, 'Mensagem.'), c('finalidadeEnvio', 'texto', false, 'Identifica a rotina.'), c('referencia', 'texto', false, 'Aparece no registro.')], exemplos: ex({ empresaId: 1, grupoIds: ['1'], texto: 'Aviso de exemplo', finalidadeEnvio: 'iaservice_noticias', referencia: 'lote 10' }), resposta: ok({ ok: true }), cuidados: ['Não tem chave de idempotência.'] }),
  simples('cmd-talk-mensagem', 'iacommand', 'Decidir quem atende no número compartilhado', 'POST', '/api/ia-command/whatsapp/talk/mensagem', 'O IA Talk pergunta se a mensagem é dele ou do IA Command, para não haver resposta dupla.', { cabecalhos: segredoCommand, campos: [c('canal', 'texto', true, 'Número do canal.'), c('numero', 'texto', true, 'Número da pessoa.'), c('texto', 'texto', false, 'Mensagem recebida.'), c('apenas_consulta', 'sim ou não', false, 'Só consulta, sem registrar.')], exemplos: ex({ canal: '556530000000', numero: '5565999990000', texto: 'Oi' }), cuidados: ['Uso interno entre IA Talk e IA Command. Não reaproveite em outra rotina.'] }),
  simples('cmd-perguntar', 'iacommand', 'Perguntar ao IA Command', 'POST', 'pela Central', 'Faz uma pergunta em nome de um usuário e devolve a resposta e os dados, com as mesmas permissões do chat.', { leitura: true }),
  simples('cmd-protheus-token', 'iacommand', 'Liberar o chat dentro do Protheus', 'POST', '/api/ia-command/protheus/token', 'O Protheus pede um acesso temporário para abrir o chat do IA Command já com o usuário identificado.', { campos: [c('empresaId', 'número', true, 'Empresa no IAHub.'), c('celular', 'texto', true, 'Celular do usuário.'), c('filial', 'texto', false, 'Filial atual.'), c('empresasPermitidas', 'lista', false, 'Empresas liberadas.'), c('filiaisPermitidas', 'lista', false, 'Filiais liberadas.')], exemplos: ex({ empresaId: 1, celular: '5565999990000', filial: '010101', empresasPermitidas: ['01'], filiaisPermitidas: ['010101'] }), resposta: ok({ token: '<acesso temporário>', expiraEm: '2026-12-27T12:00:00.000Z' }), cuidados: ['Chamada pelo fonte ADVPL instalado no cliente. Mudar o formato exige recompilar em cada cliente.'] }),
  { id: 'svc-webhook-jaade', fornecedor: 'iaservice', nome: 'Receber evento do IA Talk (Jaade)', metodo: 'POST', endereco: '/api/ia-service/jaade/talk/{empresa}', leitura: false, formato: 'json', objetivo: 'Entrada das conversas da Jaade. Confere a assinatura, guarda o evento e responde na hora; o atendimento acontece depois.', cabecalhos: [{ nome: 'X-Talk-Assinatura', valor: 'sha256=<assinatura>' }, { nome: 'X-Talk-Timestamp', valor: '<horário do envio>' }, { nome: 'X-Talk-Evento-Id', valor: '<id do evento>' }], campos: [], exemplos: [], resposta: null, erros: [400, 401, 404, 413, 503], cuidados: ['Quem chama é o IA Talk. O mesmo evento pode chegar mais de uma vez.', 'Modelo a copiar para todo webhook novo.'], docs: '/app/ia-talk/guia-api.html' },
  simples('rec-vagas', 'iarecruit', 'Listar vagas abertas', 'GET', '/api/public/ps/{token}/vagas', 'Alimenta a página pública de vagas.', { campos: [c('token', 'no endereço', true, 'Código público da empresa.')] }),
  simples('rec-candidatar', 'iarecruit', 'Receber candidatura', 'POST', '/api/public/ps/{token}/candidatar', 'Recebe o currículo enviado pela página pública.', { campos: [c('token', 'no endereço', true, 'Código público da empresa.'), c('vaga_id', 'número', true, 'Vaga aberta.'), c('nome', 'texto', true, 'Nome do candidato.'), c('email', 'texto', false, 'E-mail.'), c('pdf_base64', 'base64', true, 'Currículo em PDF.'), c('pdf_nome', 'texto', false, 'Nome do arquivo.')], exemplos: ex({ vaga_id: 1, nome: 'Ana Exemplo', email: 'ana@exemplo.com', pdf_base64: 'JVBERi0x', pdf_nome: 'curriculo.pdf' }), cuidados: ['É pública: qualquer pessoa com o endereço consegue chamar.'] }),
  simples('rec-webhook-meta', 'iarecruit', 'Receber mensagens da Meta', 'POST', '/api/whatsapp/webhook/meta', 'Entrada de currículos pelo WhatsApp oficial da Meta.', { cuidados: ['Quem chama é a Meta.'] }),
  simples('agente-execute', 'agente', 'Consultar o banco do cliente', 'POST', '/execute', 'Executa um SELECT no banco do Protheus ou do SoftExpert do cliente.', { leitura: true, cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.token}}' }], campos: [c('sql', 'texto', true, 'Somente SELECT.'), c('limit', 'número', true, 'Máximo de linhas, até 50.000.'), c('connection_key', 'texto', true, 'Conexão cadastrada no agente.'), c('empresa_id', 'texto', true, 'Empresa.'), c('modulo', 'texto', false, 'Rotina que pediu.'), c('request_id', 'texto', true, 'Identificador único do pedido.')], exemplos: ex({ sql: "SELECT TOP 10 A1_COD, A1_NOME FROM SA1010 WHERE D_E_L_E_T_ = ''", limit: 10, connection_key: 'protheus', empresa_id: '1', modulo: 'exemplo', request_id: '00000000-0000-4000-8000-000000000000' }), resposta: ok({ rows: [{ A1_COD: '000001', A1_NOME: 'CLIENTE EXEMPLO' }] }), cuidados: ['Com a criptografia ligada, o corpo e a resposta vão cifrados.', 'Consulta dados reais do cliente.'] }),
  simples('agente-conexoes', 'agente', 'Listar conexões do agente', 'GET', '/api/conexoes-listar', 'Mostra as conexões cadastradas no agente, sem senha.', { cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.token}}' }], campos: [c('empresa_id', 'na busca', false, 'Empresa.')] }),
  simples('agente-arquivo', 'agente', 'Ler anexo do SoftExpert', 'POST', '/arquivo-softexpert', 'Lê no servidor do cliente um anexo gravado pelo SoftExpert.', { leitura: true, cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.token}}' }], campos: [c('cdfile', 'número', true, 'Código do arquivo.'), c('extensao', 'texto', true, 'Extensão.'), c('pasta', 'texto', true, 'Pasta liberada no agente.')], exemplos: ex({ cdfile: 12345, extensao: 'PDF', pasta: 'anexos', empresa_id: '1' }), cuidados: ['Exige versão recente do agente.'] }),
  simples('ia-chat', 'ia', 'Gerar texto (OpenAI, Groq e DeepSeek)', 'POST', '/v1/chat/completions', 'Conversa com o modelo. Os três usam o mesmo formato, mudando o endereço e o modelo.', { leitura: true, base: 'https://api.openai.com', cabecalhos: bearer, campos: [c('model', 'texto', true, 'Modelo.'), c('messages', 'lista', true, 'Mensagens com papel e conteúdo.')], modelo: '{"model":"{{modelo}}","messages":[{"role":"user","content":"{{pergunta}}"}]}', exemplos: ex({ modelo: 'gpt-4o-mini', pergunta: 'Responda apenas: ok' }), resposta: ok({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }), cuidados: ['Cada chamada tem custo.', 'Groq: api.groq.com/openai/v1. DeepSeek: api.deepseek.com, sem o /v1.'] }),
  simples('ia-claude', 'ia', 'Gerar texto (Claude)', 'POST', '/v1/messages', 'Conversa com o Claude.', { leitura: true, base: 'https://api.anthropic.com', cabecalhos: [{ nome: 'x-api-key', valor: '{{segredo.chave}}' }, { nome: 'anthropic-version', valor: '2023-06-01' }], cuidados: ['Cada chamada tem custo.'] }),
  simples('ia-gemini', 'ia', 'Gerar texto (Gemini)', 'POST', '/v1beta/models/{modelo}:generateContent', 'Conversa com o Gemini.', { leitura: true, base: 'https://generativelanguage.googleapis.com', cuidados: ['Cada chamada tem custo.'] }),
  simples('ia-transcricao', 'ia', 'Transcrever áudio', 'POST', '/v1/audio/transcriptions', 'Transforma o áudio do WhatsApp em texto. Tenta Groq, depois OpenAI e por último Gemini.', { leitura: true, formato: 'nenhum', cabecalhos: bearer, cuidados: ['Envia arquivo (multipart). Use a biblioteca de transcrição, não o cadastro da Central.'] }),
  simples('ia-embeddings', 'ia', 'Gerar vetores de busca', 'POST', '/v1/embeddings', 'Prepara textos para a busca por semelhança de chamados.', { leitura: true, base: 'https://api.openai.com', cabecalhos: bearer, modelo: '{"model":"{{modelo}}","input":"{{texto}}","encoding_format":"float"}', exemplos: ex({ modelo: 'text-embedding-3-large', texto: 'Erro ao gerar nota' }) }),
  simples('ia-pesquisa', 'ia', 'Pesquisar na internet com IA', 'POST', '/v1/responses', 'O modelo pesquisa e responde citando as fontes.', { leitura: true, base: 'https://api.openai.com', cabecalhos: bearer, modelo: '{"model":"{{modelo}}","input":"{{pergunta}}","tools":[{"type":"web_search"}]}', exemplos: ex({ modelo: 'gpt-4o-mini', pergunta: 'Pesquise e cite fontes sobre: rejeição 539' }) }),
  simples('busca-serper', 'busca', 'Buscar no Google (Serper)', 'POST', '/search', 'Devolve os resultados da busca do Google.', { leitura: true, base: 'https://google.serper.dev', cabecalhos: [{ nome: 'X-API-KEY', valor: '{{segredo.chave}}' }], campos: [c('q', 'texto', true, 'Busca.'), c('num', 'número', false, 'Quantidade.')], modelo: '{"q":"{{busca}}","num":{{quantidade}}}', exemplos: ex({ busca: 'rejeição 539 nfe', quantidade: 5 }) }),
  simples('busca-bing', 'busca', 'Buscar no Bing', 'GET', '/v7.0/search?q={{busca}}&count=5&mkt=pt-BR', 'Alternativa ao Serper.', { base: 'https://api.bing.microsoft.com', cabecalhos: [{ nome: 'Ocp-Apim-Subscription-Key', valor: '{{segredo.chave}}' }], exemplos: ex({ busca: 'rejeição 539 nfe' }) }),
  simples('meta-whatsapp', 'meta', 'Enviar WhatsApp pela Meta', 'POST', '/v21.0/{{telefone_id}}/messages', 'Envia texto pelo WhatsApp oficial da Meta.', { base: 'https://graph.facebook.com', cabecalhos: bearer, modelo: '{"messaging_product":"whatsapp","to":"{{numero}}","type":"text","text":{"body":"{{texto}}"}}', campos: [c('telefone_id', 'no endereço', true, 'Código do número na Meta.'), c('numero', 'texto', true, 'Telefone com DDI.'), c('texto', 'texto', true, 'Até 4.096 caracteres.')], exemplos: ex({ telefone_id: '100000000000000', numero: '5565999990000', texto: 'Recebemos seu currículo.' }), cuidados: ['Fora da janela de 24 horas, a Meta só aceita modelo aprovado.'] }),
  simples('meta-instagram', 'meta', 'Publicar no Instagram', 'POST', '/v21.0/{conta}/media', 'Cria a imagem e depois publica em /media_publish.', { formato: 'nenhum', base: 'https://graph.facebook.com', cuidados: ['Publicação pública. Usa formulário, não JSON.'] }),
  simples('linkedin-post', 'meta', 'Publicar no LinkedIn', 'POST', '/rest/posts', 'Publica texto e imagem na página da empresa.', { base: 'https://api.linkedin.com', exemplos: ex({ author: 'urn:li:organization:000000', commentary: 'Texto da publicação', visibility: 'PUBLIC', distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] }, lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false }), cuidados: ['Publicação pública. A imagem precisa ser enviada antes.'] }),
  simples('publicacao-situacao', 'meta', 'Consultar pedido de publicação', 'POST', 'pela Central', 'Mostra se o pedido foi aprovado, recusado ou publicado, e o endereço da publicação.', { leitura: true }),
  simples('email-smtp', 'avisos', 'Enviar e-mail', 'SMTP', 'servidor e porta da empresa', 'Envia alertas, códigos de acesso e respostas.', { formato: 'nenhum', cuidados: ['Não é HTTP: não pode ser cadastrado na Central.'] }),
  simples('email-imap', 'avisos', 'Ler caixa de e-mail', 'IMAP', 'servidor e porta da empresa', 'Lê currículos, chamados e registros de erro que chegam por e-mail.', { leitura: true, formato: 'nenhum', cuidados: ['Não é HTTP: não pode ser cadastrado na Central.'] }),
  simples('telegram', 'avisos', 'Avisar no Telegram', 'POST', '/bot<token>/sendMessage', 'Reserva dos alertas quando o WhatsApp falha.', { base: 'https://api.telegram.org', exemplos: ex({ chat_id: '-1001234567890', text: 'Aviso de exemplo', disable_web_page_preview: true }), cuidados: ['O Telegram exige o token no endereço, por isso usa a rotina de alertas e não o cadastro da Central.'] }),
  simples('pub-ptax', 'publicos', 'Cotação do dólar (Banco Central)', 'GET', '/olinda/servico/PTAX/versao/v1/odata/', 'Cotação oficial para respostas do IA Command.', { base: 'https://olinda.bcb.gov.br' }),
  simples('pub-moedas', 'publicos', 'Cotação de moedas', 'GET', '/json/last/{{moeda}}-BRL', 'Cotação do momento.', { base: 'https://economia.awesomeapi.com.br', exemplos: ex({ moeda: 'USD' }), campos: [c('moeda', 'no endereço', true, 'Sigla. Ex.: USD.')] }),
  simples('pub-clima', 'publicos', 'Previsão do tempo', 'GET', '/v1/forecast?latitude={{latitude}}&longitude={{longitude}}&current=temperature_2m', 'Clima da cidade informada.', { base: 'https://api.open-meteo.com', exemplos: ex({ latitude: '-15.6', longitude: '-56.1' }), campos: [c('latitude', 'na busca', true, 'Latitude.'), c('longitude', 'na busca', true, 'Longitude.')] }),
  simples('pub-pncp', 'publicos', 'Licitações do PNCP', 'GET', '/api/consulta/v1/contratacoes/publicacao', 'Editais publicados no portal nacional.', { base: 'https://pncp.gov.br' }),
  simples('pub-comprasgov', 'publicos', 'Licitações do Compras.gov', 'GET', '/modulo-contratacoes/1_consultarContratacoes_PNCP_14133', 'Contratações do governo federal.', { base: 'https://dadosabertos.compras.gov.br' }),
  simples('pub-diarios', 'publicos', 'Diários oficiais e editais já coletados', 'POST', 'pela Central', 'Editais e publicações que o IA Licita coletou nos portais: DOU, Querido Diário, TCE-RS, Sistema S, PNCP e Compras.gov.', { leitura: true, formato: 'nenhum' }),
];

const APIS = [
  ...SOFTEXPERT,
  ...talk.map(a => ({ ...a, cabecalhos: [...bearer, ...(a.campos.some(x => x.nome === 'Idempotency-Key') ? [{ nome: 'Idempotency-Key', valor: '{{chave_unica}}' }] : [])], cuidados: a.restrito ? ['Uso restrito: só para a automação de atendimento.'] : a.leitura ? [] : ['Resposta 202 quer dizer aceito para envio, não entregue.'], docs: '/app/ia-talk/guia-api.html' })),
  ...DEMAIS,
];

// ── Mapa de uso ──────────────────────────────────────────────────────────────
// comum: já usa o componente compartilhado | migrar: dá para unificar | especifica: melhor deixar separada.
const SVC = 'apps/IA Service/backend/', CMD = 'apps/IA Command/modules/', REC = 'apps/IA Recruit/backend/', TALK = 'apps/IA Talk/backend/', LIC = 'apps/IA Licita/backend/', HUB = 'apps/IAHUB/backend/';
const uso = (sistema, rotina, apis, situacao, arquivos, motivo, proximo = '') => ({ sistema, rotina, apis, situacao, arquivos: [].concat(arquivos), motivo, proximo });

const USOS = [
  uso('IA Service', 'Jaade: Primeiro Atendimento', ['se-newChildEntityRecord', 'se-newWorkflowEditData', 'se-executeActivity'], 'comum', SVC + 'services/jade-pa-service.js', 'Usa o cliente SoftExpert único do IA Service.'),
  uso('IA Service', 'Jaade: abertura de chamados por e-mail e WhatsApp', ['se-newWorkflowEditData', 'se-editEntityRecord', 'se-newChildEntityRecord', 'se-executeActivity'], 'comum', SVC + 'services/softexpert-abertura-service.js', 'Usa o cliente SoftExpert único do IA Service.'),
  uso('IA Service', 'Retorno do consultor ao chamado', ['se-newChildEntityRecord', 'se-editChildEntityRecord', 'se-newTableRecord', 'se-newComment'], 'comum', SVC + 'services/retorno-softexpert-executor.js', 'Usa o cliente SoftExpert único do IA Service.'),
  uso('IA Recruit', 'Currículos, vagas e funções por fluxo (SE Flow API)', ['se-newWorkflowEditData', 'se-newChildEntityRecordList'], 'comum', REC + 'integracoes/SEApiConfigurator/engine.js', 'Mesmas operações do SoftExpert usadas pela Jaade. O cadastro por tela continua igual.', 'Trocar só a montagem e o envio do XML. Antes, conferir o certificado do SoftExpert de cada empresa.'),
  uso('IA Recruit', 'Currículos, envio direto antigo', ['se-newTableRecord'], 'comum', REC + 'integracoes/SECurriculo/service.js', 'Grava em tabela do SoftExpert, operação que a Jaade também usa.', 'Trocar o envio pelo comum, mantendo os campos e o registro de envios.'),
  uso('IA Service', 'Jaade: conversa, anexos e transferência no WhatsApp', ['iatalk-post-conversas-id-mensagens', 'iatalk-post-conversas-id-transferir', 'iatalk-post-conversas-id-encerrar', 'iatalk-get-midias-id', 'iatalk-get-setores', 'iatalk-get-consultores', 'iatalk-get-transferencias-id', 'iatalk-post-consultores-sessao-encerrar'], 'comum', SVC + 'services/iatalk-envio-service.js', 'Usa o cliente único do IA Talk.'),
  uso('IA Service', 'Avisos da Jaade e do Radar', ['iatalk-post-mensagens', 'iatalk-get-mensagens-id', 'iatalk-get-canais'], 'comum', [SVC + 'services/radar-aviso-service.js', SVC + 'services/radar-incidentes-service.js'], 'Usa o cliente único do IA Talk.'),
  uso('IA Service', 'Notícias por WhatsApp', ['iatalk-post-lotes', 'iatalk-post-listas-destinatarios-id-enviar', 'iatalk-get-listas-destinatarios', 'iatalk-get-modelos-noticias', 'iatalk-post-mensagens-id-cancelar'], 'comum', SVC + 'services/noticias-agendas-service.js', 'Usa o cliente único do IA Talk.'),
  uso('IA Gestão', 'Teste do IA Talk em Parâmetros', ['iatalk-get-canais'], 'comum', HUB + 'parametros/routes.js', 'Reaproveita o cliente do IA Service.'),
  uso('SoftExpert', 'Avisos de chamado pelo WhatsApp', ['iatalk-post-lotes'], 'comum', 'apps/IA Talk/docs/integrador/softexpert.md', 'O SoftExpert do cliente chama a API oficial do IA Talk.'),
  uso('IA Service', 'Código de acesso ao chat', ['cmd-enviar'], 'comum', SVC + 'routes/login-externo-routes.js', 'A mesma função de chamar o IA Command está copiada em cinco lugares. O código continua saindo pelo mesmo canal.', 'Trocar pela função única, sem repetir envio sozinha: é login.'),
  uso('IA Service', 'Avisos da Jaade para grupos', ['cmd-enviar-grupo', 'cmd-enviar'], 'comum', SVC + 'services/jade-pa-aviso-service.js', 'A mesma função de chamar o IA Command está copiada em cinco lugares. A escolha de canal na tela continua.', 'Trocar pela função única.'),
  uso('IA Service', 'Notícias para grupos (agenda antiga)', ['cmd-enviar-grupo'], 'comum', SVC + 'services/noticias-agenda-service.js', 'A mesma função de chamar o IA Command está copiada em cinco lugares.', 'Trocar pela função única. Envio em dúvida continua sem repetição.'),
  uso('IAHub-Jobs', 'Alerta de job com falha', ['cmd-enviar', 'cmd-enviar-grupo'], 'comum', 'modules/jobs/alerta.js', 'A mesma função de chamar o IA Command está copiada em cinco lugares. A reserva por e-mail e Telegram continua.', 'Trocar pela função única.'),
  uso('IA Talk', 'Número compartilhado com o IA Command', ['cmd-talk-mensagem'], 'especifica', TALK + 'atendimento/ia-command.js', 'Acordo interno entre os dois sistemas para não haver resposta dupla. Só existe entre eles.'),
  uso('IA Command', 'Conversa e perguntas agendadas no WhatsApp', ['cmd-enviar'], 'especifica', [CMD + 'whatsapp/servico-externo-routes.js', CMD + 'scheduler/scheduled-question-runner.js', CMD + 'scheduler/spec-feedback-daily-notifier.js', CMD + 'whatsapp/windows-service/service-routes.js', CMD + 'whatsapp/windows-service/worker.js', CMD + 'protheus_whatsapp/routes.js'], 'Canal próprio com serviço do Windows, em uso por três empresas. Mudar só com projeto separado.'),
  uso('Protheus', 'Chat do IA Command dentro do Protheus', ['cmd-protheus-token'], 'especifica', CMD + 'protheus_whatsapp/routes.js', 'Chamado por fonte ADVPL instalado em cada cliente.'),
  uso('IA Talk', 'Eventos de conversa para a Jaade', ['svc-webhook-jaade'], 'comum', [SVC + 'routes/jaade-talk-webhook.js', TALK + 'webhooks/despachante.js'], 'Os dois lados usam a mesma biblioteca de assinatura.'),
  uso('IA Command', 'Consultas ao Protheus', ['agente-execute'], 'comum', [CMD + 'erp/providers/ApiProxyProvider.js', CMD + 'connections-routes.js', 'apps/IA Command/cloud_extension/agente-local-routes.js'], 'A conexão e a criptografia são iguais às do IA Service. As regras de SQL são próprias e ficam no IA Command.', 'Trocar só a conexão, por último e com teste nas três empresas.'),
  uso('IA Service', 'Base histórica e anexos do SoftExpert', ['agente-execute', 'agente-conexoes', 'agente-arquivo'], 'comum', SVC + 'services/agente-local-provider.js', 'A conexão e a criptografia são iguais às do IA Command.', 'Trocar primeiro aqui, antes do IA Command.'),
  uso('IA Command', 'Respostas do chat e geração de SQL', ['ia-chat', 'ia-claude', 'ia-gemini'], 'especifica', [CMD + 'erp/core/ai-provider-client.js', CMD + 'ai/conversation-service.js', CMD + 'ai/providers/openai.js', CMD + 'ai/providers/groq.js', CMD + 'ai/providers/gemini.js', CMD + 'ai/providers/deepseek.js', CMD + 'ai/providers/claude.js', CMD + 'ai-config-routes.js', CMD + 'admin-routes.js'], 'Modelo, limites e ordem de tentativa foram ajustados para gerar SQL. Mudar isso pode mudar as respostas das três empresas.'),
  uso('IA Service', 'Investigação, Jaade e Notícias', ['ia-chat', 'ia-claude', 'ia-gemini'], 'comum', SVC + 'services/ai-provider-client.js', 'O cliente de IA do IA Service já é usado também pelo teste de chaves da IA Gestão.'),
  uso('IA Recruit', 'Análise de currículos', ['ia-chat', 'ia-gemini'], 'especifica', REC + 'ia/index.js', 'Tem sequência própria de modelos e tamanhos de texto. Trocar pode mudar a nota dos candidatos.'),
  uso('IA Command', 'Transcrição de áudio', ['ia-transcricao'], 'comum', [CMD + 'ai/transcription-service.js', 'packages/transcricao/index.js'], 'Usa o pacote comum de transcrição.'),
  uso('IA Talk', 'Transcrição de áudio', ['ia-transcricao'], 'comum', TALK + 'transcricao/index.js', 'Usa o mesmo pacote do IA Command.'),
  uso('IA Service', 'Busca por chamados parecidos', ['ia-embeddings'], 'especifica', SVC + 'services/base-conhecimento-vetores-service.js', 'O formato dos vetores depende do banco local. Só o IA Service usa.'),
  uso('IA Service', 'Pesquisa técnica', ['ia-pesquisa', 'busca-serper', 'busca-bing'], 'especifica', [SVC + 'services/technical-research-service.js', SVC + 'services/safe-web-fetch-service.js'], 'Tem regras próprias de fonte confiável, limite e bloqueio do TDN.'),
  uso('IA Gestão', 'Teste da chave de pesquisa', ['busca-serper'], 'comum', HUB + 'platform-routes.js', 'Chamada simples, sem regra própria.', 'Trocar pela biblioteca da Central. É a de menor risco.'),
  uso('IA Recruit', 'Currículos pelo WhatsApp da Meta', ['meta-whatsapp', 'rec-webhook-meta'], 'especifica', [REC + 'whatsapp-curriculo/service-meta.js', REC + 'whatsapp-curriculo/routes.js'], 'Único uso da Meta hoje. Quando o IA Talk tiver o canal Meta, passa a valer a pena unificar.'),
  uso('IA Service', 'Notícias em redes sociais', ['meta-instagram', 'linkedin-post'], 'especifica', SVC + 'services/noticias-social-service.js', 'Envia imagem em etapas e renova autorização. Só o Notícias publica.'),
  uso('IA Recruit', 'Envio de e-mail do processo seletivo', ['email-smtp'], 'comum', [REC + 'processo-seletivo/envio-email.js', REC + 'processo-seletivo/email-imap.js', REC + 'processo-seletivo/routes.js', 'packages/email/index.js'], 'Mesmo tipo de envio do IA Talk e dos alertas. O IA Recruit tem duas cópias dele.', 'Trocar pelo envio comum, mantendo os textos e a conta de cada empresa.'),
  uso('IA Recruit', 'Leitura de currículos por e-mail', ['email-imap'], 'especifica', REC + 'processo-seletivo/email-imap.js', 'Tem regra própria para reconhecer currículo e não ler duas vezes.'),
  uso('IA Service', 'Chamados e registros de erro por e-mail', ['email-imap', 'email-smtp'], 'especifica', [SVC + 'services/radar-email-service.js', SVC + 'services/radar-log-service.js'], 'Controla o ponto de leitura junto com a abertura do chamado. Separar criaria risco de perder ou repetir e-mail.'),
  uso('IA Talk', 'Código de acesso por WhatsApp (reserva pelo IA Command)', ['cmd-enviar'], 'comum', TALK + 'acesso/envio-codigo.js', 'Só entra quando o WhatsApp do próprio IA Talk não entrega. Chama a mesma rota interna do IA Command.', 'Trocar pela função única.'),
  uso('IA Talk', 'Código de acesso por e-mail', ['email-smtp'], 'comum', TALK + 'acesso/envio-codigo.js', 'Envio simples, igual aos demais.', 'Trocar pelo envio comum.'),
  uso('IAHub', 'Alertas de reserva', ['email-smtp', 'telegram'], 'comum', HUB + 'parametros/alertas-reserva.js', 'Componente único, já usado por Jobs, IA Command e IA Talk.'),
  uso('IA Command', 'Alerta operacional no Telegram', ['telegram'], 'comum', CMD + 'whatsapp/operational-alerts.js', 'O envio direto antigo usa o mesmo robô e a mesma conversa que o componente comum já sabe usar.', 'Trocar o envio antigo pelo do componente comum.'),
  uso('IA Command', 'Cotação e clima no chat', ['pub-ptax', 'pub-moedas', 'pub-clima'], 'especifica', CMD + 'ai/external-info-service.js', 'Consultas públicas com interpretação própria. Só o IA Command usa.'),
  uso('IA Licita', 'Coleta de editais', ['pub-pncp', 'pub-comprasgov', 'pub-diarios'], 'especifica', [LIC + 'lib/pncp/index.js', LIC + 'lib/compras-gov/index.js', LIC + 'lib/dou-inlabs/index.js', LIC + 'lib/tce-rs/index.js', LIC + 'lib/zip-stream.js', LIC + 'lib/querido-diario/index.js', LIC + 'lib/sistema-s/index.js', LIC + 'lib/http-ipv4.js'], 'Cada portal tem formato e limite próprios. Nenhum outro sistema usa.'),
  uso('IA Recruit', 'Página pública de vagas', ['rec-vagas', 'rec-candidatar'], 'especifica', REC + 'processo-seletivo/routes.js', 'Atende o navegador do candidato.'),
];

// É pública? Pública = um sistema de fora do IAHub consegue usar com credencial própria. Nunca quer dizer sem senha.
// `passos` = o que fazer para virar pública. `etapa` = ordem sugerida (1 = mais simples e segura).
const sim = (texto) => ({ sim: true, texto, passos: [], etapa: 0 });
// A rota interna continua fechada, mas o que ela faz já existe em outra API pública.
const equivalente = (texto, api) => ({ sim: false, texto, passos: [], etapa: 0, equivalente: api });
const IA_PUBLICA = sim('Exige o token do sistema. Usa a chave e o modelo da empresa. O sistema precisa ter limite de chamadas e de tokens por dia.');
const REDE_PUBLICA = sim('Exige o token do sistema. O sistema só faz o pedido: a publicação sai depois que uma pessoa aprova na aba Publicações.');
const PUBLICAS = {
  'iatalk': sim('Exige token da aplicação, criado em IA Talk › Aplicações e tokens.'),
  'iatalk-restrito': sim('Exige token com a permissão de atendimento. O sistema só alcança as conversas dele.'),
  'rec-vagas': sim('Usa o código público da empresa. Devolve só as vagas abertas.'),
  'rec-candidatar': sim('Usa o código público da empresa.'),
  'cmd-protheus-token': sim('Usa a credencial do Protheus da empresa. Sem essa credencial cadastrada, a API aceita a chamada sem conferir.'),
  'cmd-enviar': equivalente('A chave interna é uma só e não separa empresas. Para fora, já existe a do IA Talk.', 'iatalk-post-mensagens'),
  'cmd-enviar-grupo': equivalente('A chave interna é uma só e não separa empresas. Para fora, o lote do IA Talk já envia a grupos.', 'iatalk-post-lotes'),
  'svc-webhook-jaade': equivalente('Só recebe eventos assinados pelo IA Talk. Um sistema de fora abre a conversa pelo IA Talk.', 'iatalk-post-conversas'),
  'rec-webhook-meta': equivalente('Só a Meta chama. Um sistema de fora envia o currículo pela candidatura.', 'rec-candidatar'),
  'cmd-talk-mensagem': equivalente('É um acordo interno para não haver resposta dupla. Para fora, existe a pergunta ao IA Command.', 'cmd-perguntar'),
  'cmd-perguntar': sim('Exige o token do sistema. Só responde por celulares liberados em Acessos, com as permissões de cada um e na empresa do token.'),
  'agente-execute': sim('Exige o token do sistema. Não aceita SQL: só as consultas prontas liberadas para ele em Acessos.'),
  'agente-conexoes': sim('Exige o token do sistema. Mostra só o nome das conexões e se o agente responde.'),
  'agente-arquivo': sim('Exige o token do sistema. Recebe o número do chamado, nunca o caminho do arquivo, com limite de tipo e tamanho.'),
  'se-getWorkflow': sim('Exige o token do sistema. Consulta qualquer instância que a chave da empresa alcança.'),
  'se-newComment': sim('Exige o token do sistema e a gravação ligada na empresa. Comenta em qualquer instância que a chave alcança.'),
  'se-getTableRecord': sim('Exige o token do sistema. Só consulta as tabelas e filtros liberados para ele em Acessos.'),
  'softexpert': sim('Exige o token do sistema e a gravação ligada na empresa. O sistema só usa o que foi liberado para ele em Acessos, e pedido repetido não grava de novo.'),
  'ia-embeddings': IA_PUBLICA,
  'ia-transcricao': sim('Exige o token do sistema. Usa as chaves da empresa. O sistema precisa ter limite de chamadas por dia.'),
  'ia': IA_PUBLICA,
  'busca-serper': sim('Exige o token do sistema, criado na aba Acessos. Gasta o crédito do Serper da empresa.'),
  'busca-bing': equivalente('A Microsoft encerrou este serviço em agosto de 2025. Use a busca do Google.', 'busca-serper'),
  'meta-whatsapp': equivalente('A entrada pública para enviar WhatsApp é a do IA Talk. O número oficial da Meta entra lá, como mais um canal.', 'iatalk-post-mensagens'),
  'meta-instagram': REDE_PUBLICA,
  'linkedin-post': REDE_PUBLICA,
  'publicacao-situacao': sim('Exige o token do sistema. Cada sistema só vê os próprios pedidos.'),
  'email-smtp': sim('Exige o token do sistema. Só envia para os e-mails e domínios liberados em Acessos, e pedido repetido não envia de novo.'),
  'email-imap': sim('Exige o token do sistema. Entrega só os chamados e currículos já lidos, nunca a caixa de e-mail.'),
  'telegram': sim('Exige o token do sistema. Só envia para as conversas liberadas em Acessos, e pedido repetido não envia de novo.'),
  ...Object.fromEntries(['pub-ptax', 'pub-moedas', 'pub-clima', 'pub-pncp', 'pub-comprasgov'].map(id => [id, sim('Exige o token do sistema, criado na aba Acessos. Não tem custo por consulta.')])),
  'pub-diarios': sim('Exige o token do sistema, criado na aba Acessos. Entrega o que o IA Licita já coletou.'),
};
const publica = (a) => PUBLICAS[a.id] || PUBLICAS[a.restrito ? `${a.fornecedor}-restrito` : a.fornecedor] || PUBLICAS[a.id.split('-')[0]];
// Consultas prontas: campos, exemplo e observação vêm do código que confere e envia.
for (const [id, p] of Object.entries(require('./apis-prontas').PRONTAS)) {
  const a = APIS.find(x => x.id === id);
  Object.assign(a, { pronta: true, campos: p.campos, exemplos: ex(p.exemplo), modelo: '', cuidados: [...a.cuidados, p.nota] });
}
// Serviços da Central: o sistema chama só pela Central, com estes campos.
const servicos = require('./servicos');
for (const [id, s] of Object.entries(servicos.SERVICOS)) {
  const a = APIS.find(x => x.id === id);
  Object.assign(a, { pronta: true, custo: s.custo, leitura: s.leitura, formato: 'nenhum', campos: s.campos, exemplos: ex(s.exemplo), modelo: '', cabecalhos: [], cuidados: [s.nota] });
}
for (const id of require('./softexpert').IDS) APIS.find(x => x.id === id).pronta = true;
for (const a of APIS) a.publica = publica(a);

// Específica não quer dizer fechada: como outro sistema pode usar cada uma. `true` = já dá hoje.
const OUTROS = {
  'Número compartilhado com o IA Command': [true, 'Pelo IA Talk, com token de automação autorizada.'],
  'Conversa e perguntas agendadas no WhatsApp': [true, 'Para enviar mensagem, pelo IA Talk.'],
  'Chat do IA Command dentro do Protheus': [true, 'Qualquer Protheus de cliente com o fonte instalado.'],
  'Respostas do chat e geração de SQL': [true, 'Pela Central: Perguntar ao IA Command.'],
  'Análise de currículos': [false, 'A nota é calculada dentro do IA Recruit. Outro sistema envia o currículo pela candidatura.'],
  'Busca por chamados parecidos': [false, 'A busca é do IA Service. Para gerar vetores próprios, use Gerar vetores de busca.'],
  'Pesquisa técnica': [true, 'Pela Central: Pesquisar na internet com IA ou Buscar no Google.'],
  'Currículos pelo WhatsApp da Meta': [true, 'Para enviar WhatsApp, pelo IA Talk.'],
  'Notícias em redes sociais': [true, 'Pela Central: o sistema pede e uma pessoa aprova.'],
  'Leitura de currículos por e-mail': [true, 'Pela Central: entrega os currículos já lidos.'],
  'Chamados e registros de erro por e-mail': [true, 'Pela Central: entrega os chamados já lidos.'],
  'Cotação e clima no chat': [true, 'As fontes são públicas. Cada sistema pode consultar direto.'],
  'Coleta de editais': [true, 'Pela Central: entrega os editais já coletados.'],
  'Página pública de vagas': [true, 'Pelo código público da empresa.'],
};
for (const u of USOS) if (u.situacao === 'especifica') u.outros = { hoje: OUTROS[u.rotina][0], texto: OUTROS[u.rotina][1] };

// Usam rede, mas não são integração com outro produto: os próprios servidores, o serviço local do
// Master Crypto e o download de arquivo por endereço informado (IA Talk).
const FORA_DO_MAPA = ['index.js', 'apps/IA Talk/backend/servidor.js', 'apps/IA Licita/backend/servidor.js', 'apps/Master Crypto/backend/routes.js', 'apps/Master Crypto/backend/service-manager.js', TALK + 'lib/midia/index.js'];

const COMPONENTES = [
  { nome: 'Biblioteca da Central', arquivo: 'packages/integracoes/index.js', para: 'Toda integração REST ou SOAP nova. Monta, protege, envia e avalia a resposta.' },
  { nome: 'Cliente do IA Command', arquivo: 'packages/ia-command-cliente/index.js', para: 'Enviar WhatsApp e consultar grupos pelas rotas internas do IA Command.' },
  { nome: 'Envio de e-mail', arquivo: 'packages/email/index.js', para: 'Enviar e-mail com a conta de quem chama. Usado, no caminho novo, pelo IA Talk e pelo IA Recruit.' },
  { nome: 'Cliente do IA Talk', arquivo: SVC + 'services/iatalk-envio-service.js', para: 'Enviar e acompanhar WhatsApp pelo IA Talk.' },
  { nome: 'SoftExpert', arquivo: 'packages/softexpert/index.js', para: 'As 11 operações do SoftExpert: monta, envia e confere a resposta. Usado pela Central e, no caminho novo, pela Jaade e pelo IA Recruit.' },
  { nome: 'Regras do SoftExpert na Jaade', arquivo: SVC + 'services/softexpert-soap-client.js', para: 'Operações de chamado da Jaade, com lista fechada de processos.' },
  { nome: 'Assinatura de webhook', arquivo: TALK + 'lib/assinatura/index.js', para: 'Assinar e conferir eventos recebidos.' },
  { nome: 'Transcrição', arquivo: 'packages/transcricao/index.js', para: 'Transformar áudio em texto.' },
  { nome: 'Alertas de reserva', arquivo: HUB + 'parametros/alertas-reserva.js', para: 'E-mail e Telegram quando o WhatsApp falha.' },
];

// Código novo pronto, atrás da chave Antigo/Novo.
for (const u of USOS) {
  const r = require('./chaves').ROTINAS.find(x => x.nome === u.rotina && x.sistema === u.sistema);
  if (r) { u.chave = r.id; u.proximo = 'Código novo pronto. Ligue por empresa na aba Chaves.'; }
}

module.exports = { FORNECEDORES, APIS, USOS, COMPONENTES, FORA_DO_MAPA };
