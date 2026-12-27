'use strict';

// Porta de entrada da Central: um sistema de fora usa uma API da Central com token próprio.
//   POST /api/central/v1/{api}   Authorization: Bearer cen_...   { "dados": { ... } }
// Nasce desligada. Registrada antes da sessão e do leitor de JSON geral: aqui não há usuário logado.
const express = require('express');
const banco = require('./porta-banco');
const central = require('./banco');
const executor = require('./executor');
const proprias = require('./proprias');

const CAMINHO = '/api/central/v1';
const janelas = new Map(); // sistema → { inicio, total }

const recusa = (status, codigo, mensagem) => Object.assign(new Error(mensagem), { recusa: { status, codigo } });

/** Segundos até liberar, ou 0 se pode seguir. */
function esperar(s, agora = Date.now()) {
  if (s.limite_minuto === null) return 0;
  let j = janelas.get(s.id);
  if (!j || agora - j.inicio >= 60000) { j = { inicio: agora, total: 0 }; janelas.set(s.id, j); }
  if (j.total >= s.limite_minuto) return Math.max(1, Math.ceil((j.inicio + 60000 - agora) / 1000));
  j.total++;
  return 0;
}

function identificar(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    if (!banco.ligada()) throw recusa(503, 'porta_desligada', 'A entrada de sistemas externos está desligada.');
    const h = String(req.get('authorization') || ''), s = banco.porToken(h.startsWith('Bearer ') ? h.slice(7).trim() : '');
    if (!s) throw recusa(401, 'nao_autenticado', 'Token ausente, inválido ou cancelado.');
    if (s.valido_ate && s.valido_ate < new Date().toLocaleDateString('sv-SE')) throw recusa(401, 'token_vencido', 'A validade do token terminou.');
    if (s.modo === 'desligado') throw recusa(403, 'sistema_desligado', 'Este sistema está desligado na Central.');
    const seg = esperar(s);
    if (seg) { res.set('Retry-After', String(seg)); throw recusa(429, 'limite_por_minuto', `Limite de ${s.limite_minuto} chamadas por minuto. Tente em ${seg} s.`); }
    req.sistemaCentral = s;
    next();
  } catch (e) { next(e); }
}

async function atender(req, res) {
  const s = req.sistemaCentral, api = String(req.params.api || '');
  const p = banco.permissao(s.id, api);
  if (!p) throw recusa(403, 'sem_permissao', 'Este sistema não pode usar esta API.');
  const corpo = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}, dados = corpo.dados ?? {};
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) throw recusa(400, 'dados_invalidos', 'Envie { "dados": { ... } }.');
  // Valor fixo é a restrição do sistema: diferente dele é recusado, ausente é preenchido.
  for (const [k, v] of Object.entries(p.fixos)) if (Object.hasOwn(dados, k) && JSON.stringify(dados[k]) !== JSON.stringify(v)) throw recusa(403, 'valor_nao_permitido', `Este sistema não pode informar esse valor em "${k}".`);
  const prontos = { ...dados, ...p.fixos };
  const negado = proprias.foraDaLista(api, prontos, p.permitidos);
  if (negado) throw recusa(403, 'valor_nao_permitido', negado);
  let leitura = true;
  try { leitura = executor.ehNativa(api) ? executor.nativaLeitura(api) : !!central.obter(api).leitura; } catch { throw recusa(404, 'api_nao_encontrada', 'API não encontrada.'); }
  const chave = leitura ? '' : String(req.get('idempotency-key') || '').trim();
  if (!leitura && !/^[\x21-\x7e]{8,120}$/.test(chave)) throw recusa(400, 'sem_chave_de_repeticao', 'Esta API grava no destino. Envie o cabeçalho Idempotency-Key com um código único por pedido (8 a 120 caracteres).');
  banco.marcarUso(s.id);

  if (s.modo === 'teste') {
    let faltando;
    try { faltando = executor.previa({ api, empresaId: s.empresa_id, dados: prontos }).faltando; } catch (e) { throw traduzir(e); }
    return res.json({ ok: !faltando.length, teste: true, mensagem: faltando.length ? 'Faltam dados. Nada foi enviado ao destino.' : 'Token, permissão e dados conferidos. Nada foi enviado ao destino.', faltando: faltando.map(f => (f.startsWith('segredo.') ? 'conexão da empresa' : f)) });
  }

  if (chave) {
    const antes = banco.reservar(s.id, chave, JSON.stringify([api, prontos]));
    if (antes && !antes.mesmo) throw recusa(409, 'chave_ja_usada', 'Esta Idempotency-Key já foi usada em outro pedido.');
    if (antes?.estado === 'andamento') throw recusa(409, 'em_andamento', 'Este pedido ainda está em andamento ou foi interrompido. Confira no destino antes de enviar com outra chave.');
    if (antes) return res.json({ ok: !!antes.ok, repetido: true, status_destino: antes.status, indeterminado: !!antes.indeterminado, mensagem: 'Pedido já atendido antes. Nada foi enviado de novo.' });
  }
  const soltar = () => { if (chave) banco.liberar(s.id, chave); };
  if (!banco.contarDia(s)) { soltar(); throw recusa(429, 'limite_por_dia', `Limite de ${s.limite_dia} chamadas por dia.`); }
  // IA: reserva o maior consumo possível antes de sair e acerta depois pelo que o provedor informou.
  let reserva = null, r;
  try {
    if (proprias.custo(api) === 'tokens') {
      reserva = banco.reservarIa(s, proprias.estimativa(api, s.empresa_id, prontos));
      if (!reserva) throw recusa(429, 'limite_de_ia', `Limite de ${s.limite_ia_dia} tokens de IA por dia.`);
    }
    r = await executor.executar({ api, empresaId: s.empresa_id, dados: prontos, origem: `Externo: ${s.nome}`, sistemaId: s.id });
    if (reserva) banco.acertarIa(reserva, r.consumo ?? reserva.tokens);
  } catch (e) {
    if (reserva && e.status) banco.acertarIa(reserva, 0);
    if (e.status || e.recusa) soltar(); // recusado antes de sair: o mesmo pedido pode voltar corrigido
    throw traduzir(e);
  }
  if (chave) banco.concluir(s.id, chave, r);
  let resposta = r.corpo; try { resposta = JSON.parse(r.corpo); } catch { /* XML ou texto */ }
  res.status(r.ok ? 200 : 502).json({ ok: r.ok, status_destino: r.status, indeterminado: !!r.indeterminado, ...(r.ok ? {} : { erro: { codigo: r.indeterminado ? 'resultado_em_duvida' : 'destino_recusou', mensagem: r.indeterminado ? 'O destino não confirmou. Confira nele antes de enviar de novo.' : 'O destino recusou a chamada.' } }), resposta });
}

// Quem chama só precisa saber do que é dele; configuração da empresa fica no log do servidor.
function traduzir(e) {
  if (e.recusa) return e;
  if (e.status === 400) return recusa(400, 'dados_invalidos', e.message);
  console.error('[Central de APIs] Porta de entrada:', e.message);
  return e.status ? recusa(409, 'api_indisponivel', 'Esta API não está pronta para esta empresa.') : recusa(500, 'erro_interno', 'Não foi possível concluir.');
}

function registrar(app) {
  const r = express.Router();
  r.post('/:api', identificar, express.json({ limit: '10mb' }), (req, res, next) => atender(req, res).catch(next));
  r.use((_req, _res, next) => next(recusa(404, 'nao_encontrado', 'Use POST /api/central/v1/{api}.')));
  r.use((err, _req, res, _next) => {
    const e = err.type ? recusa(err.type === 'entity.too.large' ? 413 : 400, 'corpo_invalido', err.type === 'entity.too.large' ? 'Pedido maior que 10 MB.' : 'O corpo não é um JSON válido.') : traduzir(err);
    res.status(e.recusa.status).json({ ok: false, erro: { codigo: e.recusa.codigo, mensagem: e.message } });
  });
  app.use(CAMINHO, r);
}

module.exports = { registrar, CAMINHO };
