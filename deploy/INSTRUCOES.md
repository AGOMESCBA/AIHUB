# IAHub — Guia de Deploy no Windows Server 2019

> Siga os passos na ordem. Cada etapa depende da anterior.

---

## PARTE 1 — No seu computador local

### Passo 1 — Gerar o pacote ZIP

Abra o PowerShell e execute:

```powershell
C:\Software\ClaudeCode\iahub\deploy\0-gerar-pacote.ps1
```

Isso cria um arquivo `iahub-deploy-YYYYMMDD_HHMM.zip` na sua Área de Trabalho.

O ZIP contém todo o código-fonte **sem** `node_modules`, sem `.env` e sem dados locais do WhatsApp.

---

## PARTE 2 — No servidor Windows Server 2019

### Passo 2 — Conectar ao servidor via RDP

Abra a Conexão de Área de Trabalho Remota e conecte ao IP/hostname do servidor com suas credenciais.

### Passo 3 — Copiar o ZIP para o servidor

Dentro do RDP, você pode colar arquivos diretamente pelo clipboard:
- Clique em "Transferir arquivos" ou simplesmente arraste o ZIP para a janela do RDP.
- Ou use qualquer FTP/SFTP se o servidor tiver esse recurso.

### Passo 4 — Extrair o ZIP

No servidor, extraia o ZIP direto em `C:\`:
- Clique com o botão direito no ZIP > **Extrair aqui** *(escolha C:\)*
- O resultado será a pasta `C:\Web\iahub\`

Ou via PowerShell:

```powershell
Expand-Archive -Path "C:\caminho\iahub-deploy-YYYYMMDD_HHMM.zip" -DestinationPath "C:\" -Force
```

### Passo 5 — Configurar o arquivo .env

Copie o `.env.example` e preencha com os valores reais:

```powershell
Copy-Item C:\Web\iahub\.env.example C:\Web\iahub\.env
notepad C:\Web\iahub\.env
```

Preencha no mínimo:

| Variável | O que colocar |
|---|---|
| `GROQ_API_KEY` | Sua chave do Groq (console.groq.com) |
| `GEMINI_API_KEY` | Sua chave do Gemini (aistudio.google.com) |
| `ADMIN_USER` | Login do admin (padrão: `admin`) |
| `ADMIN_PASS` | Senha do admin (mude para algo forte) |
| `SESSION_SECRET` | Qualquer string longa e aleatória |
| `SVC_DATA_CRYPTO_KEY` | Gerar uma vez nesta instalação — ver abaixo |
| `SVC_WHATSAPP_OTP_SECRET` | Gerar uma vez nesta instalação — ver abaixo |

> A linha `CHROME_PATH` será adicionada automaticamente pelo script seguinte.

#### Segredos de infraestrutura: por SERVIDOR, não por empresa/cliente

`SESSION_SECRET`, `SVC_DATA_CRYPTO_KEY`, `SVC_WHATSAPP_OTP_SECRET`,
`IAC_HUB_INTERNAL_TOKEN`, `IAC_PROTHEUS_CHAT_SECRET` — nenhum desses é
configurado por empresa. Um servidor pode hospedar várias empresas
cadastradas no mesmo IAHub, e todas compartilham o mesmo conjunto desses
segredos, porque eles protegem a **instalação** (o processo Node, o banco
SQLite inteiro), não um cliente específico.

**Gere um valor novo para cada instalação/servidor** (nunca reaproveite o
valor de um servidor em outro — um vazamento num cliente não pode
comprometer os demais):

```powershell
[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
```

Rode o comando uma vez para cada variável (`SVC_DATA_CRYPTO_KEY`,
`SVC_WHATSAPP_OTP_SECRET` etc.) e cole o resultado no `.env`.

`SVC_DATA_CRYPTO_KEY` deve ser definida **antes** do primeiro uso real do
IA Service (antes de salvar qualquer chave de API de IA ou credencial do
Agente Local pela tela Config de IA) — trocar essa chave depois torna
ilegível tudo que já foi cifrado com a chave anterior.

Sem `SVC_WHATSAPP_OTP_SECRET` configurada, o login externo por telefone do
IA Service (`/entrar-servico`) falha com "WhatsApp de atendimento está
indisponível" — o envio do código OTP é abortado antes de tentar, de
propósito.

O que **é** por empresa (configurado na própria tela do sistema, uma vez
por empresa cliente cadastrada): chave de API de IA (Groq/OpenAI/Claude/
Gemini), credenciais do Agente Local (URL/token/`crypto_key`) e apelido de
URL de login. A `crypto_key` do Agente Local em si é gerada na tela local
do próprio agente Python (botão "Gerar nova chave") — não tem relação
com `SVC_DATA_CRYPTO_KEY`.

### Passo 6 — Instalar dependências (como Administrador)

Clique com o botão direito no PowerShell > **Executar como administrador**, depois:

```powershell
C:\Web\iahub\deploy\1-instalar-dependencias.ps1
```

Isso instala automaticamente: **Node.js**, **Google Chrome**, **NSSM** e **Nginx** via Chocolatey.

> Pode demorar 5 a 10 minutos dependendo da velocidade da internet do servidor.

### Passo 7 — Configurar o serviço Windows (como Administrador)

Ainda no PowerShell como administrador:

```powershell
C:\Web\iahub\deploy\2-configurar-servico.ps1
```

Esse script:
- Instala os pacotes npm (`npm install`)
- Registra o IAHub como **serviço Windows** (inicia automaticamente com o servidor)
- Configura o **Nginx** como proxy reverso na porta 80
- Abre as portas 80, 3000 e 8000 no Firewall do Windows

Ao final você verá:

```
============================================
  Configuracao concluida!
============================================
Acesso local:    http://localhost:3000
Acesso externo:  http://<seu-ip-ou-dominio>
```

---

## PARTE 3 — Liberar acesso externo no painel ADDIT

O Firewall do Windows já foi aberto pelos scripts, mas o servidor cloud da ADDIT pode ter um **firewall externo (Security Group)** que também precisa ser configurado.

1. Acesse o painel de controle da ADDIT
2. Localize seu servidor e vá em **Firewall** ou **Security Groups** ou **Regras de entrada**
3. Garanta entrada TCP para:
   - `80` para acesso HTTP via Nginx
   - `3000` para acesso direto ao IAHub quando necessario
   - `8000` para o backend Python/FastAPI do Master Crypto usado pelo app mobile

Health check esperado do Master Crypto:

```powershell
Invoke-WebRequest http://137.131.212.29:8000/health
```

Resposta esperada:

```json
{"status":"healthy"}
```
4. Adicione uma regra de entrada:
   - **Protocolo:** TCP
   - **Porta:** 80
   - **Origem:** 0.0.0.0/0 *(acesso de qualquer IP)* ou restrinja ao seu IP se quiser

4. Salve. O sistema ficará acessível em `http://<IP-PUBLICO-DO-SERVIDOR>`

> Para descobrir o IP público do servidor: acesse o painel da ADDIT ou rode `curl https://api.ipify.org` no PowerShell do servidor.

---

## PARTE 4 — Primeiro acesso e configuração do WhatsApp

1. Abra o navegador no servidor (ou no seu computador) e acesse `http://<IP-DO-SERVIDOR>`
2. Faça login com o usuário/senha configurados no `.env`
3. Vá em **WhatsApp > Monitor** e aguarde o QR Code aparecer
4. No celular, abra o WhatsApp > **Aparelhos conectados** > **Conectar aparelho**
5. Escaneie o QR Code — a conexão estará estabelecida

> O WhatsApp permanece conectado após reinicialização do servidor (sessão salva em `C:\Web\iahub\.wwebjs_auth\`).

---

## Comandos úteis

Todos via PowerShell (não precisa ser administrador para ver logs):

```powershell
# Verificar status dos serviços
Get-Service iahub, nginx

# Reiniciar o sistema
nssm restart iahub

# Parar / iniciar
nssm stop iahub
nssm start iahub

# Ver logs em tempo real
Get-Content C:\Web\iahub\logs\output.log -Wait -Tail 50

# Ver logs de erro
Get-Content C:\Web\iahub\logs\error.log -Tail 50

# Abrir gerenciador de serviços Windows
services.msc
```

---

## Atualizacao segura em producao

Para aplicar uma nova versao do codigo sem apagar dados nem tabelas existentes:

1. Gere o pacote com `deploy\0-gerar-pacote.ps1`
2. Envie o ZIP para `C:\Web\iahub\deploy` no servidor
3. Abra o PowerShell como Administrador no servidor
4. Execute:

```powershell
C:\Web\iahub\deploy\3-atualizar.ps1 -Zip C:\Web\iahub\deploy\iahub-deploy-YYYYMMDD_HHMM.zip
```

Se o ZIP estiver na pasta `deploy`, tambem pode executar sem informar o arquivo:

```powershell
C:\Web\iahub\deploy\3-atualizar.ps1
```

O atualizador seguro:
- valida o ZIP antes de aplicar;
- cancela se encontrar `.env`, banco SQLite, `data`, `uploads`, `sessions`, `.wwebjs_auth`, `.wwebjs_cache`, `logs`, `backups` ou `node_modules`;
- simula a instalação npm offline em pasta temporária, sem executar scripts, antes de parar os serviços;
- gera os backups, extrai os fontes e verifica Node, SQLite em memória, patches, Chrome, Chromium e Python antes de religar os serviços;
- pode executar migrations controladas do sistema;
- nao remove tabelas existentes nem diretorios de dados.

### Medir a atualização e conferir dependências

O comando habitual mostra o resumo e salva um TXT em `C:\Web\backups\iahub-tempos-*.txt`. Compartilhe apenas esse resumo. A janela começa na ordem de parada e termina na liberação ou na falha anterior à liberação. Ela inclui espera e conferências. Não mede diretamente a indisponibilidade percebida por cada usuário. Uma falha pode deixar serviços parados além do período medido.

Antes da extração, o atualizador confere as cópias em `C:\Web\backups\_tmp-bds-*`. O IA Talk usa uma cópia online. O script confere o cabeçalho SQLite e a chave mestra e registra o SHA-256 dos arquivos da cópia. Para IA Licita e IA Service, compara também os hashes dos bancos e arquivos auxiliares com as origens paradas.

O aviso de arquivos de sessão em uso se refere à cópia online. Após a parada, o atualizador compara os arquivos ainda presentes em `apps\IA Talk\data\sessoes` com o inventário. Copia e confere os ausentes ou alterados antes da extração. O relatório mostra as quantidades e o tempo dessa etapa. Um arquivo temporário que desapareceu durante a parada não pode ser recuperado por essa conferência. Se um arquivo continuar inacessível após três tentativas de leitura por erro de E/S, a atualização para antes de extrair. Verifique o bloqueio e o estado dos serviços antes de prosseguir.

Quando o painel, os serviços e as verificações de saúde passarem, o PowerShell mostra **SISTEMA LIBERADO PARA UTILIZACAO**. Avise os usuários que podem voltar a trabalhar. **Mantenha a janela aberta** até o resultado final. O script compacta somente as cópias, relê o ZIP e compara cada arquivo com o inventário. Só então publica `iahub-bds-*.zip` e limpa a pasta dessa execução. Compactação, validação e limpeza aparecem separadamente no tempo total.

Se houver pendência de saúde ou falha antes da validação do ZIP, proteja a pasta indicada no console, inclusive a chave do IA Talk. O arquivo `.parcial` não é um backup validado. Se apenas a limpeza falhar, confira o ZIP já validado antes de remover sobras. Não reaplique o pacote por uma falha de finalização após a liberação.

Na primeira publicação que inclui esta versão, quem começa a atualização é o script já instalado no servidor. Para medir desde essa execução, use a versão revisada de `3-atualizar.ps1` na pasta deploy do servidor com o ZIP correspondente. Se usar a versão anterior, a medição estará disponível na próxima execução do atualizador novo. Não reaplique um pacote apenas para medir.

Compare a primeira instalação com uma atualização posterior sem mudanças nas dependências. O marcador considera os dois manifestos npm, patches, Node, arquitetura e npm. O Python considera requisitos e interpretador. Mesmo quando os marcadores coincidem, a árvore npm, módulos nativos, patches, navegadores, requisitos, imports e `pip check` são verificados. Os navegadores rodam com perfis temporários na conta que executa o atualizador. Confira o funcionamento dos serviços nas respectivas contas após a atualização.

Quando necessário, `npm ci` recria o `node_modules` a partir do lock. O primeiro uso dos novos marcadores exige instalação. Garanta espaço para backups e dependências e acesso aos repositórios e downloads. A simulação offline verifica a compatibilidade, sem garantir que os downloads funcionem. Os ZIPs de publicação em deploy ficam fora do backup dos fontes. Guarde o pacote anterior separadamente.

Use `-ForcarDependencias` somente em manutenção. A opção força uma nova instalação de Node, Chromium e pacotes Python durante uma atualização normal. Os requisitos Python têm versões mínimas e uma reinstalação forçada pode selecionar versões mais recentes.

Em caso de falha, consulte a etapa e a mensagem no console. Corrija a causa antes de repetir a atualização. Se precisar voltar, use o pacote e o atualizador compatíveis da versão anterior e revalide suas dependências. Não religue serviços sobre uma extração ou instalação incompleta. O script não desfaz migrações nem restaura bancos automaticamente. Siga as instruções específicas de restauração de cada banco quando necessário.

---

## Atualizar o sistema no futuro (fluxo manual antigo - nao recomendado)

Para aplicar uma nova versão do código:

1. Gere um novo pacote ZIP com `0-gerar-pacote.ps1`
2. Envie para o servidor
3. Extraia sobrescrevendo (não apaga `data.json`, `.env`, `.wwebjs_auth`)
4. No servidor (PowerShell como admin):

```powershell
nssm stop iahub
Push-Location C:\Web\iahub
npm install --omit=dev
Pop-Location
nssm start iahub
```

---

## Solução de problemas

| Sintoma | O que verificar |
|---|---|
| Site não abre externamente | Regra no painel da ADDIT (firewall externo) |
| Site não abre nem localmente | `Get-Service iahub` — está Running? Ver logs de erro |
| WhatsApp desconecta sempre | Chrome não encontrado — verificar CHROME_PATH no .env |
| Erro 502 no Nginx | Serviço iahub não está rodando — ver logs |
| npm install falhou | Node.js não instalado — rodar script 1 novamente |

## IA Talk (serviço próprio, atrás do IIS)

O IA Talk roda no serviço **IAHub-Talk** (127.0.0.1:3050). O proxy padrão dos servidores IAHub é o **IIS** (decisão de 28/11/2026).

**Servidor novo (uma vez, como Administrador):**
1. `.\7-instalar-servico-talk.ps1`: instala o serviço. Se ele já existir, não mexe; para refazer, use `-Reinstalar`.
2. `.\8-configurar-iis.ps1 -SoConferir`: mostra o que falta, sem mudar nada.
3. `.\8-configurar-iis.ps1`: instala o recurso WebSocket, liga o proxy do ARR e cria a regra "Proxy IA Talk" antes da regra geral. Faz cópia do `web.config` antes. URL Rewrite e ARR são downloads da Microsoft: se faltarem, o script para e diz o que instalar.
4. Confira `https://<endereço>/app/ia-talk/api/saude`: `banco` e `proxy` devem vir `ok`.

**Atualização (`3-atualizar.ps1`), que agora cuida do IA Talk:**
1. faz o backup online antes da parada, incluindo banco e chave mestra, em `_tmp-bds-*\ia-talk-bd`. Se falhar, interrompe a atualização. Após a liberação, o conteúdo fica em `ia-talk-bd` no ZIP unificado validado;
2. para e sobe o IAHub-Talk junto com os demais serviços;
3. no fim, confere se a versão no ar é a do pacote. Se não for, avisa para rodar `Restart-Service IAHub-Talk`.

**Backup completo (banco, chave, mídias e sessões do WhatsApp):**
`node "C:\Web\iahub\apps\IA Talk\backend\cli\backup.js" --destino C:\Web\backups --completo`

**Restaurar:** pare o IAHub-Talk e copie o conteúdo da pasta do backup para `C:\Web\iahub\apps\IA Talk\data\`. A `.chave-mestra` é obrigatória: sem ela, mídias e segredos não abrem. Guarde os backups como se fossem senhas.

**Alertas (IA Talk):** um canal fora do ar há mais de 5 min gera um alerta para a empresa, pela reserva dela (e-mail ou Telegram em IA Gestão › Parâmetros › Alertas). A volta do canal também é avisada.

## IA Licita (serviço próprio, atrás do IIS)

O IA Licita roda no serviço **IAHub-Licita** (127.0.0.1:3060) e vai **no mesmo pacote** do IAHub: não existe pacote separado.

**Servidor novo (uma vez, como Administrador):**
1. `.\9-instalar-servico-licita.ps1`: instala e inicia o serviço. Se ele já existir, não mexe; para refazer, use `-Reinstalar`.
2. `.\8-configurar-iis.ps1`: cria também a regra "Proxy IA Licita" (`/app/ia-licita`) antes da regra geral.
3. Confira `https://<endereço>/app/ia-licita/api/saude`: `banco` deve vir `ok`.

**Atualização (`3-atualizar.ps1`), que também cuida do IA Licita:**
1. para o IAHub-Licita junto com os demais serviços;
2. com ele parado, copia o banco (`ia-licita.db` e os arquivos `-wal`/`-shm`) para `_tmp-bds-*\ia-licita-bd`. Se a cópia falhar, para antes de extrair o pacote. Após a liberação, o conteúdo fica em `ia-licita-bd` no ZIP unificado validado;
3. extrai o pacote e confere se o banco continua lá;
4. sobe o serviço de novo (as migrações do IA Licita rodam sozinhas ao iniciar);
5. no fim, confere se a versão no ar é a do pacote. Se o serviço não estiver instalado, avisa para rodar o `9-instalar-servico-licita.ps1`.

**Restaurar:** pare o IAHub-Licita e copie os arquivos da pasta do backup para `C:\Web\iahub\apps\IA Licita\data\`.

## Regra única de publicação (vale para todos os agentes e apps)

O atualizador unificado também copia o banco do IA Service e seus arquivos SQLite auxiliares para `_tmp-bds-*\ia-service-bd`, depois de parar os serviços e antes de extrair o pacote. Se a cópia falhar, a atualização é interrompida. Após a liberação, o conteúdo fica em `ia-service-bd` no ZIP unificado `C:\Web\backups\iahub-bds-*.zip`. Para retornar o banco, pare o IAHub e o IAHub-Jobs e restaure juntos os arquivos do mesmo backup. Essa restauração reverte alterações posteriores ao backup.

Na primeira atualização que introduz esse backup, o atualizador já instalado pode ser anterior a essa proteção. Antes de atualizar, garanta um backup consistente de `apps\IA Service\data\ia-service.db` e seus arquivos `-wal`/`-shm`, com IAHub e IAHub-Jobs parados, ou garanta que a versão revisada deste atualizador seja a que será executada. Não presumir que o script antigo executará a função nova.

O atualizador não altera `AppEnvironmentExtra` dos serviços IAHub e IAHub-Jobs. Antes de usar a coleta de notícias, valide a versão do Node e a cadeia de certificados do servidor. Caso seja necessário usar `--use-system-ca`, confirme a compatibilidade da versão instalada e preserve as demais opções e variáveis existentes na configuração dos serviços; não desative a validação TLS.

- **Um pacote só:** `deploy\0-gerar-pacote.ps1` gera o pacote do IAHub inteiro (todos os apps). No servidor, **um comando só**: `deploy\3-atualizar.ps1`. Não crie script de pacote ou de atualização por app.
- **App novo com serviço próprio:** crie um `N-instalar-servico-<app>.ps1`, rodado uma vez por servidor, e ligue o app no `3-atualizar.ps1`:
  1. incluir o serviço na lista de parar e subir;
  2. fazer backup do banco dele antes de extrair;
  3. conferir que o banco continua lá depois de extrair;
  4. conferir a saúde e a versão no fim;
  5. documentar numa seção deste guia, como as do IA Talk e do IA Licita.
- **O pacote é o último commit:** o `0-gerar-pacote.ps1` extrai o commit atual (HEAD) com `git archive` e empacota só isso. Alterações não commitadas, de qualquer pessoa ou agente, ficam fora e são listadas como aviso; o commit empacotado aparece no início e no fim da saída. **Nunca use `git stash`, `git checkout`/`restore` ou cópia limpa para preparar o pacote**: o script não precisa disso e um `git stash pop` sem stash novo reaplica um stash antigo (incidente de 11/12/2026, que trouxe de volta arquivos de 30/09). Para algo ir à produção: commit, depois o script.
- **Dados nunca vão no pacote:** `data/`, `.env`, bancos, sessões e logs ficam no servidor. Testes (`tests/`) também não vão.
- **Exceção existente:** `deploy\ia-talk\` é só o kit de **primeira instalação** do IA Talk em servidor de homologação. Ele não substitui o pacote único nas atualizações.
