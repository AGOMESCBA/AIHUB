'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ProvedorWweb, normalizarGrupo } = require('../backend/provedores/wweb');
const { SupervisorCanais } = require('../backend/canais/supervisor');

const GRUPO = '120363000000000001@g.us';
const AGORA = Math.floor(Date.now() / 1000);

function mensagem({ id = 'GRUPO001', propria = false, tipo = 'chat', midia = null } = {}) {
  return {
    fromMe: propria,
    from: propria ? '5565999990000@c.us' : GRUPO,
    to: propria ? GRUPO : '5565999990000@c.us',
    author: propria ? undefined : '5565999991111@c.us',
    type: tipo,
    body: tipo === 'chat' ? 'conteúdo' : 'legenda',
    hasMedia: !!midia,
    timestamp: AGORA,
    id: { id, _serialized: `${propria}_${GRUPO}_${id}`, remote: GRUPO },
    getContact: async () => null,
    downloadMedia: async () => midia,
  };
}

function provedor() {
  return new ProvedorWweb({ canal: { id: 'cn_t', sessao_id: 'sessao' }, dirSessoes: '.', observarGrupos: true });
}

test('recuperação confere grupo mesmo com unreadCount zero e inclui mensagens próprias', async () => {
  const p = provedor();
  p._aceitarApos = AGORA - 60;
  const observacoes = [];
  p.on('observacao_grupo', (o) => observacoes.push(o));
  p.client = {
    getChats: async () => [{
      isGroup: true,
      unreadCount: 0,
      fetchMessages: async ({ limit }) => {
        assert.equal(limit, 100);
        return [mensagem(), mensagem({ id: 'GRUPO002', propria: true })];
      },
    }],
  };

  assert.equal(await p._recuperarNaoLidas(), 2);
  assert.deepEqual(observacoes.map((o) => [o.idFinal, o.propria, o.via]), [
    ['GRUPO001', false, 'recuperacao'],
    ['GRUPO002', true, 'recuperacao'],
  ]);
});

test('recuperação considera grupos depois de 200 conversas individuais', async () => {
  const p = provedor();
  p._aceitarApos = AGORA - 60;
  let gruposConsultados = 0;
  const individuais = Array.from({ length: 201 }, () => ({ isGroup: false, unreadCount: 1, fetchMessages: async () => [] }));
  p.client = { getChats: async () => [...individuais, { isGroup: true, fetchMessages: async () => { gruposConsultados++; return [mensagem()]; } }] };
  assert.equal(await p._recuperarNaoLidas(), 1);
  assert.equal(gruposConsultados, 1);
});

test('recuperação de grupo amplia a busca e inclui mensagens anteriores a 24 horas', async () => {
  const p = provedor();
  p._aceitarApos = AGORA - 86400;
  const pedidos = [];
  const todas = Array.from({ length: 205 }, (_, i) => ({ ...mensagem({ id: `HIST${String(i).padStart(4, '0')}` }), timestamp: AGORA - 90000 + i }));
  p.client = { getChats: async () => [{ isGroup: true, fetchMessages: async ({ limit }) => { pedidos.push(limit); return todas.slice(-limit); } }] };
  const vistas = [];
  p.on('observacao_grupo', o => vistas.push(o));
  assert.equal(await p._recuperarNaoLidas(), 205);
  assert.deepEqual(pedidos, [100, 200, 400]);
  assert.equal(vistas.length, 205);
});

test('recuperação restringe grupos habilitados e respeita o início da observação', async () => {
  const p = provedor();
  p.canal.grupos_recuperacao = [{ grupoRef: GRUPO, desde: new Date((AGORA - 100) * 1000).toISOString() }];
  let outroConsultado = false;
  p.client = { getChats: async () => [
    { isGroup: true, id: { _serialized: GRUPO }, fetchMessages: async () => [{ ...mensagem({ id: 'ANTIGA01' }), timestamp: AGORA - 200 }, mensagem({ id: 'NOVA0001' })] },
    { isGroup: true, id: { _serialized: '120363000000000002@g.us' }, fetchMessages: async () => { outroConsultado = true; return []; } },
  ] };
  const vistas = [];
  p.on('observacao_grupo', o => vistas.push(o.idFinal));
  assert.equal(await p._recuperarNaoLidas(), 1);
  assert.deepEqual(vistas, ['NOVA0001']);
  assert.equal(outroConsultado, false);
});

test('observação de grupo carrega anexo pelo mesmo limite seguro do atendimento individual', async () => {
  const p = provedor();
  const observacoes = [];
  p.on('observacao_grupo', (o) => observacoes.push(o));
  await p._observarGrupo(mensagem({ tipo: 'document', midia: { data: Buffer.from('arquivo').toString('base64'), filename: 'teste.txt', mimetype: 'text/plain' } }), 'evento');
  assert.equal(observacoes.length, 1);
  assert.deepEqual(observacoes[0].arquivo, { nome: 'teste.txt', base64: Buffer.from('arquivo').toString('base64'), voz: false });
  assert.equal(observacoes[0].tipo, 'documento');
});

test('envio normaliza referência do grupo e recusa destino malformado', async () => {
  assert.equal(normalizarGrupo('120363000000000001'), GRUPO);
  assert.equal(normalizarGrupo(GRUPO), GRUPO);
  assert.throws(() => normalizarGrupo('grupo qualquer'), /Grupo do WhatsApp inválido/);

  const p = provedor();
  const destinos = [];
  p._estado = 'conectado';
  p.client = { sendMessage: async (destino) => { destinos.push(destino); return { id: { _serialized: 'envio_1' } }; } };
  const r = await p.enviar({ destinatario: { tipo: 'grupo', valor: '120363000000000001' }, tipo: 'texto', texto: 'Teste' });
  assert.equal(r.id_provedor, 'envio_1');
  assert.deepEqual(destinos, [GRUPO]);
});

test('descoberta lista somente grupos válidos sem expor participantes', async () => {
  const p = provedor();
  p._estado = 'conectado';
  p.client = { getChats: async () => [
    { isGroup: true, id: { _serialized: GRUPO }, name: 'Compras', participants: [{}, {}], isReadOnly: false },
    { isGroup: false, id: { _serialized: '5565999991111@c.us' }, name: 'Contato' },
    { isGroup: true, id: { _serialized: 'inválido@g.us' }, name: 'Inválido', participants: [{}] },
  ] };
  assert.deepEqual(await p.listarGrupos(), [{
    grupoRef: GRUPO, nome: 'Compras', participantes: 2, somenteLeitura: false,
  }]);
});

test('consulta de participantes distingue telefone de código interno e exige canal conectado', async () => {
  const p = provedor();
  await assert.rejects(() => p.listarParticipantesGrupo(GRUPO), /conectado/);
  p._estado = 'conectado';
  p.client = { getChatById: async ref => {
    assert.equal(ref, GRUPO);
    return { isGroup: true, participants: [
      { id: { _serialized: '5565999995117@c.us' }, isAdmin: true },
      { id: { _serialized: '123456789012345@lid' } },
      { id: { _serialized: 'desconhecido' } },
    ] };
  } };
  assert.deepEqual(await p.listarParticipantesGrupo(GRUPO), [
    { identificacao: '+5565999995117', forma: 'telefone', administrador: true },
    { identificacao: 'Código interno •••2345', forma: 'codigo_interno', administrador: false },
    { identificacao: 'Identificação indisponível', forma: 'indisponivel', administrador: false },
  ]);
  await assert.rejects(() => p.listarParticipantesGrupo('inválido'), /inválido/);
});

test('supervisor solicita a descoberta ao processo do canal e aplica timeout seguro', async () => {
  const sup = new SupervisorCanais();
  sup.filhos.set('cn_ok', { proc: { send: ({ id }) => setImmediate(() => sup._doFilho('cn_ok', {
    evento: 'grupos-listados', dados: { id, ok: true, grupos: [{ grupoRef: GRUPO, nome: 'Compras' }] },
  })) } });
  const ok = await sup.listarGrupos('cn_ok', { tempoMs: 100 });
  assert.equal(ok.ok, true);
  assert.equal(ok.grupos[0].grupoRef, GRUPO);
  assert.deepEqual(await sup.listarGrupos('inexistente'), {
    ok: false, codigo: 'canal_desconectado', mensagem: 'Canal não está conectado.', grupos: [],
  });
  sup.filhos.set('cn_sem_resposta', { proc: { send() {} } });
  assert.equal((await sup.listarGrupos('cn_sem_resposta', { tempoMs: 5 })).codigo, 'sem_resposta');
});
