'use strict';
// Valida as rotinas alternativas da tela de histórico de coletas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('histórico de coletas aceita notícias ou agendamento e bloqueia outros acessos', () => {
  const codigo=fs.readFileSync(path.join(__dirname,'../packages/auth/frontend/js/auth.js'),'utf8');
  const trecho=codigo.slice(codigo.indexOf('const _PAGINA_ROTINA ='),codigo.indexOf('function _mostrarOverlaySemAcesso('));
  const contexto={window:{_iahubRotinas:[]},location:{pathname:'/app/ia-service/noticias-historico.html'},_mostrarOverlaySemAcesso:()=>{},_mostrarToastAviso:()=>{}};
  vm.createContext(contexto);
  vm.runInContext(trecho,contexto);
  for(const rotina of ['svc-noticias','svc-noticias-agendamento']) {
    contexto.window._iahubRotinas=[rotina];
    assert.equal(vm.runInContext('_verificarAcessoPagina()',contexto),true);
  }
  contexto.window._iahubRotinas=['svc-radar'];
  assert.equal(vm.runInContext('_verificarAcessoPagina()',contexto),false);
});
