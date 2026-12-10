(function () {
  'use strict';

  const mensagem = document.getElementById('mensagem');
  const painelPublicar = document.getElementById('painel-publicar-redes');
  const tabsBar = document.querySelector('.noticias-tabs');
  const pNoticias = document.getElementById('painel-aba-noticias');
  const pFontes = document.getElementById('painel-aba-fontes');
  const pRedes = document.getElementById('painel-aba-redes');
  const pModelos = document.getElementById('painel-aba-modelos');
  const pEditorModelo = document.getElementById('painel-editor-modelo');
  const selModeloCustom = document.getElementById('pub-modelo-custom');

  const pubSubtitulo = document.getElementById('pub-subtitulo-cabecalho');
  const pubImg = document.getElementById('pub-preview-img');
  const pubTitulo = document.getElementById('pub-input-titulo');
  const pubResumo = document.getElementById('pub-input-resumo');
  const pubLegenda = document.getElementById('pub-input-legenda');
  const pubStatus = document.getElementById('pub-status-msg');
  const chkLinkedin = document.getElementById('pub-chk-linkedin');
  const chkInstagram = document.getElementById('pub-chk-instagram');
  const infoLinkedin = document.getElementById('pub-info-linkedin');
  const infoInstagram = document.getElementById('pub-info-instagram');
  const btnEnviarTopo = document.getElementById('pub-enviar-topo');
  const btnEnviarRodape = document.getElementById('pub-enviar-rodape');

  const igPill = document.getElementById('ig-status-pill');
  const liPill = document.getElementById('li-status-pill');
  const formIg = document.getElementById('form-config-instagram');
  const formLi = document.getElementById('form-config-linkedin');
  const histCorpo = document.getElementById('redes-historico-corpo');

  let registroAtual = null;
  let temaAtual = 'claro';
  let imagemDataUriAtual = '';
  let configRedesAtual = null;

  async function api(url, opts) {
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  function formatarDataHora(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR');
  }

  function atualizarBotoesTema() {
    document.querySelectorAll('.pub-tema-btn').forEach(btn => {
      btn.classList.toggle('ativo', btn.dataset.tema === temaAtual);
    });
  }

  function atualizarStatusContasNaTela() {
    const cfg = configRedesAtual || {};
    const igPronto = Boolean(cfg.instagramBusinessId && cfg.temInstagramToken);
    const liPronto = Boolean(cfg.linkedinOrganizationUrn && cfg.temLinkedinToken);

    if (infoInstagram) {
      infoInstagram.textContent = igPronto
        ? (cfg.instagramUsername ? `@${cfg.instagramUsername}` : 'Conectado')
        : 'Não configurado (aba Redes Sociais)';
    }
    if (infoLinkedin) {
      infoLinkedin.textContent = liPronto
        ? (cfg.linkedinNomePagina || 'Company Page conectada')
        : 'Não autorizado (aba Redes Sociais)';
    }
    if (chkInstagram) chkInstagram.disabled = !igPronto;
    if (chkLinkedin) chkLinkedin.disabled = !liPronto;

    const algumaPronta = igPronto || liPronto;
    if (btnEnviarTopo) btnEnviarTopo.disabled = !algumaPronta;
    if (btnEnviarRodape) btnEnviarRodape.disabled = !algumaPronta;
    if (pubStatus && !pubStatus.dataset.ocupado) {
      pubStatus.textContent = algumaPronta
        ? 'Selecione as redes desejadas e clique em Publicar agora.'
        : 'Contas ainda não conectadas — você já pode baixar o PNG e copiar a legenda.';
    }
  }

  function preencherFormularioRedes(cfg) {
    if (!cfg) return;
    if (formIg) {
      formIg.instagramBusinessId.value = cfg.instagramBusinessId || '';
      formIg.instagramAccessToken.value = cfg.instagramTokenMascarado || '';
      formIg.urlPublicaBase.value = cfg.urlPublicaBase || window.location.origin;
    }
    if (formLi) {
      formLi.linkedinClientId.value = cfg.linkedinClientId || '';
      formLi.linkedinClientSecret.value = cfg.linkedinSecretMascarado || '';
      formLi.linkedinOrganizationUrn.value = cfg.linkedinOrganizationUrn || '';
      formLi.linkedinNomePagina.value = cfg.linkedinNomePagina || '';
    }
    if (igPill) {
      const ok = Boolean(cfg.instagramBusinessId && cfg.temInstagramToken);
      igPill.className = `redes-pill ${ok ? 'ok' : ''}`;
      igPill.textContent = ok
        ? `● Conectado${cfg.instagramUsername ? ` (@${cfg.instagramUsername})` : ''}`
        : 'Não configurado';
    }
    if (liPill) {
      const ok = Boolean(cfg.linkedinOrganizationUrn && cfg.temLinkedinToken);
      liPill.className = `redes-pill ${ok ? 'ok' : ''}`;
      liPill.textContent = ok
        ? `● Autorizado${cfg.linkedinNomePagina ? ` (${cfg.linkedinNomePagina})` : ''}`
        : (cfg.linkedinClientId ? 'Aguardando autorização OAuth' : 'Não configurado');
    }
    atualizarStatusContasNaTela();
  }

  function renderizarHistoricoRedes(lista) {
    if (!histCorpo) return;
    histCorpo.replaceChildren();
    if (!Array.isArray(lista) || !lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'estado';
      td.textContent = 'Nenhuma publicação registrada até o momento.';
      tr.append(td);
      histCorpo.append(tr);
      return;
    }
    for (const item of lista) {
      const tr = document.createElement('tr');
      const celulas = [
        formatarDataHora(item.criado_em),
        item.sistema || '—',
        item.titulo || '—',
        item.tema === 'escuro' ? 'Escuro' : 'Claro',
        item.rede === 'instagram' ? 'Instagram' : 'LinkedIn',
        item.usuario_nome || '—',
      ];
      for (const valor of celulas) {
        const td = document.createElement('td');
        td.textContent = valor;
        tr.append(td);
      }
      const tdSit = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `redes-pill ${item.situacao === 'publicado' ? 'ok' : 'erro'}`;
      pill.textContent = item.situacao === 'publicado' ? 'Publicado' : 'Erro';
      if (item.erro) pill.title = item.erro;
      tdSit.append(pill);
      if (item.url_post) {
        const a = document.createElement('a');
        a.href = item.url_post;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = ' Ver post';
        a.style.marginLeft = '6px';
        tdSit.append(a);
      }
      tr.append(tdSit);
      histCorpo.append(tr);
    }
  }

  async function carregarRedesSociais() {
    try {
      const data = await api('/api/ia-service/noticias/redes/config');
      configRedesAtual = data.config;
      window._noticiasPublicadasMapa = data.publicadasPorRegistro || {};
      preencherFormularioRedes(data.config);
      renderizarHistoricoRedes(data.historico);
      if (typeof window.redesenharNoticiasCards === 'function') window.redesenharNoticiasCards();
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  }

  async function gerarPreviaArte({ manterLegenda = false } = {}) {
    if (!registroAtual) return;
    pubStatus.dataset.ocupado = '1';
    pubStatus.textContent = 'Gerando prévia da arte...';
    try {
      const data = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/arte`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tema: temaAtual,
          modeloId: selModeloCustom?.value ? Number(selModeloCustom.value) : null,
          titulo: pubTitulo.value,
          resumo: pubResumo.value,
        }),
      });
      imagemDataUriAtual = data.imagemDataUri;
      pubImg.src = imagemDataUriAtual;
      if (!manterLegenda && data.legendaPadrao) pubLegenda.value = data.legendaPadrao;
      if (pubSubtitulo) {
        pubSubtitulo.textContent = `Sistema identificado: ${data.sistema} • Revise a arte e a legenda antes de publicar.`;
      }
    } finally {
      delete pubStatus.dataset.ocupado;
      atualizarStatusContasNaTela();
    }
  }

  async function abrirPublicacaoRedes(registro) {
    registroAtual = registro;
    temaAtual = 'claro';
    atualizarBotoesTema();

    if (tabsBar) tabsBar.hidden = true;
    if (pNoticias) pNoticias.hidden = true;
    if (pFontes) pFontes.hidden = true;
    if (pRedes) pRedes.hidden = true;
    if (pModelos) pModelos.hidden = true;
    if (pEditorModelo) pEditorModelo.hidden = true;
    if (painelPublicar) painelPublicar.hidden = false;
    await preencherSelectModelos(registro.sistema);

    pubTitulo.value = registro.titulo || '';
    pubResumo.value = String(registro.conteudo || '').replace(/\s+/g, ' ').trim().slice(0, 280);
    pubLegenda.value = '';
    pubImg.removeAttribute('src');

    if (!configRedesAtual) await carregarRedesSociais();
    if (chkLinkedin) chkLinkedin.checked = !chkLinkedin.disabled;
    if (chkInstagram) chkInstagram.checked = !chkInstagram.disabled;

    try {
      await gerarPreviaArte({ manterLegenda: false });
    } catch (err) {
      pubStatus.textContent = err.message;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function fecharPublicacaoRedes() {
    if (painelPublicar) painelPublicar.hidden = true;
    if (typeof window.ativarAbaNoticias === 'function') window.ativarAbaNoticias('noticias');
  }

  async function publicarAgora() {
    if (!registroAtual) return;
    const redes = [];
    if (chkLinkedin?.checked && !chkLinkedin.disabled) redes.push('linkedin');
    if (chkInstagram?.checked && !chkInstagram.disabled) redes.push('instagram');
    if (!redes.length) {
      pubStatus.textContent = 'Selecione ao menos uma rede conectada para publicar.';
      return;
    }

    pubStatus.dataset.ocupado = '1';
    pubStatus.textContent = 'Publicando nas redes selecionadas...';
    if (btnEnviarTopo) btnEnviarTopo.disabled = true;
    if (btnEnviarRodape) btnEnviarRodape.disabled = true;

    try {
      const resp = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/publicar-redes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tema: temaAtual,
          modeloId: selModeloCustom?.value ? Number(selModeloCustom.value) : null,
          titulo: pubTitulo.value,
          resumo: pubResumo.value,
          legenda: pubLegenda.value,
          redes,
        }),
      });
      window._noticiasPublicadasMapa = resp.publicadasPorRegistro || window._noticiasPublicadasMapa;
      renderizarHistoricoRedes(resp.historico);
      if (typeof window.redesenharNoticiasCards === 'function') window.redesenharNoticiasCards();

      const resumoEnvio = (resp.resultados || []).map(r =>
        r.ok ? `${r.rede}: publicado` : `${r.rede}: erro (${r.error})`
      ).join(' | ');
      pubStatus.textContent = resumoEnvio || 'Processamento concluído.';
    } catch (err) {
      pubStatus.textContent = err.message;
    } finally {
      delete pubStatus.dataset.ocupado;
      atualizarStatusContasNaTela();
    }
  }

  async function preencherSelectModelos(sistemaNoticia) {
    if (!selModeloCustom) return;
    selModeloCustom.replaceChildren();
    const optPadrao = document.createElement('option');
    optPadrao.value = '';
    optPadrao.textContent = 'Usar layout padrão (Claro/Escuro)';
    selModeloCustom.append(optPadrao);
    try {
      const data = await api('/api/ia-service/noticias/modelos-arte');
      const ehSoft = /softexpert/i.test(String(sistemaNoticia || ''));
      const alvo = ehSoft ? 'SoftExpert Suite' : 'TOTVS Protheus';
      for (const m of (data.modelos || [])) {
        if (!m.ativo) continue;
        if (m.sistema !== 'Ambos' && m.sistema !== alvo) continue;
        const opt = document.createElement('option');
        opt.value = String(m.id);
        opt.textContent = `${m.nome} (${m.temaBase === 'escuro' ? 'Escuro' : 'Claro'})`;
        selModeloCustom.append(opt);
      }
    } catch (_) {}
  }

  selModeloCustom?.addEventListener('change', () => {
    gerarPreviaArte({ manterLegenda: true }).catch(err => { pubStatus.textContent = err.message; });
  });

  document.querySelectorAll('.pub-tema-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (selModeloCustom) selModeloCustom.value = '';
      temaAtual = btn.dataset.tema === 'escuro' ? 'escuro' : 'claro';
      atualizarBotoesTema();
      try { await gerarPreviaArte({ manterLegenda: true }); }
      catch (err) { pubStatus.textContent = err.message; }
    });
  });

  document.getElementById('pub-voltar')?.addEventListener('click', fecharPublicacaoRedes);
  document.getElementById('pub-cancelar')?.addEventListener('click', fecharPublicacaoRedes);
  document.getElementById('pub-atualizar-arte')?.addEventListener('click', () => {
    gerarPreviaArte({ manterLegenda: true }).catch(err => { pubStatus.textContent = err.message; });
  });

  document.getElementById('pub-baixar-png')?.addEventListener('click', () => {
    if (!imagemDataUriAtual || !registroAtual) return;
    const a = document.createElement('a');
    a.href = imagemDataUriAtual;
    a.download = `j2a-noticia-${registroAtual.id}-${temaAtual}.png`;
    a.click();
  });

  document.getElementById('pub-copiar-legenda')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pubLegenda.value || '');
      pubStatus.textContent = 'Legenda copiada para a área de transferência.';
    } catch (_) {
      pubStatus.textContent = 'Não foi possível copiar automaticamente; selecione o texto e copie.';
    }
  });

  document.getElementById('pub-reescrever-ia')?.addEventListener('click', async () => {
    if (!registroAtual) return;
    pubStatus.dataset.ocupado = '1';
    pubStatus.textContent = 'Reescrevendo legenda com IA...';
    try {
      const r = await api(`/api/ia-service/noticias/registros/${registroAtual.id}/reescrever-legenda`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ legenda: pubLegenda.value }),
      });
      pubLegenda.value = r.legenda;
      pubStatus.textContent = 'Legenda atualizada pela IA.';
    } catch (err) {
      pubStatus.textContent = err.message;
    } finally {
      delete pubStatus.dataset.ocupado;
    }
  });

  btnEnviarTopo?.addEventListener('click', publicarAgora);
  btnEnviarRodape?.addEventListener('click', publicarAgora);

  formIg?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const r = await api('/api/ia-service/noticias/redes/instagram', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instagramBusinessId: formIg.instagramBusinessId.value,
          instagramAccessToken: formIg.instagramAccessToken.value,
          urlPublicaBase: formIg.urlPublicaBase.value,
        }),
      });
      configRedesAtual = r.config;
      preencherFormularioRedes(r.config);
      if (mensagem) mensagem.textContent = 'Configuração do Instagram salva.';
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  document.getElementById('btn-testar-instagram')?.addEventListener('click', async () => {
    try {
      const r = await api('/api/ia-service/noticias/redes/instagram/testar', { method: 'POST' });
      configRedesAtual = r.config;
      preencherFormularioRedes(r.config);
      if (mensagem) mensagem.textContent = `Instagram conectado com sucesso: @${r.username || r.name || r.id}`;
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  formLi?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const r = await api('/api/ia-service/noticias/redes/linkedin', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          linkedinClientId: formLi.linkedinClientId.value,
          linkedinClientSecret: formLi.linkedinClientSecret.value,
          linkedinOrganizationUrn: formLi.linkedinOrganizationUrn.value,
          linkedinNomePagina: formLi.linkedinNomePagina.value,
        }),
      });
      configRedesAtual = r.config;
      preencherFormularioRedes(r.config);
      if (mensagem) mensagem.textContent = 'Configuração do LinkedIn salva.';
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  document.getElementById('btn-autorizar-linkedin')?.addEventListener('click', async () => {
    try {
      const r = await api('/api/ia-service/noticias/redes/linkedin/autorizar');
      const popup = window.open(r.authUrl, 'linkedin_oauth', 'width=620,height=720,noopener=no');
      if (!popup) (window.top || window).location.href = r.authUrl;
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  });

  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.location.origin) return;
    if (ev.data?.tipo !== 'linkedin-oauth-concluido') return;
    carregarRedesSociais();
    if (mensagem) mensagem.textContent = ev.data.erro || 'LinkedIn autorizado com sucesso!';
  });

  document.getElementById('btn-atualizar-historico-redes')?.addEventListener('click', carregarRedesSociais);

  window.abrirPublicacaoRedes = abrirPublicacaoRedes;
  window.carregarRedesSociais = carregarRedesSociais;

  const params = new URLSearchParams(window.location.search);
  if (params.get('aba') === 'redes') {
    const ok = params.get('linkedin') === 'ok';
    const erroLi = params.get('linkedinErro');
    if ((ok || erroLi) && window.opener && !window.opener.closed) {
      try {
        window.opener.postMessage({ tipo: 'linkedin-oauth-concluido', ok, erro: erroLi || '' }, window.location.origin);
        window.close();
      } catch (_) {}
    }
    if (typeof window.ativarAbaNoticias === 'function') window.ativarAbaNoticias('redes');
    if (ok && mensagem) mensagem.textContent = 'LinkedIn autorizado com sucesso!';
    if (erroLi && mensagem) mensagem.textContent = erroLi;
  } else {
    carregarRedesSociais();
  }
})();
