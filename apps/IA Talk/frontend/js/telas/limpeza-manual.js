// IA Talk — Limpeza manual definitiva (docs/contratos.md §16.4). J2A Consultoria.
// Aba "Limpeza manual" do Histórico de mensagens (mensagens.html), só para administrador da empresa ou
// da plataforma (a API recusa os demais com 403). Fluxo em página, sem modal:
//   1. filtro (conversas individuais, grupos ou tudo; período; um grupo ou todos);
//   2. prévia (quantidades e itens protegidos, nada apagado);
//   3. confirmação digitando APAGAR → execução; prévia vencida, já usada ou desatualizada pede nova prévia;
//   4. resultado e histórico (quem, quando, quanto e arquivos ainda pendentes no disco).
//
//   TalkLimpezaManual.montar(raiz, { api: TalkApi });   // .garantir() carrega grupos e histórico
(function () {
  const { esc, dataHora } = window.TalkUI;
  const ico = (nome) => window.TalkIcones?.svg(nome) || '';
  const CONFIRMACAO = 'APAGAR';

  const ESCOPOS = { individuais: 'Conversas individuais', grupos: 'Grupos', tudo: 'Tudo (individuais e grupos)' };
  const PROTEGIDAS = {
    atendimento_aberto: 'Atendimentos ainda abertos',
    atendimento_fora_do_periodo: 'Atendimentos que começam ou terminam fora do período',
    envio_pendente: 'Envios ainda não concluídos (na fila ou sem confirmação)',
    retorno_pendente: 'Retornos ao sistema de origem ainda não confirmados',
    atendimento_protegido: 'Mensagens ligadas a atendimentos protegidos',
    associada_a_atendimento_aberto: 'Mensagens de grupo ligadas a atendimento aberto',
    entrada_aguardando_decisao: 'Mensagens aguardando decisão com o IA Command',
  };
  const CONFLITOS = {
    previa_desatualizada: 'Os dados mudaram desde a prévia (chegou ou saiu algo no período). Nada foi apagado.',
    previa_expirada: 'A prévia passou de 15 minutos. Nada foi apagado.',
    previa_usada: 'Esta prévia já foi usada. Nada foi apagado de novo.',
  };

  // Dia local (AAAA-MM-DD) → ISO. Início às 00:00; fim às 23:59:59.999, limitado a agora (a API recusa futuro).
  function inicioDoDia(dia) { return new Date(`${dia}T00:00:00`).toISOString(); }
  function fimDoDia(dia) {
    const fim = new Date(`${dia}T23:59:59.999`).getTime();
    return new Date(Math.min(fim, Date.now() - 1000)).toISOString();
  }
  const hojeLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };
  const somaMensagens = (p) => (p.mensagens_de_atendimento || 0) + (p.mensagens_de_grupo || 0) + (p.mensagens_avulsas || 0);

  /**
   * @param {HTMLElement} raiz
   * @param {{ api: object }} ad TalkApi (get/post).
   * @returns {{ garantir: () => void }}
   */
  function montar(raiz, ad) {
    let carregou = false;
    let previaAtual = null;
    let filtroAtual = null;
    raiz.innerHTML = `
      <div class="tlk-limpeza">
        <div class="tlk-alerta tlk-alerta--aviso" role="note">
          <strong>Exclusão definitiva.</strong> O que for apagado aqui sai do banco e do disco do IA Talk e não volta pela recuperação do WhatsApp.
          Os backups antigos não são tocados: restaurar um backup traz de volta o que ele contém. Só administradores da empresa ou da plataforma usam esta função, e toda execução fica na Auditoria.
        </div>

        <section class="tlk-cartao tlk-limpeza-bloco" id="limpeza-filtro" aria-labelledby="limpeza-titulo-filtro">
          <h2 class="tlk-detalhe-secao-titulo" id="limpeza-titulo-filtro">1. O que apagar</h2>
          <form id="limpeza-form" novalidate>
            <fieldset class="tlk-limpeza-escopo">
              <legend>Conteúdo</legend>
              ${Object.entries(ESCOPOS).map(([v, r], i) => `<label><input type="radio" name="escopo" value="${v}"${i === 0 ? ' checked' : ''}> ${esc(r)}</label>`).join('')}
            </fieldset>
            <div class="tlk-limpeza-campos">
              <div class="tlk-campo" id="limpeza-campo-grupo" hidden>
                <label for="limpeza-grupo">Grupo</label>
                <select class="form-control" id="limpeza-grupo" name="grupo_id"><option value="">Todos os grupos</option></select>
                <span class="form-hint" id="limpeza-grupo-dica"></span>
              </div>
              <div class="tlk-campo">
                <label for="limpeza-de">De</label>
                <input class="form-control" id="limpeza-de" name="de" type="date" required>
              </div>
              <div class="tlk-campo">
                <label for="limpeza-ate">Até</label>
                <input class="form-control" id="limpeza-ate" name="ate" type="date" required>
              </div>
            </div>
            <p class="form-hint">Conversas individuais: só atendimentos <strong>encerrados</strong> que começaram e terminaram dentro do período, com envios da API já concluídos. Grupos: mensagens do período. O que está pendente nunca é apagado.</p>
            <button class="btn btn-primary" type="submit" id="limpeza-gerar">${ico('olho')} Gerar prévia</button>
          </form>
        </section>

        <section class="tlk-cartao tlk-limpeza-bloco" id="limpeza-previa" hidden aria-labelledby="limpeza-titulo-previa" aria-live="polite"></section>
        <section class="tlk-cartao tlk-limpeza-bloco" id="limpeza-resultado" hidden aria-live="polite"></section>

        <section class="tlk-cartao tlk-limpeza-bloco" aria-labelledby="limpeza-titulo-historico">
          <div class="tlk-limpeza-hist-cab">
            <h2 class="tlk-detalhe-secao-titulo" id="limpeza-titulo-historico">Limpezas executadas</h2>
            <button class="btn btn-ghost btn-sm" type="button" id="limpeza-hist-atualizar" aria-label="Atualizar histórico de limpezas">${ico('atualizar')} Atualizar</button>
          </div>
          <div id="limpeza-historico"></div>
        </section>
      </div>`;
    const $ = (sel) => raiz.querySelector(sel);
    const escopo = () => raiz.querySelector('input[name="escopo"]:checked').value;

    // Período padrão: até ontem (o mês anterior inteiro costuma ser o caso comum).
    const hoje = hojeLocal();
    $('#limpeza-ate').max = hoje; $('#limpeza-de').max = hoje;

    function aoMudarEscopo() {
      $('#limpeza-campo-grupo').hidden = escopo() !== 'grupos';
      if (escopo() !== 'grupos') $('#limpeza-grupo').value = '';
      descartarPrevia();
    }
    raiz.querySelectorAll('input[name="escopo"]').forEach(r => r.addEventListener('change', aoMudarEscopo));
    ['#limpeza-de', '#limpeza-ate', '#limpeza-grupo'].forEach(s => $(s).addEventListener('change', descartarPrevia));

    async function carregarGrupos() {
      try {
        const r = await ad.api.get('/grupos');
        const lista = (r.itens || []).slice().sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
        $('#limpeza-grupo').innerHTML = '<option value="">Todos os grupos</option>'
          + lista.map(g => `<option value="${esc(g.id)}">${esc(g.nome)}${g.situacao === 'inativa' ? ' (desativado)' : ''}</option>`).join('');
        $('#limpeza-grupo-dica').textContent = lista.length ? '' : 'Nenhum grupo corporativo cadastrado.';
      } catch (_) {
        $('#limpeza-grupo-dica').textContent = 'Não foi possível listar os grupos; a limpeza vale para todos os grupos.';
      }
    }

    function descartarPrevia() {
      previaAtual = null;
      $('#limpeza-previa').hidden = true;
      $('#limpeza-previa').innerHTML = '';
    }

    function filtroDoFormulario() {
      window.TalkUI.limparErros($('#limpeza-form'));
      const de = $('#limpeza-de').value; const ate = $('#limpeza-ate').value;
      const erros = {};
      if (!de) erros.de = 'Informe o início do período.';
      if (!ate) erros.ate = 'Informe o fim do período.';
      if (de && ate && de > ate) erros.ate = 'O fim precisa ser depois do início.';
      if (Object.keys(erros).length) {
        window.TalkUI.errosNoFormulario($('#limpeza-form'), { campos: erros, message: 'Confira os campos destacados.' });
        return null;
      }
      return { escopo: escopo(), de: inicioDoDia(de), ate: fimDoDia(ate), ...(escopo() === 'grupos' && $('#limpeza-grupo').value ? { grupo_id: $('#limpeza-grupo').value } : {}) };
    }

    async function gerarPrevia(filtro = filtroDoFormulario()) {
      if (!filtro) return;
      filtroAtual = filtro;
      $('#limpeza-resultado').hidden = true;
      const caixa = $('#limpeza-previa');
      caixa.hidden = false;
      window.TalkUI.estado(caixa, 'carregando', { titulo: 'Calculando a prévia…' });
      $('#limpeza-gerar').disabled = true;
      try {
        previaAtual = await ad.api.post('/limpeza/previa', filtro);
        mostrarPrevia(previaAtual);
      } catch (err) {
        if (err.status === 400 && err.campos) {
          caixa.hidden = true;
          window.TalkUI.errosNoFormulario($('#limpeza-form'), err);
        } else window.TalkUI.estadoDoErro(caixa, err, () => gerarPrevia(filtro));
      } finally { $('#limpeza-gerar').disabled = false; }
    }

    function mostrarPrevia(l) {
      const p = l.previa;
      const total = somaMensagens(p) + (p.atendimentos || 0);
      const protegidas = Object.entries(p.protegidas || {}).filter(([, n]) => n > 0);
      const grupoNome = l.grupo_id ? $('#limpeza-grupo').selectedOptions[0]?.textContent : null;
      $('#limpeza-previa').innerHTML = `
        <h2 class="tlk-detalhe-secao-titulo" id="limpeza-titulo-previa">2. Prévia — nada foi apagado ainda</h2>
        <p class="tlk-limpeza-filtro-resumo">${esc(ESCOPOS[l.escopo])}${grupoNome ? ` · ${esc(grupoNome)}` : ''} · de ${esc(dataHora(l.de))} até ${esc(dataHora(l.ate))}</p>
        <div class="tlk-limpeza-numeros" data-previa>
          ${numero('Atendimentos', p.atendimentos, 'atendimentos')}
          ${numero('Mensagens de atendimento', p.mensagens_de_atendimento, 'mensagens_de_atendimento')}
          ${numero('Mensagens de grupo', p.mensagens_de_grupo, 'mensagens_de_grupo')}
          ${numero('Envios avulsos (API)', p.mensagens_avulsas, 'mensagens_avulsas')}
          ${numero('Arquivos', p.arquivos, 'arquivos')}
        </div>
        ${protegidas.length ? `<div class="tlk-limpeza-protegidas" data-protegidas>
            <strong>Ficam protegidos (não serão apagados):</strong>
            <ul>${protegidas.map(([m, n]) => `<li data-motivo="${esc(m)}"><span>${esc(PROTEGIDAS[m] || m)}</span><b>${esc(n)}</b></li>`).join('')}</ul>
          </div>` : '<p class="form-hint">Nenhum item protegido no período.</p>'}
        ${total === 0
          ? '<div class="tlk-alerta tlk-alerta--info" role="status" data-previa-vazia>Nada a apagar com estes filtros.</div>'
          : `<form class="tlk-limpeza-confirmar" id="limpeza-form-confirmar" novalidate>
              <h3>3. Confirmação</h3>
              <p>Esta ação é <strong>definitiva</strong>. Para apagar, digite <code>${CONFIRMACAO}</code>. A prévia vale até ${esc(dataHora(l.confirmar_ate))}.</p>
              <div class="tlk-campo">
                <label for="limpeza-confirmacao">Digite ${CONFIRMACAO}</label>
                <input class="form-control" id="limpeza-confirmacao" name="confirmacao" type="text" autocomplete="off" spellcheck="false" maxlength="10">
              </div>
              <div class="tlk-limpeza-acoes">
                <button class="btn btn-ghost" type="button" id="limpeza-cancelar">${ico('cancelar')} Cancelar</button>
                <button class="btn btn-danger tlk-limpeza-apagar" type="submit" id="limpeza-apagar" disabled>${ico('lixeira')} Apagar definitivamente</button>
              </div>
            </form>`}`;
      const form = $('#limpeza-form-confirmar');
      if (!form) return;
      $('#limpeza-confirmacao').addEventListener('input', (e) => { $('#limpeza-apagar').disabled = e.target.value.trim() !== CONFIRMACAO; });
      $('#limpeza-cancelar').addEventListener('click', descartarPrevia);
      form.addEventListener('submit', (e) => { e.preventDefault(); executar(); });
      $('#limpeza-confirmacao').focus();
    }

    function numero(rotulo, n, chave) {
      return `<div class="tlk-limpeza-numero" data-contagem="${esc(chave)}"><b>${esc(Number(n || 0).toLocaleString('pt-BR'))}</b><span>${esc(rotulo)}</span></div>`;
    }

    async function executar() {
      if (!previaAtual) return;
      const valor = $('#limpeza-confirmacao').value.trim();
      $('#limpeza-apagar').disabled = true;
      try {
        const r = await ad.api.post(`/limpeza/${encodeURIComponent(previaAtual.id)}/executar`, { confirmacao: valor });
        descartarPrevia();
        mostrarResultado(r);
        carregarHistorico();
        window.TalkUI.toast('Limpeza concluída.', 'ok');
      } catch (err) {
        const motivo = err.detalhe?.motivo;
        if (err.status === 409 && CONFLITOS[motivo]) return mostrarConflito(motivo);
        if (err.status === 400 && err.campos) {
          window.TalkUI.errosNoFormulario($('#limpeza-form-confirmar'), err);
          $('#limpeza-apagar').disabled = false;
          return;
        }
        $('#limpeza-apagar').disabled = false;
        window.TalkUI.toast(err.message, 'erro');
      }
    }

    function mostrarConflito(motivo) {
      previaAtual = null;
      $('#limpeza-previa').innerHTML = `
        <div class="tlk-alerta tlk-alerta--aviso" role="alert" data-conflito="${esc(motivo)}">
          <strong>${esc(CONFLITOS[motivo])}</strong> Gere uma nova prévia para conferir as quantidades antes de apagar.
        </div>
        <button class="btn btn-primary" type="button" id="limpeza-nova-previa">${ico('atualizar')} Gerar nova prévia</button>`;
      $('#limpeza-nova-previa').addEventListener('click', () => gerarPrevia(filtroAtual));
    }

    function mostrarResultado(l) {
      const r = l.resultado || {};
      const pend = Number(r.arquivos_pendentes_no_disco || 0);
      const caixa = $('#limpeza-resultado');
      caixa.hidden = false;
      caixa.innerHTML = `
        <div class="tlk-alerta tlk-alerta--ok" role="status" data-resultado>
          <strong>Limpeza concluída.</strong> ${esc(r.atendimentos || 0)} atendimento(s), ${esc(r.mensagens || 0)} mensagem(ns) e ${esc(r.arquivos || 0)} arquivo(s) apagados.
          Ficaram só os identificadores técnicos que impedem a reimportação.
        </div>
        ${pend ? `<div class="tlk-alerta tlk-alerta--aviso" role="status" data-pendentes>${esc(pend)} arquivo(s) ainda não saíram do disco. O banco já está limpo e o IA Talk tenta remover de novo a cada hora.</div>` : ''}`;
    }

    async function carregarHistorico() {
      const caixa = $('#limpeza-historico');
      window.TalkUI.estado(caixa, 'carregando', { titulo: 'Carregando histórico…' });
      try {
        const { itens } = await ad.api.get('/limpeza');
        if (!itens.length) return window.TalkUI.estado(caixa, 'vazio', { titulo: 'Nenhuma limpeza executada', texto: 'As limpezas confirmadas aparecem aqui, com quem executou.' });
        caixa.innerHTML = `<ul class="tlk-limpeza-hist">${itens.map(l => {
          const r = l.resultado || {};
          const pend = Number(r.arquivos_pendentes_no_disco || 0);
          return `<li data-limpeza="${esc(l.id)}">
            <div class="tlk-limpeza-hist-linha"><strong>${esc(dataHora(l.executada_em))}</strong>
              <span>${esc(l.executada_por?.nome || 'Usuário')}${l.executada_por?.plataforma ? ' (plataforma)' : ''}</span>
              ${pend ? `<span class="tlk-pill tlk-pill--aviso" data-hist-pendentes>${esc(pend)} arquivo(s) pendente(s) no disco</span>` : '<span class="tlk-pill tlk-pill--ok">Arquivos removidos</span>'}</div>
            <div class="tlk-limpeza-hist-meta">${esc(ESCOPOS[l.escopo] || l.escopo)}${l.grupo_id ? ' · um grupo' : ''} · ${esc(dataHora(l.de))} a ${esc(dataHora(l.ate))}
              · ${esc(r.atendimentos || 0)} atendimento(s), ${esc(r.mensagens || 0)} mensagem(ns), ${esc(r.arquivos || 0)} arquivo(s)</div>
          </li>`;
        }).join('')}</ul>`;
      } catch (err) {
        window.TalkUI.estadoDoErro(caixa, err, carregarHistorico);
      }
    }

    $('#limpeza-form').addEventListener('submit', (e) => { e.preventDefault(); gerarPrevia(); });
    $('#limpeza-hist-atualizar').addEventListener('click', carregarHistorico);
    return { garantir: () => { if (carregou) return; carregou = true; carregarGrupos(); carregarHistorico(); } };
  }

  /** true para administrador da empresa ou da plataforma (a mesma regra da API). */
  function podeLimpar(sessao) {
    return !!sessao && (sessao.papel === 'admin_empresa' || !!sessao.usuario?.administrador_plataforma);
  }

  window.TalkLimpezaManual = { montar, podeLimpar, CONFIRMACAO };
})();
