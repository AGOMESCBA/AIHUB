'use strict';

// De onde vem a conexão do SoftExpert de cada empresa. Vale o que está em Parâmetros; o que faltar é
// herdado, na hora da leitura, do que a Jaade ou o IA Recruit já usam. Nada é copiado nem gravado:
// trocar a chave no sistema de origem já vale aqui. A gravação nunca é herdada.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const se = require('../../../../packages/softexpert');
const { ipInterno } = require('../../../../packages/integracoes');
const origens = { pasta: path.join(__dirname, '../../../IA Recruit/data') }; // os testes trocam por uma pasta temporária
const P = 'softexpert.conexao.';

function candidato(endereco, bruta, autenticacao, de) {
  try {
    let chave = String(bruta || '').trim();
    if (/^bearer\s+/i.test(chave)) { chave = chave.replace(/^bearer\s+/i, ''); autenticacao = 'bearer'; }
    if (!/^[\x21-\x7e]{10,8000}$/.test(chave) || chave.includes('{{')) return null;
    const u = new URL(endereco), host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && ipInterno(host)) return null; // a Central não alcança servidor da rede interna
    return { origem: se.conferirOrigem(u.origin), chave, autenticacao, de };
  } catch { return null; }
}
const json = (arquivo) => { try { return JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { return null; } };

function daJaade(empresaId, env) {
  const doc = env.SVC_SOFTEXPERT_RETORNO_CONFIG && json(env.SVC_SOFTEXPERT_RETORNO_CONFIG);
  return (Array.isArray(doc?.empresas) ? doc.empresas : []).filter(c => Number(c.empresaId) === empresaId && c.contratoValidado === true)
    .flatMap(c => Object.values(c.autoria?.analistas || {}).map(a => candidato(c.origem, env[a?.apiKeyEnv], c.authorizationMode === 'bearer' ? 'bearer' : 'jwt', 'Jaade')));
}
function doRecruit(empresaId, pasta) {
  const d = json(path.join(pasta, `empresa_${empresaId}.json`)) || {}, lista = (n) => (Array.isArray(d[n]) ? d[n] : []);
  return [candidato(d.se_config?.se_url, d.se_config?.se_token, 'jwt', 'IA Recruit'),
    ...lista('se_api_configs').filter(c => c.ativo).flatMap(c => lista('se_api_headers').filter(h => h.config_id === c.id && /^authorization$/i.test(h.key)).map(h => candidato(c.endpoint, h.value, 'jwt', 'IA Recruit')))];
}

/** Vencimento gravado na própria chave (JWT), em AAAA-MM-DD, ou null. */
function validade(chave) {
  try { const { exp } = JSON.parse(Buffer.from(chave.split('.')[1], 'base64url')); return Number.isFinite(exp) ? new Date(exp * 1000).toISOString().slice(0, 10) : null; } catch { return null; }
}

/** Conexão que a empresa já usa, ou null. Com mais de uma diferente no mesmo sistema, não escolhe sozinho: `origem` decide. */
function herdada(empresaId, { env = process.env, pasta = origens.pasta, origem = '' } = {}) {
  const id = Number(empresaId);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  for (const ler of [() => daJaade(id, env), () => doRecruit(id, pasta)]) {
    const unicas = [...new Map(ler().filter(c => c && (!origem || c.origem === origem)).map(c => [JSON.stringify([c.origem, c.chave, c.autenticacao]), c])).values()];
    if (unicas.length > 1) return { ambigua: true, de: unicas[0].de, servidores: [...new Set(unicas.map(c => new URL(c.origem).host))] };
    if (unicas.length) return unicas[0];
  }
  return null;
}

function conexao(empresaId, opcoes) {
  const v = require('../parametros/store').valores(empresaId), t = (n) => String(v[P + n] || '').trim();
  const c = { origem: t('endereco'), chave: t('chave'), autenticacao: v[`${P}autenticacao`], gravacao: v[`${P}gravacao`] === true, de: 'Parâmetros' };
  if (c.origem && c.chave) return c;
  // Com endereço em Parâmetros, só serve a chave daquele servidor: chave nunca vai para outro endereço.
  const h = herdada(empresaId, { ...opcoes, origem: c.origem && new URL(c.origem).origin });
  if (!h || h.ambigua) return { ...c, de: null, ...(h ? { ambigua: h.servidores.length > 1 ? `${h.de === 'Jaade' ? 'A' : 'O'} ${h.de} usa mais de um servidor SoftExpert (${h.servidores.join(' e ')}). Informe só o endereço certo em IA Gestão › Parâmetros › SoftExpert; a chave vem sozinha.` : `${h.de === 'Jaade' ? 'A' : 'O'} ${h.de} usa mais de uma chave no mesmo servidor. Cadastre a chave em IA Gestão › Parâmetros › SoftExpert.` } : {}) };
  return { ...c, origem: h.origem, ...(c.chave ? {} : { chave: h.chave, autenticacao: h.autenticacao }), de: h.de };
}

/** Para a tela de Parâmetros: o que está valendo sem ter sido digitado. A chave nunca sai daqui. */
function paraTela(empresaId, opcoes) {
  const c = conexao(empresaId, opcoes);
  if (!c.de || c.de === 'Parâmetros') return {};
  const v = require('../parametros/store').valores(empresaId), r = {};
  if (!v[`${P}endereco`]) r[`${P}endereco`] = { de: c.de, valor: c.origem };
  if (!v[`${P}chave`]) { r[`${P}chave`] = { de: c.de }; r[`${P}autenticacao`] = { de: c.de, valor: c.autenticacao }; }
  return r;
}

module.exports = { conexao, herdada, paraTela, validade, origens };
