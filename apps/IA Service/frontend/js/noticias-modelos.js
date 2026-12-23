(function () {
  'use strict';

  const mensagem = document.getElementById('mensagem');
  const tabsBar = document.querySelector('.noticias-tabs');
  const listaEl = document.getElementById('lista-modelos-arte');
  const pModelos = document.getElementById('painel-aba-modelos');
  const pEditor = document.getElementById('painel-editor-modelo');
  const editorTitulo = document.getElementById('mod-editor-titulo');
  const form = document.getElementById('form-modelo-arte');
  const prevImg = document.getElementById('mod-preview-img');
  const statusMsg = document.getElementById('mod-status-msg');

  const fileEmpresa = document.getElementById('mod-file-empresa');
  const fileSistema = document.getElementById('mod-file-sistema');
  const fileFundo = document.getElementById('mod-file-fundo');
  const selGrupo = document.getElementById('mod-grupo');
  const corPicker = document.getElementById('mod-cor-picker');
  const corPresetsEl = document.getElementById('mod-cor-presets');
  let gruposCarregados = null;
  let timerPrevia = null;

  const CORES_RAPIDAS = ['#0284C7', '#0E7490', '#2563EB', '#4F46E5', '#059669', '#D97706', '#DC2626', '#0F172A'];
  const ETIQUETAS_REGIOES_MOD = {
    logoSistema: 'Logo do sistema',
    chamada: 'Chamada padrão',
    destaque: 'Destaque (cor do grupo)',
    rodapeTxt: 'Título e chamada do rodapé',
    logoEmpresa: 'Logo da empresa',
  };

  const palcoModelo = typeof window.criarPalcoRegioesArte === 'function'
    ? window.criarPalcoRegioesArte({
      overlayEl: document.getElementById('mod-arte-overlay'),
      chkGuiasEl: document.getElementById('mod-chk-guias'),
      indicadorEl: document.getElementById('mod-foco-ind'),
      textoPadrao: 'Passe o mouse ou clique em um campo ao lado (ou na imagem) para identificar a área alterada.',
      etiquetas: ETIQUETAS_REGIOES_MOD,
      onClicarRegiao: (chave) => {
        const mapa = {
          logoSistema: fileSistema,
          chamada: form?.kicker,
          rodapeTxt: form?.ctaTitulo,
          logoEmpresa: fileEmpresa,
        };
        const alvo = mapa[chave] || form?.corDestaque;
        if (alvo) {
          alvo.focus();
          alvo.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      },
    })
    : null;

  function sincronizarPickerCor(valor) {
    const hex = String(valor || '').trim();
    if (corPicker && /^#[0-9a-fA-F]{6}$/.test(hex)) corPicker.value = hex;
  }

  function agendarPrevia(ms = 400) {
    clearTimeout(timerPrevia);
    timerPrevia = setTimeout(() => {
      atualizarPrevia();
    }, ms);
  }

  if (corPresetsEl) {
    corPresetsEl.replaceChildren(...CORES_RAPIDAS.map(hex => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mod-cor-dot';
      btn.style.background = hex;
      btn.title = `Usar ${hex}`;
      btn.addEventListener('click', () => {
        if (form?.corDestaque) form.corDestaque.value = hex;
        sincronizarPickerCor(hex);
        agendarPrevia(80);
      });
      return btn;
    }));
  }

  // Lista dos 7 grupos vem do servidor (mesma fonte usada pela tela de publicação).
  async function carregarGrupos() {
    if (gruposCarregados) return gruposCarregados;
    const data = await api('/api/ia-service/noticias/grupos-arte');
    gruposCarregados = data.grupos || [];
    if (selGrupo) {
      selGrupo.replaceChildren(...gruposCarregados.map(g => {
        const opt = document.createElement('option');
        opt.value = g.chave;
        opt.textContent = g.nome;
        return opt;
      }));
    }
    return gruposCarregados;
  }

  let modelos = [];
  let editandoId = null;
  let imgEmpresa = '';
  let imgSistema = '';
  let imgFundo = '';

  async function api(url, opts) {
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  function lerArquivoBase64(input) {
    return new Promise((resolve, reject) => {
      const arq = input?.files?.[0];
      if (!arq) return resolve('');
      if (arq.size > 1.5 * 1024 * 1024) {
        return reject(new Error('A imagem deve ter no máximo 1,5 MB.'));
      }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
      reader.readAsDataURL(arq);
    });
  }

  function coletarPayload() {
    return {
      nome: form.nome.value.trim(),
      sistema: form.sistema.value,
      temaBase: form.temaBase.value,
      grupo: form.grupo?.value || 'boletim',
      corFundo: form.corFundo.value.trim(),
      corDestaque: form.corDestaque.value.trim(),
      corTexto: form.corTexto.value.trim(),
      kicker: form.kicker.value.trim(),
      ctaTitulo: form.ctaTitulo.value.trim(),
      ctaTexto: form.ctaTexto.value.trim(),
      logoEmpresaDataUri: imgEmpresa,
      logoSistemaDataUri: imgSistema,
      imagemFundoDataUri: imgFundo,
      ativo: form.ativo.checked,
    };
  }

  async function atualizarPrevia() {
    if (!statusMsg) return;
    statusMsg.textContent = 'Gerando prévia...';
    try {
      const r = await api('/api/ia-service/noticias/modelos-arte/previa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(coletarPayload()),
      });
      prevImg.src = r.imagemDataUri;
      palcoModelo?.setRegioes(r.regioes);
      statusMsg.textContent = 'Prévia atualizada.';
    } catch (err) {
      statusMsg.textContent = err.message;
    }
  }

  async function abrirEditor(modelo = null) {
    try { await carregarGrupos(); } catch (err) { if (statusMsg) statusMsg.textContent = err.message; }
    editandoId = modelo?.id || null;
    if (tabsBar) tabsBar.hidden = true;
    if (pModelos) pModelos.hidden = true;
    if (pEditor) pEditor.hidden = false;
    if (editorTitulo) editorTitulo.textContent = editandoId ? `Editar modelo: ${modelo.nome}` : 'Novo modelo de arte';

    form.nome.value = modelo?.nome || '';
    form.sistema.value = modelo?.sistema || 'Ambos';
    form.temaBase.value = modelo?.temaBase || 'claro';
    if (form.grupo) form.grupo.value = modelo?.grupo || 'boletim';
    form.corFundo.value = modelo?.corFundo || '';
    form.corDestaque.value = modelo?.corDestaque || '';
    sincronizarPickerCor(modelo?.corDestaque || '#0284c7');
    form.corTexto.value = modelo?.corTexto || '';
    form.kicker.value = modelo?.kicker || '';
    form.ctaTitulo.value = modelo?.ctaTitulo || '';
    form.ctaTexto.value = modelo?.ctaTexto || '';
    form.ativo.checked = modelo ? Boolean(modelo.ativo) : true;

    imgEmpresa = modelo?.logoEmpresaDataUri || '';
    imgSistema = modelo?.logoSistemaDataUri || '';
    imgFundo = modelo?.imagemFundoDataUri || '';
    if (fileEmpresa) fileEmpresa.value = '';
    if (fileSistema) fileSistema.value = '';
    if (fileFundo) fileFundo.value = '';
    prevImg.removeAttribute('src');
    atualizarPrevia();
  }

  function fecharEditor() {
    if (pEditor) pEditor.hidden = true;
    if (typeof window.ativarAbaNoticias === 'function') window.ativarAbaNoticias('modelos');
  }

  function renderizarLista() {
    if (!listaEl) return;
    listaEl.replaceChildren();
    if (!modelos.length) {
      const vazio = document.createElement('p');
      vazio.className = 'estado';
      vazio.textContent = 'Nenhum modelo personalizado criado ainda. Clique em "+ Novo modelo de arte" para criar variações com outras logos, chamada, rodapé ou cor de destaque.';
      listaEl.append(vazio);
      return;
    }
    for (const m of modelos) {
      const card = document.createElement('article');
      card.className = 'cartao cartao-noticia';

      const cab = document.createElement('div');
      cab.className = 'noticia-cab';
      const badgeSis = document.createElement('span');
      badgeSis.className = 'etiqueta';
      badgeSis.textContent = m.sistema;
      const badgeAtivo = document.createElement('span');
      badgeAtivo.className = `redes-pill ${m.ativo ? 'ok' : ''}`;
      badgeAtivo.textContent = m.ativo ? 'Ativo' : 'Inativo';
      cab.append(badgeSis, badgeAtivo);

      const h2 = document.createElement('h2');
      h2.textContent = m.nome;

      const info = document.createElement('p');
      info.className = 'estado';
      info.textContent = [
        `Grupo: ${(gruposCarregados || []).find(g => g.chave === m.grupo)?.nome || m.grupo || '—'}`,
        m.kicker ? `Chamada: ${m.kicker}` : '',
        m.corDestaque ? `Cor: ${m.corDestaque}` : '',
        m.logoEmpresaDataUri ? 'Logo empresa custom' : '',
        m.logoSistemaDataUri ? 'Logo sistema custom' : '',
      ].filter(Boolean).join(' · ');

      const acoes = document.createElement('div');
      acoes.className = 'acoes';

      const btnEditar = document.createElement('button');
      btnEditar.type = 'button';
      btnEditar.className = 'btn';
      btnEditar.textContent = 'Editar';
      btnEditar.addEventListener('click', () => abrirEditor(m));

      const btnClonar = document.createElement('button');
      btnClonar.type = 'button';
      btnClonar.className = 'btn';
      btnClonar.textContent = 'Duplicar';
      btnClonar.addEventListener('click', () => abrirEditor({ ...m, id: null, nome: `${m.nome} (cópia)` }));

      const btnExcluir = document.createElement('button');
      btnExcluir.type = 'button';
      btnExcluir.className = 'btn';
      btnExcluir.textContent = 'Excluir';
      btnExcluir.addEventListener('click', async () => {
        if (!window.confirm(`Excluir o modelo "${m.nome}"?`)) return;
        try {
          await api(`/api/ia-service/noticias/modelos-arte/${m.id}`, { method: 'DELETE' });
          if (mensagem) mensagem.textContent = 'Modelo excluído.';
          await carregarModelosArte();
        } catch (err) {
          if (mensagem) mensagem.textContent = err.message;
        }
      });

      acoes.append(btnEditar, btnClonar, btnExcluir);
      card.append(cab, h2, info, acoes);
      listaEl.append(card);
    }
  }

  async function carregarModelosArte() {
    try {
      await carregarGrupos().catch(() => {});
      const data = await api('/api/ia-service/noticias/modelos-arte');
      modelos = data.modelos || [];
      renderizarLista();
    } catch (err) {
      if (mensagem) mensagem.textContent = err.message;
    }
  }

  fileEmpresa?.addEventListener('change', async () => {
    try { imgEmpresa = await lerArquivoBase64(fileEmpresa); await atualizarPrevia(); }
    catch (err) { statusMsg.textContent = err.message; }
  });
  fileSistema?.addEventListener('change', async () => {
    try { imgSistema = await lerArquivoBase64(fileSistema); await atualizarPrevia(); }
    catch (err) { statusMsg.textContent = err.message; }
  });
  fileFundo?.addEventListener('change', async () => {
    try { imgFundo = await lerArquivoBase64(fileFundo); await atualizarPrevia(); }
    catch (err) { statusMsg.textContent = err.message; }
  });

  document.getElementById('mod-limpar-empresa')?.addEventListener('click', () => { imgEmpresa = ''; if (fileEmpresa) fileEmpresa.value = ''; atualizarPrevia(); });
  document.getElementById('mod-limpar-sistema')?.addEventListener('click', () => { imgSistema = ''; if (fileSistema) fileSistema.value = ''; atualizarPrevia(); });
  document.getElementById('mod-limpar-fundo')?.addEventListener('click', () => { imgFundo = ''; if (fileFundo) fileFundo.value = ''; atualizarPrevia(); });
  document.getElementById('mod-limpar-cor')?.addEventListener('click', () => {
    if (form?.corDestaque) form.corDestaque.value = '';
    if (corPicker) corPicker.value = '#0284c7';
    agendarPrevia(80);
  });

  corPicker?.addEventListener('input', () => {
    if (form?.corDestaque) form.corDestaque.value = corPicker.value.toUpperCase();
    agendarPrevia(250);
  });
  form?.corDestaque?.addEventListener('input', () => {
    sincronizarPickerCor(form.corDestaque.value);
    agendarPrevia(450);
  });

  for (const campo of [form?.sistema, form?.grupo, form?.temaBase]) {
    campo?.addEventListener('change', () => agendarPrevia(80));
  }
  for (const campo of [form?.kicker, form?.ctaTitulo, form?.ctaTexto]) {
    campo?.addEventListener('input', () => agendarPrevia(450));
  }

  if (palcoModelo) {
    form?.querySelectorAll('[data-regiao]').forEach(el => {
      const reg = el.dataset.regiao;
      const ativar = () => {
        if (reg === 'corDestaque') {
          palcoModelo.destacar(['chamada', 'destaque', 'rodapeTxt'], 'Cor de destaque (chamada, destaque e rodapé)');
        } else {
          palcoModelo.destacar(reg);
        }
      };
      el.addEventListener('mouseenter', ativar);
      el.addEventListener('focusin', ativar);
      el.addEventListener('mouseleave', () => {
        if (!el.contains(document.activeElement)) palcoModelo.limparDestaque();
      });
      el.addEventListener('focusout', () => palcoModelo.limparDestaque());
    });
  }

  document.getElementById('btn-novo-modelo')?.addEventListener('click', () => abrirEditor(null));
  document.getElementById('mod-voltar')?.addEventListener('click', fecharEditor);
  document.getElementById('mod-cancelar')?.addEventListener('click', fecharEditor);
  document.getElementById('mod-atualizar-previa')?.addEventListener('click', atualizarPrevia);
  document.getElementById('mod-atualizar-previa-col')?.addEventListener('click', atualizarPrevia);

  async function salvarModelo(ev) {
    if (ev) ev.preventDefault();
    try {
      const payload = coletarPayload();
      if (editandoId) {
        await api(`/api/ia-service/noticias/modelos-arte/${editandoId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (mensagem) mensagem.textContent = 'Modelo de arte atualizado.';
      } else {
        await api('/api/ia-service/noticias/modelos-arte', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (mensagem) mensagem.textContent = 'Modelo de arte criado.';
      }
      fecharEditor();
      await carregarModelosArte();
    } catch (err) {
      statusMsg.textContent = err.message;
    }
  }

  form?.addEventListener('submit', salvarModelo);
  document.getElementById('mod-salvar-topo')?.addEventListener('click', () => form?.requestSubmit());

  window.carregarModelosArte = carregarModelosArte;
})();
