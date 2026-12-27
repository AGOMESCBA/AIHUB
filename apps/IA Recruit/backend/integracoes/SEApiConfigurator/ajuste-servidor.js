'use strict';

// Ajuste único (pedido do usuário, 27/12/2026): o servidor j2aconsultoria recusa a chave cadastrada (401).
// As configurações que apontam para ele passam a usar o servidor e a chave que a Jaade da MESMA empresa já
// usa. O envio passa a ser o direto na tabela de currículos, com a vaga no campo OUTR: nesse servidor não existem
// o processo ddcdt.001 nem a grade da vaga. A Jaade é só lida. Roda uma vez por empresa; pode ser removido depois de aplicado em produção.
const fs = require('node:fs');
const path = require('node:path');

const SERVIDOR_ANTIGO = 'j2aconsultoria.softexpert.app';
const MARCA = 'servidor-jaade-2026-12';
const servidor = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

function ajustarEmpresa(arquivo, empresaId, herdada) {
  const texto = fs.readFileSync(arquivo, 'utf8'), d = JSON.parse(texto);
  if (d.se_ajustes?.[MARCA]) return null;
  const alvo = (Array.isArray(d.se_api_configs) ? d.se_api_configs : []).filter(c => servidor(c.endpoint) === SERVIDOR_ANTIGO);
  if (!alvo.length) return null;
  const c = herdada(empresaId);
  if (!c || c.ambigua || c.de !== 'Jaade') return 'não ajustado: a Jaade desta empresa não tem uma conexão única do SoftExpert';
  const valor = c.autenticacao === 'bearer' ? `Bearer ${c.chave}` : c.chave;
  if (!Array.isArray(d.se_api_headers)) d.se_api_headers = [];
  for (const cfg of alvo) {
    cfg.endpoint = c.origem + new URL(cfg.endpoint).pathname;
    const h = d.se_api_headers.filter(x => x.config_id === cfg.id && /^authorization$/i.test(x.key));
    if (h.length) h.forEach(x => { x.value = valor; });
    else d.se_api_headers.push({ config_id: cfg.id, key: 'Authorization', value: valor });
  }
  const s = d.se_config;
  const direto = !!s?.se_token && servidor(s.se_url) === servidor(c.origem) && ['flow', 'grid'].includes(s.integration_source);
  if (direto) d.se_config = { ...s, integration_source: 'legacy', campo_vaga: s.campo_vaga || 'OUTR' };
  d.se_ajustes = { ...d.se_ajustes, [MARCA]: new Date().toISOString() };
  // Cópia do cadastro anterior na mesma pasta, para a volta. Troca do arquivo de uma vez só.
  fs.writeFileSync(arquivo.replace(/\.json$/, '.antes-servidor-softexpert.json'), texto, 'utf8');
  fs.writeFileSync(`${arquivo}.tmp`, JSON.stringify(d, null, 2), 'utf8');
  fs.renameSync(`${arquivo}.tmp`, arquivo);
  return `${alvo.length} configuração(ões) agora usam ${new URL(c.origem).hostname}${direto ? '; envio direto ligado, com a vaga em OUTR' : ''}`;
}

/** Nunca impede o IAHub de ligar. */
function ajustar({ pasta = path.join(__dirname, '../../../data'), herdada, log = console.log } = {}) {
  try {
    const ler = herdada || require('../../../../IAHUB/backend/central-apis/softexpert-conexao').herdada;
    for (const nome of fs.existsSync(pasta) ? fs.readdirSync(pasta) : []) {
      const m = /^empresa_(\d+)\.json$/.exec(nome);
      if (!m) continue;
      try { const r = ajustarEmpresa(path.join(pasta, nome), Number(m[1]), ler); if (r) log(`[IA Recruit] SoftExpert, empresa ${m[1]}: ${r}`); }
      catch (e) { log(`[IA Recruit] SoftExpert, empresa ${m[1]}: ajuste não aplicado (${e.code || e.name})`); }
    }
  } catch (e) { log(`[IA Recruit] Ajuste do SoftExpert não executado (${e.code || e.name})`); }
}

module.exports = { ajustar };
