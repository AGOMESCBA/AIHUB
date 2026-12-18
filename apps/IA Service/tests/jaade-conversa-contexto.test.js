'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { interpretar } = require('../backend/services/jaade-conversa/interpretacao');
const { identificarIntencao, INTENCOES } = require('../backend/services/jaade-conversa/intencoes');

test('Só confirmações explícitas e completas autorizam o registro', () => {
  const intencao = texto => identificarIntencao({texto,contexto:{estado:'AGUARDANDO_CONFIRMACAO'}}).intencao;
  for (const texto of ['sim, pode registrar!', 'Pode registrar, por favor.', 'confirmo o resumo 2', 'Sim v2'])
    assert.equal(intencao(texto),INTENCOES.CONFIRMACAO,texto);
  for (const texto of ['não está correto', 'não pode abrir ainda', 'nem pensar em confirmar abertura',
    'pode registrar?', 'sim, mas não é esse o ambiente', 'se der certo pode abrir', 'não', 'pode registrar só amanhã'])
    assert.notEqual(intencao(texto),INTENCOES.CONFIRMACAO,texto);
  for (const texto of ['Erro ao transferir estoque', 'Falha ao voltar para o pedido', 'Erro no cadastro de pessoa física'])
    assert.equal(intencao(texto),INTENCOES.NOVA_SOLICITACAO,texto);
  assert.equal(intencao('Gostaria de falar com uma pessoa, por favor.'),INTENCOES.SOLICITACAO_HUMANO);
  assert.notEqual(intencao('Não quero falar com atendente'),INTENCOES.SOLICITACAO_HUMANO);
});

test('IA opcional só recebe contexto limitado da empresa habilitada e não autoriza ações',async()=>{
  const enviados=[];
  const contexto={empresa:1,texto:'Acontece em duas filiais',relato:'senha: teste!123',
    historico:[{texto:'ANTIGO'},...Array.from({length:4},()=>({texto:'teste@example.org 123456',resposta:'Qual sistema?'}))]};
  const deps={valores:e=>({'iatalk.jaade.interpretacao':e===2}),resolver:()=>({keys:{teste:'local'},cfg:{}}),
    chamar:async(_k,_c,_s,input)=>{enviados.push(input);return {texto:'{"intencao":"relato"}'};}};
  assert.equal(await interpretar(contexto,deps),null);
  assert.equal(enviados.length,0);
  contexto.empresa=2;
  assert.equal(await interpretar(contexto,deps),'relato');
  assert.equal(JSON.parse(enviados[0]).historico.length,4);
  assert.doesNotMatch(enviados[0],/teste!123|ANTIGO|example.org|123456/);
  for(const texto of ['erro','{"intencao":"confirmar"}','{"intencao":"relato","acao":"transferir"}'])
    assert.equal(await interpretar(contexto,{...deps,chamar:async()=>({texto})}),null);
  assert.equal(await interpretar(contexto,{...deps,chamar:async()=>{throw Error('indisponível');}}),null);
});
