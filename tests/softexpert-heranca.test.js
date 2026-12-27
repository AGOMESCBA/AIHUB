'use strict';
// Conexão do SoftExpert herdada da Jaade ou do IA Recruit, e o aviso "pronta para ligar". Arquivos
// temporários, banco em memória, sem rede.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const Database = require('better-sqlite3');
const H = path.join(__dirname, '../apps/IAHUB/backend'), db = new Database(':memory:');
{ const f = require.resolve(path.join(H, 'platform-store')); require.cache[f] = { id: f, filename: f, loaded: true, exports: { getDB: () => db, getSearchConfig: () => null } }; }
process.env.IAHUB_PLATFORM_CRYPTO_KEY = 'chave-de-teste';
const store = require(path.join(H, 'parametros/store')), cx = require(path.join(H, 'central-apis/softexpert-conexao')), pr = require(path.join(H, 'central-apis/prontidao'));
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'heranca-')), arq = path.join(pasta, 'retorno.json');
after(() => fs.rmSync(pasta, { recursive: true, force: true }));
const env = { SVC_SOFTEXPERT_RETORNO_CONFIG: arq, CHAVE_A: 'chave-da-jaade-1', CHAVE_B: 'chave-da-jaade-2', SVC_WHATSAPP_OTP_SECRET: 's' }, op = { env, pasta };
const contrato = (e, x = {}, analistas = { 9: { apiKeyEnv: 'CHAVE_A' } }) => ({ empresaId: e, origem: 'https://se.com', contratoValidado: true, envioHabilitado: true, authorizationMode: 'jwt', autoria: { analistas }, ...x });
const jaade = (...empresas) => fs.writeFileSync(arq, JSON.stringify({ versao: 1, empresas }));
const recruit = (e, d) => fs.writeFileSync(path.join(pasta, `empresa_${e}.json`), JSON.stringify(d));
const P = 'softexpert.conexao.', salvar = (e, a) => store.salvar(e, { alteracoes: a }, { usuario: 't' });

test('sem cadastro, usa a chave da Jaade da própria empresa; nunca a gravação', () => {
  jaade(contrato(1), contrato(3, {}, { 9: { apiKeyEnv: 'CHAVE_A' }, 8: { apiKeyEnv: 'CHAVE_B' } }), contrato(4, { contratoValidado: false }));
  assert.deepEqual(cx.conexao(1, op), { origem: 'https://se.com', chave: 'chave-da-jaade-1', autenticacao: 'jwt', gravacao: false, de: 'Jaade' });
  assert.equal(cx.conexao(2, op).chave, '', 'empresa sem contrato não herda de outra');
  assert.deepEqual([cx.conexao(3, op).chave, cx.conexao(3, op).ambigua], ['', 'A Jaade usa mais de uma chave no mesmo servidor. Cadastre a chave em IA Gestão › Parâmetros › SoftExpert.'], 'duas chaves: não escolhe');
  assert.equal(cx.conexao(4, op).chave, '');
  assert.ok(!JSON.stringify(cx.paraTela(1, op)).includes('chave-da-jaade'), 'a tela não recebe a chave');
  env.CHAVE_A = 'chave-trocada-1'; assert.equal(cx.conexao(1, op).chave, 'chave-trocada-1', 'troca na origem vale na hora'); env.CHAVE_A = 'chave-da-jaade-1';
});

test('sem Jaade, usa o IA Recruit; endereço interno ou sem https é ignorado', () => {
  recruit(5, { se_api_flow_steps: [{ flow_id: 7, config_id: 1 }], se_config: { integration_source: 'flow', se_api_flow_id: 7, se_url: 'https://rec.com/apigateway/se/ws/fm_ws.php', se_token: 'token-recruit-1' }, se_api_configs: [{ id: 1, ativo: true, endpoint: 'https://rec.com/apigateway/se/ws/wf_ws.php' }, { id: 2, ativo: false, endpoint: 'https://velho.com/x' }], se_api_headers: [{ config_id: 1, key: 'Authorization', value: 'token-recruit-1' }, { config_id: 2, key: 'Authorization', value: 'token-velho-123' }] });
  assert.deepEqual(cx.conexao(5, op), { origem: 'https://rec.com', chave: 'token-recruit-1', autenticacao: 'jwt', gravacao: false, de: 'IA Recruit' });
  recruit(6, { se_config: { se_url: 'https://rec.com/x', se_token: 'Bearer token-recruit-2' } });
  assert.deepEqual([cx.conexao(6, op).chave, cx.conexao(6, op).autenticacao], ['token-recruit-2', 'bearer']);
  for (const u of ['http://rec.com/x', 'https://192.168.0.5/x', '']) { recruit(6, { se_config: { se_url: u, se_token: 'token-recruit-2' } }); assert.equal(cx.conexao(6, op).chave, '', u); }
});

test('o que está em Parâmetros vence, e a chave herdada não vai para outro endereço', () => {
  salvar(1, { [`${P}endereco`]: 'https://outro.com' }); assert.equal(cx.conexao(1, op).chave, '');
  salvar(1, { [`${P}endereco`]: 'https://se.com' }); assert.equal(cx.conexao(1, op).chave, 'chave-da-jaade-1');
  salvar(1, { [`${P}chave`]: 'chave-digitada-1' }); assert.deepEqual([cx.conexao(1, op).chave, cx.conexao(1, op).de], ['chave-digitada-1', 'Parâmetros']); assert.deepEqual(cx.paraTela(1, op), {});
});

test('aviso de pronta para ligar', () => {
  const v = (id, e = env) => pr.verificar(id, { env: e, pasta });
  assert.equal(Object.keys(v(1).rotinas).length, require(path.join(H, 'central-apis/chaves')).ROTINAS.length, 'toda rotina tem resposta');
  assert.equal(v(1).rotinas['svc-jaade-pa'], null); assert.match(v(2).rotinas['svc-jaade-pa'], /não usa a Jaade/); assert.match(v(4).rotinas['svc-jaade-pa'], /desabilitado/);
  assert.equal(v(5).rotinas['rec-se-flow'], null); assert.match(v(5).rotinas['rec-se-curriculo'], /vão por fluxo/);
  { const d = (se_config, molde = '') => { recruit(8, { se_config: { se_token: 't', ...se_config }, se_api_configs: [{ id: 1, nome: 'Grade', ativo: true, endpoint: 'https://a.com/x', template_id: 1 }], se_api_headers: [{ config_id: 1, key: 'Authorization', value: 'x' }], se_api_flow_steps: [{ flow_id: 2, config_id: 1 }], se_api_templates: [{ id: 1, xml_template: molde }] }); return v(8).rotinas; };
    assert.equal(d({})['rec-se-curriculo'], null); assert.match(d({})['rec-se-flow'], /Não está em uso/);
    assert.match(d({ integration_source: 'grid', se_api_grid_flow_id: 2 }, '<a>SEU_RELACIONAMENTO</a>')['rec-se-flow'], /"Grade" ainda tem textos de exemplo/); assert.equal(d({ integration_source: 'grid', se_api_grid_flow_id: 2 }, '<a>DDCDT</a>')['rec-se-flow'], null); } assert.match(v(2).rotinas['rec-se-flow'], /não tem/);
  assert.equal(v(1).rotinas['svc-login-chat'], null); assert.match(v(1, {}).rotinas['svc-login-chat'], /segredo/); assert.match(v(1).rotinas['cmd-telegram'], /não está configurado/);
  assert.deepEqual(v(5).conexoes.map(c => !c.falta), [true, false, false]); assert.match(v(3).conexoes[0].falta, /mais de uma chave/);
  const jwt = (exp) => `x.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.y`;
  recruit(7, { se_config: { se_url: 'https://a.com/x', se_token: jwt(1000) }, se_api_configs: [{ id: 1, ativo: true, endpoint: 'https://b.com/x' }], se_api_headers: [{ config_id: 1, key: 'Authorization', value: jwt(4102444800) }] });
  assert.match(v(7).conexoes[0].falta, /mais de um servidor SoftExpert \(a\.com e b\.com\)/);
  salvar(7, { [`${P}endereco`]: 'https://b.com' }); assert.equal(v(7).conexoes[0].falta, null); assert.match(v(7).conexoes[0].nota, /01\/01\/2100/);
  salvar(7, { [`${P}endereco`]: 'https://a.com' }); assert.match(v(7).conexoes[0].falta, /venceu em 01\/01\/1970/);
  assert.ok(!/chave-da-jaade|token-recruit|chave-digitada/.test(JSON.stringify([1, 3, 5].map(e => v(e)))), 'nenhuma chave sai');
});
