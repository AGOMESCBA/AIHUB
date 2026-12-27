'use strict';
// Gera catalogo-talk.json a partir do contrato oficial do IA Talk (openapi-v1.yaml).
// Rode após mudar o contrato: node apps/IAHUB/backend/central-apis/gerar-talk.js
// O teste central-apis confere se o arquivo gerado está em dia.
const fs = require('node:fs');
const path = require('node:path');
const CONTRATO = path.join(__dirname, '../../../IA Talk/docs/openapi-v1.yaml');
const SAIDA = path.join(__dirname, 'catalogo-talk.json');

function gerar() {
  const doc = require('js-yaml').load(fs.readFileSync(CONTRATO, 'utf8'));
  const ref = (x) => (x?.$ref ? ref(x.$ref.slice(2).split('/').reduce((o, k) => o[k], doc)) : x);
  const amostra = (bruto, n = 0) => {
    const s = ref(bruto);
    if (!s || n > 6) return null;
    if ('example' in s) return s.example;
    if ('const' in s) return s.const;
    if (s.default !== undefined) return s.default;
    if (s.enum) return s.enum[0];
    if (s.allOf) return Object.assign({}, ...s.allOf.map(x => amostra(x, n + 1)));
    if (s.oneOf || s.anyOf) return amostra((s.oneOf || s.anyOf)[0], n + 1);
    const tipo = Array.isArray(s.type) ? s.type[0] : s.type;
    if (tipo === 'object' || s.properties) return Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, amostra(v, n + 1)]));
    if (tipo === 'array') return [amostra(s.items, n + 1)];
    return { integer: 1, number: 1, boolean: true }[tipo] ?? 'texto';
  };
  const campos = (bruto) => {
    const s = ref(bruto) || {};
    return Object.entries(s.properties || {}).map(([nome, v]) => {
      const p = ref(v);
      return { nome, tipo: String(Array.isArray(p.type) ? p.type.join(' ou ') : p.type || 'objeto'), obrigatorio: (s.required || []).includes(nome), descricao: String(p.description || '').trim() };
    });
  };
  const apis = [];
  for (const [rota, ops] of Object.entries(doc.paths)) for (const metodo of ['get', 'post', 'put', 'delete']) {
    const o = ops[metodo];
    if (!o) continue;
    const pars = [...(ops.parameters || []), ...(o.parameters || [])].map(ref);
    const corpo = ref(o.requestBody)?.content?.['application/json'];
    const exemplos = corpo?.examples
      ? Object.values(corpo.examples).map(ref).map(e => ({ titulo: e.summary || 'Exemplo', corpo: e.value }))
      : corpo ? [{ titulo: 'Exemplo', corpo: corpo.example ?? amostra(corpo.schema) }] : [];
    const [codigoOk, respostaOk] = Object.entries(o.responses).find(([c]) => c.startsWith('2')) || [];
    const cr = ref(respostaOk)?.content?.['application/json'];
    apis.push({
      id: `iatalk-${metodo}${rota.replace(/[{}]/g, '').replace(/\//g, '-')}`,
      fornecedor: 'iatalk', nome: o.summary, metodo: metodo.toUpperCase(), endereco: rota,
      restrito: /restrito/i.test(`${o.summary} ${(o.tags || []).join(' ')}`),
      objetivo: String(o.description || o.summary).trim(), leitura: metodo === 'get', formato: 'json',
      campos: [...pars.map(p => ({ nome: p.name, tipo: { path: 'no endereço', query: 'na busca', header: 'cabeçalho' }[p.in], obrigatorio: !!p.required, descricao: String(p.description || '').trim() })), ...campos(corpo?.schema)],
      exemplos,
      resposta: cr ? { codigo: Number(codigoOk), corpo: cr.example ?? Object.values(cr.examples || {})[0]?.value ?? amostra(cr.schema) } : null,
      erros: Object.keys(o.responses).filter(c => /^[45]/.test(c)).map(Number),
    });
  }
  return JSON.stringify(apis, null, 1) + '\n';
}

module.exports = { gerar, SAIDA };
if (require.main === module) { fs.writeFileSync(SAIDA, gerar()); console.log('Catálogo do IA Talk gerado.'); }
