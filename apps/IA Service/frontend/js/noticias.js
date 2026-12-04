(function () {
  const visao = document.body.dataset.visao || 'noticias';
  if (visao !== 'noticias') document.getElementById('titulo-visao').textContent = visao === 'agenda' ? 'Agendamento de notícias' : 'Histórico de notícias';
  const ajudas = {
    'form.sistema': ['Sistema', 'Identifica o produto monitorado.', 'Informe o nome do sistema.', 'TOTVS Protheus'],
    'form.nome': ['Nome da fonte', 'Identifica o portal na lista.', 'Use um nome descritivo.', 'Central de Atendimento TOTVS'],
    'form.url': ['URL HTTPS', 'Endereço inicial consultado na coleta.', 'Informe o endereço HTTPS público da página oficial.', 'https://centraldeatendimento.totvs.com/'],
    'form.observacao': ['Observações', 'Registra informações úteis sobre a fonte.', 'Descreva o conteúdo ou limitações conhecidas.', 'Notas de atualização do RH.'],
    'form.ativa': ['Fonte ativa', 'Inclui a fonte nas coletas agendadas.', 'Marque quando desejar incluí-la no agendamento.', 'Desmarcada, continua disponível para coleta manual.'],
    'agenda.ativa': ['Agendamento ligado', 'Habilita a coleta agendada e os avisos pendentes.', 'Confira fontes, horários e destinatários antes de ligar.', 'Desligado impede o processamento agendado.'],
    'agenda.tipo': ['Recorrência', 'Define como os horários são calculados.', 'Escolha intervalo ou frequência diária, semanal ou mensal.', 'Semanal para dias específicos.'],
    'agenda.intervaloMinutos': ['Intervalo', 'Define o tempo entre execuções por intervalo.', 'Informe de 60 a 43200 minutos.', '1440 minutos correspondem a um dia.'],
    'agenda.horarios': ['Horários', 'Define os horários das recorrências por calendário.', 'Separe horários no formato de 24 horas por vírgulas.', '08:00, 14:00'],
    'agenda.dias': ['Dias da semana', 'Seleciona os dias da recorrência semanal.', 'Separe por vírgulas: 0 é domingo e 6 é sábado.', '1, 2, 3, 4, 5'],
    'agenda.diaMes': ['Dia do mês', 'Define o dia da recorrência mensal.', 'Informe um número de 1 a 31.', '15'],
    'agenda.timezone': ['Fuso horário', 'Define o fuso usado para calcular o agendamento.', 'Use um identificador de fuso reconhecido pelo servidor.', 'America/Manaus'],
    'agenda.destinatarios': ['Destinatários', 'Define as pessoas que recebem avisos pelo IA Talk.', 'Informe uma pessoa por linha: nome; telefone com DDI e DDD.', 'Ana; 5592999999999'],
    'agenda.grupos': ['Grupos de destinatários', 'Seleciona listas cadastradas no IA Command.', 'Marque as listas que devem receber os avisos.', 'Cada pessoa da lista recebe sua própria mensagem.']
  };
  const ajudaDialog = document.getElementById('ajuda-dialog');
  Object.entries(ajudas).forEach(([chave, dados]) => {
    const [formulario, campo] = chave.split('.');
    const controle = document.querySelector(`#${formulario} [name="${campo}"]`);
    const alvo = campo === 'grupos' ? document.querySelector('#agenda legend') : controle?.closest('label');
    if (!alvo) return;
    const botao = document.createElement('button');
    botao.type = 'button'; botao.className = 'ajuda-campo'; botao.textContent = '?';
    botao.setAttribute('aria-label', `Ajuda: ${dados[0]}`); botao.title = `Ajuda: ${dados[0]}`;
    botao.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      document.getElementById('ajuda-titulo').textContent = dados[0];
      const corpo = document.getElementById('ajuda-conteudo'); corpo.replaceChildren();
      ['Para que serve', 'Como preencher', 'Exemplo'].forEach((titulo, i) => {
        const h = document.createElement('h3'); h.textContent = titulo;
        const p = document.createElement('p'); p.textContent = dados[i + 1]; corpo.append(h, p);
      });
      ajudaDialog.showModal();
    });
    alvo.appendChild(botao);
  });
  document.getElementById('ajuda-fechar').addEventListener('click', () => ajudaDialog.close());
  document.querySelectorAll('.lista-noticias').forEach(secao => {
    const botao = secao.querySelector('.expandir');
    function alternar(ativo) {
      secao.classList.toggle('lista-cheia', ativo);
      botao.textContent = ativo ? '⤢ Restaurar (Esc)' : '⛶ Tela cheia';
      botao.setAttribute('aria-pressed', String(ativo));
      window.dispatchEvent(new Event('resize'));
    }
    botao.setAttribute('aria-pressed', 'false');
    botao.addEventListener('click', () => alternar(!secao.classList.contains('lista-cheia')));
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && secao.classList.contains('lista-cheia')) alternar(false); });
  });
  const base = '/api/ia-service/noticias/fontes';
  const lista = document.getElementById('fontes');
  const mensagem = document.getElementById('mensagem');
  const editor = document.getElementById('editor');
  const form = document.getElementById('form');
  const agendaForm = document.getElementById('agenda');
  let gruposDisponiveis = [];
  let editando = null;
  async function api(url, options) {
    const r = await fetch(url, options);
    const corpo = await r.json();
    if (!r.ok) throw new Error(corpo.error || 'Não foi possível concluir a operação.');
    return corpo;
  }
  function texto(tag, valor, classe) {
    const el = document.createElement(tag); el.textContent = valor; if (classe) el.className = classe; return el;
  }
  function enderecoSeguro(valor) {
    try { const u = new URL(valor); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; }
    catch (_) { return null; }
  }
  async function carregar() {
    try {
      const fontes = await api(base); lista.replaceChildren();
      if (!fontes.length) lista.append(texto('p', 'Nenhuma fonte cadastrada para esta empresa.', 'descricao'));
      for (const f of fontes) {
        const card = document.createElement('article'); card.className = 'cartao';
        card.append(texto('div', f.sistema, 'etiqueta'), texto('h2', f.nome), texto('p', f.observacao, 'descricao'));
        const link = texto('a', 'Abrir fonte'); const urlFonte = enderecoSeguro(f.url); if (urlFonte) link.href = urlFonte; link.target = '_blank'; link.rel = 'noopener noreferrer';
        const editar = texto('button', 'Editar', 'btn'); editar.type = 'button';
        editar.addEventListener('click', () => {
          editando = f;
          for (const nome of ['sistema', 'nome', 'url', 'observacao']) form.elements[nome].value = f[nome] || '';
          form.elements.ativa.checked = Boolean(f.ativa);
          editor.showModal();
        });
        const coletar = texto('button', 'Coletar agora', 'btn'); coletar.type = 'button';
        coletar.addEventListener('click', async () => {
          coletar.disabled = true; mensagem.textContent = 'Coleta em andamento. Isso pode levar alguns minutos.';
          try {
            const r = await api(`${base}/${f.id}/coletar`, { method: 'POST' });
            mensagem.textContent = `Coleta ${r.situacao}: ${r.total} registro(s) novo(s) ou atualizado(s), ${r.filaRestante} link(s) pendente(s), ${r.erros.length} aviso(s).`;
          } catch (err) { mensagem.textContent = err.message; }
          finally { coletar.disabled = false; await carregarRegistros(); }
        });
        card.append(link, texto('p', f.ativa ? 'Ativa' : 'Desligada', 'estado'), editar, coletar); lista.append(card);
      }
    } catch (e) { mensagem.textContent = e.message; }
  }
  async function carregarRegistros() {
    try {
      const [registros, historico] = await Promise.all([api('/api/ia-service/noticias/registros'), api('/api/ia-service/noticias/coletas')]);
      const area = document.getElementById('registros'); area.replaceChildren();
      if (!registros.length) area.append(texto('p', 'Nenhum registro encontrado.', 'descricao'));
      for (const r of registros) {
        const card = document.createElement('article'); card.className = 'cartao';
        const detalhes = document.createElement('details');
        detalhes.append(texto('summary', 'Ver conteúdo e links'), texto('p', r.conteudo, 'descricao'));
        for (const l of r.links) {
          const url = enderecoSeguro(l.url); if (!url) continue;
          const a = texto('a', l.titulo); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
          detalhes.append(a, document.createElement('br'));
        }
        const link = texto('a', 'Abrir publicação original'); const urlOriginal = enderecoSeguro(r.url); if (urlOriginal) link.href = urlOriginal; link.target = '_blank'; link.rel = 'noopener noreferrer';
        card.append(texto('div', `${r.sistema} · ${r.fonte}`, 'etiqueta'), texto('h2', r.titulo), link);
        if (r.conteudo_limitado) card.append(texto('p', 'Conteúdo ou links foram limitados. Consulte a fonte original.', 'estado'));
        card.append(detalhes); area.append(card);
      }
      const h = document.getElementById('historico'); h.replaceChildren();
      if (!historico.length) h.append(texto('p', 'Nenhuma coleta realizada.', 'descricao'));
      for (const r of historico) {
        const card = document.createElement('article'); card.className = 'cartao';
        card.append(texto('strong', `${r.situacao} · ${r.total} registro(s)`), texto('p', r.inicio, 'estado'), texto('p', r.mensagem, 'descricao')); h.append(card);
      }
    } catch (e) { mensagem.textContent = e.message; }
  }
  async function carregarAgenda() {
    try {
      const a = await api('/api/ia-service/noticias/agenda');
      agendaForm.elements.ativa.checked = a.ativa;
      agendaForm.elements.intervaloMinutos.value = a.intervaloMinutos;
      agendaForm.elements.tipo.value = a.tipo;
      agendaForm.elements.horarios.value = (a.horario.times || []).join(', ');
      agendaForm.elements.dias.value = (a.horario.weekdays || []).join(', ');
      agendaForm.elements.diaMes.value = a.horario.month_day || 1;
      agendaForm.elements.timezone.value = a.timezone;
      agendaForm.elements.destinatarios.value = a.destinatarios.map(d => `${d.nome}; ${d.telefone}`).join('\n');
      const area = document.getElementById('grupos'); area.replaceChildren();
      try {
        gruposDisponiveis = await api('/api/ia-service/noticias/grupos');
        for (const grupo of gruposDisponiveis) {
          const label = document.createElement('label'); const cb = document.createElement('input');
          cb.type = 'checkbox'; cb.name = 'grupo'; cb.value = String(grupo.id); cb.checked = a.grupos.includes(String(grupo.id)); cb.style.cssText = 'display:inline;width:auto;margin-right:6px';
          label.append(cb, document.createTextNode(grupo.nome)); area.append(label, document.createElement('br'));
        }
        if (!gruposDisponiveis.length) area.textContent = 'Nenhum grupo ativo cadastrado.';
      } catch (_) { area.textContent = 'Grupos indisponíveis. O cadastro atual será preservado.'; gruposDisponiveis = null; }
      agendaForm.dataset.gruposAnteriores = JSON.stringify(a.grupos);
      document.getElementById('proxima').textContent = a.proximaEm ? `Próxima execução: ${new Date(a.proximaEm).toLocaleString('pt-BR')}` : 'Agendamento desligado.';
      if (visao !== 'historico') return;
      const envios = await api('/api/ia-service/noticias/envios');
      const areaEnvios = document.getElementById('envios'); areaEnvios.replaceChildren();
      for (const [tipo, itens] of Object.entries(envios)) for (const item of itens) {
        const card = document.createElement('article'); card.className = 'cartao';
        card.append(texto('strong', `${tipo} · notícia #${item.registro_id} · ${item.situacao}`), texto('p', item.nome ? `${item.nome} · ${item.telefone}` : '', 'descricao'), texto('p', item.resultado || item.erro || '', 'descricao'), texto('p', item.atualizado_em, 'estado')); areaEnvios.append(card);
      }
    } catch (e) { mensagem.textContent = e.message; }
  }
  agendaForm.onsubmit = async e => {
    e.preventDefault();
    try {
      const linhas = agendaForm.elements.destinatarios.value.split('\n').map(x => x.trim()).filter(Boolean);
      const destinatarios = linhas.map(linha => { const [nome, telefone] = linha.split(';'); return { nome, telefone }; });
      const grupos = gruposDisponiveis ? [...document.querySelectorAll('#grupos input:checked')].map(cb => cb.value) : JSON.parse(agendaForm.dataset.gruposAnteriores || '[]');
      const horario = { times: agendaForm.elements.horarios.value.split(',').map(s => s.trim()).filter(Boolean), weekdays: agendaForm.elements.dias.value.split(',').map(s => s.trim()).filter(Boolean).map(Number), month_day: Number(agendaForm.elements.diaMes.value) };
      await api('/api/ia-service/noticias/agenda', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ativa: agendaForm.elements.ativa.checked, intervaloMinutos: Number(agendaForm.elements.intervaloMinutos.value), tipo: agendaForm.elements.tipo.value, timezone: agendaForm.elements.timezone.value, horario, destinatarios, grupos }) });
      mensagem.textContent = 'Agendamento salvo.'; await carregarAgenda();
    } catch (err) { mensagem.textContent = err.message; }
  };
  document.getElementById('sincronizar-envios').onclick = async () => {
    try { const r = await api('/api/ia-service/noticias/envios/sincronizar', { method: 'POST' }); mensagem.textContent = `${r.consultadas} mensagem(ns) consultada(s); ${r.indisponiveis || 0} sem situação disponível.`; await carregarAgenda(); }
    catch (e) { mensagem.textContent = e.message; }
  };
  document.getElementById('nova').onclick = () => { editando = null; form.reset(); editor.showModal(); };
  document.getElementById('cancelar').onclick = () => editor.close();
  document.getElementById('exemplos').onclick = async () => {
    try { const r = await api(base + '/exemplos', { method: 'POST' }); mensagem.textContent = `${r.incluidos} fonte(s) e ${r.noticiasIncluidas} registro(s) de exemplo cadastrados.`; await carregar(); await carregarRegistros(); }
    catch (e) { mensagem.textContent = e.message; }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    try {
      const dados = Object.fromEntries(new FormData(form));
      dados.ativa = form.elements.ativa.checked;
      await api(editando ? `${base}/${editando.id}` : base, { method: editando ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) });
      editor.close(); mensagem.textContent = 'Fonte cadastrada.'; await carregar();
    } catch (err) { mensagem.textContent = err.message; editor.close(); }
  };
  if (visao === 'noticias') { carregar(); carregarRegistros(); }
  else {
    carregarAgenda();
    if (visao === 'historico') api('/api/ia-service/noticias/coletas').then(historico => {
      const area = document.getElementById('historico'); area.replaceChildren();
      if (!historico.length) area.append(texto('p', 'Nenhuma coleta realizada.', 'descricao'));
      for (const r of historico) {
        const card = document.createElement('article'); card.className = 'cartao';
        card.append(texto('strong', `${r.situacao} · ${r.total} registro(s)`), texto('p', r.inicio, 'estado'), texto('p', r.mensagem, 'descricao')); area.append(card);
      }
    }).catch(e => { mensagem.textContent = e.message; });
  }
})();
