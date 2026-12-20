// Dados do IAHub só para teste: troca o crud (empresas.json, usuarios.json...) e o
// platform-store (iahub-platform.db) por versões em memória. Assim os testes não
// dependem dos dados reais da máquina (passam em qualquer pasta, inclusive uma
// worktree sem apps/IAHUB/data) e não leem nem gravam a pasta de dados real.
// Precisa ser o PRIMEIRO require do teste (antes de qualquer serviço do IA Service).
//
// Semeia o mínimo que os testes de login/consultor usam: empresas J2A (1) e C3I (2)
// e os usuários IAHub 1 e 2. A Platform começa vazia (legado: SVC_ALLOW_LEGACY_CONSULTORES);
// o teste pode trocar listarIaServicePorTelefone / iaServicePlatformDisponivel.

const path = require('path');

const IAHUB = path.join(__dirname, '..', '..', '..', 'IAHUB', 'backend');

const tabelas = {
  empresas: [
    { id: 1, razao_social: 'J2A Consultoria', nome: 'J2A Consultoria', ativo: true },
    { id: 2, razao_social: 'C3I Systems', nome: 'C3I Systems', ativo: true },
  ],
  usuarios: [
    { id: 1, nome: 'Administrador (teste)', email: 'admin@teste.local', role: 'admin', ativo: true },
    { id: 2, nome: 'Analista (teste)', email: 'analista@teste.local', role: 'user', ativo: true },
  ],
};

const lista = (arquivo) => (tabelas[arquivo] ||= []);
const proximoId = (l) => (l.length ? Math.max(...l.map(i => i.id || 0)) + 1 : 1);

// Mesma API e mesmas regras de apps/IAHUB/backend/crud/index.js, só que em memória.
const crud = {
  listar(arquivo, filtros = {}) {
    let dados = lista(arquivo).slice();
    for (const [campo, valor] of Object.entries(filtros)) dados = dados.filter(item => item[campo] === valor);
    return dados;
  },
  buscarPorId(arquivo, id) { return lista(arquivo).find(item => item.id === Number(id)) ?? null; },
  buscarPor(arquivo, campo, valor) { return lista(arquivo).find(item => item[campo] === valor) ?? null; },
  criar(arquivo, dados) {
    const l = lista(arquivo);
    const novo = { id: proximoId(l), ...dados, criado_em: new Date().toISOString() };
    l.push(novo);
    return novo;
  },
  atualizar(arquivo, id, dados) {
    const l = lista(arquivo);
    const idx = l.findIndex(item => item.id === Number(id));
    if (idx === -1) return null;
    const { id: _id, criado_em: _c, ...patch } = dados;
    l[idx] = { ...l[idx], ...patch, atualizado_em: new Date().toISOString() };
    return l[idx];
  },
  excluir(arquivo, id) {
    const l = lista(arquivo);
    const idx = l.findIndex(item => item.id === Number(id));
    if (idx === -1) return false;
    l.splice(idx, 1);
    return true;
  },
};

// Platform vazia. Qualquer outra função não prevista falha de forma clara (nunca abre o banco real).
const estilos = new Map();
const platformStore = {
  listarIaServicePorTelefone: () => [],
  listarIaServicePorEmpresa: () => [],
  iaServicePlatformDisponivel: () => false,
  obterEstiloResposta: (empresaId, telefone) => estilos.get(`${empresaId}|${telefone}`) || 'ORIGINAL',
  definirEstiloResposta: (empresaId, telefone, estilo) => { estilos.set(`${empresaId}|${telefone}`, estilo); },
  getDB: () => { throw new Error('Teste: banco real da Platform desligado (tests/helpers/iahub-dados-teste.js).'); },
};

function trocar(modulo, exportsFalso) {
  const arquivo = require.resolve(path.join(IAHUB, modulo));
  require.cache[arquivo] = { id: arquivo, filename: arquivo, loaded: true, exports: exportsFalso };
}
trocar('crud', crud);
trocar('platform-store', platformStore);

module.exports = { tabelas, crud, platformStore };
