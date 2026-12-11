'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const parametros = require('../../IAHUB/backend/parametros/store');
const talk = require('../backend/services/iatalk-envio-service');

test('envio ao IA Talk usa contrato de lote e modelo para grupo', async () => {
  const originalValores = parametros.valores, originalFetch = global.fetch;
  let chamada;
  parametros.valores = () => ({ 'iatalk.envio.token': 'token-teste' });
  global.fetch = async (url, opcoes) => {
    if (url.endsWith('/modelos-noticias')) {
      return { ok: true, status: 200, json: async () => ({
        itens: [{ codigo: 'modelo_horario', variaveis: ['sistema', 'titulo', 'url', 'fonte', 'data'] }]
      }) };
    }
    chamada = { url, opcoes, corpo: JSON.parse(opcoes.body) };
    return { ok: true, status: 202, json: async () => ({ lote_id: 'lt_1', itens: [{ situacao: 'aceito', envios: [{ id: 'msg_1' }] }] }) };
  };
  try {
    const resultado = await talk.enviarNoticiaModelo(1, { tipo: 'grupo', codigo: 'suporte' }, { id: 7, sistema: 'TOTVS Protheus', titulo: 'Atualização', url: 'https://exemplo.com/noticia' }, 'chave-unica');
    assert.equal(resultado.mensagemId, 'msg_1');
    assert.match(chamada.url, /\/api\/v1\/lotes$/);
    assert.equal(chamada.opcoes.headers['Idempotency-Key'], 'chave-unica');
    assert.deepEqual(chamada.corpo.mensagens[0], { id_mensagem: 'noticia-7', modelo: 'msg_iaservice_noticia', destino: { tipo: 'grupo', codigo: 'suporte' }, variaveis: { sistema: 'TOTVS Protheus', titulo: 'Atualização', url: 'https://exemplo.com/noticia' } });

    await talk.enviarNoticiaModelo(1, { tipo: 'telefone', numero: '+5565999999999' }, { id: 8, sistema: 'TOTVS Protheus', titulo: 'Atualização', resumo: 'Resumo inicial do card', url: 'https://exemplo.com/noticia' }, 'chave-resumo');
    assert.deepEqual(chamada.corpo.mensagens[0].variaveis, { sistema: 'TOTVS Protheus', titulo: 'Atualização — Resumo inicial do card', url: 'https://exemplo.com/noticia' });

    await talk.enviarNoticiaModelo(1, { tipo: 'telefone', numero: '+5565999999999' }, {
      id: 9, sistema: 'SoftExpert', titulo: 'Atualização', fonteNome: 'F'.repeat(120), url: 'https://exemplo.com/noticia',
      publicadaEm: '2026-12-11', publicadaDataHora: '2026-12-11T08:20:00-04:00'
    }, 'chave-hora');
    assert.match(chamada.corpo.mensagens[0].variaveis.sistema, /11\/12\/2026, 08:20 \(UTC-04:00\)$/);

    const noticia = { id: 10, sistema: 'SoftExpert Suite', titulo: 'Atualização', fonteNome: 'Boletins', url: 'https://exemplo.com/noticia', publicadaEm: '2026-12-11' };
    const destino = { tipo: 'telefone', numero: '+5565999999999' };
    await talk.enviarNoticiaModelo(1, destino, { ...noticia, publicadaDataHora: '2026-12-11T08:20:00-04:00' }, 'chave-modelo-com-hora', 'modelo_horario');
    assert.equal(chamada.corpo.mensagens[0].variaveis.data, '11/12/2026, 08:20 (UTC-04:00)');
    assert.equal(chamada.corpo.mensagens[0].variaveis.sistema, 'SoftExpert Suite');
    await talk.enviarNoticiaModelo(1, destino, noticia, 'chave-modelo-sem-hora', 'modelo_horario');
    assert.equal(chamada.corpo.mensagens[0].variaveis.data, '11/12/2026');
  } finally { parametros.valores = originalValores; global.fetch = originalFetch; }
});
