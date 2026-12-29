# Pessoas e acessos — 3.3 • IAHub em arquivo descartável

## Como testar

Na homologação local, abra Pessoas e acessos → Colaboradores → Novo colaborador → IAHub. Em Conta para simular, escolha o exemplo exclusivo. Selecione **Aplicar e desfazer em arquivo**, clique em **Gerar prévia** e depois em **Simular na cópia**. Confira o retorno. Não é preciso salvar a ficha.

Também é possível usar uma ficha elegível. A prévia e a confirmação usam as mesmas verificações de sessão, escopo, origem, titularidade, referência e exclusividade das etapas anteriores. A interface compara os nomes da ficha e da proposta. O arquivo temporário do ensaio via API usa duas contas inteiramente fictícias, inclusive nomes e identificadores. As sete chaves continuam limitadas à navegação.

## Funcionamento e limites

- O servidor escolhe uma pasta temporária exclusiva por ensaio. A API não aceita caminho, arquivo ou cadastro bruto. O serviço de domínio altera somente nome. O ensaio compara o arquivo inteiro com o resultado esperado, repete o pedido e restaura a cópia.
- Um diário SQLite temporário registra a intenção antes de cada troca de arquivo. O piloto sincroniza o arquivo auxiliar, confere a origem e substitui o JSON na mesma pasta. A retomada com o mesmo identificador de pasta e pedido reconhece a imagem anterior ou posterior. Uma terceira imagem interrompe o procedimento com conflito.
- A homologação registra a referência temporária em HUB_EnsaioArquivo antes da execução. A primeira abertura do serviço local após uma interrupção retoma ensaios pendentes válidos. Após a confirmação do resultado, remove a cópia. Pedidos vencidos têm a pasta registrada removida ao abrir o serviço ou iniciar outra prévia. Pastas antigas sem registro ficam fora da limpeza automática. Um diário ausente ou corrompido exige conferência e retorna conflito 409 na repetição.
- A trava coordena participantes do mesmo diário. Um escritor independente ainda pode interferir entre a conferência e a substituição. O teste cobre encerramento de processo, sem garantir durabilidade sob queda de energia ou atomicidade entre bancos. Para uso operacional ainda faltam coordenação com os editores oficiais, recuperação persistente, auditoria operacional e revisão de autorização. O cadastro antigo de usuários usa uma trava SQLite adjacente a usuarios.json para serializar o ciclo de leitura e escrita do CRUD. A escrita usa arquivo temporário, sincronização e substituição na mesma pasta. A comparação da conta cobre alterações ocorridas durante a atualização no servidor, inclusive cálculo de senha. Não há controle da versão desde a abertura do formulário legado. O futuro gravador unificado deverá usar a mesma trava e validar a versão da prévia. Não há gravação oficial pelo cadastro unificado.

## Revisão N33

O destino SQLite usa WAL e espera explícita de dois segundos nas duas conexões, índice de empresa e sequência, cache limitado de consultas e reversão transacional. O aviso de saída depende do suporte do navegador a beforeunload. O fechamento de uma aba interna pelo sistema hospedeiro pode não dispará-lo.

Os testes de revisão verificam as sete rotinas em duas empresas, gravadores concorrentes, JSON truncado, retomada sem token fornecido pelo supervisor, validação do diário e plano da consulta de eventos. A simulação com cópia do ambiente confirmou Antigo nas cinco empresas antes da execução.

## Evidências locais

- Dez testes da fase 3.1/3.2 com o novo cenário, incluindo navegador, repetição e preservação da origem. Quatro testes adicionais em fase33.test.js cobrem processos interrompidos antes e depois da troca em ambos os sentidos, concorrência, identidade, alteração de terceiros e rejeição de pedido divergente.
- simular-base-local.js --simular avaliou cinco empresas, 108 origens, dez prévias e uma conta elegível. O ensaio em arquivo usa as chaves dos registros reais e mantém ID, empresas, papel e situação. Substitui os demais valores por dados fictícios antes de escrever a cópia.
- Logs locais em tmp/f33-teste.log, tmp/f33-reinicio.log e tmp/f33-sim.log.
