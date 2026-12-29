'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const codigo = fs.readFileSync(require.resolve('../../../../packages/ui/frontend/js/pessoas-navegacao.js'),'utf8');

test('Disponibilidade tem prazo, sem exceção por domínio ou porta, e permite tentar novamente', async () => {
  for (const hostname of ['localhost','127.0.0.1','[::1]','teste.invalid']) {
    const chamadas = [], abertas = [];
    const window = {addEventListener(){},_iahubEmpresa:{id:1},_iahubUser:{role:'admin'},_iahubRotinas:null,openTab:u=>abertas.push(u)};
    const fetch = async url => {
      chamadas.push(url);
      if (chamadas.length === 1) return new Promise(()=>{});
      return {ok:true,json:async()=>({habilitado:false})};
    };
    vm.runInNewContext(codigo,{window,document:{addEventListener(){}},location:{hostname},fetch,
      setTimeout:fn=>setTimeout(fn,1),clearTimeout,AbortController});
    const menu = window.criarNavegacaoPessoas({rotinas:new Map([['command-numeros',['r','antigo','Números','']]]),extra:'outra'});
    menu.menu('antigo');
    await new Promise(resolve=>setTimeout(resolve,20));
    menu.menu('antigo');
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(abertas,['antigo','antigo']);
    assert.deepEqual(chamadas,Array(2).fill('/api/iahub/pessoas/disponivel'));
  }
});
