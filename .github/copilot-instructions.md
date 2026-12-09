# Diretrizes de Eficiência Técnica
- Seja estritamente conciso e direto.
- Retorne apenas o código modificado ou o snippet necessário, sem introduções ou resumos ao final.
- Não explique conceitos básicos, a menos que explicitamente solicitado.
- Use diffs cirúrgicos em vez de reescrever arquivos inteiros.
- Preserve sempre tipagens estritas, validações e boas práticas de arquitetura.
- Consultas ao TDN (`tdn.totvs.com`) e agendamentos no ambiente local: manter `IA_SERVICE_BLOQUEAR_TDN=1` e `IAHUB_JOBS_DESABILITAR_AGENDAMENTOS=1` no `.env` local. Só alterar para `0` (com `SVC_PESQUISA_PAGINAS_SIMULTANEAS=2`) durante teste pontual na rede real e restaurar ambos para `1` imediatamente ao terminar. Não definir em produção.
