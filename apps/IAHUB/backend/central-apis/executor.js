'use strict';

// Execução das APIs da Central. Os sistemas chamam `executar`; a tela usa `previa` e `executar` com teste.
//   const { executar } = require('<raiz>/apps/IAHUB/backend/central-apis/executor');
//   const r = await executar({ api: 'api-consulta-cep', empresaId: 1, dados: { cep: '78000000' }, origem: 'IA Service: cadastro' });
//   r = { ok, status, ms, corpo, motivo, indeterminado }
const lib = require('../../../../packages/integracoes');
const banco = require('./banco');

const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });

// Piloto: consultas do IA Talk que não mudam nada, com o token que a empresa já tem em Parâmetros.
const PILOTO = Object.freeze({ 'iatalk-get-canais': '/canais', 'iatalk-get-listas-destinatarios': '/listas-destinatarios', 'iatalk-get-modelos-noticias': '/modelos-noticias' });

const prontas = require('./apis-prontas');
const proprias = require('./proprias');
/** APIs que já vêm com o IAHub: não dependem de cadastro na Central. Só as próprias (SoftExpert e serviços) podem gravar. */
const ehNativa = (api) => Object.hasOwn(PILOTO, api) || prontas.ehPronta(api) || proprias.eh(api);
const nativaLeitura = (api) => !proprias.eh(api) || proprias.leitura(api);

function _preparar(api, empresaId, teste, dados) {
  if (prontas.ehPronta(api)) return prontas.preparar(api, empresaId, dados);
  if (Object.hasOwn(PILOTO, api)) {
    const token = String(require('../parametros/store').valores(empresaId)['iatalk.envio.token'] || '').trim();
    const raiz = process.env.IA_TALK_INTERNAL_URL || `http://127.0.0.1:${process.env.IA_TALK_PORT || 3050}`;
    return { def: { metodo: 'GET', caminho: PILOTO[api], formato: 'nenhum', leitura: true, cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.token}}' }] }, base: `${raiz.replace(/\/+$/, '')}/app/ia-talk/api/v1`, segredos: { token }, interno: raiz.startsWith('http:'), dica: 'Cadastre o token em IA Gestão › Parâmetros › Envio pelo IA Talk.' };
  }
  const def = banco.obter(api);
  if (def.situacao !== 'ativa' && !(teste && def.situacao === 'rascunho')) throw erro('Esta API não está ativa.', 409);
  const c = banco.conexaoParaUso(api, empresaId);
  if (!c) throw erro('Esta empresa ainda não tem conexão para esta API. Informe o endereço.', 409);
  return { def, ...c, interno: false, dica: 'Complete a conexão da empresa.' };
}

/** Mostra a chamada pronta, com segredo escondido. Não envia nada. */
function previa({ api, empresaId, dados = {}, definicao = null }) {
  if (definicao) return lib.montar({ ...definicao, cabecalhos: Array.isArray(definicao.cabecalhos) ? definicao.cabecalhos : [] }, { base: 'https://endereco-da-empresa', dados, mascarar: true });
  if (proprias.eh(api)) return proprias.previa(api, empresaId, dados);
  const p = _preparar(api, empresaId, true, dados);
  return lib.montar(p.def, { base: p.base, dados: p.dados || dados, segredos: p.segredos, interno: p.interno, mascarar: true });
}

async function executar({ api, empresaId, dados = {}, origem, usuario = null, teste = false, timeoutMs, sistemaId = null }) {
  if (!Number.isSafeInteger(Number(empresaId)) || Number(empresaId) < 1) throw erro('Empresa obrigatória.');
  if (!origem) throw erro('Informe a rotina que está chamando (origem).');
  const registrar = (servidor, metodo, r, versao) => {
    try { banco.registrarChamada({ empresaId, api, versao, origem: String(origem).slice(0, 120), usuario, metodo, servidor, ...r }); } catch (err) { console.error('[Central de APIs] Chamada feita, mas não registrada:', err.message); }
  };
  if (proprias.eh(api)) {
    const { r, servidor, segredos = {}, metodo = 'POST' } = await proprias.executar(api, Number(empresaId), dados, { timeoutMs, sistemaId, origem: String(origem).slice(0, 120) });
    registrar(servidor, metodo, r);
    return { ...r, corpo: lib.ocultar(r.corpo, segredos) };
  }
  const p = _preparar(api, Number(empresaId), teste, dados);
  const chamada = lib.montar(p.def, { base: p.base, dados: p.dados || dados, segredos: p.segredos, interno: p.interno });
  if (chamada.faltando.some(n => n.startsWith('segredo.'))) throw erro(`Falta o segredo da conexão. ${p.dica}`, 409);
  if (chamada.faltando.length) throw erro(`Faltam dados: ${chamada.faltando.join(', ')}.`);
  const r = await lib.enviar(chamada, { leitura: !!p.def.leitura, sucesso: p.def.sucesso, interno: p.interno, timeoutMs });
  registrar(new URL(chamada.url).host, chamada.metodo, r, p.def.versao);
  return { ...r, corpo: lib.ocultar(r.corpo, p.segredos) };
}

module.exports = { previa, executar, PILOTO, ehNativa, nativaLeitura, NATIVAS: [...Object.keys(PILOTO), ...Object.keys(prontas.PRONTAS), ...proprias.IDS] };
