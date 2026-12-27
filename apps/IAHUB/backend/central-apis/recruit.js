'use strict';

// Leitura (nunca gravação) do SE Flow API do IA Recruit, para mostrar o que a empresa já cadastrou lá
// e usar como modelo. Valor de cabeçalho não sai daqui: pode ter token.
const fs = require('node:fs');
const path = require('node:path');
const PASTA = path.join(__dirname, '../../../IA Recruit/data');

const nomeVariavel = (n) => String(n || '').replace(/[^\w]/g, '_').replace(/^(?=\d)/, '_') || 'campo';

// No Recruit, {{form_fields}} e {{grid_rows}} são blocos que o motor gera a partir dos campos mapeados.
// Aqui viram XML escrito por extenso, com uma variável por campo e uma lista chamada `linhas`.
function converter(template, mapeamentos) {
  const { buildFormFieldsBlock, buildGridRowsBlock } = require('../../../IA Recruit/backend/integracoes/SEApiConfigurator/engine');
  const comCampo = mapeamentos.filter(m => m.se_field_id?.trim());
  const variaveis = Object.fromEntries(comCampo.map(m => [m.source_field, `{{${nomeVariavel(m.source_field)}}}`]));
  const exemplo = {}, por = (m) => m.default_value || `exemplo de ${m.source_field}`;
  let modelo = template?.xml_template || '';
  if (modelo.includes('{{form_fields}}')) {
    const bloco = buildFormFieldsBlock(comCampo, variaveis, template.block_xml_template);
    modelo = modelo.replaceAll('{{form_fields}}', () => bloco);
    for (const m of comCampo) exemplo[nomeVariavel(m.source_field)] = por(m);
  }
  if (modelo.includes('{{grid_rows}}')) {
    const linha = buildGridRowsBlock(comCampo, [variaveis], template.block_xml_template);
    modelo = modelo.replaceAll('{{grid_rows}}', () => `{{#linhas}}${linha}\n{{/linhas}}`);
    exemplo.linhas = [Object.fromEntries(comCampo.map(m => [nomeVariavel(m.source_field), por(m)]))];
  }
  for (const m of mapeamentos) if (m.placeholder && modelo.includes(`{{${m.placeholder}}}`)) exemplo[m.placeholder] = por(m);
  return { modelo, exemplo };
}

function cadastros(empresaId, pasta = PASTA) {
  const arquivo = path.join(pasta, `empresa_${Number(empresaId)}.json`);
  if (!fs.existsSync(arquivo)) return [];
  let d;
  try { d = JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { throw Object.assign(new Error('Não foi possível ler o cadastro do IA Recruit agora.'), { status: 503 }); }
  const lista = (n) => (Array.isArray(d[n]) ? d[n] : []);
  return lista('se_api_configs').map(c => {
    const t = lista('se_api_templates').find(x => x.id === c.template_id);
    let caminho = '';
    try { caminho = new URL(c.endpoint).pathname; } catch { /* endereço incompleto no Recruit */ }
    return {
      id: c.id, nome: c.nome, descricao: c.descricao || '', ativo: !!c.ativo, metodo: c.method || 'POST', caminho, ...converter(t, lista('se_api_mappings').filter(m => m.config_id === c.id)), modelo_nome: t?.nome || null,
      cabecalhos: lista('se_api_headers').filter(h => h.config_id === c.id).map(h => h.key),
      campos: lista('se_api_mappings').filter(m => m.config_id === c.id).map(m => ({ origem: m.source_field, destino: m.se_field_id || null, variavel: m.placeholder || null })),
      fluxos: lista('se_api_flow_steps').filter(s => s.config_id === c.id).map(s => lista('se_api_flows').find(f => f.id === s.flow_id)?.nome).filter(Boolean),
    };
  });
}
module.exports = { cadastros, converter };
