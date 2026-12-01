'use strict';

const RAIZ_TALK = 'apps/IA Talk/';
const ARQUIVOS_DEPLOY_PERMITIDOS = new Set([
  'deploy/0-gerar-pacote.ps1',
  'deploy/ia-talk/0-gerar-pacote.ps1',
  'deploy/ia-talk/1-preparar-primeira-instalacao.ps1',
  'deploy/ia-talk/3-atualizar.ps1',
  'deploy/ia-talk/4-restaurar.ps1',
  'deploy/ia-talk/fontes-restaurar.ps1',
  'deploy/ia-talk/LEIA-ME-PRIMEIRA.md',
]);
const FORA_DA_PRIMEIRA_HOMOLOGACAO = [
  'apps/IA Talk/prototipos/',
  'apps/IA Talk/backend/lib/acesso-hibrido/',
  'apps/IA Talk/backend/lib/associacao-atendimento/',
  'apps/IA Talk/backend/lib/configuracao-atuacao/',
  'apps/IA Talk/backend/lib/inativacao-atendente/',
  'apps/IA Talk/backend/lib/operacoes-externas/',
  'apps/IA Talk/backend/lib/permissoes-conversa/',
];

const OBRIGATORIOS = [
  'apps/IA Talk/backend/atuacao/index.js',
  'apps/IA Talk/backend/atendimento/transferencia-lote.js',
  'apps/IA Talk/backend/lib/transferencia-lote/index.js',
  'apps/IA Talk/backend/grupos/registro-grupo.js',
  'apps/IA Talk/backend/grupos/associacao-atendimento.js',
  'apps/IA Talk/backend/grupos-corporativos/index.js',
  'apps/IA Talk/backend/rotas/grupos.js',
  'apps/IA Talk/backend/grupos/historico.js',
  'apps/IA Talk/backend/lib/possiveis-duplicatas/index.js',
  'apps/IA Talk/backend/lib/recuperacao-grupo/index.js',
  'apps/IA Talk/frontend/js/talk-transferencia-lote.js',
  'apps/IA Talk/frontend/js/telas/atuacao-hibrida.js',
  'apps/IA Talk/frontend/js/telas/grupos-corporativos.js',
  'apps/IA Talk/frontend/css/telas/grupos-corporativos.css',
  'apps/IA Talk/frontend/vendor/tabulator/tabulator.min.css',
  'apps/IA Talk/frontend/vendor/tabulator/tabulator.min.js',
  'apps/IA Talk/frontend/vendor/tabulator/LICENSE',
];

function normalizar(arquivo) {
  return String(arquivo || '').replaceAll('\\', '/').replace(/^\.\//, '');
}

function avaliarArquivos({ alterados = [], presentes = [] } = {}) {
  const lista = [...new Set(alterados.map(normalizar).filter(Boolean))];
  const conjuntoPresentes = new Set(presentes.map(normalizar));
  const foraDoProduto = lista.filter((arquivo) => !arquivo.startsWith(RAIZ_TALK) && !ARQUIVOS_DEPLOY_PERMITIDOS.has(arquivo));
  const adiados = lista.filter((arquivo) => FORA_DA_PRIMEIRA_HOMOLOGACAO.some((prefixo) => arquivo.startsWith(prefixo)));
  const ausentes = OBRIGATORIOS.filter((arquivo) => !conjuntoPresentes.has(arquivo));
  const bloqueios = [];

  if (foraDoProduto.length) bloqueios.push({ codigo: 'fora_ia_talk', arquivos: foraDoProduto });
  if (adiados.length) bloqueios.push({ codigo: 'escopo_adiado', arquivos: adiados });
  if (ausentes.length) bloqueios.push({ codigo: 'arquivo_obrigatorio_ausente', arquivos: ausentes });

  return {
    pronto: bloqueios.length === 0,
    quantidade_alterados: lista.length,
    bloqueios,
  };
}

module.exports = {
  FORA_DA_PRIMEIRA_HOMOLOGACAO,
  OBRIGATORIOS,
  avaliarArquivos,
};
