// "Precisa de você" (Início da Aurora). Só leitura, só da empresa ativa e só do que a pessoa já pode
// abrir. Cada fonte é independente: a que falhar fica de fora, sem derrubar as outras nem o Início.
const plural = (n, um, varios) => (n === 1 ? um : varios);

const FONTES = [
  {
    chave: 'ia-service|svc-radar',
    ler({ empresaId, usuarioId }) {
      const { chamados } = require('../../../IA Service/backend/services/radar-service').getFila(empresaId, usuarioId, { apenasMinha: true, limite: 1000 });
      const atrasados = chamados.filter((c) => c.slaPrazo === 'Em atraso').length;
      return {
        quantidade: chamados.length,
        titulo: plural(chamados.length, 'Chamado aberto com você', 'Chamados abertos com você'),
        detalhe: atrasados ? `${atrasados} em atraso` : 'Nenhum em atraso',
        urgente: atrasados > 0,
      };
    },
  },
  {
    chave: 'ia-command|iac-admin-agendamento--perguntas-agendadas',
    ler({ empresaId }) {
      // Mesma regra do "último status" da tela de Perguntas Agendadas.
      const { n } = require('../../../IA Command/modules/database').getDB().prepare(`
        SELECT COUNT(*) AS n FROM scheduled_question_jobs j
         WHERE j.empresa_id = ? AND j.ativo = 1 AND j.status <> 'excluido'
           AND (SELECT CASE WHEN ru.status = 'sucesso' AND i.resultado_tipo = 'erro' THEN 'erro' ELSE ru.status END
                  FROM scheduled_question_runs ru
                  LEFT JOIN interpretation_log i ON i.id = ru.interpretation_log_id AND i.empresa_id = ru.empresa_id
                 WHERE ru.job_id = j.id ORDER BY ru.criado_em DESC LIMIT 1) = 'erro'`).get(empresaId);
      return { quantidade: n, titulo: plural(n, 'Pergunta agendada com falha', 'Perguntas agendadas com falha'), detalhe: 'Na última execução', urgente: true };
    },
  },
];

function listar({ empresaId, usuarioId, chaves }) {
  return FONTES.filter((f) => chaves.has(f.chave)).flatMap((f) => {
    try {
      const p = f.ler({ empresaId, usuarioId });
      return p.quantidade ? [{ chave: f.chave, ...p }] : [];
    } catch (e) {
      console.error(`[aparencia] pendência ${f.chave}:`, e.message);
      return [];
    }
  });
}

module.exports = { listar, FONTES };
