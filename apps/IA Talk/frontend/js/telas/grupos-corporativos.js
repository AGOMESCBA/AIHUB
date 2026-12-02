// IA Talk — aba "Grupos corporativos" do detalhe do canal (§15).
// Lista os grupos que o número encontrou e administra os cadastrados (empresa, setores, números,
// quem vê e quem envia, ativar/desativar, remover a classificação). A tela não conhece rotas: o
// adaptador faz as chamadas e o servidor valida tudo. Administrar não dá leitura nem envio.
(function () {
  'use strict';

  const ESTADOS = {
    detectado: ['Detectado', 'neutro'], corporativo: ['Corporativo', 'ok'],
    desativado: ['Desativado', 'aviso'], ambiguo: ['Ambíguo', 'erro'],
  };
  const FILTROS = [['todos', 'Todos'], ['detectado', 'Detectados'], ['corporativo', 'Corporativos'], ['desativado', 'Desativados'], ['ambiguo', 'Ambíguos']];

  /**
   * @param {HTMLElement} raiz
   * @param {{canal:{id:string,nome:string,estado:string}, listarDetectados:Function, detalhe:Function, participantes:Function,
   *   cadastrar:Function, alterar:Function, autorizar:Function, revogar:Function, ativar:Function, desativar:Function,
   *   removerClassificacao:Function, api?:{grupo:Function, opcoes:Function, salvar:Function, autorizar:Function, revogar:Function}}} ad
   *   api (opcional): seção "Envio pela API" do editor (§17.4); sem ela, a seção não aparece.
   */
  function montar(raiz, ad) {
    if (!raiz || !ad || typeof ad.listarDetectados !== 'function') throw new TypeError('Informe a tela e o adaptador de grupos.');
    const { esc } = window.TalkUI;
    const pill = (estado) => { const [t, c] = ESTADOS[estado] || [estado, 'neutro']; return `<span class="tlk-pill tlk-pill--${c}" data-estado="${esc(estado)}">${esc(t)}</span>`; };
    const plural = (n, um, varios) => `${n ?? 0} ${(n === 1) ? um : varios}`;
    const ico = nome => window.TalkIcones?.svg(nome) || '';

    raiz.innerHTML = `
      <section class="tlk-grupos" aria-labelledby="grupos-titulo">
        <div class="tlk-grupos-cab">
          <h2 id="grupos-titulo">Grupos corporativos</h2>
          <p>Grupos do WhatsApp que este número encontrou. Só os cadastrados como corporativos e ativos têm mensagens gravadas.
            Administrar os grupos não dá acesso ao conteúdo: quem lê e quem envia é definido em cada grupo.</p>
        </div>
        <p class="form-hint" id="grupos-status" role="status" aria-live="polite"></p>
        <div class="tlk-alerta tlk-alerta--erro" id="grupos-erro" role="alert" hidden></div>
        <div id="grupos-vista-lista">
          <div class="tlk-grupos-filtros" role="group" aria-label="Filtrar grupos" id="grupos-filtros"></div>
          <div style="margin:8px 0;"><button class="btn btn-ghost btn-sm" type="button" id="grupos-atualizar" title="Buscar de novo os grupos encontrados por este número">Atualizar lista</button></div>
          <ul class="tlk-grupos-lista" id="grupos-lista" aria-label="Grupos encontrados por este número"></ul>
        </div>
        <div class="tlk-grupo-painel" id="grupos-cadastro" hidden></div>
        <div class="tlk-grupo-painel" id="grupos-editor" hidden></div>
      </section>`;
    const $ = (sel) => raiz.querySelector(sel);
    let itens = []; let responsaveis = []; let filtro = 'todos'; let ocupado = false; let atual = null;

    const status = (texto) => { $('#grupos-status').textContent = texto || ''; };
    function mostrarErro(err) {
      const box = $('#grupos-erro');
      box.textContent = err ? (err.message || 'Não foi possível concluir. Tente novamente.') : '';
      box.hidden = !err;
    }
    function vista(qual) {
      $('#grupos-vista-lista').hidden = qual !== 'lista';
      $('#grupos-cadastro').hidden = qual !== 'cadastro';
      $('#grupos-editor').hidden = qual !== 'editor';
    }

    // ── Lista ────────────────────────────────────────────────────────────
    function renderizarFiltros() {
      const conta = (e) => (e === 'todos' ? itens.length : itens.filter(i => i.estado === e).length);
      $('#grupos-filtros').innerHTML = FILTROS.map(([valor, texto]) =>
        `<button type="button" class="tlk-chip" data-filtro="${valor}" aria-pressed="${filtro === valor}">${esc(texto)} (${conta(valor)})</button>`).join('');
    }
    function renderizarLista() {
      renderizarFiltros();
      const visiveis = itens.filter(i => filtro === 'todos' || i.estado === filtro);
      const lista = $('#grupos-lista');
      if (!visiveis.length) {
        lista.innerHTML = `<li class="tlk-grupo-item"><div class="tlk-grupo-meta">${itens.length
          ? 'Nenhum grupo neste filtro.'
          : 'Este número ainda não informou nenhum grupo. Os grupos aparecem quando o número está conectado e participa deles.'}</div></li>`;
        return;
      }
      lista.innerHTML = visiveis.map((g) => {
        const acoes = [];
        if (g.estado === 'detectado') acoes.push(`<button class="btn btn-primary btn-sm" type="button" data-cadastrar="${esc(g.grupo_ref)}">Cadastrar como corporativo</button>`);
        if (g.grupo_id) acoes.push(`<button class="btn btn-ghost btn-sm" type="button" data-configurar="${esc(g.grupo_id)}">Configurar</button>`);
        const meta = [plural(g.participantes, 'participante', 'participantes'),
          `Número ${ad.canal.nome} (${ad.canal.estado})`, g.participa ? 'no grupo' : 'o número saiu do grupo'];
        if (g.historico_preservado) meta.push('histórico anterior preservado');
        return `<li class="tlk-grupo-item${g.estado === 'ambiguo' ? ' tlk-grupo-item--ambiguo' : ''}" data-grupo-ref="${esc(g.grupo_ref)}">
          <div>
            <div class="tlk-grupo-nome"><span>${esc(g.nome)}</span>${pill(g.estado)}</div>
            <div class="tlk-grupo-meta">${esc(meta.join(' · '))}</div>
            ${g.motivo ? `<div class="tlk-grupo-motivo">${esc(g.motivo)}</div>` : ''}
          </div>
          <div class="tlk-grupo-acoes">${acoes.join('')}</div>
        </li>`;
      }).join('');
    }
    // silencioso: atualiza a lista por trás depois de uma ação, sem apagar a confirmação da ação.
    async function carregarLista({ silencioso = false } = {}) {
      if (!silencioso) { status('Carregando grupos…'); mostrarErro(null); }
      try {
        const r = await ad.listarDetectados();
        itens = r.itens || []; responsaveis = r.empresas_responsaveis || [];
        renderizarLista();
        if (!silencioso) status('');
      } catch (err) { if (!silencioso) { status(''); mostrarErro(err); } }
    }

    // ── Cadastro ─────────────────────────────────────────────────────────
    function abrirCadastro(ref) {
      const g = itens.find(i => i.grupo_ref === ref);
      if (!g) return;
      mostrarErro(null);
      const painel = $('#grupos-cadastro');
      painel.innerHTML = `
        <h3>Cadastrar “${esc(g.nome)}” como corporativo</h3>
        <p class="form-hint">A partir do cadastro, as mensagens deste grupo passam a ser gravadas pelo número ${esc(ad.canal.nome)}.
          Ninguém ganha acesso automaticamente: depois do cadastro, defina quem vê e quem envia.</p>
        <form class="tlk-grupo-form" id="grupos-form-cadastro" novalidate>
          <div class="tlk-campo">
            <label for="grupo-cad-empresa">Empresa responsável</label>
            <select class="form-control" id="grupo-cad-empresa" name="empresa_id">
              ${responsaveis.map(e => `<option value="${esc(e.id)}"${e.da_sessao ? ' selected' : ''}>${esc(e.nome)}</option>`).join('')}
            </select>
            <span class="form-hint">O grupo pertence a uma única empresa. Só ela pode ativá-lo.</span>
          </div>
          <div class="tlk-campo">
            <label for="grupo-cad-nome">Nome no IA Talk</label>
            <input class="form-control" id="grupo-cad-nome" name="nome" maxlength="120" value="${esc(g.nome)}">
          </div>
          <input type="hidden" name="grupo_ref" value="${esc(g.grupo_ref)}">
          <div class="tlk-grupo-rodape">
            <button class="btn btn-ghost" type="button" data-voltar>Cancelar</button>
            <div><button class="btn btn-primary" type="submit" id="grupo-cad-salvar">Cadastrar grupo</button></div>
          </div>
        </form>`;
      vista('cadastro');
      painel.querySelector('#grupo-cad-nome').focus();
    }
    async function enviarCadastro(form) {
      if (ocupado) return;
      ocupado = true; form.querySelector('[type=submit]').disabled = true; status('Cadastrando…'); mostrarErro(null);
      const empresaId = form.empresa_id.value;
      try {
        const salvo = await ad.cadastrar({ canal_id: ad.canal.id, grupo_ref: form.grupo_ref.value, nome: form.nome.value, empresa_id: empresaId });
        await carregarLista({ silencioso: true });
        if (salvo.da_sessao === false) { vista('lista'); status('Grupo cadastrado na empresa escolhida. Para configurá-lo, entre por essa empresa.'); }
        else { status('Grupo cadastrado. Agora defina quem vê e quem envia.'); await abrirEditor(salvo.id, salvo); }
      } catch (err) {
        status('');
        if (!window.TalkUI.errosNoFormulario(form, err)) mostrarErro(err);
      } finally { ocupado = false; const b = form.querySelector('[type=submit]'); if (b) b.disabled = false; }
    }

    // ── Editor ───────────────────────────────────────────────────────────
    async function abrirEditor(id, pronto = null) {
      mostrarErro(null); status(pronto ? $('#grupos-status').textContent : 'Carregando grupo…');
      try {
        atual = pronto && pronto.opcoes ? pronto : await ad.detalhe(id);
        renderizarEditor(); vista('editor');
        if (!pronto) status('');
      } catch (err) { status(''); mostrarErro(err); }
    }
    function renderizarEditor() {
      const g = atual;
      const marcados = new Set(g.setores.map(s => s.id));
      const observando = new Set(g.canais.filter(c => c.observa).map(c => c.id));
      const autorizados = new Map(g.autorizacoes.map(a => [a.id, a]));
      $('#grupos-editor').innerHTML = `
        <div class="tlk-grupo-cabecalho">
          <div><div class="tlk-grupo-nome"><h3 style="margin:0;">${esc(g.nome)}</h3>${pill(g.estado)}</div>
        <div class="tlk-grupo-meta">${esc([plural(g.participantes, 'participante', 'participantes'),
          plural(g.canais.filter(c => c.observa).length, 'número observando', 'números observando'),
          plural(g.autorizados, 'pessoa com acesso', 'pessoas com acesso')].join(' · '))}</div></div>
          <button class="btn btn-primary" type="submit" form="grupos-form-config" id="grupo-salvar">${ico('salvar')} Salvar cadastro</button>
        </div>
        ${g.motivo ? `<div class="tlk-alerta tlk-alerta--aviso" style="margin-top:10px;">${esc(g.motivo)}</div>` : ''}
        ${g.situacao === 'inativa' ? '<div class="tlk-alerta tlk-alerta--info" style="margin-top:10px;">Grupo desativado: nenhuma mensagem nova é gravada e ninguém envia. Quem vê continua vendo o histórico.</div>' : ''}

        <form class="tlk-grupo-form" id="grupos-form-config" novalidate>
          <h4>Cadastro</h4>
          <div class="tlk-campo">
            <label for="grupo-nome">Nome no IA Talk</label>
            <input class="form-control" id="grupo-nome" name="nome" maxlength="120" value="${esc(g.nome)}">
          </div>
          <div class="tlk-campo">
            <span class="form-hint" style="font-weight:700;color:var(--text-md);">Setores autorizados</span>
            <div class="tlk-grupo-opcoes" role="group" aria-label="Setores autorizados">
              ${g.opcoes.setores.map(s => `<label><input type="checkbox" name="setor_ids" value="${esc(s.id)}"${marcados.has(s.id) ? ' checked' : ''}> ${esc(s.nome)}</label>`).join('') || '<span class="form-hint">Nenhum setor ativo.</span>'}
            </div>
            <span class="form-hint">Setores onde o atendimento do grupo pode correr. Ser do setor não dá leitura do grupo.</span>
          </div>
          <div class="tlk-campo">
            <span class="form-hint" style="font-weight:700;color:var(--text-md);">Números que observam o grupo</span>
            <div class="tlk-grupo-opcoes" role="group" aria-label="Números que observam o grupo">
              ${g.opcoes.canais.map(c => `<label><input type="checkbox" name="canal_ids" value="${esc(c.id)}"${observando.has(c.id) ? ' checked' : ''}> ${esc(c.nome)} · ${esc(c.numero_mascarado || '')} · ${esc(c.estado)}</label>`).join('')}
            </div>
            <span class="form-hint">Só números desta empresa que encontraram o grupo. Tirar um número não apaga o que ele já gravou.</span>
          </div>
        </form>

        <div class="tlk-grupo-duas-listas" data-duas-listas role="note">
          <strong>Duas listas independentes.</strong>
          <span><b>Usuários autorizados no IA Talk</b> (abaixo) leem e enviam pelo Talk. <b>Participantes do grupo no WhatsApp</b> (mais abaixo) são quem está no grupo hoje. Estar no grupo não dá acesso ao Talk, e ter acesso no Talk não coloca ninguém no grupo.</span>
        </div>
        <h4>Usuários autorizados no IA Talk</h4>
        <p class="form-hint">Só as pessoas abaixo leem o grupo pelo IA Talk. Enviar exige ver, e o número usado também precisa permitir o envio. Administrar o sistema não dá acesso automático.</p>
        <ul class="tlk-grupo-pessoas" id="grupo-pessoas">
          ${g.autorizacoes.map(a => `<li class="tlk-grupo-pessoa" data-pessoa="${esc(a.id)}">
              <span><strong>${esc(a.nome)}</strong> — ${a.pode_enviar ? 'pode ver e enviar' : 'pode ver (sem envio)'}</span>
              <button class="btn btn-ghost btn-sm" type="button" data-revogar="${esc(a.id)}">Revogar</button>
            </li>`).join('') || '<li class="tlk-grupo-meta">Ninguém tem acesso ao conteúdo deste grupo ainda.</li>'}
        </ul>
        <form class="tlk-grupo-nova-pessoa" id="grupos-form-pessoa" novalidate style="margin-top:10px;">
          <div class="tlk-campo">
            <label for="grupo-pessoa">Pessoa</label>
            <select class="form-control" id="grupo-pessoa" name="usuario_id">
              <option value="">Selecione a pessoa</option>
              ${g.opcoes.usuarios.map(u => `<option value="${esc(u.id)}">${esc(u.nome)}${autorizados.has(u.id) ? ' (já autorizada)' : ''}</option>`).join('')}
            </select>
          </div>
          <div class="tlk-campo">
            <div class="tlk-grupo-opcoes">
              <label><input type="checkbox" name="pode_ver" id="grupo-pode-ver" checked> Pode ver</label>
              <label><input type="checkbox" name="pode_enviar" id="grupo-pode-enviar"> Pode enviar</label>
            </div>
          </div>
          <button class="btn btn-primary" type="submit" id="grupo-salvar-pessoa">${ico('salvar')} Salvar permissão</button>
        </form>

        <h4>Participantes do grupo no WhatsApp</h4>
        <p class="form-hint">Quem está no grupo hoje, consultado no número conectado. Não dá acesso ao IA Talk. O telefone aparece completo quando o WhatsApp informa; quando só há o código interno do WhatsApp, ele aparece mascarado.</p>
        <div id="grupo-participantes-atuais" aria-live="polite">Consultando participantes…</div>
        <button class="btn btn-ghost btn-sm" type="button" id="grupo-atualizar-participantes">${ico('atualizar')} Atualizar participantes</button>
        <h4>Participantes conhecidos por mensagens</h4>
        <div id="grupo-participantes"><button class="btn btn-ghost btn-sm" type="button" id="grupo-ver-participantes">Ver participantes</button></div>
        ${ad.api ? '<section class="tlk-grupo-api" id="grupo-api" aria-labelledby="grupo-api-titulo"><h4 id="grupo-api-titulo">Envio pela API</h4><p class="tlk-grupo-meta">Carregando…</p></section>' : ''}

        <div class="tlk-grupo-rodape">
          <button class="btn btn-ghost" type="button" data-voltar>${ico('voltar')} Voltar para a lista</button>
          <div>
            ${g.situacao === 'ativa'
              ? `<button class="btn btn-ghost tlk-grupo-perigo" type="button" id="grupo-desativar">${ico('pausa')} Desativar grupo</button>`
              : `<button class="btn btn-ghost tlk-grupo-ativar" type="button" id="grupo-ativar"${g.estado === 'ambiguo' ? ' disabled title="Ativo em outra empresa"' : ''}>${ico('play')} Ativar grupo</button>`}
            <button class="btn btn-ghost tlk-grupo-perigo" type="button" id="grupo-remover">${ico('lixeira')} Remover classificação</button>
          </div>
        </div>
        <div class="tlk-confirm-inline" id="grupo-confirmar-remocao" role="alertdialog" aria-labelledby="grupo-confirmar-texto" hidden>
          <p id="grupo-confirmar-texto">Remover a classificação para de gravar mensagens deste grupo e revoga todas as permissões. O histórico já gravado é mantido.</p>
          <div class="tlk-confirm-acoes">
            <button class="btn btn-ghost btn-sm" type="button" id="grupo-remover-cancelar">Cancelar</button>
            <button class="btn btn-primary btn-sm" type="button" id="grupo-remover-confirmar">Remover classificação</button>
          </div>
        </div>`;
      carregarParticipantesAtuais(g.id);
      carregarApi(g.id);
    }

    // ── Envio pela API (§17.4) ───────────────────────────────────────────
    // Chave geral (liberado + código) e a lista de aplicações e modelos autorizados. Sem item na
    // lista, nenhum sistema envia, mesmo com o grupo liberado. Só aparece se o adaptador tiver `api`.
    async function carregarApi(id) {
      const box = $('#grupo-api');
      if (!box || !ad.api) return;
      try {
        const [g, op] = await Promise.all([ad.api.grupo(id), ad.api.opcoes()]);
        if (box !== $('#grupo-api') || atual?.id !== id) return;
        renderizarApi(g, op);
      } catch (err) {
        if (box === $('#grupo-api')) box.innerHTML = `<h4 id="grupo-api-titulo">Envio pela API</h4><div class="tlk-alerta tlk-alerta--erro" role="alert">${esc(err.message || 'Não foi possível carregar.')}</div>`;
      }
    }
    function renderizarApi(g, op) {
      const ja = new Set(g.autorizacoes.map(a => `${a.tipo}:${a.alvo_id}`));
      const opc = (lista, tipo, rotulo) => lista.filter(x => !ja.has(`${tipo}:${x.id}`))
        .map(x => `<option value="${tipo}:${esc(x.id)}">${esc(rotulo(x))}${x.situacao.startsWith('inativ') ? ' (inativo)' : ''}</option>`).join('');
      const apps = opc(op.aplicacoes, 'aplicacao', x => x.nome);
      const mods = opc(op.modelos, 'modelo', x => `${x.codigo} · ${x.nome}`);
      $('#grupo-api').innerHTML = `
        <h4 id="grupo-api-titulo">Envio pela API</h4>
        <p class="form-hint">Sistemas integrados só enviam a este grupo com as duas condições: <b>grupo liberado</b> (abaixo) e a <b>aplicação ou o modelo autorizado</b> na lista. O número também precisa estar no grupo. Em canal com envio "só números de teste", a API não envia para grupo.</p>
        <form class="tlk-grupo-api-form" id="grupo-api-form" novalidate>
          <div class="tlk-campo">
            <label for="grupo-api-codigo">Código do grupo na API</label>
            <input class="form-control" id="grupo-api-codigo" name="codigo" maxlength="60" value="${esc(g.codigo_integracao || '')}" placeholder="ex.: suporte_cliente_alfa" spellcheck="false" autocomplete="off">
            <span class="form-hint">O sistema de origem usa este código no destino. Letras minúsculas, números, _ e -.</span>
          </div>
          <label class="tlk-grupo-api-liberar"><input type="checkbox" name="api_liberado" id="grupo-api-liberado"${g.api_liberado ? ' checked' : ''}> Liberado para envio pela API</label>
          <button class="btn btn-primary btn-sm" type="submit" id="grupo-api-salvar">${ico('salvar')} Salvar liberação</button>
        </form>
        <h4 style="margin-top:14px;">Aplicações e modelos autorizados</h4>
        <ul class="tlk-grupo-api-autorizados" id="grupo-api-autorizados">
          ${g.autorizacoes.map(a => `<li class="tlk-grupo-pessoa" data-api-autorizacao="${esc(a.id)}">
              <span><strong>${a.tipo === 'aplicacao' ? 'Aplicação' : 'Modelo'} ${esc(a.nome)}</strong>${a.situacao && a.situacao.startsWith('inativ') ? ' <span class="tlk-pill tlk-pill--neutro">Inativo</span>' : ''}
                <span class="tlk-grupo-meta"> · autorizado em ${esc(window.TalkUI.dataHora(a.concedida_em))}${a.concedida_por ? ` por ${esc(a.concedida_por)}` : ''}</span></span>
              <button class="btn btn-ghost btn-sm" type="button" data-api-revogar="${esc(a.id)}" title="Revogar: este sistema deixa de enviar ao grupo; o que já está na fila não sai">Revogar</button>
            </li>`).join('') || '<li class="tlk-grupo-meta">Nenhuma aplicação ou modelo autorizado: nenhum sistema envia a este grupo.</li>'}
        </ul>
        <form class="tlk-grupo-api-nova" id="grupo-api-form-autorizar" novalidate>
          <div class="tlk-campo">
            <label for="grupo-api-alvo">Autorizar</label>
            <select class="form-control" id="grupo-api-alvo" name="alvo">
              <option value="">Selecione a aplicação ou o modelo</option>
              ${apps ? `<optgroup label="Aplicações (token geral)">${apps}</optgroup>` : ''}
              ${mods ? `<optgroup label="Modelos (todos os tokens do modelo)">${mods}</optgroup>` : ''}
            </select>
          </div>
          <button class="btn btn-primary btn-sm" type="submit" id="grupo-api-autorizar">${ico('chave')} Autorizar</button>
        </form>`;
    }
    async function acaoApi(fn, sucesso, form = null) {
      if (ocupado || !atual) return;
      ocupado = true; mostrarErro(null); status('Salvando…');
      try {
        const g = await fn();
        renderizarApi(g, await ad.api.opcoes());
        status(sucesso);
      } catch (err) {
        status('');
        if (!form || !window.TalkUI.errosNoFormulario(form, err)) mostrarErro(err);
      } finally { ocupado = false; }
    }
    async function carregarParticipantesAtuais(id) {
      const box = $('#grupo-participantes-atuais');
      if (!box || typeof ad.participantesAtuais !== 'function') { if (box) box.textContent = 'Consulta de participantes indisponível.'; return; }
      box.textContent = 'Consultando participantes…';
      try {
        const r = await ad.participantesAtuais(id);
        if (box !== $('#grupo-participantes-atuais')) return;
        box.innerHTML = r.itens.length ? `<ul class="tlk-grupo-pessoas">${r.itens.map(p => `<li class="tlk-grupo-pessoa"><span>${esc(p.identificacao)}${p.administrador ? ' · administrador do grupo' : ''}</span></li>`).join('')}</ul>` : '<p class="tlk-grupo-meta">O WhatsApp não retornou participantes para este grupo.</p>';
      } catch (_) { if (box === $('#grupo-participantes-atuais')) box.textContent = 'Não foi possível consultar. Confira a conexão do canal e tente atualizar.'; }
    }
    async function acao(fn, sucesso, form = null) {
      if (ocupado) return;
      ocupado = true; mostrarErro(null); status('Salvando…');
      try {
        const salvo = await fn();
        if (salvo && salvo.opcoes) { atual = salvo; renderizarEditor(); }
        status(sucesso);
        carregarLista({ silencioso: true });
        return salvo;
      } catch (err) {
        status('');
        if (!form || !window.TalkUI.errosNoFormulario(form, err)) mostrarErro(err);
        return null;
      } finally { ocupado = false; }
    }

    // ── Eventos ──────────────────────────────────────────────────────────
    raiz.addEventListener('click', async (ev) => {
      const alvo = ev.target.closest('button');
      if (!alvo || alvo.disabled) return;
      if (alvo.dataset.filtro) { filtro = alvo.dataset.filtro; renderizarLista(); return; }
      if (alvo.id === 'grupos-atualizar') { carregarLista(); return; }
      if (alvo.id === 'grupo-atualizar-participantes' && atual) { await carregarParticipantesAtuais(atual.id); return; }
      if (alvo.dataset.cadastrar) { abrirCadastro(alvo.dataset.cadastrar); return; }
      if (alvo.dataset.configurar) { abrirEditor(alvo.dataset.configurar); return; }
      if (alvo.hasAttribute('data-voltar')) { atual = null; vista('lista'); mostrarErro(null); status(''); return; }
      if (!atual) return;
      if (alvo.dataset.revogar) { await acao(() => ad.revogar(atual.id, alvo.dataset.revogar), 'Permissão revogada.'); return; }
      if (alvo.dataset.apiRevogar) { await acaoApi(() => ad.api.revogar(atual.id, alvo.dataset.apiRevogar), 'Autorização revogada. Envios ainda na fila para este sistema não saem.'); return; }
      if (alvo.id === 'grupo-desativar') { await acao(() => ad.desativar(atual.id), 'Grupo desativado. Nenhuma mensagem nova será gravada.'); return; }
      if (alvo.id === 'grupo-ativar') { await acao(() => ad.ativar(atual.id), 'Grupo ativado.'); return; }
      if (alvo.id === 'grupo-remover') { $('#grupo-confirmar-remocao').hidden = false; $('#grupo-remover-confirmar').focus(); return; }
      if (alvo.id === 'grupo-remover-cancelar') { $('#grupo-confirmar-remocao').hidden = true; return; }
      if (alvo.id === 'grupo-remover-confirmar') {
        const r = await acao(() => ad.removerClassificacao(atual.id), 'Classificação removida. O histórico foi mantido.');
        if (r) { atual = null; vista('lista'); }
        return;
      }
      if (alvo.id === 'grupo-ver-participantes') {
        const box = $('#grupo-participantes');
        box.textContent = 'Carregando…';
        try {
          const r = await ad.participantes(atual.id);
          box.innerHTML = r.itens.length ? `<ul class="tlk-grupo-pessoas">${r.itens.map(p => `<li class="tlk-grupo-pessoa">
            <span><strong>${esc(p.nome)}</strong> · ${esc(p.identificacao)}${p.administrador ? ' · administrador do grupo' : ''}</span>
            <span class="tlk-pill tlk-pill--${p.no_grupo ? 'ok' : 'neutro'}">${p.no_grupo ? 'No grupo' : 'Saiu'}</span></li>`).join('')}</ul>`
            : '<p class="tlk-grupo-meta">Nenhum participante conhecido ainda. Eles aparecem conforme as mensagens chegam.</p>';
        } catch (err) { box.textContent = ''; mostrarErro(err); }
      }
    });
    raiz.addEventListener('change', (ev) => {
      if (ev.target.id === 'grupo-pode-enviar' && ev.target.checked) $('#grupo-pode-ver').checked = true;
      if (ev.target.id === 'grupo-pode-ver' && !ev.target.checked) $('#grupo-pode-enviar').checked = false;
    });
    raiz.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const form = ev.target;
      if (form.id === 'grupos-form-cadastro') { await enviarCadastro(form); return; }
      if (!atual) return;
      if (form.id === 'grupos-form-config') {
        const marcados = (nome) => [...form.querySelectorAll(`input[name="${nome}"]:checked`)].map(i => i.value);
        await acao(() => ad.alterar(atual.id, { nome: form.nome.value, setor_ids: marcados('setor_ids'), canal_ids: marcados('canal_ids') }), 'Cadastro salvo.', form);
        return;
      }
      if (form.id === 'grupo-api-form') {
        await acaoApi(() => ad.api.salvar(atual.id, { codigo: form.codigo.value.trim() || null, api_liberado: form.api_liberado.checked }), 'Liberação salva.', form);
        return;
      }
      if (form.id === 'grupo-api-form-autorizar') {
        const [tipo, id] = form.alvo.value.split(':');
        if (!id) { window.TalkUI.errosNoFormulario(form, { campos: { alvo: 'Selecione a aplicação ou o modelo.' } }); return; }
        await acaoApi(() => ad.api.autorizar(atual.id, tipo === 'modelo' ? { modelo_id: id } : { aplicacao_id: id }), 'Autorizado a enviar pela API.', form);
        return;
      }
      if (form.id === 'grupos-form-pessoa') {
        if (!form.usuario_id.value) { window.TalkUI.errosNoFormulario(form, { campos: { usuario_id: 'Selecione a pessoa.' } }); return; }
        await acao(() => ad.autorizar(atual.id, form.usuario_id.value, { pode_ver: form.pode_ver.checked, pode_enviar: form.pode_enviar.checked }), 'Permissão salva.', form);
      }
    });

    vista('lista');
    // carregarAgora: false = só busca quando a aba é aberta (a leitura consulta a sessão já conectada).
    let carregou = false;
    const garantir = () => { if (!carregou) { carregou = true; carregarLista(); } };
    if (ad.carregarAgora !== false) garantir();
    return { recarregar: carregarLista, garantir };
  }

  window.TalkGruposCorporativos = Object.freeze({ montar });
})();
