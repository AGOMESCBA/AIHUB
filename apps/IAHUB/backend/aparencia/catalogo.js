// Lista única de rotinas do IAHub, montada a partir dos próprios menus: não existe segunda lista para
// ficar desatualizada. Rotina nova no menu aparece aqui sem alterar este arquivo.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RAIZ = path.join(__dirname, '..', '..', '..', '..');
const MENUS = {
  recrutamento: 'apps/IA Recruit/frontend/js/sidebar.js',
  'ia-command': 'apps/IA Command/frontend/js/sidebar.js',
  'ia-service': 'apps/IA Service/frontend/js/sidebar.js',
  'master-crypto': 'apps/Master Crypto/frontend/js/sidebar.js',
  'ia-talk': 'apps/IA Talk/frontend/js/talk-sidebar.js',
};

// Avalia só o array do menu; variáveis citadas nele (ex.: radarHref) viram null.
function literal(fonte, marcador) {
  const base = fonte.indexOf(marcador);
  if (base < 0) throw new Error(`${marcador} não encontrado`);
  const inicio = fonte.indexOf('[', base);
  let nivel = 0;
  let fim = inicio;
  for (; fim < fonte.length; fim++) {
    if (fonte[fim] === '[') nivel++;
    else if (fonte[fim] === ']' && --nivel === 0) break;
  }
  const qualquer = new Proxy({}, { has: () => true, get: (_t, k) => (k === Symbol.unscopables ? undefined : null) });
  return JSON.parse(JSON.stringify(vm.runInNewContext(`(${fonte.slice(inicio, fim + 1)})`, qualquer, { timeout: 1000 })));
}

const slug = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const texto = (html) => String(html).replace(/&amp;/g, '&').trim();

function doMenu(sistema, arquivo) {
  const menu = literal(fs.readFileSync(path.join(RAIZ, arquivo), 'utf8'), 'const MENU');
  const lista = [];
  const andar = (itens, secao) => itens.forEach((i) => {
    if (i.items) return andar(i.items, secao);
    lista.push({ sistema, id: i.id, permissao: i.rotina || i.id, nome: i.label, secao, somente_admin: !!i.somenteAdmin });
  });
  menu.forEach((s) => andar(s.items || [], s.label));
  return lista;
}

function daLicita() {
  const html = fs.readFileSync(path.join(RAIZ, 'apps/IA Licita/frontend/shell.html'), 'utf8');
  const lista = [];
  let secao = '';
  for (const m of html.matchAll(/<div class="nav-section-hdr[\s\S]*?class="nav-label">([^<]+)|<a href="[^"]*" class="nav-item([^>]*)>[\s\S]*?class="nav-label">([^<]+)/g)) {
    if (m[1]) { secao = texto(m[1]); continue; }
    const permissao = m[2].match(/data-rotina="([^"]+)"/)[1];
    lista.push({
      sistema: 'ia-licita', id: m[2].match(/data-tab-id="([^"]+)"/)?.[1] || permissao, permissao,
      nome: texto(m[3]), secao, somente_admin: /data-somente-admin="1"/.test(m[2]),
    });
  }
  return lista;
}

function daGestao() {
  const html = fs.readFileSync(path.join(RAIZ, 'apps/IA Administracao/frontend/administracao.html'), 'utf8');
  return literal(html, 'const INI_GRUPOS').flatMap((g) => g.itens.map(([id, nome]) => (
    { sistema: 'ia-admin', id, permissao: id, nome, secao: g.titulo, somente_admin: true })));
}

let cache = null;
// Um menu ilegível não derruba os demais: aquele sistema só fica fora da pesquisa.
function rotinas() {
  if (cache) return cache;
  const partes = [...Object.entries(MENUS).map(([s, a]) => () => doMenu(s, a)), daLicita, daGestao];
  cache = partes.flatMap((parte) => {
    try { return parte(); } catch (e) { console.error('[aparencia] menu fora do catálogo:', e.message); return []; }
  });
  // O IA Command usa o mesmo id (permissão) em mais de uma tela: nesses casos o nome completa a chave.
  const vezes = {};
  cache.forEach((r) => { const k = `${r.sistema}|${r.id}`; vezes[k] = (vezes[k] || 0) + 1; });
  cache.forEach((r) => {
    const k = `${r.sistema}|${r.id}`;
    r.chave = vezes[k] > 1 ? `${k}--${slug(r.nome)}` : k;
  });
  return cache;
}

module.exports = { rotinas };
