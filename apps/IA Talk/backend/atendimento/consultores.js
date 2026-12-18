'use strict';

// Consultores do atendimento — J2A Consultoria.
//
// Reconhece quando quem escreveu para o número da empresa é um consultor (usuário
// ativo do IA Talk, com vínculo ativo na empresa que atende o canal) e não um cliente.
// Regra da Jaade (docs/continuidade-jaade-claude.md, D1 e pedido de contrato v1.1 §2):
// mensagem de consultor nunca vira conversa de cliente, nunca vai à automação como
// solicitação e nunca abre chamado.
//
// O telefone do usuário é a prova: o código de login do IA Talk é enviado por WhatsApp
// a ele (acesso/desafios.js). Remetente sem telefone (código interno "@lid") não é
// reconhecido: sem prova, ninguém é tratado como consultor.
//
// Ligado ao recebimento (servico.js _gravarEntrada) só quando algum setor da empresa é
// atendido por automação pronta no canal; sem isso nada muda (desligado por padrão).
//
// F06.1: listarConsultores responde à consulta da automação (GET /v1/consultores) com
// referências da própria empresa da aplicação, telefone mascarado e disponibilidade
// "desconhecida" (o servidor não guarda presença do atendente; §9.2 só no simulado).

const telefone = require('../seguranca/telefone');

/**
 * Procura o consultor dono do telefone dentro de uma empresa.
 * @param {import('better-sqlite3').Database} db
 * @param {string} empresaId empresa que atende o canal (canais.atendimento_empresa_id), nunca vinda do corpo.
 * @param {{tipo: string, valor: string}} remetente remetente como o provedor entrega (`de` da mensagem).
 * @returns {{usuario_id: string, nome: string, papel: string} | null} sem telefone na resposta; null se
 *   não for consultor, se o remetente não for telefone válido ou se faltar a empresa.
 */
function consultorDoRemetente(db, empresaId, remetente) {
  if (!empresaId || remetente?.tipo !== 'telefone' || !telefone.valido(remetente.valor)) return null;
  const variantes = telefone.variantesBrasil(remetente.valor);
  const marcas = variantes.map(() => '?').join(', ');
  const linhas = db.prepare(`SELECT u.id AS usuario_id, u.nome, m.papel FROM usuarios u
      JOIN membros m ON m.usuario_id = u.id
      WHERE m.empresa_id = ? AND u.situacao = 'ativo' AND m.situacao = 'ativo' AND u.telefone IN (${marcas})`)
    .all(empresaId, ...variantes);
  // telefone é único em usuarios; duas linhas só com as duas variantes do nono dígito cadastradas
  // para pessoas diferentes. Sem como saber quem é: não reconhece.
  return linhas.length === 1 ? { usuario_id: linhas[0].usuario_id, nome: linhas[0].nome, papel: linhas[0].papel } : null;
}

const LIMITE_LISTA = 50;
const NOME_MAXIMO = 80;

/**
 * Consultores da empresa (pessoas ativas com vínculo ativo e em pelo menos um setor ativo).
 * @param {import('better-sqlite3').Database} db
 * @param {string} empresaId empresa da aplicação (do token), nunca vinda do pedido.
 * @param {{setor?: string, nome?: string}} filtro setor por código ou id; nome por trecho (sem acento/caixa).
 * @returns {{itens: Array<{id: string, nome: string, telefone: string|null, setores: Array<{codigo: string, nome: string}>,
 *   disponibilidade: 'desconhecida'}>, setor: {codigo: string, nome: string}|null}}
 *   setor desconhecido → itens vazio e setor null (sem revelar se existe em outra empresa).
 */
function listarConsultores(db, empresaId, { setor = null, nome = null } = {}) {
  const semAcento = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let setorFiltro = null;
  if (setor !== null && setor !== undefined && String(setor).trim()) {
    setorFiltro = db.prepare(`SELECT id, codigo, nome FROM setores WHERE empresa_id = ? AND situacao = 'ativo' AND (codigo = ? OR id = ?)`)
      .get(empresaId, String(setor).trim(), String(setor).trim()) || null;
    if (!setorFiltro) return { itens: [], setor: null };
  }
  const linhas = db.prepare(`SELECT u.id, u.nome, u.telefone, s.codigo, s.nome AS setor_nome FROM usuarios u
      JOIN membros m ON m.usuario_id = u.id AND m.empresa_id = ? AND m.situacao = 'ativo'
      JOIN setor_membros sm ON sm.usuario_id = u.id
      JOIN setores s ON s.id = sm.setor_id AND s.empresa_id = m.empresa_id AND s.situacao = 'ativo'
      WHERE u.situacao = 'ativo' ORDER BY u.nome, s.nome`).all(empresaId);
  const trecho = semAcento(String(nome || '').slice(0, NOME_MAXIMO)).trim();
  const porPessoa = new Map();
  for (const l of linhas) {
    if (!porPessoa.has(l.id)) porPessoa.set(l.id, { id: l.id, nome: l.nome, telefone: l.telefone ? telefone.mascarar(l.telefone) : null, setores: [], disponibilidade: 'desconhecida' });
    porPessoa.get(l.id).setores.push({ codigo: l.codigo, nome: l.setor_nome });
  }
  const itens = [...porPessoa.values()]
    .filter(p => !setorFiltro || p.setores.some(s => s.codigo === setorFiltro.codigo))
    .filter(p => !trecho || semAcento(p.nome).includes(trecho))
    .slice(0, LIMITE_LISTA);
  return { itens, setor: setorFiltro ? { codigo: setorFiltro.codigo, nome: setorFiltro.nome } : null };
}

module.exports = { consultorDoRemetente, listarConsultores, LIMITE_LISTA };
