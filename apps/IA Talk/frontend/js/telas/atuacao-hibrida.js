// IA Talk — formulário de configuração de número para atendimento híbrido (J2A Consultoria).
// O servidor fornece o adaptador: esta tela não conhece rotas nem obtém empresa do navegador.
(function () {
  'use strict';

  /** Cria um elemento e insere conteúdo externo apenas como texto. */
  function elemento(tag, texto, classe) {
    const no = document.createElement(tag);
    if (texto != null) no.textContent = texto;
    if (classe) no.className = classe;
    return no;
  }

  /**
   * Monta o formulário para um canal previamente carregado pelo servidor.
   * `carregar` devolve { canal, setores, usuarios }, com a forma de configuracaoDoCanal;
   * `salvar` recebe { tipo, setor_ids } ou { tipo, titular_id } e devolve a configuração salva.
   * Não autentica, define permissões nem conecta o WhatsApp: o servidor deve validar tudo.
   * @param {HTMLElement} raiz
   * `autorizar` e `revogar` habilitam a administração de terceiros no número individual.
   * @param {{carregar:Function, salvar:Function, autorizar?:Function, revogar?:Function}} adaptador
   */
  function montar(raiz, adaptador) {
    if (!raiz || typeof adaptador?.carregar !== 'function' || typeof adaptador?.salvar !== 'function') {
      throw new TypeError('Informe a tela e o adaptador de configuração.');
    }
    raiz.replaceChildren();
    const titulo = elemento('h2', 'Atuação no atendimento');
    const descricao = elemento('p', 'Configure como este número será usado. O celular de acesso do usuário é separado da conexão do WhatsApp.');
    const status = elemento('p', 'Carregando…');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const form = elemento('form', null, 'tlk-form');
    form.hidden = true;
    const tipoTitulo = elemento('legend', 'Como o número será usado?');
    const tipos = elemento('fieldset');
    tipos.append(tipoTitulo);
    const campos = {};
    for (const [valor, texto] of [['institucional', 'Institucional — atendimento por setores'], ['individual', 'Individual — vinculado a um titular']]) {
      const rotulo = elemento('label');
      const input = elemento('input');
      input.type = 'radio'; input.name = 'tipo'; input.value = valor;
      rotulo.append(input, document.createTextNode(` ${texto}`));
      tipos.append(rotulo, elemento('br'));
      campos[valor] = input;
    }
    const setoresBox = elemento('fieldset');
    setoresBox.append(elemento('legend', 'Setores que atendem por este número'),
      elemento('p', 'Sem setores selecionados, todos os setores da empresa podem usar o número.'));
    const setoresLista = elemento('div');
    setoresBox.append(setoresLista);
    const titularBox = elemento('div');
    const titularLabel = elemento('label', 'Titular do número');
    const titular = elemento('select', null, 'form-control');
    titular.id = 'atuacao-titular'; titularLabel.htmlFor = titular.id;
    titularBox.append(titularLabel, titular);
    const salvar = elemento('button', 'Salvar configuração', 'btn btn-primary');
    salvar.type = 'submit';
    form.append(tipos, setoresBox, titularBox, salvar);
    const autorizacoes = elemento('section');
    autorizacoes.hidden = true;
    autorizacoes.append(elemento('h3', 'Pessoas autorizadas'));
    const autorizacoesDica = elemento('p', 'O titular sempre pode ver e enviar. Autorizações adicionais valem somente nesta empresa.');
    const autorizacoesLista = elemento('div', null, 'tlk-lista-bloco');
    const autorizarForm = elemento('form', null, 'tlk-form');
    const pessoa = elemento('select', null, 'form-control');
    pessoa.name = 'usuario_id';
    const podeVer = elemento('input'); podeVer.type = 'checkbox'; podeVer.checked = true;
    const podeEnviar = elemento('input'); podeEnviar.type = 'checkbox';
    const verLabel = elemento('label'); verLabel.append(podeVer, document.createTextNode(' Pode ver'));
    const enviarLabel = elemento('label'); enviarLabel.append(podeEnviar, document.createTextNode(' Pode enviar'));
    const autorizarBotao = elemento('button', 'Salvar autorização', 'btn btn-ghost'); autorizarBotao.type = 'submit';
    autorizarForm.append(pessoa, verLabel, enviarLabel, autorizarBotao);
    autorizacoes.append(autorizacoesDica, autorizacoesLista, autorizarForm);
    raiz.append(titulo, descricao, status, form, autorizacoes);
    let carregado = null;
    let salvando = false;

    /** Alterna os campos mantendo a seleção de setores enquanto edita. */
    function atualizarCampos() {
      const individual = campos.individual.checked;
      setoresBox.hidden = individual;
      titularBox.hidden = !individual;
      titular.required = individual;
    }

    /** Preenche opções a partir dos registros autorizados fornecidos pelo servidor. */
    function preencher(dados) {
      if (!dados?.canal || !Array.isArray(dados.setores) || !Array.isArray(dados.usuarios)
        || !['institucional', 'individual'].includes(dados.canal.tipo)) throw new TypeError('Configuração indisponível.');
      carregado = dados;
      campos[dados.canal.tipo].checked = true;
      setoresLista.replaceChildren();
      const selecionados = new Set(Array.isArray(dados.canal.setores) ? dados.canal.setores.map(s => s.id) : []);
      for (const setor of dados.setores) {
        const rotulo = elemento('label');
        const check = elemento('input');
        check.type = 'checkbox'; check.value = setor.id; check.checked = selecionados.has(setor.id);
        rotulo.append(check, document.createTextNode(` ${setor.nome}`));
        setoresLista.append(rotulo, elemento('br'));
      }
      if (!dados.setores.length) setoresLista.append(elemento('p', 'Nenhum setor disponível.'));
      titular.replaceChildren();
      const vazio = elemento('option', 'Selecione o titular'); vazio.value = ''; titular.append(vazio);
      for (const pessoa of dados.usuarios) {
        const opcao = elemento('option', pessoa.nome); opcao.value = pessoa.id; titular.append(opcao);
      }
      titular.value = dados.canal.titular?.id || '';
      const individuais = dados.canal.tipo === 'individual';
      autorizacoes.hidden = !individuais || typeof adaptador.autorizar !== 'function';
      autorizacoesLista.replaceChildren();
      for (const item of dados.canal.autorizados || []) {
        const linha = elemento('div', null, 'tlk-lista-item');
        const permissao = item.origem === 'titular'
          ? 'Titular · pode ver e enviar'
          : `${item.pode_ver ? 'Pode ver' : 'Sem leitura'} · ${item.pode_enviar ? 'Pode enviar' : 'Sem envio'}`;
        const resumo = elemento('span', `${item.nome} — ${permissao}`);
        linha.append(resumo);
        if (item.origem !== 'titular' && typeof adaptador.revogar === 'function') {
          const revogar = elemento('button', 'Revogar', 'btn btn-ghost btn-sm');
          revogar.type = 'button'; revogar.dataset.revogarUsuario = item.id;
          linha.append(revogar);
        }
        autorizacoesLista.append(linha);
      }
      if (!(dados.canal.autorizados || []).length) autorizacoesLista.append(elemento('p', 'Nenhuma pessoa autorizada.'));
      pessoa.replaceChildren();
      const escolher = elemento('option', 'Selecione uma pessoa'); escolher.value = ''; pessoa.append(escolher);
      const atuais = new Set((dados.canal.autorizados || []).map(a => a.id));
      for (const usuario of dados.usuarios.filter(u => !atuais.has(u.id))) {
        const opcao = elemento('option', usuario.nome); opcao.value = usuario.id; pessoa.append(opcao);
      }
      atualizarCampos();
      form.hidden = false;
    }

    for (const input of Object.values(campos)) input.addEventListener('change', atualizarCampos);
    form.addEventListener('submit', async (evento) => {
      evento.preventDefault();
      if (salvando || !carregado) return;
      const corpo = campos.individual.checked
        ? { tipo: 'individual', titular_id: titular.value }
        : { tipo: 'institucional', setor_ids: [...setoresLista.querySelectorAll('input:checked')].map(n => n.value) };
      if (corpo.tipo === 'individual' && !corpo.titular_id) { status.textContent = 'Selecione o titular do número.'; return; }
      salvando = true; salvar.disabled = true; status.textContent = 'Salvando…';
      try {
        const canal = await adaptador.salvar(corpo);
        preencher({ ...carregado, canal });
        status.textContent = 'Configuração salva.';
      } catch (erro) {
        status.textContent = erro?.message || 'Não foi possível salvar. Tente novamente.';
      } finally { salvando = false; salvar.disabled = false; }
    });
    podeEnviar.addEventListener('change', () => { if (podeEnviar.checked) podeVer.checked = true; });
    podeVer.addEventListener('change', () => { if (!podeVer.checked) podeEnviar.checked = false; });
    autorizarForm.addEventListener('submit', async (evento) => {
      evento.preventDefault();
      if (salvando || !carregado || !pessoa.value || typeof adaptador.autorizar !== 'function') {
        if (!pessoa.value) status.textContent = 'Selecione a pessoa que receberá a autorização.';
        return;
      }
      salvando = true; autorizarBotao.disabled = true; status.textContent = 'Salvando autorização…';
      try {
        const canal = await adaptador.autorizar(pessoa.value, { pode_ver: podeVer.checked, pode_enviar: podeEnviar.checked });
        preencher({ ...carregado, canal });
        status.textContent = 'Autorização salva.';
      } catch (erro) {
        status.textContent = erro?.message || 'Não foi possível salvar a autorização.';
      } finally { salvando = false; autorizarBotao.disabled = false; }
    });
    autorizacoesLista.addEventListener('click', async (evento) => {
      const botao = evento.target.closest('button[data-revogar-usuario]');
      if (!botao || salvando || typeof adaptador.revogar !== 'function') return;
      salvando = true; botao.disabled = true; status.textContent = 'Revogando autorização…';
      try {
        const canal = await adaptador.revogar(botao.dataset.revogarUsuario);
        preencher({ ...carregado, canal });
        status.textContent = 'Autorização revogada.';
      } catch (erro) {
        status.textContent = erro?.message || 'Não foi possível revogar a autorização.';
      } finally { salvando = false; }
    });
    Promise.resolve().then(() => adaptador.carregar()).then(dados => {
      preencher(dados); status.textContent = '';
    }).catch(erro => { status.textContent = erro?.message || 'Não foi possível carregar a configuração.'; });
  }

  window.TalkAtuacaoHibrida = Object.freeze({ montar });
})();
