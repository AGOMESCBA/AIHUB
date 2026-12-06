// Política de senha dos usuários do IAHub — fonte única das regras.
// 2026-12-06: antes a regra era fixa no código (8 + maiúscula + minúscula +
// número) e o "Nível mínimo de força" de IA Gestão › Segurança era ignorado.
// Agora o nível configurado vale para cadastro, redefinição pelo administrador
// e troca pelo próprio usuário; a tela /minha-conta.html lê as regras daqui
// (GET /api/usuarios/regras-senha) para mostrar exatamente o que o servidor exige.
// O nível "medio" é idêntico à regra fixa anterior — quem não mexeu na
// configuração não percebe mudança.

const NIVEIS = {
  basico: [
    { id: 'tamanho', texto: 'Mínimo de 6 caracteres', min: 6 },
  ],
  medio: [
    { id: 'tamanho',   texto: 'Mínimo de 8 caracteres', min: 8 },
    { id: 'maiuscula', texto: 'Uma letra maiúscula' },
    { id: 'minuscula', texto: 'Uma letra minúscula' },
    { id: 'numero',    texto: 'Um número' },
  ],
  forte: [
    { id: 'tamanho',   texto: 'Mínimo de 10 caracteres', min: 10 },
    { id: 'maiuscula', texto: 'Uma letra maiúscula' },
    { id: 'minuscula', texto: 'Uma letra minúscula' },
    { id: 'numero',    texto: 'Um número' },
    { id: 'especial',  texto: 'Um caractere especial (!@#$...)' },
  ],
};

const TESTES = {
  tamanho:   (s, r) => s.length >= r.min,
  maiuscula: s => /[A-Z]/.test(s),
  minuscula: s => /[a-z]/.test(s),
  numero:    s => /[0-9]/.test(s),
  especial:  s => /[^A-Za-z0-9]/.test(s),
};

const TAMANHO_MAXIMO = 128;

function nivelAtual() {
  try {
    const nivel = require('../seguranca/database').getConfig().senha_nivel_minimo;
    return NIVEIS[nivel] ? nivel : 'medio';
  } catch (_) {
    return 'medio';
  }
}

function regras() {
  const nivel = nivelAtual();
  return { nivel, maximo: TAMANHO_MAXIMO, regras: NIVEIS[nivel].map(({ id, texto, min }) => ({ id, texto, ...(min ? { min } : {}) })) };
}

// Retorna null se a senha atende à política, ou a mensagem de erro em pt-BR.
function validar(senha) {
  const { regras: lista } = regras();
  if (typeof senha !== 'string' || !senha) return 'Informe a senha.';
  if (senha.length > TAMANHO_MAXIMO) return `A senha deve ter no máximo ${TAMANHO_MAXIMO} caracteres.`;
  const faltando = lista.filter(r => !TESTES[r.id](senha, r));
  if (!faltando.length) return null;
  return 'A senha não atende à política de segurança: ' + lista.map(r => r.texto.toLowerCase()).join(', ') + '.';
}

module.exports = { regras, validar, NIVEIS };
