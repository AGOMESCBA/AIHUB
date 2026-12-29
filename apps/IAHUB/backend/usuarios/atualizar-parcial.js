'use strict';

function exigir(ok, msg, status = 422) {
  if (!ok) throw Object.assign(new Error(msg), { status });
}

function textoLimpo(v, max = 120) {
  exigir(typeof v === 'string' && !/[\x00-\x1f]/.test(v), 'Texto inválido.');
  const t = v.trim();
  exigir(t.length <= max, 'Texto excede o limite permitido.');
  return t;
}

function validarEmail(v) {
  const e = textoLimpo(v || '', 254).toLowerCase();
  if (e) exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e), 'E-mail inválido.');
  return e;
}

function validarCelular(v) {
  const c = textoLimpo(v || '', 30);
  if (c) {
    const digitos = c.replace(/\D/g, '');
    exigir(/^\+?[\d ().-]+$/.test(c) && /^\d{10,15}$/.test(digitos), 'Celular inválido.');
  }
  return c;
}

function validarNome(v) {
  const n = textoLimpo(v || '', 120);
  exigir(n.length > 0, 'Informe um nome válido de até 120 caracteres.');
  return n;
}

function validarLogin(v) {
  const u = textoLimpo(v || '', 80).toLowerCase();
  exigir(u.length >= 3 && /^[a-z0-9._@-]+$/.test(u), 'Informe um login válido (mínimo 3 caracteres, sem espaços).');
  return u;
}

const CAMPOS_ATUALIZAVEIS = ['nome', 'celular', 'email', 'ativo'];

/**
 * Monta um novo registro de usuário para `usuarios.json` sem conceder privilégios globais.
 */
function montarNovaContaHub(lista, entrada, empresaId, senhaHash, agoraIso = new Date().toISOString()) {
  exigir(Array.isArray(lista), 'Lista de usuários inválida.', 500);
  exigir(entrada && typeof entrada === 'object' && !Array.isArray(entrada), 'Dados inválidos.');
  const permitidos = ['nome', 'usuario', 'celular', 'email'];
  exigir(Object.keys(entrada).every(k => permitidos.includes(k)), 'Campos não permitidos na criação de conta.');
  const eid = Number(empresaId);
  exigir(Number.isSafeInteger(eid) && eid > 0, 'Empresa inválida.');
  exigir(typeof senhaHash === 'string' && senhaHash.length >= 20, 'Hash de senha inválido.', 500);

  const nome = validarNome(entrada.nome);
  const usuario = validarLogin(entrada.usuario);
  const celular = validarCelular(entrada.celular);
  const email = validarEmail(entrada.email);
  exigir(!lista.some(u => String(u.usuario || '').toLowerCase() === usuario), 'Login já cadastrado no IAHub.', 409);

  const proximoId = lista.length ? Math.max(...lista.map(u => Number(u.id) || 0)) + 1 : 1;
  return {
    id: proximoId,
    nome,
    usuario,
    celular,
    email,
    role: 'usuario',
    empresas: [eid],
    ativo: true,
    erp_telefone: '',
    erp_cpf_cnpj: '',
    erp_id: '',
    erp_tipo: '',
    trocar_senha: true,
    senha_hash: senhaHash,
    criado_em: agoraIso,
  };
}

/**
 * Transformação pura para atualização parcial de conta IAHub preservando senha_hash, role, empresas e campos extras.
 */
function atualizarParcialContaHub(conta, patch, agoraIso = new Date().toISOString()) {
  exigir(conta && conta.id != null, 'Conta inválida.');
  exigir(patch && typeof patch === 'object' && !Array.isArray(patch), 'Alteração inválida.');
  const chaves = Object.keys(patch);
  exigir(chaves.length > 0 && chaves.every(k => CAMPOS_ATUALIZAVEIS.includes(k)), 'Campos inválidos para atualização parcial.');

  const proximo = { ...conta };
  let mudou = false;
  if (Object.hasOwn(patch, 'nome')) {
    const n = validarNome(patch.nome);
    if (n !== conta.nome) mudou = true;
    proximo.nome = n;
  }
  if (Object.hasOwn(patch, 'celular')) {
    const c = validarCelular(patch.celular);
    if (c !== (conta.celular || '')) mudou = true;
    proximo.celular = c;
  }
  if (Object.hasOwn(patch, 'email')) {
    const e = validarEmail(patch.email);
    if (e !== (conta.email || '')) mudou = true;
    proximo.email = e;
  }
  if (Object.hasOwn(patch, 'ativo')) {
    exigir(typeof patch.ativo === 'boolean', 'Situação ativo deve ser booleana.');
    if (patch.ativo !== conta.ativo) mudou = true;
    proximo.ativo = patch.ativo;
  }
  if (mudou) proximo.atualizado_em = agoraIso;
  return { conta: proximo, mudou };
}

module.exports = {
  CAMPOS_ATUALIZAVEIS,
  montarNovaContaHub,
  atualizarParcialContaHub,
};
