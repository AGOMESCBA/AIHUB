'use strict';
// Ajuste único do servidor SoftExpert do IA Recruit. Pasta temporária, sem rede e sem chave real.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { ajustar } = require('../apps/IA Recruit/backend/integracoes/SEApiConfigurator/ajuste-servidor');
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'recruit-ajuste-')), logs = [];
after(() => fs.rmSync(pasta, { recursive: true, force: true }));
const arq = (e, x = '') => path.join(pasta, `empresa_${e}${x}.json`), ler = (e, x) => JSON.parse(fs.readFileSync(arq(e, x), 'utf8'));
const VELHO = 'https://j2aconsultoria.softexpert.app/apigateway/se/ws/wf_ws.php';
const base = () => ({ vagas: [{ id: 1, titulo: 'Ação' }], se_config: { se_token: 'fica' }, se_api_configs: [{ id: 1, endpoint: VELHO }, { id: 2, endpoint: 'https://outro.com/x' }, { id: 3, endpoint: VELHO }],
  se_api_headers: [{ config_id: 1, key: 'Authorization', value: 'velha' }, { config_id: 1, key: 'SOAPAction', value: 'a' }, { config_id: 2, key: 'Authorization', value: 'outra' }] });
const gravar = (e, d) => fs.writeFileSync(arq(e), JSON.stringify(d));
const jaade = { origem: 'https://jaade.com', chave: 'chave-secreta', autenticacao: 'jwt', de: 'Jaade' };
const rodar = (conexoes) => ajustar({ pasta, herdada: (e) => conexoes[e] || null, log: (m) => logs.push(m) });

test('troca só o servidor recusado, da própria empresa, uma vez, com cópia', () => {
  gravar(1, base()); rodar({ 1: jaade });
  const d = ler(1);
  assert.deepEqual(d.se_api_configs.map(c => c.endpoint), ['https://jaade.com/apigateway/se/ws/wf_ws.php', 'https://outro.com/x', 'https://jaade.com/apigateway/se/ws/wf_ws.php']);
  assert.deepEqual(d.se_api_headers.map(h => [h.config_id, h.value]), [[1, 'chave-secreta'], [1, 'a'], [2, 'outra'], [3, 'chave-secreta']]);
  assert.deepEqual([d.vagas, d.se_config], [base().vagas, base().se_config]);
  assert.deepEqual(ler(1, '.antes-servidor-softexpert'), base());
  assert.ok(!logs.join().includes('chave-secreta'));
  const g = { ...base(), se_config: { se_url: 'https://jaade.com/x', se_token: 't', integration_source: 'grid', se_api_grid_flow_id: 2 } }; gravar(6, g); rodar({ 6: jaade });
  assert.deepEqual(ler(6).se_config, { ...g.se_config, integration_source: 'legacy', campo_vaga: 'OUTR' });
  d.se_api_configs[0].endpoint = VELHO; gravar(1, d); rodar({ 1: jaade }); assert.equal(ler(1).se_api_configs[0].endpoint, VELHO, 'não desfaz escolha posterior');
});

test('sem conexão única da Jaade, com arquivo ruim ou sem o servidor antigo: não muda nada', () => {
  fs.writeFileSync(arq(1), '{ruim');
  for (const [e, c] of [[2, null], [3, { ...jaade, de: 'IA Recruit' }], [4, { ambigua: true, de: 'Jaade' }]]) { gravar(e, base()); rodar({ [e]: c }); assert.deepEqual(ler(e), base()); }
  gravar(5, { se_api_configs: [] }); rodar({ 5: jaade }); assert.deepEqual(ler(5), { se_api_configs: [] });
  assert.equal(fs.readFileSync(arq(1), 'utf8'), '{ruim');
  assert.doesNotThrow(() => ajustar({ pasta: path.join(pasta, 'nao-existe'), herdada: () => null, log() {} }));
});

test('envio direto leva a vaga no campo escolhido; sem campo, o pedido sai como antes', () => {
  const s = require('../apps/IA Recruit/backend/integracoes/SECurriculo/service');
  const c = { nome: 'Ana', outros: 'CNH B', vaga_texto: s.textoVaga(1, 'Analista & Pleno') };
  const valor = (cfg, campo) => new RegExp(`<urn:TableFieldID>${campo}</urn:TableFieldID>\\s*<urn:TableFieldValue>([^<]*)`).exec(s.montarSoap(c, cfg))?.[1];
  assert.equal(valor({ campo_vaga: 'outr' }, 'OUTR'), 'Vaga 1 - Analista &amp; Pleno\nCNH B');
  assert.equal(valor({ campo_vaga: 'NMVAGA' }, 'NMVAGA'), 'Vaga 1 - Analista &amp; Pleno'); assert.equal(valor({ campo_vaga: 'NMVAGA' }, 'OUTR'), 'CNH B');
  assert.equal(s.montarSoap(c, {}), s.montarSoap({ ...c, vaga_texto: '' }, { campo_vaga: 'OUTR' })); assert.equal(s.textoVaga(null, null), '');
});
