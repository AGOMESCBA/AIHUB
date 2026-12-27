'use strict';

// Catálogo único de papéis e rotinas do IA Talk (servidor real e simulado).
// Rotina = item de menu (mesma ideia do IAHub: "não existe rotina fora de um menu";
// ver frontend/js/talk-sidebar.js).

const ROTINAS = Object.freeze({
  painel: 'talk-painel',
  canais: 'talk-canais',
  mensagens: 'talk-mensagens',
  eventos: 'talk-eventos',
  aplicacoes: 'talk-aplicacoes',
  usuarios: 'talk-usuarios',
  listas_destinatarios: 'talk-listas-destinatarios',
  configuracoes: 'talk-configuracoes',
  auditoria: 'talk-auditoria',
  // Fase 2 (C8): Central de atendimento e cadastro de setores/respostas rápidas.
  atendimento: 'talk-atendimento',
  setores: 'talk-setores',
  // Mensageria (contratos §17): cadastro de modelos e acompanhamento dos envios por API.
  // Separadas de talk-aplicacoes: acompanhar envios mostra o conteúdo das mensagens.
  modelos: 'talk-modelos',
  envios_api: 'talk-envios-api',
  empresas: 'talk-empresas', // só administração da plataforma
});

const R = ROTINAS;
const PAPEIS = Object.freeze([
  { codigo: 'admin_empresa', nome: 'Administrador da empresa', descricao: 'Configura canais, aplicações, usuários e e-mail de envio da própria empresa.',
    rotinas: [R.painel, R.atendimento, R.setores, R.canais, R.mensagens, R.eventos, R.aplicacoes, R.modelos, R.envios_api, R.usuarios, R.listas_destinatarios, R.configuracoes, R.auditoria] },
  { codigo: 'supervisor', nome: 'Supervisor', descricao: 'Acompanha canais, mensagens e eventos. Vê todas as conversas e gerencia setores e filas.',
    rotinas: [R.painel, R.atendimento, R.setores, R.canais, R.mensagens, R.eventos, R.envios_api] },
  // P3: o atendente usa só o portal (/app/ia-talk/<apelido>/atendimento), não a administração.
  { codigo: 'atendente', nome: 'Atendente', descricao: 'Atende as conversas dos setores em que está, pelo portal do atendente.',
    rotinas: [R.atendimento] },
  { codigo: 'auditor', nome: 'Auditor', descricao: 'Somente leitura de histórico e auditoria.',
    rotinas: [R.painel, R.mensagens, R.eventos, R.envios_api, R.auditoria] },
].map(p => Object.freeze({ ...p, rotinas: Object.freeze([...p.rotinas]) })));

function rotinasDe({ papel, plataforma = false }) {
  const doPapel = PAPEIS.find(p => p.codigo === papel)?.rotinas || [];
  if (!plataforma) return [...doPapel];
  // Administração da plataforma: tudo da empresa aberta + cadastro de empresas.
  return [...new Set([...PAPEIS[0].rotinas, R.empresas])];
}

// Rotinas que valem para a sessão. Entrada pelo IAHub de usuário comum: vale o
// que a IA Gestão liberou (Usuários › Permissões, por usuário e empresa);
// nas demais, o papel do Talk.
// Entrada por telefone (decisão de 27/12/2026): só o chat, para estes papéis. O sistema abre pelo IAHub.
const PAPEIS_DO_TELEFONE = Object.freeze(['atendente', 'supervisor']);

function rotinasDaSessao(s) {
  if (s.origem === 'telefone') return PAPEIS_DO_TELEFONE.includes(s.papel) && !s.administrador_plataforma ? [ROTINAS.atendimento] : [];
  const plataforma = !!s.administrador_plataforma;
  if (s.rotinas_hub && !plataforma) {
    const validas = new Set(Object.values(ROTINAS).filter(r => r !== ROTINAS.empresas));
    try { return JSON.parse(s.rotinas_hub).filter(r => validas.has(r)); } catch (_) { return []; }
  }
  return rotinasDe({ papel: s.papel, plataforma });
}

// Só o atendimento (papel Atendente): o lugar dessa pessoa é o portal, nunca a administração.
const soAtendimento = (rotinas) => Array.isArray(rotinas) && rotinas.length > 0 && rotinas.every(r => r === ROTINAS.atendimento);

module.exports = { ROTINAS, PAPEIS, PAPEIS_DO_TELEFONE, rotinasDe, rotinasDaSessao, soAtendimento };
