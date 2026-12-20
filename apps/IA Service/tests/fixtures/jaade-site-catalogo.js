'use strict';

// Catálogo de teste para o executor do IAHub-Jobs no modo Site (auditoria PA5, 18/12/2026).
// Roda num processo filho real: um job que nunca termina, um que tenta escrever depois
// do prazo e um que termina logo. Só arquivos temporários; nenhum banco, rede ou credencial.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const arquivo = (instancia) => path.join(os.tmpdir(), `jaade-site-${String(instancia).replace(/[^\w-]/g, '_')}.txt`);
const manterVivo = () => setInterval(() => {}, 1000);

const JOBS = {
  'teste.site-trava': {
    async executar() { manterVivo(); await new Promise(() => {}); },
  },
  'teste.site-tardio': {
    async executar(instancia) {
      manterVivo();
      await new Promise(r => setTimeout(r, 1500));
      // Retorno tardio: se o processo ainda estivesse vivo depois do prazo, escreveria aqui.
      fs.writeFileSync(arquivo(instancia), 'escreveu depois do prazo');
      return { resultado: 'ok' };
    },
  },
  'teste.site-rapido': {
    async executar() { return { resultado: 'ok', resumo: { rapido: true } }; },
  },
};

module.exports = {
  arquivo,
  padrao: () => ({ obter: (id) => (JOBS[id] ? { id, ...JOBS[id] } : null) }),
};
