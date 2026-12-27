'use strict';
// Desenvolvimento sem IIS. Mantém o Talk na porta 3050 e a sessão do Hub na
// mesma origem para o seletor de sistemas. Não altera o serviço de produção.
const caminho = require('node:path');
if (require.main === module) {
  require('dotenv').config({ path: caminho.resolve(__dirname, '../.env') });
  if (process.env.NODE_ENV === 'production' || process.env.IAHUB_JOBS_DESABILITAR_AGENDAMENTOS !== '1'
      || process.env.IA_SERVICE_BLOQUEAR_TDN !== '1') throw new Error('Use somente em homologação local.');
  require('../apps/IA Talk/backend/servidor').iniciar({ porta: 3050, host: '127.0.0.1' });
}
