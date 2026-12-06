'use strict';

// J2A Consultoria — Classifica erros técnicos de coleta em mensagens claras para o usuário + detalhe técnico.

const REGRAS_DIAGNOSTICO = [
  {
    categoria: 'credenciais_ausentes',
    testar: (_err, msg) => /Credenciais.*n[aã]o configuradas|Falha na autentica[çc][aã]o/i.test(msg),
    resumo: (_err, msg) => msg,
    sugestao: () => 'Edite esta fonte e preencha o Usuário/E-mail e a Senha de acesso (ou deixe-a desligada se não tiver cadastro).',
  },
  {
    categoria: 'conector_ausente',
    testar: (err, msg) => err?.code === 'CONECTOR_NAO_IMPLEMENTADO' || /conector.*n[aã]o implementado/i.test(msg),
    resumo: () => 'Esta fonte ainda não possui um conector de coleta automática configurado.',
    sugestao: () => 'Mantenha esta fonte desligada por enquanto ou utilize fontes com conector ativo (como PNCP ou Querido Diário).',
  },
  {
    categoria: 'ssl_tls',
    testar: (err, msg) => /EPROTO|ERR_SSL|CERT_|SSL alert|handshake failure|unable to verify/i.test(`${err?.code || ''} ${msg}`),
    resumo: () => 'Falha de segurança (SSL/TLS) ao tentar conexão segura com o portal de origem.',
    sugestao: () => 'Confira se a URL da fonte está correta (ex.: subdomínio ou https://) ou se o certificado do portal externo está com problema.',
  },
  {
    categoria: 'timeout',
    // Também os códigos do Chromium (fontes "scraper"): net::ERR_TIMED_OUT, net::ERR_CONNECTION_TIMED_OUT.
    testar: (err, msg) => /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|Timeout ap[oó]s|timed out|exceeded|TimeoutError|aborted due to timeout|ERR_(CONNECTION_)?TIMED_OUT/i.test(`${err?.name || ''} ${err?.code || ''} ${msg}`),
    resumo: () => 'O portal demorou muito para responder e a conexão expirou (timeout).',
    sugestao: () => 'O site externo pode estar lento, sobrecarregado ou bloqueando conexões automáticas. Tente coletar novamente em alguns minutos.',
  },
  {
    categoria: 'conexao_recusada',
    testar: (err, msg) => /ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(`${err?.code || ''} ${msg}`),
    resumo: () => 'O portal recusou a conexão: o servidor do site está fora do ar ou bloqueando acessos externos.',
    sugestao: () => 'Abra o endereço no navegador. Se também não abrir, o problema é do próprio portal; o IA Licita tenta de novo nas próximas coletas.',
  },
  {
    categoria: 'dns_rede',
    testar: (err, msg) => /ENOTFOUND|EAI_AGAIN|ECONNRESET|ENETUNREACH|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_ADDRESS_UNREACHABLE|ERR_INTERNET_DISCONNECTED/i.test(`${err?.code || ''} ${msg}`),
    resumo: () => 'Não foi possível alcançar o endereço do portal (domínio não encontrado ou conexão interrompida).',
    sugestao: () => 'Verifique se a URL cadastrada está digitada corretamente e se o site está no ar.',
  },
  {
    categoria: 'browser_ausente',
    testar: (_err, msg) => /Executable doesn't exist|Cannot find module 'playwright'|browserType\.launch/i.test(msg),
    resumo: () => 'O navegador automático (Playwright/Chromium) necessário para ler este portal não está instalado no servidor.',
    sugestao: () => 'Fontes do tipo "scraper" dependem do Chromium instalado no servidor. Solicite à equipe técnica a instalação ou use fontes do tipo API.',
  },
  {
    categoria: 'captcha',
    testar: (_err, msg) => /captcha|anti-bot/i.test(msg),
    resumo: () => 'O portal exibiu verificação anti-robô (CAPTCHA) e impediu a leitura automática.',
    sugestao: () => 'Este portal exige acesso manual no navegador ou uso de API oficial sem bloqueio.',
  },
  {
    categoria: 'http_bloqueio',
    testar: (_err, msg) => /HTTP (401|403|429)\b/i.test(msg),
    resumo: (_err, msg) => (/HTTP 429\b/i.test(msg)
      ? 'O portal limitou temporariamente as requisições (HTTP 429 — muitas tentativas).'
      : 'O portal recusou o acesso (HTTP 401/403 — sem autorização ou bloqueio de firewall/WAF).'),
    sugestao: () => 'Verifique se a API exige chave/token cadastrado na fonte ou aguarde alguns minutos antes de tentar novamente.',
  },
  {
    categoria: 'http_nao_encontrado',
    testar: (_err, msg) => /HTTP 404\b/i.test(msg),
    resumo: () => 'O endereço configurado não foi encontrado no portal de origem (HTTP 404).',
    sugestao: () => 'Edite a fonte e confira se a URL base ou endpoint da API mudou.',
  },
  {
    categoria: 'http_servidor',
    testar: (_err, msg) => /HTTP 5\d{2}\b/i.test(msg),
    resumo: () => 'O servidor do portal externo retornou erro interno (HTTP 5xx).',
    sugestao: () => 'Trata-se de instabilidade no próprio site do órgão/portal. Tente coletar novamente mais tarde.',
  },
];

// Remove códigos de cor de terminal (ex.: ESC[2m ... ESC[22m do Playwright) e quebras de linha.
function limparMensagemErro(msg) {
  return String(msg ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\[\d{1,2}(?:;\d{1,2})*m/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Falhas passageiras de rede (vale tentar de novo daqui a pouco). Domínio inexistente, HTTP 4xx,
// CAPTCHA e conector ausente não entram: repetir não muda o resultado.
function ehErroTransitorio(err) {
  const texto = `${err?.name || ''} ${err?.code || ''} ${err?.message || err || ''}`;
  return /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|Timeout ap[oó]s|timed out|Timeout \d+ms exceeded|TimeoutError|aborted due to timeout|ECONNREFUSED|ECONNRESET|EAI_AGAIN|socket hang up|HTTP 5\d{2}\b|ERR_CONNECTION_(REFUSED|RESET|CLOSED|TIMED_OUT)|ERR_TIMED_OUT/i.test(texto);
}

function diagnosticarErroColeta(err, { fonte = null, url = null } = {}) {
  const mensagemOriginal = limparMensagemErro(err?.message || err || 'Erro desconhecido');
  const codigoOriginal = err?.code ? ` (${err.code})` : '';
  const urlAlvo = url || 'não informada';

  const regra = REGRAS_DIAGNOSTICO.find((r) => r.testar(err, mensagemOriginal));
  const resumoUsuario = regra
    ? regra.resumo(err, mensagemOriginal)
    : 'Não foi possível concluir a coleta nesta fonte devido a uma falha técnica na comunicação ou leitura dos dados.';
  const sugestao = regra
    ? regra.sugestao(err, mensagemOriginal)
    : 'Confira a URL e as configurações da fonte e consulte o detalhe técnico abaixo.';

  const partesTecnicas = [
    fonte?.codigo ? `fonte=${fonte.codigo}` : null,
    fonte?.tipo ? `tipo=${fonte.tipo}` : null,
    `url=${urlAlvo}`,
    `erro=${mensagemOriginal}${codigoOriginal}`,
  ].filter(Boolean);

  return {
    categoria: regra ? regra.categoria : 'desconhecido',
    resumoUsuario,
    sugestao,
    detalheTecnico: partesTecnicas.join(' | '),
  };
}

module.exports = { diagnosticarErroColeta, limparMensagemErro, ehErroTransitorio };
