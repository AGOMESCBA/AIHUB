'use strict';

// Limpeza do texto coletado das páginas da Central de Atendimento TOTVS (Zendesk).
// A página traz antes do artigo o menu do site ("Cloud E-learning Totvs SAC Fly01 --> -->"),
// a trilha de navegação e a lista de produtos ("Central do Cliente CMNET ... Virtual Age").
// A limpeza é feita na leitura (cartão e IA), sem alterar o conteúdo gravado: mudar a coleta
// mudaria o hash de todas as notícias já coletadas.

const PRODUTOS_MENU = new Set([
  'CMNET', 'Reservas', 'e', 'Higs', 'CoreBanking', 'Datasul', 'Financial', 'Services', 'Fluig', 'Fly01',
  'Hotal', 'Hotel', 'Full', 'Special', 'Logix', 'PIMS', 'Protheus', 'RM', 'RMS', 'SARA', 'Sisjuri',
  'TAF', 'TSA', 'TSS', 'Virtual', 'Age',
]);

const TEMPO_LEITURA = /Tempo aproximado (?:para|de) leitura:?\s*[\d:]+\s*(?:min(?:utos)?)?\.?/gi;

function removerNavegacaoTotvs(conteudo, titulo = '') {
  let s = String(conteudo || '').replace(/\r\n?/g, '\n').trim();
  if (!/Cloud E-learning|Central de Atendimento TOTVS/i.test(s.slice(0, 400))) return s;

  // 1) Lista de produtos do menu: começa em "Central do Cliente" e segue só com nomes de produto.
  const inicioMenu = s.slice(0, 1500).search(/Central do Cliente\s/i);
  if (inicioMenu >= 0) {
    const palavras = s.slice(inicioMenu + 'Central do Cliente'.length).split(/(\s+)/);
    let consumido = 'Central do Cliente'.length;
    let produtos = 0;
    for (const parte of palavras) {
      if (!parte) continue;
      if (/^\s+$/.test(parte)) { consumido += parte.length; continue; }
      if (!PRODUTOS_MENU.has(parte)) break;
      consumido += parte.length;
      produtos += 1;
    }
    if (produtos >= 3) {
      const resto = s.slice(inicioMenu + consumido).trim();
      if (resto.length > 40) return resto;
    }
  }

  // 2) O título repetido marca o início do artigo.
  const trechoTitulo = String(titulo || '').trim().slice(0, 40);
  const idxTitulo = trechoTitulo ? s.indexOf(trechoTitulo) : -1;
  if (idxTitulo > 0 && idxTitulo < 1500) return s.slice(idxTitulo).trim();

  // 3) Último recurso: corta até o último produto conhecido do menu.
  const semNav = s.replace(/^[\s\S]{0,1200}?(?:Virtual Age|Fluig|Logix|Datasul|CMNET|Central do Cliente)[^\n.]*[.\n]?/i, '').trim();
  return semNav.length > 60 ? semNav : s;
}

function limparTextoArtigo(conteudo, titulo = '') {
  return removerNavegacaoTotvs(conteudo, titulo).replace(TEMPO_LEITURA, ' ').replace(/[ \t]+/g, ' ').trim();
}

// Resumo curto para o cartão da notícia: frases inteiras até ~220 caracteres.
function resumoCartao(conteudo, titulo = '', limite = 220) {
  const texto = limparTextoArtigo(conteudo, titulo).replace(/\s+/g, ' ').trim();
  if (!texto) return '';
  if (texto.length <= limite) return texto;
  // Divide só onde o ponto é seguido de espaço (não quebra "Appserver.ini" nem "12.1.2510").
  const frases = texto.split(/(?<=[.!?])\s+/);
  let saida = '';
  for (const frase of frases) {
    const proxima = `${saida} ${frase.trim()}`.trim();
    if (proxima.length > limite) break;
    saida = proxima;
  }
  if (saida.length >= 80) return saida;
  const corte = texto.slice(0, limite - 1);
  const ultimoEspaco = corte.lastIndexOf(' ');
  return `${(ultimoEspaco > limite * 0.6 ? corte.slice(0, ultimoEspaco) : corte).replace(/[\s,;:–—-]+$/, '')}…`;
}

module.exports = { removerNavegacaoTotvs, limparTextoArtigo, resumoCartao };
