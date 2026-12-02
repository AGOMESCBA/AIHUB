# IA Licita — Plano de Produto e Arquitetura

Plataforma nacional de **captação automatizada, triagem inteligente em 2 estágios, checagem assistida por IA e gestão comercial de editais e licitações**, construída no modelo arquitetural do `IA Talk` dentro do ecossistema IAHub.

* **Aplicativo:** `apps/IA Licita/`
* **`system_code` e base URL:** `ia-licita` (`/app/ia-licita/`)
* **Serviço Windows exclusivo (NSSM):** `IAHub-Licita` (`127.0.0.1:3060`, atrás do IIS/Nginx)
* **Healthcheck:** `GET /app/ia-licita/api/saude`

---

## 1. Referência de Mercado e Diferenciais

Benchmarking analisado: **Effecti**, **ConLicitação**, **Siga Pregão**, **Licitei**, **Alerta Licitação** e **Forseti**.

O `IA Licita` foca no núcleo de maior retorno (captação + triagem + checagem + funil comercial), incorporando os melhores padrões de tela do mercado:

1. **Caixa de Entrada em Split-View (Triagem Rápida):** grade Tabulator à esquerda com ações de 1 clique (`Aprovar`, `Descartar com motivo`, `Favoritar`) e painel Raio-X à direita com termos destacados e alertas vermelhos.
2. **"Pergunte ao Edital" com Citação de Fonte:** chat contextual sobre os PDFs do processo respondendo **com citação obrigatória de arquivo, página e trecho**.
3. **Visualizador Lado a Lado:** anexos centralizados (Edital, TR, Minuta, Planilhas) ao lado do parecer da IA e do checklist de habilitação.
4. **Alerta de Retificações / Adiamentos / Suspensões:** sinalização automática quando um edital já capturado sofre alteração na origem.
5. **100% Configurável por Empresa:** abrangência nacional (`Brasil Todo` ou UFs/municípios), regras léxicas (`obrigatórios`, `desejáveis com peso`, `exclusões`), critérios da IA e canais de alerta editáveis pela interface sem alterar código.

*(Fora de escopo inicial: robô de lances automáticos e monitoramento de chat do pregoeiro em sessões de disputa).*

---

## 2. Decisões Técnicas e Padrão de Engenharia

* **Stack fechada:** Node.js + Express 4, HTML5/CSS/JS puro com `iahub.css` (`packages/ui` e `packages/auth`), Tabulator para grades, Socket.IO 4 para tempo real e `node:test` para testes.
* **Banco de dados próprio:** PostgreSQL 16+ (driver `pg`, `pg_trgm` e `JSONB`) com fila persistida no próprio banco (`FOR UPDATE SKIP LOCKED`), dispensando Redis inicialmente.
* **Scraping & PDF:** `fetch` com retry/backoff, `playwright` (para portais dinâmicos), `pdf-parse` (extração de texto) e OCR seletivo apenas para PDFs digitalizados sem camada de texto.
* **Armazenamento de anexos:** interface de storage abstraída salvando em `apps/IA Licita/data/anexos/` (preparada para S3/MinIO no futuro).
* **Multiempresa sempre:** `empresa_id` vem exclusivamente da sessão/token (nunca do corpo ou URL). Registro de outra empresa retorna `404`.
* **Segurança & Conformidade:**
  * Anti-Prompt Injection: texto de PDFs encapsulado em `<document_content>...</document_content>`.
  * Anti-SSRF em downloads: validação de protocolo (`http`/`https`), bloqueio de IPs privados/loopback, validação de `Content-Type` e limite de 50 MB.
  * Coleta ética: respeito a `robots.txt`, rate limit por domínio e **proibição de burla de CAPTCHA/anti-bot** (marcar para revisão manual).
* **Publicar desligado:** novos conectores e perfis nascem inativos até ativação explícita.

---

## 3. Ondas de Entrega

### Onda 1 — Fundação + PNCP Nacional + Triagem Split-View
| Etapa | Entrega | Descrição |
| :--- | :--- | :--- |
| **L1** | Estrutura & Contratos | Pasta `apps/IA Licita/`, `docs/contratos.md`, `backend/contratos/index.js`, migrations iniciais PostgreSQL e servidor Express + Socket.IO na porta `3060`. |
| **L2** | Motor Léxico (Lib Pura) | Biblioteca pura testada com `node:test`: normalização sem acentos, match `AND/OR`, pesos `+1..+10`, exclusões `NOT`, filtro geográfico e prazo mínimo. |
| **L3** | Conector PNCP Nacional | Coleta incremental nacional via API oficial do PNCP, `canonical_hash` para deduplicação e detecção de retificações. |
| **L4** | API Admin + Perfis + Triagem | Endpoints de Fontes, Perfis de Captação e Caixa de Entrada (`matches`), com isolamento por `empresa_id`. |
| **L5** | Telas Onda 1 | Dashboard operacional, Cadastro de Perfis de Captação e **Tela de Checagem Split-View** (Tabulator + Painel Raio-X + ações de 1 clique + tempo real). |
| **L6** | Serviço Exclusivo | Script `deploy/9-instalar-servico-licita.ps1` (NSSM `IAHub-Licita`) e rota proxy no IIS/Nginx. |

### Onda 2 — Leitor de PDF + Triagem IA + "Pergunte ao Edital"
| Etapa | Entrega | Descrição |
| :--- | :--- | :--- |
| **L7** | Worker de Download & PDF | Download seguro (anti-SSRF), armazenamento em `data/anexos/`, extração com `pdf-parse` e OCR seletivo. |
| **L8** | Julgador IA (Estágio 2) | Camada LLM multi-provider com JSON Schema estrito, proteção anti-prompt injection e controle de tokens por `empresa_id`. |
| **L9** | Tela Lado a Lado + Q&A | Visualizador integrado de anexos + parecer da IA + checklist de habilitação + **"Pergunte ao Edital"** com citação de arquivo/página/trecho. |

### Onda 3 — Kanban Comercial + Notificações + Expansão de Fontes
| Etapa | Entrega | Descrição |
| :--- | :--- | :--- |
| **L10** | Kanban Comercial | Quadro configurável, prazos críticos (48h/24h), histórico, concorrente vencedor e motivo de perda. |
| **L11** | Notificações | Alertas em tempo real ou resumo diário via WhatsApp, E-mail (`nodemailer`) e Webhook JSON. |
| **L12** | Novos Conectores | Conectores plugáveis para DOU, Querido Diário e portais do Sistema S (Portal da Indústria, Portal de Compras Públicas, regionais). |
