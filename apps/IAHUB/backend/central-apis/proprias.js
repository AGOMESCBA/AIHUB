'use strict';

// APIs que já vêm com o IAHub e têm regra própria: SoftExpert e serviços. Um ponto só para quem pergunta.
const softexpert = require('./softexpert');
const servicos = require('./servicos');
const de = (api) => (softexpert.eh(api) ? softexpert : servicos.eh(api) ? servicos : null);

const eh = (api) => !!de(api);
const leitura = (api) => de(api).leitura(api);
const listasDe = (api) => de(api)?.listasDe(api) || [];
const foraDaLista = (api, dados, permitidos) => de(api)?.foraDaLista(api, dados, permitidos) || null;
const previa = (api, empresaId, dados) => de(api).previa(api, empresaId, dados);
const executar = (api, empresaId, dados, ctx) => de(api).executar(api, empresaId, dados, ctx);

function conferirListas(api, permitidos) {
  const p = permitidos && typeof permitidos === 'object' && !Array.isArray(permitidos) ? permitidos : {}, r = {};
  for (const l of listasDe(api)) {
    const v = [...new Set((Array.isArray(p[l.id]) ? p[l.id] : []).map(x => String(x).trim()).filter(Boolean))];
    if (v.length > 300 || v.some(x => x.length > 200)) throw Object.assign(new Error(`${l.nome}: lista grande demais.`), { status: 400 });
    if (!v.length && l.obrigatoria) throw Object.assign(new Error(`Informe ${l.nome.toLowerCase()} que o sistema pode usar em "${api}".`), { status: 400 });
    if (v.length) r[l.id] = v;
  }
  return r;
}

module.exports = { eh, leitura, listasDe, conferirListas, foraDaLista, previa, executar, custo: servicos.custo, estimativa: (api, e, d) => (servicos.eh(api) ? servicos.estimativa(api, e, d) : 0), IDS: [...softexpert.IDS, ...servicos.IDS] };
