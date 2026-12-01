# Primeira instalação do IA Talk para homologação

Este kit prepara a primeira instalação em um servidor Windows que já possui o IAHub em `C:\Web\iahub`. Ele não substitui uma instalação existente nem inclui banco, chave, mídias ou sessões.

Pré-requisitos: IAHub e suas dependências em `node_modules`, componentes `packages\ui\frontend`, Node.js, NSSM e IIS configurados para o IAHub. Execute o PowerShell como administrador e mantenha os arquivos deste kit juntos.

1. Confira se o IIS possui os componentes necessários: `.\8-configurar-iis.ps1 -SoConferir`. Se houver pendências, resolva-as antes de continuar.
2. Prepare os arquivos: `.\1-preparar-primeira-instalacao.ps1 -Zip .\ia-talk-candidato.zip -Projeto C:\Web\iahub`. A rotina valida o manifesto e recusa sobrescrever uma instalação existente.
3. Instale e inicie o serviço: `.\7-instalar-servico-talk.ps1`. O script usa o caminho fixo `C:\Web\iahub`.
4. Se necessário, configure o proxy: `.\8-configurar-iis.ps1`. Confirme `/app/ia-talk/api/saude` pelo endereço do servidor; o banco deve aparecer como `ok`.
5. Para criar o primeiro administrador, use no servidor `node "C:\Web\iahub\apps\IA Talk\backend\cli\primeiro-acesso.js" --nome "NOME" --telefone DDI_DDD_NUMERO --empresa "EMPRESA" --url https://ENDERECO`. O link é pessoal, de uso único e expira em 15 minutos; não compartilhe em canais públicos.
6. Faça a homologação com aparelhos autorizados: envio e recebimento, permissões, dois números no mesmo grupo, reconexão e recuperação com mais de 50 mensagens e após mais de 24 horas. Mensagens indisponíveis no WhatsApp não podem ser recuperadas pelo IA Talk.

Para atualizações futuras, mantenha `3-atualizar.ps1`, `4-restaurar.ps1`, `fontes-restaurar.ps1` e `preservar-midias.js` juntos. No retorno de versão, `preservar-midias.js` tira o vencimento dos anexos do banco restaurado antes de religar o serviço (a versão antiga apagava anexos com mais de 180 dias); se ele falhar, o serviço fica parado. Antes de restaurar um banco anterior, preserve o banco posterior e avalie as mensagens recebidas desde o backup. Não use `3-atualizar.ps1` na primeira instalação: ele exige um serviço em execução.
