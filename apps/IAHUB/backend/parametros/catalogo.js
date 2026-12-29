// Catálogo dos Parâmetros por Empresa (IAHub, módulo gestor de todas as
// aplicações — pedido do usuário, 2026-11-25). Cada parâmetro se explica na
// tela: o que faz, exemplos, opções possíveis e o que cada uma significa.
//
// Parâmetro novo entra AQUI (nunca no .env quando for por empresa). Campos:
//   chave        'grupo.secao.nome' (estável: é o que fica gravado)
//   grupo/secao  onde aparece na tela
//   titulo       nome curto
//   tipo         booleano | texto | numero | opcoes | segredo | emails
//   padrao       valor quando a empresa não informou
//   descricao    o que o parâmetro faz (frase completa)
//   exemplos     valores de exemplo (a tela deixa clicar para preencher)
//   opcoes       [{ valor, rotulo, significado }] (tipo opcoes; em numero, sugestões)
//   ajuda        passo a passo de "como obter" (lista de frases)
//   exigeQuando  chave booleana: só é obrigatório se ela estiver ligada
//   min/max      limites (numero) ou quantidade (emails)
//   validar      (valor) → mensagem de erro ou null
//   segredo      nunca volta para a tela; gravado cifrado

const GRUPOS = [
  {
    id: 'alertas',
    titulo: 'Alertas operacionais',
    icone: '🚨',
    descricao: 'Para onde vão os avisos de problema do IAHub (serviço de jobs parado, job falhando, WhatsApp desconectado) quando o WhatsApp não puder entregar. É o "plano B": se o próprio WhatsApp ou o site estiver fora, o aviso ainda chega.',
    secoes: [
      { id: 'reserva', titulo: 'Como a reserva funciona', descricao: 'Quando usar os canais de reserva e em que ordem.' },
      { id: 'email', titulo: 'E-mail', descricao: 'Envio por um servidor de e-mail (SMTP) da empresa. Recomendado como reserva principal: todo mundo lê e-mail.', teste: 'email' },
      { id: 'telegram', titulo: 'Telegram', descricao: 'Mensagem por um bot do Telegram. Opcional, para quem acompanha o Telegram.', teste: 'telegram' },
    ],
  },
  // IA Service · Abertura no SoftExpert: desde 19/12/2026 a chave fica nas Configurações da Jaade
  // (tabela jaade_empresa_config do IA Service). O valor antigo segue gravado em platform_parametros.
  {
    id: 'iatalk',
    titulo: 'Envio pelo IA Talk',
    icone: '💬',
    descricao: 'Credencial que as aplicações do IAHub usam para mandar WhatsApp pelo IA Talk (número conectado no próprio IA Talk, sem passar pelo IA Command). Hoje usado pelo aviso da Jaade no Primeiro Atendimento, quando a tela da Jaade escolhe "IA Talk".',
    secoes: [
      { id: 'envio', titulo: 'Aplicação no IA Talk', descricao: 'Token e canal de uma aplicação cadastrada no IA Talk desta empresa.' },
    ],
  },
  {
    id: 'softexpert',
    titulo: 'SoftExpert',
    icone: '🗂',
    descricao: 'Endereço e chave do SoftExpert desta empresa, usados pelas APIs do SoftExpert na Central de APIs. Em branco, vale o que a Jaade ou o IA Recruit desta empresa já usam. As rotinas atuais deles continuam com a configuração delas.',
    secoes: [
      { id: 'conexao', titulo: 'Conexão', descricao: 'Uma conexão só, para todas as operações do SoftExpert na Central.' },
    ],
  },
];

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

const PARAMETROS = [
  // ── Reserva ────────────────────────────────────────────────────────────
  {
    chave: 'alertas.reserva.quando', grupo: 'alertas', secao: 'reserva', titulo: 'Quando usar a reserva', tipo: 'opcoes', padrao: 'falha_whatsapp',
    descricao: 'Define se o e-mail/Telegram entram só como plano B ou também junto com o WhatsApp.',
    opcoes: [
      { valor: 'falha_whatsapp', rotulo: 'Só quando o WhatsApp falhar', significado: 'O normal. O aviso vai pelo WhatsApp; e-mail/Telegram só são usados se o WhatsApp não entregar (canal desconectado, site fora do ar, grupo sem número). Evita mensagem repetida.' },
      { valor: 'sempre', rotulo: 'Sempre, junto com o WhatsApp', significado: 'Todo alerta vai também por e-mail/Telegram, mesmo com o WhatsApp funcionando. Útil para quem quer histórico dos alertas na caixa de e-mail.' },
      { valor: 'nunca', rotulo: 'Nunca', significado: 'Desliga a reserva desta empresa. Se o WhatsApp falhar, o alerta fica só na tela Jobs e no log do servidor.' },
    ],
  },
  {
    chave: 'alertas.reserva.ordem', grupo: 'alertas', secao: 'reserva', titulo: 'Ordem dos canais de reserva', tipo: 'opcoes', padrao: 'email_telegram',
    descricao: 'Em que ordem tentar os canais de reserva ligados abaixo.',
    opcoes: [
      { valor: 'email_telegram', rotulo: 'E-mail, depois Telegram', significado: 'Tenta o e-mail; só manda pelo Telegram se o e-mail falhar.' },
      { valor: 'telegram_email', rotulo: 'Telegram, depois e-mail', significado: 'Tenta o Telegram; só manda e-mail se o Telegram falhar.' },
      { valor: 'todos', rotulo: 'Os dois sempre', significado: 'Manda pelos dois canais ligados ao mesmo tempo (maior chance de alguém ver, com aviso duplicado).' },
    ],
  },

  // ── E-mail ─────────────────────────────────────────────────────────────
  {
    chave: 'alertas.email.ativo', grupo: 'alertas', secao: 'email', titulo: 'Usar e-mail', tipo: 'booleano', padrao: false,
    descricao: 'Liga o envio de alertas por e-mail para esta empresa. Desligado, os campos abaixo ficam guardados, mas não são usados.',
  },
  {
    chave: 'alertas.email.smtp_host', grupo: 'alertas', secao: 'email', titulo: 'Servidor SMTP', tipo: 'texto', padrao: '', exigeQuando: 'alertas.email.ativo',
    descricao: 'Endereço do servidor que envia os e-mails da empresa (o mesmo que um programa de e-mail usaria para enviar).',
    exemplos: ['smtp.gmail.com', 'smtp.office365.com', 'smtp.hostinger.com', 'mail.suaempresa.com.br'],
    ajuda: [
      'Gmail / Google Workspace: smtp.gmail.com.',
      'Microsoft 365 / Outlook: smtp.office365.com.',
      'Hospedagem própria: veja no painel da hospedagem (costuma ser mail.seudominio ou smtp.seudominio).',
    ],
    validar: (v) => (HOST_RE.test(v) ? null : 'Informe só o endereço do servidor, sem "http://" e sem porta (ex.: smtp.gmail.com).'),
  },
  {
    chave: 'alertas.email.smtp_porta', grupo: 'alertas', secao: 'email', titulo: 'Porta', tipo: 'numero', padrao: 587, min: 1, max: 65535, exigeQuando: 'alertas.email.ativo',
    descricao: 'Porta do servidor SMTP. Tem que combinar com a "Segurança da conexão" logo abaixo.',
    opcoes: [
      { valor: 587, rotulo: '587', significado: 'Padrão atual (STARTTLS). Use com Segurança = STARTTLS. Gmail e Microsoft 365 aceitam.' },
      { valor: 465, rotulo: '465', significado: 'SSL/TLS direto. Use com Segurança = SSL/TLS. Comum em hospedagens.' },
      { valor: 25, rotulo: '25', significado: 'Sem criptografia, normalmente só dentro da rede da empresa. Muitos provedores bloqueiam.' },
    ],
  },
  {
    chave: 'alertas.email.seguranca', grupo: 'alertas', secao: 'email', titulo: 'Segurança da conexão', tipo: 'opcoes', padrao: 'starttls', exigeQuando: 'alertas.email.ativo',
    descricao: 'Como a conexão com o servidor de e-mail é protegida.',
    opcoes: [
      { valor: 'starttls', rotulo: 'STARTTLS', significado: 'Conecta e depois liga a criptografia (porta 587). O mais comum hoje.' },
      { valor: 'ssl', rotulo: 'SSL/TLS', significado: 'Já conecta criptografado (porta 465).' },
      { valor: 'nenhuma', rotulo: 'Nenhuma', significado: 'Sem criptografia (porta 25). Só use em servidor interno da empresa: a senha trafega aberta.' },
    ],
  },
  {
    chave: 'alertas.email.usuario', grupo: 'alertas', secao: 'email', titulo: 'Usuário', tipo: 'texto', padrao: '', exigeQuando: 'alertas.email.ativo',
    descricao: 'Conta que faz login no servidor de e-mail para enviar. Normalmente é o próprio endereço de e-mail.',
    exemplos: ['alertas@suaempresa.com.br'],
  },
  {
    chave: 'alertas.email.senha', grupo: 'alertas', secao: 'email', titulo: 'Senha', tipo: 'segredo', padrao: '', exigeQuando: 'alertas.email.ativo',
    descricao: 'Senha da conta acima. Fica gravada cifrada e nunca volta para a tela — para trocar, digite a nova; em branco mantém a atual.',
    ajuda: [
      'Gmail / Google Workspace: use uma "senha de app" (a senha normal não funciona). Conta Google › Segurança › Verificação em duas etapas (ligada) › Senhas de app › gere uma para "E-mail" e cole aqui (16 letras, sem espaços).',
      'Microsoft 365: a conta precisa ter "SMTP autenticado" liberado pelo administrador do 365 (Centro de administração › Usuários › a conta › E-mail › Gerenciar aplicativos de e-mail › SMTP autenticado).',
      'Prefira uma conta só para alertas, não a de uma pessoa.',
    ],
  },
  {
    chave: 'alertas.email.remetente', grupo: 'alertas', secao: 'email', titulo: 'Remetente (De)', tipo: 'texto', padrao: '',
    descricao: 'Nome e endereço que aparecem como quem enviou. Em branco, usa o Usuário. Gmail e Microsoft 365 só aceitam o próprio endereço da conta (ou um alias dela).',
    exemplos: ['IAHub Alertas <alertas@suaempresa.com.br>', 'alertas@suaempresa.com.br'],
    validar: (v) => {
      const end = (String(v).match(/<([^>]+)>/) || [null, String(v)])[1].trim();
      return EMAIL_RE.test(end) ? null : 'Use "Nome <email@dominio>" ou só o e-mail.';
    },
  },
  {
    chave: 'alertas.email.destinatarios', grupo: 'alertas', secao: 'email', titulo: 'Destinatários', tipo: 'emails', padrao: [], max: 20, exigeQuando: 'alertas.email.ativo',
    descricao: 'Quem recebe os alertas. Um ou mais e-mails separados por vírgula ou um por linha (até 20). Dica: uma lista de distribuição (ex.: ti@) evita trocar aqui quando a equipe muda.',
    exemplos: ['ti@suaempresa.com.br', 'ti@suaempresa.com.br, plantao@suaempresa.com.br'],
  },

  // ── Telegram ───────────────────────────────────────────────────────────
  {
    chave: 'alertas.telegram.ativo', grupo: 'alertas', secao: 'telegram', titulo: 'Usar Telegram', tipo: 'booleano', padrao: false,
    descricao: 'Liga o envio de alertas por Telegram para esta empresa.',
  },
  {
    chave: 'alertas.telegram.token', grupo: 'alertas', secao: 'telegram', titulo: 'Token do bot', tipo: 'segredo', padrao: '', exigeQuando: 'alertas.telegram.ativo',
    descricao: 'Chave do bot que envia as mensagens. Fica gravada cifrada; em branco mantém a atual.',
    exemplos: ['123456789:AAHk-exemploDoTokenDoBot_1234567890'],
    ajuda: [
      'No Telegram, abra uma conversa com @BotFather.',
      'Envie /newbot, escolha um nome (ex.: "IAHub Alertas Empresa X") e um usuário terminado em "bot".',
      'O BotFather responde com o token (números, dois-pontos e letras). Copie e cole aqui.',
    ],
    validar: (v) => (/^\d{5,}:[\w-]{30,}$/.test(v) ? null : 'Token no formato números:letras (ex.: 123456789:AAH...).'),
  },
  {
    chave: 'alertas.telegram.chat_id', grupo: 'alertas', secao: 'telegram', titulo: 'Chat que recebe', tipo: 'texto', padrao: '', exigeQuando: 'alertas.telegram.ativo',
    descricao: 'Pessoa ou grupo do Telegram que recebe os alertas, pelo número do chat.',
    exemplos: ['123456789', '-1001234567890'],
    opcoes: [
      { valor: '123456789', rotulo: 'Número positivo', significado: 'Uma pessoa. Ela precisa ter mandado ao menos uma mensagem para o bot antes.' },
      { valor: '-1001234567890', rotulo: 'Número negativo', significado: 'Um grupo ou canal. Adicione o bot ao grupo antes (em canal, como administrador).' },
    ],
    ajuda: [
      'Mande qualquer mensagem para o bot (ou adicione o bot ao grupo e escreva algo no grupo).',
      'Abra no navegador: https://api.telegram.org/bot<TOKEN>/getUpdates (troque <TOKEN> pelo token do bot).',
      'Procure "chat":{"id": ... } — esse número (com o sinal de menos, se tiver) é o chat.',
    ],
    validar: (v) => (/^-?\d{3,20}$/.test(v) ? null : 'Só números (com "-" na frente para grupos).'),
  },

  // ── IA Talk ────────────────────────────────────────────────────────────
  {
    chave: 'iatalk.jaade.ativo', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Receber eventos da Jaade', tipo: 'booleano', padrao: false,
    descricao: 'Ative somente após homologar o canal, o setor automatizado e o receptor. Exige o canal de envio explícito.',
    ajuda: [
      'Preencha primeiro a Aplicação da Jaade, o Segredo do webhook e o Canal de envio.',
      'Ligue esta chave para o IA Service aceitar e guardar os webhooks enviados pelo IA Talk.',
    ],
  },
  {
    chave: 'iatalk.jaade.aplicacao', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Aplicação da Jaade no IA Talk', tipo: 'texto', padrao: '',
    descricao: 'Identificador da aplicação autorizada nesta empresa para o canal de envio.',
    exemplos: ['app_JaadeProd01'],
    ajuda: [
      'No IA Talk, abra Aplicações e copie o ID da aplicação da Jaade (começa com "app_").',
    ],
    validar: v => !v || /^app_[A-Za-z0-9_-]{1,100}$/.test(v) ? null : 'Informe o identificador da aplicação do IA Talk.',
  },
  {
    chave: 'iatalk.jaade.segredo', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Segredo do webhook da Jaade', tipo: 'segredo', padrao: '',
    descricao: 'Use o segredo de assinatura exclusivo da aplicação desta empresa. Não reutilize o token de envio.',
    exemplos: ['whsec_...'],
    ajuda: [
      'No IA Talk › Aplicações › Webhook da aplicação da Jaade, copie o segredo HMAC (começa com "whsec_").',
      'Ele é diferente do token de envio ("tk_live_...") cadastrado nos Parâmetros do IAHub.',
    ],
    validar: v => /^whsec_[A-Za-z0-9_-]{43}$/.test(v) ? null : 'Informe o segredo de webhook gerado pelo IA Talk.',
  },
  {
    chave: 'iatalk.jaade.atendimento', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Jaade responde clientes pelo WhatsApp', tipo: 'booleano', padrao: false,
    descricao: 'Liga a conversa em tempo real com clientes e o registro local das solicitações (protocolo JA). Exige "Receber eventos da Jaade". Desligado, os eventos ficam guardados e o IA Talk devolve a conversa à fila humana.',
    ajuda: [
      'Exige "Receber eventos da Jaade" ligado.',
      'Desligado, o cliente não fica sem resposta: o IA Talk devolve a conversa para a fila humana após o prazo de contingência do setor.',
    ],
  },
  {
    chave: 'iatalk.jaade.abertura_consultor', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Abertura emergencial por consultor (/itsm e /chamado)', tipo: 'booleano', padrao: true,
    descricao: 'Ligado, permite que consultores ativos da empresa iniciem a abertura emergencial de chamados para clientes pelo WhatsApp usando /chamado ou /itsm. Desligado, mensagens de consultores continuam bloqueadas.',
    ajuda: [
      'O consultor precisa estar ativo no IA Talk com seu telefone cadastrado.',
      'No WhatsApp do canal, o consultor envia "/itsm NOME DA EMPRESA | NOME DO USUARIO" (ou "/chamado") e confirma os dados.',
      'Mensagens comuns de consultor sem comando continuam bloqueadas normalmente.',
    ],
  },
  {
    chave: 'iatalk.jaade.interpretacao', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Interpretar mensagens ambíguas com IA', tipo: 'booleano', padrao: false,
    descricao: 'Após identificar o solicitante, envia a mensagem e trechos recentes da solicitação ao provedor de IA da empresa, com mascaramento de credenciais. A IA não autoriza ações. Desligado, a conversa continua com as regras locais.',
    ajuda: [
      'Requer um provedor de IA configurado para a empresa no IA Service.',
      'Credenciais e e-mails são mascarados antes de qualquer envio à IA.',
    ],
  },
  {
    chave: 'iatalk.jaade.maquina_v2', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Abertura de chamado por etapas (nova)', tipo: 'booleano', padrao: true,
    descricao: 'Ligado, a abertura de chamado pelo WhatsApp segue etapas fixas gravadas no banco (sistema, relato, anexo, resumo), com os comandos voltar, corrigir, mudar sistema, alterar relato, trocar anexo e cancelar. A etapa só avança com resposta válida e sobrevive a reinício. Desligado, segue o fluxo atual.',
    ajuda: [
      'Pode ser ligado e desligado a qualquer momento: um rascunho em andamento do outro fluxo é descartado com aviso e o cliente recomeça.',
      'Texto fora da etapa do relato nunca é somado ao relato.',
    ],
  },
  {
    chave: 'iatalk.jaade.dialogo_ia', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'IA no diálogo da abertura de chamado', tipo: 'booleano', padrao: true,
    descricao: 'Ligado (junto com "Abertura de chamado por etapas"), a IA entende respostas livres ("é no protheus 12", "não tenho print") e escreve de forma natural a explicação quando o cliente responde algo fora do esperado. A IA nunca muda a etapa sozinha, nunca confirma, cancela ou abre chamado. Se a IA não responder em 8 segundos, vai o texto fixo.',
    ajuda: [
      'Só tem efeito com "Abertura de chamado por etapas (nova)" também ligado.',
      'Usa a configuração de IA do IA Service da empresa.',
      'Toda resposta da IA é conferida: promessa de chamado aberto, número de protocolo, pergunta de ambiente, pedido de senha ou dado inventado trocam a resposta pelo texto fixo.',
    ],
  },
  {
    chave: 'iatalk.jaade.entendimento_ia', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Conversa livre com a Jaade (IA)', tipo: 'booleano', padrao: false,
    descricao: 'Ligado, a IA interpreta tudo o que a pessoa fala ou escreve na abertura de chamado, do jeito dela: escolher as opções, contar tudo de uma vez ou corrigir depois. Cliente e usuário continuam conferidos no SoftExpert e o chamado só abre depois do resumo e da confirmação. Desligado, segue como hoje.',
    ajuda: [
      'Vale para clientes e consultores, por texto e por áudio (o áudio depende da transcrição ligada no IA Talk).',
      'Usa a configuração de IA do IA Service da empresa. Cada resposta livre faz uma consulta à IA; número da opção e "sim" não fazem.',
      'Se a IA não responder em 15 segundos (duas tentativas), a conversa segue pelas regras fixas.',
    ],
  },
  {
    chave: 'iatalk.jaade.consulta', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Consulta de chamados pelo WhatsApp', tipo: 'booleano', padrao: true,
    descricao: 'Ligado, a pessoa identificada pode perguntar "meus chamados" ou "consultar chamado 037219" a qualquer momento. A Jaade lista os chamados em aberto no SoftExpert ou mostra um chamado com o andamento, com quem está e o último retorno. No meio de uma abertura, a resposta sai e a conversa volta para a mesma pergunta, sem perder o que já foi preenchido.',
    ajuda: [
      'Usuário comum vê só os próprios chamados; coordenador do cliente, os da empresa dele; consultor, os de qualquer empresa.',
      'Se o SoftExpert não responder à lista, valem os chamados registrados pela Jaade nos últimos 30 dias.',
      'Sem a identificação confirmada, a Jaade pede o e-mail primeiro e só depois mostra a lista.',
      'Desligado, nada muda: a resposta é a de hoje.',
    ],
  },
  {
    chave: 'iatalk.jaade.setor_humano', grupo: 'iatalk', secao: 'envio', destino: 'jaade', titulo: 'Setor humano da Jaade', tipo: 'texto', padrao: '',
    descricao: 'Código do setor do IA Talk atendido por pessoas que recebe a conversa quando a Jaade não consegue confirmar a identidade ou o cliente pede atendente. Em branco, a Jaade só orienta o cliente a procurar a equipe.',
    exemplos: ['suporte_n1', 'atendimento'],
    ajuda: [
      'No IA Talk › Setores, confira o código do setor humano (ex.: suporte_n1).',
      'Deixe em branco se não quiser transferência automática para fila humana.',
    ],
    validar: v => !v || /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? null : 'Informe o código do setor do IA Talk.',
  },
  {
    chave: 'iatalk.envio.token', grupo: 'iatalk', secao: 'envio', titulo: 'Token da aplicação', tipo: 'segredo', padrao: '',
    descricao: 'Chave da aplicação do IA Talk que envia as mensagens. Fica gravada cifrada; administradores podem visualizá-la pelo olho, com registro em auditoria. Em branco mantém a atual.',
    exemplos: ['tk_live_exemploDoTokenDaAplicacao1234567890abcdefgh'],
    ajuda: [
      'No IA Talk, abra Aplicações e crie uma aplicação para o IA Service (ex.: "IA Service — avisos").',
      'Marque os escopos "mensagens:enviar", "mensagens:ler" (a auditoria confere se a mensagem foi entregue) e "canais:ler" (acha o canal sozinho).',
      'Autorize o canal institucional que vai enviar (número individual não é aceito) e gere o token. Ele aparece uma vez só: copie e cole aqui.',
    ],
    validar: (v) => (/^tk_live_[A-Za-z0-9_-]{16,}$/.test(v) ? null : 'Token do IA Talk começa com "tk_live_".'),
  },
  {
    chave: 'iatalk.envio.canal', grupo: 'iatalk', secao: 'envio', titulo: 'Canal que envia (opcional)', tipo: 'texto', padrao: '',
    descricao: 'Em branco, usa o único canal autorizado na aplicação do token acima (o normal). Só preencha se a aplicação tiver mais de um canal: o identificador do que deve enviar. O canal precisa estar com o envio ligado no IA Talk.',
    exemplos: ['cn_AbCdEf123456GhIjKl'],
    ajuda: [
      'Deixe em branco quando a aplicação tiver um canal só.',
      'Com mais de um canal, a tela da Jaade mostra os canais da aplicação com o identificador de cada um.',
    ],
    validar: (v) => (/^cn_[A-Za-z0-9_-]{3,64}$/.test(v) ? null : 'Identificador do canal começa com "cn_".'),
  },
  // ── SoftExpert na Central de APIs ──────────────────────────────────────
  {
    chave: 'softexpert.conexao.endereco', grupo: 'softexpert', secao: 'conexao', titulo: 'Endereço do SoftExpert', tipo: 'texto', padrao: '',
    descricao: 'Só o começo do endereço que você usa para entrar no SoftExpert, com https:// e sem o que vem depois.',
    exemplos: ['https://empresa.softexpert.com'],
    validar: (v) => { try { require('../../../../packages/softexpert').conferirOrigem(v); return null; } catch (e) { return e.message; } },
  },
  {
    chave: 'softexpert.conexao.chave', grupo: 'softexpert', secao: 'conexao', titulo: 'Chave de acesso', tipo: 'segredo', padrao: '', maxTexto: 8000,
    descricao: 'Chave de API de um usuário do SoftExpert. O que a Central consegue ler e gravar é o que esse usuário pode. Fica cifrada e não aparece de novo.',
    ajuda: ['No SoftExpert, use um usuário só para integração, com acesso apenas aos processos necessários.', 'Gere a chave de API desse usuário, copie e cole aqui.', 'Se trocar o endereço do SoftExpert, cadastre também a chave do servidor novo.'],
    validar: (v) => (/^[\x21-\x7e]{10,}$/.test(v) ? null : 'A chave não pode ter espaço, acento ou quebra de linha. Cole só a chave, sem a palavra Bearer.'),
  },
  {
    chave: 'softexpert.conexao.autenticacao', grupo: 'softexpert', secao: 'conexao', titulo: 'Como a chave é enviada', tipo: 'opcoes', padrao: 'jwt',
    descricao: 'Depende da configuração do SoftExpert. Se a consulta voltar com o código 401, tente a outra opção.',
    opcoes: [
      { valor: 'jwt', rotulo: 'Só a chave', significado: 'O normal. A chave vai sozinha no cabeçalho Authorization.' },
      { valor: 'bearer', rotulo: 'Bearer e a chave', significado: 'A palavra Bearer vai antes da chave.' },
    ],
  },
  {
    chave: 'softexpert.conexao.gravacao', grupo: 'softexpert', secao: 'conexao', titulo: 'Permitir gravação pela Central', tipo: 'booleano', padrao: false,
    descricao: 'Desligado, a Central só consulta o SoftExpert. Ligado, os sistemas podem abrir e alterar chamados de verdade pela Central. Não muda a Jaade nem o IA Recruit.',
  },
];

const _porChave = new Map(PARAMETROS.map(p => [p.chave, p]));

function definicao(chave) {
  return _porChave.get(chave) || null;
}

module.exports = { GRUPOS, PARAMETROS, definicao, EMAIL_RE };
