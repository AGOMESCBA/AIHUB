'use strict';

// Modelos de mensagem (mensageria da API v1) — J2A Consultoria.
// Biblioteca pura, sem banco nem rede: valida o cadastro de um modelo e monta o texto
// final com os valores enviados pelo sistema de origem.
//
// Sintaxe (contratos.md §17.2): só {{nome}} (espaços dentro das chaves são tolerados).
// Nada é executado: a troca é literal e feita numa única passada — um valor que contenha
// "{{outra}}" sai como texto, sem ser expandido de novo.
// Variável opcional vazia: 'remover_linha' tira a linha inteira do modelo (com o rótulo);
// 'deixar_em_branco' troca por vazio e mantém a linha.

const { erro } = require('../../erros');

const TEXTO_MAXIMO = 4096;        // limite do texto no WhatsApp (mesmo de mensagens/servico.js)
const VALOR_MAXIMO = 1024;        // por variável
const VARIAVEIS_MAXIMAS = 30;
const NOME_VARIAVEL = /^[a-z][a-z0-9_]{0,39}$/;
const CODIGO_MODELO = /^[a-z][a-z0-9_]{1,59}$/;
const MARCADOR = /\{\{\s*([^{}]*?)\s*\}\}/g;
const SE_VAZIA = Object.freeze(['remover_linha', 'deixar_em_branco']);

const invalido = (campos) => erro('requisicao_invalida', 'Confira os campos destacados.', { campos });

/**
 * Nomes das variáveis usadas no texto, na ordem em que aparecem (sem repetir).
 * Lança requisicao_invalida se houver marcador malformado ou chave solta.
 * @param {string} texto
 * @returns {string[]}
 */
function variaveisDoTexto(texto) {
  const nomes = [];
  const t = String(texto ?? '');
  for (const m of t.matchAll(MARCADOR)) {
    if (!NOME_VARIAVEL.test(m[1])) throw invalido({ texto: `Variável inválida: {{${m[1]}}}. Use letras minúsculas, números e _ (começando por letra).` });
    if (!nomes.includes(m[1])) nomes.push(m[1]);
  }
  // Sobra de "{{" ou "}}" fora de um marcador válido = provável erro de digitação.
  if (/\{\{|\}\}/.test(t.replace(MARCADOR, ''))) throw invalido({ texto: 'Há "{{" ou "}}" sem fechar. Use {{nome_da_variavel}}.' });
  return nomes;
}

/**
 * Valida e normaliza o cadastro (texto + variáveis). Toda variável usada no texto precisa
 * estar declarada e toda declarada precisa aparecer no texto.
 * @param {{codigo?:string, texto:string, variaveis:Array<{nome:string, obrigatoria?:boolean, se_vazia?:string, descricao?:string, exemplo?:string}>}} m
 * @param {{exigirCodigo?:boolean}} [opcoes]
 * @returns {{texto:string, variaveis:Array<{nome:string, obrigatoria:boolean, se_vazia:string, descricao:string|null, exemplo:string|null}>}}
 */
function validarModelo(m, { exigirCodigo = false } = {}) {
  const campos = {};
  if (exigirCodigo && !CODIGO_MODELO.test(String(m?.codigo ?? ''))) {
    campos.codigo = 'Use de 2 a 60 caracteres: letras minúsculas, números e _ (começando por letra).';
  }
  const texto = String(m?.texto ?? '').replace(/\r\n?/g, '\n');
  if (!texto.trim()) campos.texto = 'Escreva o texto do modelo.';
  else if (texto.length > TEXTO_MAXIMO) campos.texto = `Use no máximo ${TEXTO_MAXIMO} caracteres.`;
  const lista = m?.variaveis ?? [];
  if (!Array.isArray(lista) || lista.length > VARIAVEIS_MAXIMAS) campos.variaveis = `Informe até ${VARIAVEIS_MAXIMAS} variáveis.`;
  if (Object.keys(campos).length) throw invalido(campos);

  const usadas = variaveisDoTexto(texto);
  const variaveis = [];
  for (const v of lista) {
    const nome = String(v?.nome ?? '');
    if (!NOME_VARIAVEL.test(nome)) throw invalido({ variaveis: `Nome de variável inválido: "${nome.slice(0, 40)}".` });
    if (variaveis.some(x => x.nome === nome)) throw invalido({ variaveis: `A variável ${nome} está repetida.` });
    const seVazia = v?.se_vazia ?? 'remover_linha';
    if (!SE_VAZIA.includes(seVazia)) throw invalido({ variaveis: `Escolha remover_linha ou deixar_em_branco em ${nome}.` });
    const curto = (x, max) => (x === undefined || x === null || x === '' ? null : String(x).slice(0, max));
    variaveis.push({ nome, obrigatoria: v?.obrigatoria === true, se_vazia: seVazia, descricao: curto(v?.descricao, 200), exemplo: curto(v?.exemplo, VALOR_MAXIMO) });
  }
  const faltando = usadas.filter(n => !variaveis.some(v => v.nome === n));
  if (faltando.length) throw invalido({ variaveis: `Declare as variáveis usadas no texto: ${faltando.join(', ')}.` });
  const sobrando = variaveis.filter(v => !usadas.includes(v.nome)).map(v => v.nome);
  if (sobrando.length) throw invalido({ variaveis: `Estas variáveis não aparecem no texto: ${sobrando.join(', ')}.` });
  return { texto, variaveis };
}

// Valor de variável como texto seguro: só string ou número; sem caracteres de controle
// (mantém quebra de linha e tabulação). undefined/null/'' = vazio.
function normalizarValor(nome, valor, campos) {
  if (valor === undefined || valor === null) return '';
  if (typeof valor === 'number' && Number.isFinite(valor)) return String(valor);
  if (typeof valor !== 'string') { campos[nome] = 'Use texto ou número.'; return ''; }
  // eslint-disable-next-line no-control-regex
  const limpo = valor.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (limpo.length > VALOR_MAXIMO) campos[nome] = `Use no máximo ${VALOR_MAXIMO} caracteres.`;
  return limpo;
}

/**
 * Monta o texto final do modelo com os valores. Recusa variável desconhecida, obrigatória
 * vazia, tipo errado, valor longo e texto final vazio ou acima de 4096 caracteres.
 * Os erros vêm em `campos` com a chave `variaveis.<nome>`.
 * @param {{texto:string, variaveis:Array}} modelo já validado por validarModelo
 * @param {object} valores
 * @returns {string}
 */
function montar(modelo, valores = {}) {
  if (valores === null || typeof valores !== 'object' || Array.isArray(valores)) throw invalido({ variaveis: 'Use um objeto JSON com os valores.' });
  const porNome = new Map(modelo.variaveis.map(v => [v.nome, v]));
  const campos = {};
  for (const nome of Object.keys(valores)) if (!porNome.has(nome)) campos[nome] = 'Esta variável não existe no modelo.';
  const prontos = new Map();
  for (const v of modelo.variaveis) {
    const valor = normalizarValor(v.nome, valores[v.nome], campos);
    if (v.obrigatoria && !valor.trim() && !campos[v.nome]) campos[v.nome] = 'Obrigatória.';
    prontos.set(v.nome, valor);
  }
  if (Object.keys(campos).length) {
    throw invalido(Object.fromEntries(Object.entries(campos).map(([k, msg]) => [`variaveis.${k}`, msg])));
  }
  const vazia = (nome) => !prontos.get(nome).trim();
  const linhas = [];
  for (const linha of modelo.texto.split('\n')) {
    const nomes = [...linha.matchAll(MARCADOR)].map(m => m[1]);
    if (nomes.some(n => vazia(n) && porNome.get(n).se_vazia === 'remover_linha')) continue;
    linhas.push(linha.replace(MARCADOR, (_t, nome) => prontos.get(nome)));
  }
  const texto = linhas.join('\n').replace(/\s+$/, '');
  if (!texto.trim()) throw invalido({ variaveis: 'O texto montado ficou vazio.' });
  if (texto.length > TEXTO_MAXIMO) throw invalido({ variaveis: `O texto montado passou de ${TEXTO_MAXIMO} caracteres.` });
  return texto;
}

/**
 * Prévia sem envio: usa o valor informado e, na falta dele, o exemplo da variável.
 * @returns {string}
 */
function previa(modelo, valores = {}) {
  const base = {};
  for (const v of modelo.variaveis) if (v.exemplo !== null && v.exemplo !== undefined) base[v.nome] = v.exemplo;
  return montar(modelo, { ...base, ...(valores && typeof valores === 'object' ? valores : {}) });
}

module.exports = {
  TEXTO_MAXIMO, VALOR_MAXIMO, VARIAVEIS_MAXIMAS, NOME_VARIAVEL, CODIGO_MODELO, SE_VAZIA,
  variaveisDoTexto, validarModelo, montar, previa,
};
