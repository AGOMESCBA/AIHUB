// IA Talk — transferência em lote dos atendimentos de uma pessoa (antes da inativação). J2A Consultoria.
// Interface mínima: lista o que está em andamento, deixa marcar vários, escolher quem recebe,
// conferir e transferir. Quem decide é o servidor (POST /usuarios/:id/transferir-atendimentos):
// uma pendência = nada transferido, e a tela só mostra o que ele devolveu. Lotes seguidos podem
// ir para pessoas diferentes. Todo dado da API entra por textContent (nunca como HTML).
//
//   TalkTransferenciaLote.abrir(container, { id, nome }, { aoVoltar })
(function () {
  const el = (tag, props = {}, filhos = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'texto') n.textContent = v;
      else if (k === 'classe') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const f of [].concat(filhos)) if (f) n.append(f);
    return n;
  };
  const caminho = (id) => `/usuarios/${encodeURIComponent(id)}`;

  /** Monta a tela dentro de `container` e carrega os atendimentos de `usuario`. */
  function abrir(container, usuario, { aoVoltar = () => {} } = {}) {
    container.replaceChildren();
    const alerta = el('div', { classe: 'tlk-alerta', role: 'status', hidden: '' });
    const lista = el('div', { classe: 'tlk-lista-bloco' });
    const destino = el('select', { classe: 'form-control', id: 'tl-destino' });
    const btnConferir = el('button', { classe: 'btn btn-ghost', type: 'button', texto: 'Conferir' });
    const btnTransferir = el('button', { classe: 'btn btn-primary', type: 'button', texto: 'Transferir selecionados' });
    const btnVoltar = el('button', { classe: 'btn btn-ghost', type: 'button', texto: 'Voltar', onclick: () => aoVoltar() });
    container.append(
      el('div', { classe: 'editor-bar' }, [
        el('div', { classe: 'editor-title' }, [el('strong', { texto: `Atendimentos em andamento — ${usuario.nome}` }),
          el('span', { texto: 'Transfira todos antes de inativar. Transferir não dá acesso ao número individual de ninguém.' })]),
        el('div', { classe: 'editor-acoes' }, [btnVoltar]),
      ]),
      el('div', { classe: 'tlk-cartao' }, [
        alerta,
        el('div', { classe: 'tlk-form' }, [
          el('div', { classe: 'tlk-campo tlk-largo' }, [el('label', { for: 'tl-destino', texto: 'Quem vai receber os selecionados' }), destino,
            el('span', { classe: 'form-hint', texto: 'Precisa estar ativa e no setor de cada atendimento. Para pessoas diferentes, faça um lote para cada uma.' })]),
        ]),
        el('div', { classe: 'editor-acoes' }, [btnConferir, btnTransferir]),
        lista,
      ]),
    );

    let dados = null;
    const marcados = () => [...lista.querySelectorAll('input[type=checkbox][data-id]:checked')].map(c => c.dataset.id);
    const mostrarAlerta = (tipo, texto, itens = []) => {
      alerta.className = `tlk-alerta tlk-alerta--${tipo}`;
      alerta.replaceChildren(el('p', { texto }), itens.length ? el('ul', {}, itens.map(t => el('li', { texto: t }))) : null);
      alerta.hidden = false;
    };

    function desenhar() {
      lista.replaceChildren();
      if (!dados.itens.length) {
        lista.append(el('p', { texto: `${usuario.nome} não tem atendimentos em andamento. Já pode inativar.` }));
        btnConferir.disabled = btnTransferir.disabled = true;
        return;
      }
      btnConferir.disabled = btnTransferir.disabled = false;
      const todos = el('input', { type: 'checkbox', 'aria-label': 'Marcar todos' });
      todos.addEventListener('change', () => lista.querySelectorAll('input[data-id]').forEach(c => { c.checked = todos.checked; }));
      const corpo = el('tbody', {}, dados.itens.map(cv => el('tr', {}, [
        el('td', {}, el('input', { type: 'checkbox', 'data-id': cv.id, 'aria-label': `Selecionar ${cv.protocolo}` })),
        el('td', { texto: cv.protocolo }),
        el('td', { texto: cv.contato ? `${cv.contato.nome} · ${cv.contato.telefone_mascarado}` : 'Restrito (número individual)' }),
        el('td', { texto: cv.setor.nome }),
        el('td', { texto: `${cv.canal.nome} (${cv.numero.tipo === 'individual' ? 'individual' : 'institucional'})` }),
        el('td', { texto: cv.aviso || '' }),
      ])));
      lista.append(el('table', { classe: 'tlk-tabela' }, [
        el('thead', {}, el('tr', {}, [el('th', {}, todos), ...['Protocolo', 'Contato', 'Setor', 'Número', 'Aviso'].map(t => el('th', { texto: t }))])),
        corpo,
      ]));
    }

    async function carregar() {
      lista.replaceChildren(el('p', { texto: 'Carregando…' }));
      try {
        dados = await TalkApi.get(`${caminho(usuario.id)}/atendimentos-em-andamento`);
        destino.replaceChildren(el('option', { value: '', texto: 'Escolha a pessoa' }),
          ...dados.destinatarios.map(p => el('option', { value: p.id, texto: p.setores.length ? `${p.nome} — ${p.setores.map(s => s.nome).join(', ')}` : `${p.nome} — sem setor` })));
        desenhar();
      } catch (err) {
        lista.replaceChildren();
        mostrarAlerta('erro', err.message);
      }
    }

    async function enviar(conferir) {
      const ids = marcados();
      if (!destino.value || !ids.length) return mostrarAlerta('aviso', 'Escolha quem vai receber e marque pelo menos um atendimento.');
      btnConferir.disabled = btnTransferir.disabled = true;
      try {
        const r = await TalkApi.post(`${caminho(usuario.id)}/transferir-atendimentos`, { destino_id: destino.value, conversa_ids: ids, conferir });
        if (conferir) mostrarAlerta('info', `Tudo certo: ${r.transferidos.length} atendimento(s) podem ir para ${r.destino.nome}. Nada foi gravado ainda.`);
        else {
          mostrarAlerta('info', `${r.transferidos.length} atendimento(s) transferido(s) para ${r.destino.nome}.`, r.transferidos.map(t => t.protocolo));
          await carregar();
        }
      } catch (err) {
        const pend = err.detalhe?.pendencias || [];
        mostrarAlerta('erro', err.message, pend.map(p => `${p.protocolo || 'Atendimento'}: ${p.mensagens.join(' ')}`));
      } finally {
        if (dados?.itens.length) btnConferir.disabled = btnTransferir.disabled = false;
      }
    }
    btnConferir.addEventListener('click', () => enviar(true));
    btnTransferir.addEventListener('click', () => enviar(false));
    carregar();
  }

  window.TalkTransferenciaLote = { abrir };
})();
