'use strict';
const fs = require('fs');
const caminho = 'apps/IA Talk/frontend/guia.html';
let html = fs.readFileSync(caminho, 'utf8');
const inicio = html.indexOf('    <section id="fluxo">');
const fim = html.indexOf('    <section id="primeiros-passos">', inicio);
if (inicio < 0 || fim < 0) throw new Error('Seção do fluxo não encontrada.');
const fluxo = `    <section id="fluxo" class="fluxo-processo">
      <div class="processo-topo"><div><span class="processo-kicker">GUIA DE OPERAÇÃO</span><h2>Como funciona o IA Talk</h2><p>Do primeiro cadastro ao atendimento. Clique em uma atividade para ver como executá-la.</p></div><span class="processo-legenda"><i></i> Atividade &nbsp; ◇ Decisão</span></div>
      <div class="processo-mapa" aria-label="Fluxo de implantação e operação do IA Talk">
        <div class="processo-faixa"><div class="processo-papel"><strong>01</strong><span>Preparação<small>Administrador</small></span></div><div class="processo-passos"><span class="processo-inicio">Início</span><a href="#atividade-empresa">Empresa e acesso</a><a href="#atividade-usuarios">Usuários e papéis</a><a href="#atividade-canal">Conectar canal</a><a href="#atividade-regras">Regras e atuação</a></div></div>
        <div class="processo-faixa"><div class="processo-papel"><strong>02</strong><span>Configuração<small>Conforme o uso</small></span></div><div class="processo-passos"><span class="processo-decisao">◇ O que vai usar?</span><a href="#atividade-setores">Setores <small>se houver equipe</small></a><a href="#atividade-grupos">Grupos <small>se for acompanhar</small></a><a href="#atividade-aplicacoes">Aplicações <small>se houver integração</small></a></div></div>
        <div class="processo-faixa"><div class="processo-papel"><strong>03</strong><span>Operação<small>Equipe</small></span></div><div class="processo-passos"><a href="#atividade-testar">Testar o canal</a><a href="#atividade-atender">Atender conversas</a><a href="#atividade-acompanhar">Acompanhar registros</a><span class="processo-fim">Operação ativa</span></div></div>
      </div>
      <p class="processo-nota">As atividades da faixa 02 são opcionais e independentes. Use apenas as que correspondem à sua operação.</p>
      <div class="processo-atalhos"><strong>Qual é o seu modelo?</strong><a href="#atividade-modelos">Um número para a equipe ou um para cada atendente? <span>Entenda os modelos →</span></a></div>
      <div class="processo-detalhes"><div class="processo-secao"><span>PASSO A PASSO</span><h3>Entenda cada atividade</h3><p>Selecione uma etapa no fluxo ou abra uma explicação abaixo.</p></div>
        <details id="atividade-modelos"><summary><span class="detalhe-num">?</span><span><strong>Escolher o modelo de atendimento</strong><small>Institucional, individual e grupos</small></span></summary><div class="detalhe-corpo"><p><strong>Institucional:</strong> um número é conectado e usado pela equipe, conforme as permissões e setores configurados.</p><p><strong>Individual:</strong> cada número usado para atendimento é cadastrado e conectado como um canal próprio, com um titular. Outras pessoas precisam de autorização no número.</p><p><strong>Grupos:</strong> podem ser usados nos dois modelos. O grupo é criado no WhatsApp, deve conter o número conectado e só é acompanhado no IA Talk depois da classificação como corporativo e das permissões.</p><p>Uma empresa pode combinar canais institucionais e individuais. O celular usado no login não se torna um canal automaticamente.</p></div></details>
        <details id="atividade-empresa"><summary><span class="detalhe-num">01</span><span><strong>Empresa e acesso</strong><small>Onde a operação será configurada</small></span></summary><div class="detalhe-corpo"><p>Entre no IA Talk pelo IAHub e confira a empresa selecionada no topo. Os usuários, as configurações e as permissões devem ser cadastrados para a empresa que vai operar.</p></div></details>
        <details id="atividade-usuarios"><summary><span class="detalhe-num">02</span><span><strong>Usuários e papéis</strong><small>Quem vai acessar o IA Talk</small></span></summary><div class="detalhe-corpo"><p>Abra <strong>Usuários e papéis → Novo usuário</strong>. Cadastre nome, celular e papel de cada pessoa. Ela precisa estar ativa na empresa para aparecer nas opções de autorização.</p><p>Exemplo: para a pessoa do celular final 5117 acessar um grupo no IA Talk, cadastre-a aqui e depois conceda acesso no grupo. Estar no WhatsApp não cria o usuário automaticamente.</p></div></details>
        <details id="atividade-canal"><summary><span class="detalhe-num">03</span><span><strong>Conectar canal</strong><small>Qual número vai enviar e receber</small></span></summary><div class="detalhe-corpo"><p>Em <strong>Canais → Novo canal</strong>, informe o número de WhatsApp. Abra o canal, clique em <strong>Conectar</strong> e leia o QR Code no celular desse número. Confirme o estado <strong>Conectado</strong>.</p><p>Se cada atendente for operar pelo próprio número, repita o cadastro e a conexão para cada canal.</p></div></details>
        <details id="atividade-regras"><summary><span class="detalhe-num">04</span><span><strong>Regras e atuação</strong><small>Como o número pode ser usado</small></span></summary><div class="detalhe-corpo"><p>Na aba <strong>Conexão</strong>, revise envio e recebimento separadamente. Para um teste restrito, cadastre os números de teste, selecione as opções de teste e salve as regras.</p><p>Na aba <strong>Atuação no atendimento</strong>, escolha institucional ou individual. No individual, selecione o titular e, quando necessário, autorize outras pessoas no número.</p><p><strong>Atenção:</strong> mudar as regras de um canal já usado por outro sistema pode afetar a operação existente.</p></div></details>
        <details id="atividade-setores"><summary><span class="detalhe-num">05</span><span><strong>Setores</strong><small>Opcional · organizar equipes e atendimentos</small></span></summary><div class="detalhe-corpo"><p>Cadastre os setores usados pela equipe e associe as pessoas conforme a organização desejada. No canal institucional, configure os setores que poderão usá-lo. Estar em um setor não concede acesso automático a um grupo.</p></div></details>
        <details id="atividade-grupos"><summary><span class="detalhe-num">06</span><span><strong>Grupos corporativos</strong><small>Opcional · acompanhar um grupo existente</small></span></summary><div class="detalhe-corpo"><ol><li>Crie o grupo no WhatsApp e inclua nele o número do canal conectado.</li><li>Em <strong>Canais → Grupos corporativos</strong>, localize o grupo detectado e clique em <strong>Cadastrar como corporativo</strong>.</li><li>Confira o número observador e salve o cadastro.</li><li>Em <strong>Quem vê e quem envia</strong>, selecione cada usuário ativo, marque as permissões e clique em <strong>Salvar permissão</strong>. Para enviar, é necessário também poder ver.</li></ol><p>Um grupo apenas detectado não tem seu conteúdo gravado como grupo corporativo. A recuperação de mensagens anteriores depende do que o WhatsApp disponibilizar.</p></div></details>
        <details id="atividade-aplicacoes"><summary><span class="detalhe-num">07</span><span><strong>Aplicações</strong><small>Opcional · integrar outros sistemas</small></span></summary><div class="detalhe-corpo"><p>Para um sistema consumir a API, cadastre-o em <strong>Aplicações</strong>, escolha os canais e escopos necessários e gere um token. Guarde o token no sistema integrador: ele é apresentado uma única vez.</p></div></details>
        <details id="atividade-testar"><summary><span class="detalhe-num">08</span><span><strong>Testar o canal</strong><small>Confira antes de iniciar a operação</small></span></summary><div class="detalhe-corpo"><p>Verifique o estado do canal e envie e receba mensagens com aparelhos autorizados. Acompanhe o <strong>Terminal ao vivo</strong> e confirme as permissões e os números de teste. Se usar grupos, teste também acesso e envio no grupo.</p></div></details>
        <details id="atividade-atender"><summary><span class="detalhe-num">09</span><span><strong>Atender conversas</strong><small>Atividade diária da equipe</small></span></summary><div class="detalhe-corpo"><p>Abra <strong>Atendimento</strong>, encontre uma conversa disponível à sua equipe e use as ações oferecidas na tela para assumir, responder, transferir ou finalizar, conforme o estado e as permissões.</p><p>Para responder em um grupo, a pessoa precisa de permissão de ver e enviar no grupo e de um canal disponível para envio.</p></div></details>
        <details id="atividade-acompanhar"><summary><span class="detalhe-num">10</span><span><strong>Acompanhar registros</strong><small>Histórico, integrações e auditoria</small></span></summary><div class="detalhe-corpo"><p>Use <strong>Histórico de mensagens</strong> para consultar registros; <strong>Eventos e webhooks</strong> para acompanhar integrações; e <strong>Auditoria</strong> para alterações administrativas, conforme suas permissões.</p></div></details>
      </div>
      <div class="processo-aviso"><strong>Não confunda as três listas</strong><p>Participantes estão no grupo do WhatsApp. Usuários acessam o IA Talk. Números de teste são usados nas regras de teste do canal. Uma lista não cadastra automaticamente as outras.</p></div>
    </section>

`;
html = html.slice(0, inicio) + fluxo + html.slice(fim);
const ponto = '    @media (max-width: 860px)';
const css = `    .guia section.fluxo-processo { padding: 0; overflow: hidden; }
    .processo-topo { padding: 26px 28px 22px; display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; border-bottom: 1px solid var(--border); background: linear-gradient(125deg, var(--accent-glow), transparent 75%); }
    .processo-kicker, .processo-secao > span { color: var(--accent); font-size: 10px; font-weight: 800; letter-spacing: .12em; }
    .processo-topo h2 { margin: 7px 0 4px; font-size: 23px; letter-spacing: -.025em; }
    .processo-topo p, .processo-secao p { margin: 0; font-size: 13px; }
    .processo-legenda { color: var(--text-lo); font-size: 11px; align-self: flex-end; white-space: nowrap; }
    .processo-legenda i { display: inline-block; width: 9px; height: 9px; border: 1px solid var(--accent); border-radius: 2px; }
    .processo-mapa { padding: 18px 22px 4px; }
    .processo-faixa { display: grid; grid-template-columns: 135px minmax(0, 1fr); border: 1px solid var(--border); border-bottom: 0; background: var(--bg-base); }
    .processo-faixa:first-child { border-radius: 10px 10px 0 0; }
    .processo-faixa:last-child { border-bottom: 1px solid var(--border); border-radius: 0 0 10px 10px; }
    .processo-papel { padding: 16px 12px; display: flex; align-items: flex-start; gap: 9px; border-right: 1px solid var(--border); }
    .processo-papel strong { color: var(--accent); font-size: 12px; }
    .processo-papel span { color: var(--text-hi); font-size: 12px; font-weight: 700; }
    .processo-papel small, .processo-passos a small { display: block; color: var(--text-lo); font-size: 10px; font-weight: 400; margin-top: 3px; }
    .processo-passos { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 20px; padding: 14px; }
    .processo-passos a, .processo-inicio, .processo-fim, .processo-decisao { position: relative; display: inline-block; color: var(--text-hi); font-size: 12px; font-weight: 700; text-decoration: none; }
    .processo-passos a { background: var(--bg-card); border: 1px solid var(--border-hi); border-radius: 8px; padding: 10px 11px; min-width: 92px; box-shadow: var(--shadow-sm); }
    .processo-passos a:hover, .processo-passos a:focus-visible { border-color: var(--accent); color: var(--accent); outline: 2px solid var(--accent-glow); }
    .processo-passos > *:not(:last-child)::after { content: '→'; position: absolute; right: -16px; top: 50%; transform: translateY(-50%); color: var(--text-lo); font-size: 12px; }
    .processo-inicio, .processo-fim { border: 1px solid var(--accent); border-radius: 30px; padding: 7px 10px; color: var(--accent); }
    .processo-decisao { color: var(--accent); padding: 5px 0; }
    .processo-nota { margin: 4px 24px 16px; font-size: 11px !important; }
    .processo-atalhos { margin: 0 22px 22px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 13px 16px; border-radius: 9px; background: var(--accent-glow); font-size: 12px; }
    .processo-atalhos a { color: var(--text-hi); text-decoration: none; }
    .processo-atalhos a span { color: var(--accent); font-weight: 700; }
    .processo-detalhes { padding: 20px 22px 4px; border-top: 1px solid var(--border); }
    .processo-secao { margin-bottom: 14px; }
    .processo-secao h3 { margin: 4px 0; font-size: 17px; }
    .processo-detalhes details { border: 1px solid var(--border); border-radius: 9px; margin-bottom: 8px; background: var(--bg-base); scroll-margin-top: 16px; }
    .processo-detalhes summary { cursor: pointer; display: flex; align-items: center; gap: 12px; padding: 12px 14px; list-style: none; }
    .processo-detalhes summary::-webkit-details-marker { display: none; }
    .processo-detalhes summary::after { content: '+'; margin-left: auto; font-size: 19px; color: var(--text-lo); }
    .processo-detalhes details[open] summary::after { content: '−'; }
    .processo-detalhes summary strong, .processo-detalhes summary small { display: block; }
    .processo-detalhes summary strong { font-size: 13px; }
    .processo-detalhes summary small { color: var(--text-lo); font-size: 11px; margin-top: 2px; }
    .detalhe-num { flex: none; display: grid; place-items: center; width: 31px; height: 31px; border-radius: 8px; background: var(--accent-glow); color: var(--accent); font-size: 11px; font-weight: 800; }
    .detalhe-corpo { padding: 0 16px 14px 57px; }
    .detalhe-corpo p, .detalhe-corpo li { font-size: 13px; }
    .processo-aviso { margin: 16px 22px 22px; padding: 14px 16px; border-left: 3px solid var(--accent); background: var(--accent-glow); border-radius: 6px; }
    .processo-aviso strong { font-size: 13px; }.processo-aviso p { margin: 3px 0 0; font-size: 12px; }
    @media (max-width: 640px) { .processo-topo { padding: 20px 16px; }.processo-mapa { padding: 14px 12px 4px; }.processo-faixa { grid-template-columns: 1fr; }.processo-papel { border-right: 0; border-bottom: 1px solid var(--border); padding: 10px 12px; }.processo-passos { gap: 9px 20px; }.processo-atalhos { margin: 0 12px 16px; }.processo-detalhes { padding: 18px 12px 4px; }.processo-aviso { margin: 14px 12px 18px; }.detalhe-corpo { padding-left: 16px; } }
`;
if (!html.includes(ponto)) throw new Error('Ponto de estilo não encontrado.');
html = html.replace(ponto, css + ponto);
const script = `<script>
  document.querySelectorAll('.fluxo-processo a[href^="#atividade-"]').forEach((link) => {
    link.addEventListener('click', (event) => {
      const alvo = document.getElementById(link.getAttribute('href').slice(1));
      if (!alvo) return;
      event.preventDefault();
      alvo.open = true;
      alvo.scrollIntoView({ behavior: 'smooth', block: 'start' });
      alvo.querySelector('summary')?.focus({ preventScroll: true });
    });
  });
</script>
`;
html = html.replace('<script src="/app/ia-talk/js/talk-icones.js"></script>', script + '<script src="/app/ia-talk/js/talk-icones.js"></script>');
fs.writeFileSync(caminho, html, 'utf8');
