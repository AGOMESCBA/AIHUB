'use strict';

// Grupos de arte da Central de Notícias (1 layout por grupo, claro/escuro no mesmo arquivo).
// Cada grupo define os textos padrão; o usuário pode alterar todos na tela de publicação.

const TEXTOS_COMUNS = Object.freeze({
  fonteRotulo: 'Fonte oficial:',
  linkTexto: 'Link completo na legenda ↗',
  selo: 'NOVO',
  assuntoRotulo: 'Assunto',
});

const GRUPOS_ARTE = Object.freeze({
  noticia: {
    chave: 'noticia',
    nome: 'Notícia',
    descricao: 'Fato do mercado ou do fornecedor: lançamento, evento, mudança comercial.',
    chamada: 'NOTÍCIA',
    bloco1: 'O que aconteceu',
    bloco2: 'Por que importa',
    usaDestaque: true,
    destaqueRotulo: '',
    focoIA: 'No bloco 1, conte quem anunciou o quê e para quem. Diferencie anúncio de recurso já disponível. No bloco 2, mostre em qual tarefa o leitor vai perceber a mudança e quando, se a fonte informar.',
  },
  atualizacao: {
    chave: 'atualizacao',
    nome: 'Atualização',
    descricao: 'Novidade de release, pacote ou funcionalidade nova ou melhorada.',
    chamada: 'ATUALIZAÇÃO',
    bloco1: 'O que há de novo',
    bloco2: 'Ganho para sua operação',
    usaDestaque: true,
    destaqueRotulo: 'Disponível em',
    focoIA: 'No bloco 1, explique o que a pessoa tentava fazer e o que acontecia antes da correção. Para um recurso novo, conte o que ele permite fazer. Se houver várias mudanças, separe as principais por linha, sem marcadores. No bloco 2, mostre o que acontece agora na mesma tarefa, sem prometer ganhos não documentados.',
  },
  migracao: {
    chave: 'migracao',
    nome: 'Migração de Versão',
    descricao: 'Troca de versão/release, fim de suporte de versão, virada de ambiente.',
    chamada: 'MIGRAÇÃO DE VERSÃO',
    bloco1: 'O que muda',
    bloco2: 'Como se preparar',
    usaDestaque: true,
    destaqueRotulo: 'Versão',
    focoIA: 'No bloco 1, ajude o leitor a identificar se a versão que usa será afetada e o que muda no suporte ou no funcionamento. No bloco 2, explique o que conferir antes da troca e por quê. Relacione cada pré-requisito informado à versão correta.',
  },
  boletim: {
    chave: 'boletim',
    nome: 'Boletim Técnico',
    descricao: 'Orientação técnica, fiscal ou legal: NF-e, eSocial, Reforma Tributária, configuração.',
    chamada: 'BOLETIM TÉCNICO',
    bloco1: 'O que muda',
    bloco2: 'O que fazer',
    usaDestaque: true,
    destaqueRotulo: 'Referência',
    focoIA: 'No bloco 1, comece pela tarefa de quem usa o sistema e explique em qual situação a regra se aplica. No bloco 2, indique o que conferir ou preencher e como reconhecer o resultado esperado. Mantenha o nome exato do campo ou documento para facilitar a localização.',
  },
  alerta: {
    chave: 'alerta',
    nome: 'Alerta & Prazo',
    descricao: 'Obrigatoriedade, data-limite, risco operacional, fim de suporte com data.',
    chamada: 'ALERTA & PRAZO',
    bloco1: 'Impacto',
    bloco2: 'Ação necessária',
    usaDestaque: true,
    destaqueRotulo: 'Prazo final',
    focoIA: 'No bloco 1, diga quem precisa agir e o que pode acontecer se o prazo passar, somente se a fonte indicar essa consequência. No bloco 2, explique qual ação tomar e até quando. Diferencie obrigação de recomendação. Não confunda data de publicação ou início de vigência com prazo final.',
  },
  curiosidade: {
    chave: 'curiosidade',
    nome: 'Curiosidade Técnica',
    descricao: 'Dúvida comum, dica do dia a dia, "você sabia?".',
    chamada: 'CURIOSIDADE TÉCNICA',
    bloco1: 'A resposta',
    bloco2: 'Na prática',
    usaDestaque: false,
    destaqueRotulo: '',
    focoIA: 'Em "tituloCard", faça a pergunta que o usuário faria ao encontrar a dúvida na rotina. No bloco 1, responda já na primeira frase e explique o motivo. No bloco 2, mostre como aplicar a resposta em uma situação descrita na fonte, sem inventar menus ou passos.',
  },
  informativo: {
    chave: 'informativo',
    nome: 'Informativo',
    descricao: 'Comunicado institucional da J2A: evento, webinar, horário especial, novo serviço.',
    chamada: 'INFORMATIVO J2A',
    bloco1: 'Sobre o comunicado',
    bloco2: 'Mais informações',
    usaDestaque: true,
    destaqueRotulo: 'Quando',
    mostrarSistemaPadrao: false,
    focoIA: 'No bloco 1, fale diretamente com quem recebe o comunicado da J2A. Explique o convite ou a mudança e como isso afeta a programação da pessoa. No bloco 2, diga como participar, buscar atendimento ou se organizar, conforme a fonte. Se não houver orientação adicional, deixe o bloco 2 vazio.',
  },
});

// Chaves antigas (perfil do post e estilo visual) convertidas na leitura, sem migração de dados.
const ALIAS_GRUPO = Object.freeze({
  boletim: 'boletim',
  migracao: 'migracao',
  marketing: 'atualizacao',
  urgente: 'alerta',
  curiosidade: 'curiosidade',
  'editorial-evolution': 'migracao',
  'digital-forward': 'migracao',
  'evolution-roadmap': 'migracao',
  'digital-workspace': 'migracao',
  'compliance-alert': 'alerta',
  'red-alert-premium': 'alerta',
  'insight-spotlight': 'curiosidade',
  'insight-spotlight-dark': 'curiosidade',
});

function normalizarGrupo(valor, padrao = 'boletim') {
  const chave = String(valor || '').trim();
  if (GRUPOS_ARTE[chave]) return chave;
  return ALIAS_GRUPO[chave] || padrao;
}

function obterGrupo(valor) {
  return GRUPOS_ARTE[normalizarGrupo(valor)];
}

// Limites de cada texto editável da arte (mesmos do contrato dos layouts).
const LIMITES_CONTEUDO = Object.freeze({
  chamada: 180,
  titulo: 180,
  destaque: 220,
  destaqueRotulo: 50,
  bloco1Titulo: 60,
  bloco1Texto: 480,
  bloco2Titulo: 60,
  bloco2Texto: 480,
  fonte: 80,
  data: 24,
  rodapeTitulo: 80,
  rodapeTexto: 120,
  selo: 20,
  fonteRotulo: 40,
  linkTexto: 60,
  assuntoRotulo: 30,
});

const TAGS_ESTILO = Object.freeze(['capa', 'chamada', 'titulo', 'destaque', 'bloco1', 'bloco2', 'rodape']);
const REGEX_HEX = /^#[0-9a-fA-F]{6}$/;

// Normaliza estilos opcionais por tag (cor de fundo, cor da fonte, negrito e escala de tamanho).
function normalizarEstilosArte(estilos) {
  if (!estilos || typeof estilos !== 'object' || Array.isArray(estilos)) return null;
  const saida = {};
  for (const tag of TAGS_ESTILO) {
    const bruto = estilos[tag];
    if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) continue;
    const item = {};
    const bg = String(bruto.bg || '').trim();
    if (REGEX_HEX.test(bg)) item.bg = bg.toUpperCase();
    const fg = String(bruto.fg || '').trim();
    if (REGEX_HEX.test(fg)) item.fg = fg.toUpperCase();
    if (typeof bruto.negrito === 'boolean') item.negrito = bruto.negrito;
    if (bruto.escala !== undefined && bruto.escala !== null && bruto.escala !== '') {
      const n = Math.round(Number(bruto.escala));
      if (Number.isFinite(n)) {
        const limitado = Math.max(80, Math.min(140, n));
        if (limitado !== 100) item.escala = limitado;
      }
    }
    if (Object.keys(item).length) saida[tag] = item;
  }
  return Object.keys(saida).length ? saida : null;
}

// Aceita só campos conhecidos, como texto e dentro do limite. Campo ausente = usar o padrão.
function normalizarConteudoArte(dados) {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return null;
  const saida = { grupo: normalizarGrupo(dados.grupo) };
  for (const [campo, limite] of Object.entries(LIMITES_CONTEUDO)) {
    if (dados[campo] === undefined || dados[campo] === null) continue;
    saida[campo] = String(dados[campo]).replace(/\r\n?/g, '\n').slice(0, limite);
  }
  if (dados.mostrarSistema !== undefined) saida.mostrarSistema = Boolean(dados.mostrarSistema);
  const estilos = normalizarEstilosArte(dados.estilos);
  if (estilos) saida.estilos = estilos;
  return saida;
}

// Divide o resumo antigo (2 parágrafos separados por linha em branco) nos 2 blocos.
function dividirResumoEmBlocos(resumo) {
  const texto = String(resumo || '').replace(/\r\n?/g, '\n').trim();
  if (!texto) return { bloco1Texto: '', bloco2Texto: '' };
  const partes = texto.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  return {
    bloco1Texto: (partes[0] || '').slice(0, LIMITES_CONTEUDO.bloco1Texto),
    bloco2Texto: partes.slice(1).join('\n\n').slice(0, LIMITES_CONTEUDO.bloco2Texto),
  };
}

function listarGruposPublicos() {
  return Object.values(GRUPOS_ARTE).map(g => ({
    chave: g.chave,
    nome: g.nome,
    descricao: g.descricao,
    chamada: g.chamada,
    bloco1: g.bloco1,
    bloco2: g.bloco2,
    usaDestaque: g.usaDestaque,
    destaqueRotulo: g.destaqueRotulo,
    mostrarSistemaPadrao: g.mostrarSistemaPadrao !== false,
  }));
}

module.exports = {
  GRUPOS_ARTE,
  ALIAS_GRUPO,
  TEXTOS_COMUNS,
  LIMITES_CONTEUDO,
  TAGS_ESTILO,
  normalizarGrupo,
  obterGrupo,
  normalizarEstilosArte,
  normalizarConteudoArte,
  dividirResumoEmBlocos,
  listarGruposPublicos,
};
