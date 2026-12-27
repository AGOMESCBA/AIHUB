'use strict';

// O que cada rotina e cada API precisa para funcionar em cada empresa, e o que ainda falta. Só lê
// configuração: não chama ninguém e nunca devolve chave. É o que a tela mostra ao lado do botão.
const fs = require('node:fs');
const path = require('node:path');
const seConexao = require('./softexpert-conexao');
const cheio = (v) => String(v || '').trim() !== '';

const internoComando = (env) => (cheio(env.IAC_WHATSAPP_SERVICO_EXTERNO_SECRET) || cheio(env.SVC_WHATSAPP_OTP_SECRET) ? null : 'Falta no servidor o segredo de envio do IA Command.');
function jaade(id, env) {
  try {
    const c = JSON.parse(fs.readFileSync(env.SVC_SOFTEXPERT_RETORNO_CONFIG, 'utf8')).empresas.filter(x => Number(x.empresaId) === id);
    if (!c.length) return 'Esta empresa não usa a Jaade no SoftExpert.';
    if (!c.some(x => x.contratoValidado === true && x.envioHabilitado === true)) return 'O envio desta empresa está desabilitado no servidor.';
    return c.some(x => Object.values(x.autoria?.analistas || {}).some(a => cheio(env[a?.apiKeyEnv]))) ? null : 'Falta no servidor a chave do SoftExpert da Jaade.';
  } catch { return 'Falta no servidor a configuração da Jaade no SoftExpert.'; }
}
function recruit(id, pasta) {
  let d = {}; try { d = JSON.parse(fs.readFileSync(path.join(pasta, `empresa_${id}.json`), 'utf8')); } catch { /* empresa sem IA Recruit */ }
  const lista = (n) => (Array.isArray(d[n]) ? d[n] : []);
  const ativos = lista('se_api_configs').filter(c => c.ativo && cheio(c.endpoint)), origem = d.se_config?.integration_source || 'legacy';
  // Fluxos que a empresa de fato usa: currículos (por fluxo ou grade), vagas e funções.
  const fluxos = [origem === 'flow' && d.se_config?.se_api_flow_id, origem === 'grid' && d.se_config?.se_api_grid_flow_id, d.se_vaga_config?.se_api_flow_id, d.se_funcao_config?.se_api_flow_id].filter(Boolean).map(Number);
  const usados = ativos.filter(c => lista('se_api_flow_steps').some(p => p.config_id === c.id && fluxos.includes(Number(p.flow_id))));
  const exemplo = usados.find(c => /\bSEU_[A-Z_]+/.test(lista('se_api_templates').find(t => t.id === c.template_id)?.xml_template || ''));
  return {
    'rec-se-flow': !ativos.length ? 'Esta empresa não tem SE Flow API ativo no IA Recruit.'
      : !usados.length ? 'Não está em uso nesta empresa: nenhum fluxo escolhido no IA Recruit.'
      : exemplo ? `O cadastro "${exemplo.nome}" ainda tem textos de exemplo no molde.` : usados.every(c => lista('se_api_headers').some(h => h.config_id === c.id && /^authorization$/i.test(h.key) && cheio(h.value))) ? null : 'Há cadastro do SE Flow API sem a chave (Authorization).',
    'rec-se-curriculo': cheio(d.se_config?.se_token) ? (origem === 'legacy' ? null : 'Não está em uso nesta empresa: os currículos vão por fluxo.') : 'Esta empresa não usa o envio direto de currículos.',
  };
}

/** { rotinas: { id: null | 'o que falta' }, conexoes: [{ nome, falta, de }] }. null = pronta para ligar. */
function verificar(empresaId, { env = process.env, pasta = seConexao.origens.pasta } = {}) {
  const id = Number(empresaId) || 0, comando = internoComando(env), rotinas = {};
  for (const r of ['jobs-alerta', 'svc-noticias-grupos', 'svc-jaade-avisos', 'svc-login-chat', 'talk-login-whatsapp']) rotinas[r] = comando;
  rotinas['cmd-telegram'] = cheio(env.IAC_TELEGRAM_BOT_TOKEN) && cheio(env.IAC_TELEGRAM_ALERT_CHAT_ID) ? null : 'O Telegram não está configurado no servidor.';
  // Conta de e-mail: a mesma nos dois caminhos, cadastrada no próprio sistema.
  rotinas['rec-email'] = rotinas['talk-login-email'] = rotinas['gestao-teste-serper'] = null;
  if (!id) return { rotinas, conexoes: [] };
  for (const r of ['svc-jaade-abertura', 'svc-jaade-pa', 'svc-retorno-se']) rotinas[r] = jaade(id, env);
  Object.assign(rotinas, recruit(id, pasta));
  const c = seConexao.conexao(id, { env, pasta }), v = require('../parametros/store').valores(id);
  const vence = seConexao.validade(c.chave), hoje = new Date().toLocaleDateString('sv-SE'), br = (d) => d.split('-').reverse().join('/');
  let serper = false; try { serper = cheio(require('../platform-store').getSearchConfig(id)?.serperApiKey); } catch { /* sem configuração de pesquisa */ }
  return { rotinas, conexoes: [
    { nome: 'SoftExpert', de: c.de, falta: !c.origem || !c.chave ? c.ambigua || 'Cadastre em IA Gestão › Parâmetros › SoftExpert.' : vence && vence < hoje ? `A chave venceu em ${br(vence)}.` : null, nota: `${new URL(c.origem || 'https://x').host}. ${c.gravacao ? 'Gravação ligada' : 'Só consulta'}${vence ? `. A chave vence em ${br(vence)}` : ''}` },
    { nome: 'IA Talk', de: 'Parâmetros', falta: cheio(v['iatalk.envio.token']) ? null : 'Cadastre o token em IA Gestão › Parâmetros › Envio pelo IA Talk.' },
    { nome: 'Google (Serper)', de: 'IAHub Platform', falta: serper ? null : 'Cadastre a chave em IA Gestão › IAHub Platform › Pesquisa.' },
  ] };
}

module.exports = { verificar };
