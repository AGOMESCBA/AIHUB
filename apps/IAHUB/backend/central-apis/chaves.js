'use strict';

// Chave Antigo/Novo das rotinas em troca (docs/PLANO-UNIFICACAO-APIS.md). Temporária: sai do código
// junto com o caminho antigo, quando o lote terminar. Lida a cada chamada, para a volta valer na hora.
const platform = require('../platform-store');

// `global`: a rotina não pertence a uma empresa (gravada com empresa 0).
const ROTINAS = [
  { id: 'jobs-alerta', apis: ['cmd-enviar-grupo'], apoio: 'Também consulta a lista de grupos do IA Command, sem enviar nada.', lote: 1, sistema: 'IAHub-Jobs', nome: 'Alerta de job com falha', nota: 'Vale a empresa escolhida na tela Jobs.' },
  { id: 'svc-noticias-grupos', apis: ['cmd-enviar-grupo'], lote: 1, sistema: 'IA Service', nome: 'Notícias para grupos (agenda antiga)' },
  { id: 'svc-jaade-avisos', apis: ['cmd-enviar-grupo'], apoio: 'Também consulta a lista de grupos e registra o aviso no monitor do IA Command, sem enviar nada.', lote: 1, sistema: 'IA Service', nome: 'Avisos da Jaade para grupos', nota: 'Inclui os avisos do Radar pelo IA Command.' },
  { id: 'svc-login-chat', apis: ['cmd-enviar'], lote: 1, sistema: 'IA Service', nome: 'Código de acesso ao chat', nota: 'Vale a primeira empresa do telefone. Deixe por último.' },
  { id: 'cmd-telegram', apis: ['telegram'], lote: 2, sistema: 'IA Command', nome: 'Alerta operacional no Telegram', nota: 'Só o alerta geral, de canal sem empresa.', global: true },
  { id: 'svc-jaade-abertura', apis: ['se-newWorkflowEditData', 'se-editEntityRecord', 'se-newChildEntityRecord', 'se-executeActivity'], lote: 7, sistema: 'IA Service', nome: 'Jaade: abertura de chamados por e-mail e WhatsApp', nota: 'Grava no SoftExpert.' },
  { id: 'svc-jaade-pa', apis: ['se-newChildEntityRecord', 'se-newWorkflowEditData', 'se-executeActivity'], lote: 7, sistema: 'IA Service', nome: 'Jaade: Primeiro Atendimento', nota: 'Grava no SoftExpert.' },
  { id: 'svc-retorno-se', apis: ['se-newChildEntityRecord', 'se-editChildEntityRecord', 'se-newTableRecord', 'se-newComment'], lote: 7, sistema: 'IA Service', nome: 'Retorno do consultor ao chamado', nota: 'Grava no SoftExpert.' },
  { id: 'rec-se-flow', apis: ['se-newWorkflowEditData', 'se-newChildEntityRecordList'], lote: 5, sistema: 'IA Recruit', nome: 'Currículos, vagas e funções por fluxo (SE Flow API)', nota: 'Grava no SoftExpert. Em Novo, o certificado do servidor é conferido.' },
  { id: 'rec-se-curriculo', apis: ['se-newTableRecord'], lote: 5, sistema: 'IA Recruit', nome: 'Currículos, envio direto antigo', nota: 'Grava no SoftExpert.' },
  { id: 'gestao-teste-serper', apis: ['busca-serper'], lote: 4, sistema: 'IA Gestão', nome: 'Teste da chave de pesquisa', nota: 'Só o botão de teste. Gasta uma busca do Serper.' },
  { id: 'rec-email', apis: ['email-smtp'], lote: 3, sistema: 'IA Recruit', nome: 'Envio de e-mail do processo seletivo', nota: 'Confirmação e recusa ao candidato, aviso interno e e-mail de teste.' },
  { id: 'talk-login-whatsapp', apis: ['cmd-enviar'], lote: 1, sistema: 'IA Talk', nome: 'Código de acesso por WhatsApp (reserva pelo IA Command)', nota: 'Só quando o WhatsApp do próprio IA Talk não entrega.' },
  { id: 'talk-login-email', apis: ['email-smtp'], lote: 3, sistema: 'IA Talk', nome: 'Código de acesso por e-mail', nota: 'Só quando o WhatsApp não entrega. Empresa sem vínculo com o IAHub segue em Antigo.' },
];

/** true só com a chave em Novo. Sem chave, sem tabela ou sem banco: Antigo. */
function novo(rotina, empresaId) {
  try {
    return !!platform.getDB().prepare("SELECT 1 FROM central_apis_chaves WHERE rotina = ? AND empresa_id = ? AND modo = 'novo'").get(rotina, Number(empresaId) || 0);
  } catch { return false; }
}

/** Caminho a fixar no começo de uma operação com vários envios. */
const modoAtual = (rotina, empresaId) => (novo(rotina, empresaId) ? 'novo' : 'antigo');

// Sem texto de mensagem, telefone ou token: só o necessário para conferir o caminho.
const semDados = (m) => String(m || '').replace(/bot\d+:[\w-]+/g, 'bot•••').replace(/\+?\d[\d\s().-]{7,}\d/g, '•••').slice(0, 200);

/**
 * Executa a rotina pelo caminho da chave e registra o caminho que de fato rodou (Central de APIs,
 * abas Chaves e Chamadas). Só um dos dois roda, uma vez; retorno e erro são os dele. Falha no
 * registro nunca atrapalha o envio. `modo` fixa o caminho quando a rotina faz vários envios seguidos.
 * `falha(retorno)` devolve o motivo quando o retorno é uma recusa sem ser um erro.
 */
async function usar({ rotina, empresaId, api, modo, falha }, { antigo, novo: caminhoNovo }) {
  const caminho = modo || (novo(rotina, empresaId) ? 'novo' : 'antigo');
  const inicio = Date.now();
  const registrar = (r) => {
    try {
      const def = ROTINAS.find(x => x.id === rotina);
      require('./banco').registrarChamada({ rotina, caminho, api, empresaId: def.global ? 0 : Number(empresaId) || 0, origem: `${def.sistema}: ${def.nome}`, ms: Date.now() - inicio, ...r });
    } catch (e) { console.warn('[Central de APIs] Uso da rotina não registrado:', e.message); }
  };
  let r;
  try { r = await (caminho === 'novo' ? caminhoNovo() : antigo()); } catch (e) {
    registrar({ ok: false, indeterminado: !!(e?.resultadoIndeterminado || e?.indeterminado) || ['TimeoutError', 'AbortError'].includes(e?.name), motivo: e?.se_status ? 'O SoftExpert recusou.' : semDados(e?.message) });
    throw e;
  }
  let recusa = null;
  try { recusa = falha ? falha(r) : r?.ok === false ? r.error || 'Recusado pelo destino.' : null; } catch { /* já enviado: a leitura para o registro não pode virar erro */ }
  registrar({ ok: !recusa, status: r?.ok === false ? r.status : null, motivo: recusa ? semDados(recusa) : null });
  return r;
}

/** Nome da API usada nas rotas internas do IA Command (id do Catálogo ou descrição curta). */
const apiDoCaminho = (caminho) => {
  if (caminho.includes('/enviar-grupo-servico-externo')) return 'cmd-enviar-grupo';
  if (caminho.includes('/enviar-servico-externo')) return 'cmd-enviar';
  if (caminho.includes('/grupos-servico-externo')) return 'Listar grupos (não envia)';
  if (caminho.includes('/registrar-servico-externo')) return 'Registrar no monitor (não envia)';
  return 'Consulta ao IA Command (não envia)';
};

module.exports = { ROTINAS, novo, modoAtual, usar, apiDoCaminho };
