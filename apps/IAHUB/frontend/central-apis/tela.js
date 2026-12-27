(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const API = '/api/iahub/central-apis';
  const SITUACAO_USO = { comum: ['Compartilhada', 'bom'], especifica: ['Específica', ''] };
  const PORTA = { sim: true, texto: 'Exige o token do sistema, criado na aba Acessos. A API precisa estar ativa.', passos: [], etapa: 0 };
  const publica = (a) => a.publica || PORTA;
  const seloPublica = (p) => selo(p.sim ? ['Sim', 'bom'] : ['Não', 'ruim']);
  const falta = (u) => (u.chave ? ['Pronta para ligar', 'azul'] : ['Falta trocar o código', 'atencao']);
  const SITUACAO_API = { sistema: ['Dos sistemas', ''], rascunho: ['Rascunho', 'atencao'], ativa: ['Ativa', 'bom'], inativa: ['Inativa', 'ruim'] };
  const selo = ([t, c]) => `<span class="selo ${c}">${esc(t)}</span>`;
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
  const bonito = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
  let D = null, filtroUso = '', alterado = false;
  const grades = {};

  async function api(caminho, corpo) {
    const r = await fetch(API + caminho, corpo === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-IAHub-Central': '1' }, body: JSON.stringify(corpo) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || (r.status === 401 ? 'Sessão expirada. Entre de novo.' : r.status === 403 ? 'Acesso só para administradores.' : `Erro ${r.status}.`)), { erros: d.erros });
    return d;
  }
  function toast(msg, ruim) { const t = $('toast'); t.textContent = msg; t.className = `aviso-flutuante${ruim ? ' ruim' : ''}`; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 4500); }
  const seguro = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
  // Empresa da aba (?empresa_id=) ou, sem abas, a do cabeçalho do sistema. Nunca escolhe outra sozinha.
  let empresaAtual = null;
  const empresa = () => empresaAtual?.id || null;
  const SEM_EMPRESA = 'Esta aba está sem empresa do IAHub. Escolha a empresa na aba ou no cabeçalho.';
  async function descobrirEmpresa() {
    const daAba = new URLSearchParams(location.search).get('empresa_id');
    if (daAba !== null) return Number(daAba) || null;
    let doPai;
    try { if (window.parent !== window) doPai = window.parent.IAHubEmpresaPessoas ? await window.parent.IAHubEmpresaPessoas() : window.parent._iahubEmpresa?.id; } catch { /* fora do IAHub */ }
    if (doPai !== undefined) return Number(doPai) || null;
    const r = await fetch('/api/session/empresa', { cache: 'no-store' });
    return r.ok ? Number((await r.json()).empresa_id) || null : null;
  }
  const fornecedor = (id) => D.FORNECEDORES.find(f => f.id === id);
  const nomeForn = (a) => fornecedor(a.fornecedor)?.nome || a.fornecedor;
  const enderecoDe = (a) => a.endereco ?? a.caminho ?? '';
  const todas = () => [...D.cadastradas.map(a => ({ ...a })), ...D.APIS.map(a => ({ ...a, situacao: 'sistema' }))];
  const usosDe = (id) => D.USOS.filter(u => u.apis.includes(id));
  const sistema = () => $('sistema').value;
  const doSistema = (lista) => (sistema() ? lista.filter(u => u.sistema === sistema()) : lista);
  const seloUso = (u) => `${selo(SITUACAO_USO[u.situacao])}${u.proximo ? `<br>${selo(falta(u))}` : ''}`;

  // ── Navegação ──────────────────────────────────────────────────────────────
  function mostrar(v) {
    for (const x of ['catalogo', 'uso', 'chaves', 'acessos', 'sistema', 'consultas', 'consulta', 'publicacoes', 'publicacao', 'chamadas', 'detalhe', 'form']) $(`v-${x}`).hidden = x !== v;
    const aba = ['detalhe', 'form'].includes(v) ? 'catalogo' : { sistema: 'acessos', consulta: 'consultas', publicacao: 'publicacoes' }[v] || v;
    document.querySelectorAll('[data-aba]').forEach(b => { b.setAttribute('aria-selected', String(b.dataset.aba === aba)); });
    $('f-sistema').hidden = !['catalogo', 'uso'].includes(v);
    // Sempre à vista; só liga na aba Chamadas, com linha marcada (ligarExclusao).
    $('excluir-chamadas').disabled = true;
    $('excluir-chamadas').title = v === 'chamadas' ? 'Marque uma ou mais chamadas para excluir' : 'Usado só na aba Chamadas';
    window.scrollTo(0, 0);
  }
  window._podeTrocarEmpresa = () => { if (!podeSair()) return false; alterado = false; return true; }; // chamado pela faixa da aba
  const podeSair = () => !alterado || confirm('Há alterações não salvas. Sair mesmo assim?');
  function ir(hash) { if (location.hash === hash) { if (podeSair()) rotear(); } else location.hash = hash; }
  let hashAtual = '', ultimaLista = '#catalogo';
  function rotear() {
    if (location.hash !== hashAtual && !podeSair()) { history.replaceState(null, '', hashAtual || '#catalogo'); return; }
    alterado = false; hashAtual = location.hash;
    const [v, id] = location.hash.slice(1).split('/').map(decodeURIComponent);
    if (v === 'api') return detalhe(id);
    if (v === 'editar') return formulario(D.cadastradas.find(a => a.id === id));
    if (v === 'nova') return escolherModelo();
    ultimaLista = ['uso', 'chaves', 'acessos', 'consultas', 'publicacoes', 'chamadas'].includes(v) ? `#${v}` : '#catalogo';
    if (v === 'uso') return telaUso();
    if (v === 'acessos') return telaAcessos();
    if (v === 'sistema') return telaSistema(id);
    if (v === 'consultas') return telaConsultas();
    if (v === 'consulta') return telaConsulta(id);
    if (v === 'publicacoes') return telaPublicacoes();
    if (v === 'publicacao') return telaPublicacao(id);
    if (v === 'chaves') return telaChaves();
    if (v === 'chamadas') return telaChamadas();
    telaCatalogo();
  }

  // ── Grades ─────────────────────────────────────────────────────────────────
  // A grade vai até o fim da janela. Onde há blocos antes (uso) ou depois (acessos), ocupa boa parte dela.
  function altura(nome) {
    const livre = window.innerHeight - $(`g-${nome}`).getBoundingClientRect().top - window.scrollY - 35;
    const minimo = { acessos: Math.min(livre, window.innerHeight * .45), uso: window.innerHeight * .75 }[nome];
    return Math.max(minimo ?? livre, 340);
  }
  const emTelaCheia = (nome) => $(`cx-${nome}`).classList.contains('iasvc-em-tela-cheia');
  function ajustarAltura(nome) { if (grades[nome] && $(`g-${nome}`).offsetParent && !emTelaCheia(nome)) grades[nome].setHeight(altura(nome)); }
  window.addEventListener('resize', () => Object.keys(grades).forEach(ajustarAltura));

  function grade(nome, dados, colunas, { grupos = [], iniciais = [], singular, varios, vazio, clique } = {}) {
    const el = $(`g-${nome}`), caixa = $(`cx-${nome}`);
    if (grades[nome]) { grades[nome].replaceData(dados); ajustarAltura(nome); return grades[nome]; }
    el.classList.toggle('clicavel', !!clique);
    const t = grades[nome] = new Tabulator(el, {
      data: dados, layout: 'fitColumns', responsiveLayout: false, height: altura(nome), placeholder: vazio, groupBy: iniciais.length ? iniciais : false, groupToggleElement: 'header',
      groupHeader: (v, n) => `${esc(v || 'Sem informação')} <span class="selo">${plural(n, singular, varios)}</span>`, columnDefaults: { headerFilter: 'input', headerFilterPlaceholder: 'Filtrar', headerTooltip: 'Clique para ordenar', minWidth: 110 }, columns: colunas,
    });
    const contar = (_f, linhas) => { const total = t.getDataCount(), n = linhas ? linhas.length : total; $(`n-${nome}`).textContent = n === total ? plural(total, singular, varios) : `${n} de ${plural(total, singular, varios)}`; };
    t.on('dataFiltered', contar); t.on('dataProcessed', () => contar(null, t.getRows('active')));
    if (clique) t.on('rowClick', (e, linha) => { if (!e.target.closest('button')) clique(linha.getData()); });
    IaServiceGrade.painel({ grade: caixa, barra: caixa.querySelector('.iasvc-grade-barra'), campos: grupos, selecionados: iniciais, aplicar: (c) => t.setGroupBy(c.length ? c : false) });
    IaServiceGrade.telaCheia(caixa, caixa.querySelector('[data-tela-cheia-grade]'), () => { t.setHeight(emTelaCheia(nome) ? '100%' : altura(nome)); t.redraw(true); });
    return t;
  }

  function telaCatalogo() {
    mostrar('catalogo');
    const linhas = todas().filter(a => !sistema() || usosDe(a.id).some(u => u.sistema === sistema())).map(a => ({ publica: publica(a).sim ? 'Sim' : 'Não', etapa: publica(a).sim ? 'Pronta' : 'Já existe outra pública', id: a.id, nome: a.nome, endereco: enderecoDe(a), quem: nomeForn(a), tipo: a.leitura ? 'Consulta' : 'Gravação', metodo: a.metodo, uso: [...new Set(usosDe(a.id).map(u => u.sistema))].join(', ') || (a.situacao === 'sistema' ? 'Disponível, sem uso' : a.onde_usar || '—'), situacao: SITUACAO_API[a.situacao][0], _s: a.situacao }));
    grade('catalogo', linhas, [
      { title: 'API', field: 'nome', widthGrow: 3, minWidth: 260, formatter: (c) => `<div class="dois"><strong>${esc(c.getValue())}</strong><small>${esc(c.getData().endereco)}</small></div>` },
      { title: 'De quem', field: 'quem', widthGrow: 1 },
      { title: 'Tipo', field: 'tipo', width: 110, formatter: (c) => selo([c.getValue(), c.getValue() === 'Consulta' ? 'azul' : 'atencao']) },
      { title: 'Método', field: 'metodo', width: 95 },
      { title: 'Usada por', field: 'uso', widthGrow: 2, formatter: (c) => `<div class="dois">${esc(c.getValue())}</div>` },
      { title: 'Pública', field: 'publica', width: 95, formatter: (c) => seloPublica({ sim: c.getValue() === 'Sim' }) },
      { title: 'Para ficar pública', field: 'etapa', widthGrow: 2, minWidth: 150, formatter: (c) => `<div class="dois">${esc(c.getValue())}</div>` },
      { title: 'Situação', field: 'situacao', width: 125, formatter: (c) => selo(SITUACAO_API[c.getData()._s]) },
      { title: 'Ações', field: 'id', width: 90, headerFilter: false, headerSort: false, frozen: true, formatter: (c) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-ghost abrir'; b.textContent = 'Abrir'; b.setAttribute('aria-label', `Abrir ${c.getData().nome}`); b.onclick = () => ir(`#api/${encodeURIComponent(c.getValue())}`); return b; } },
    ], { grupos: [['quem', 'De quem'], ['tipo', 'Tipo'], ['publica', 'Pública'], ['etapa', 'Para ficar pública'], ['situacao', 'Situação'], ['metodo', 'Método']], iniciais: ['quem'], singular: 'API', varios: 'APIs', vazio: 'Nenhuma API com este filtro.', clique: (d) => ir(`#api/${encodeURIComponent(d.id)}`) });
  }

  function telaUso() {
    mostrar('uso');
    const base = doSistema(D.USOS), faltam = base.filter(u => u.proximo).length, comuns = base.filter(u => u.situacao === 'comum').length;
    const textos = { comum: `${comuns - faltam} já usam o componente comum. ${base.filter(u => u.chave).length} estão prontas para ligar em Chaves. ${base.filter(u => u.proximo && !u.chave).length} ainda precisam trocar o código.`, especifica: `Regra própria de um sistema, mas outro pode usar: ${base.filter(u => u.outros?.hoje).length} já hoje, ${base.filter(u => u.outros && !u.outros.hoje).length} dependem de liberar uma entrada. Donos: ${[...new Set(base.filter(u => u.situacao === 'especifica').map(u => u.sistema))].join(', ') || 'nenhum'}.` };
    $('resumo-uso').innerHTML = Object.entries(SITUACAO_USO).map(([k, [t]]) => `<button type="button" data-f="${k}" aria-pressed="${filtroUso === k}"><strong>${base.filter(u => u.situacao === k).length}</strong><span>${t}s</span><small>${textos[k]}</small></button>`).join('');
    $('resumo-uso').querySelectorAll('button').forEach(b => { b.onclick = () => { filtroUso = filtroUso === b.dataset.f ? '' : b.dataset.f; telaUso(); }; });
    const sistemas = [...new Set(base.map(u => u.sistema))], porId = new Map(D.APIS.map(a => [a.id, a]));
    const sinal = { falta: '◐', comum: '●', especifica: '○' }, cor = { falta: 'atencao', comum: 'bom', especifica: '' }, dica = { falta: 'Falta concluir a troca', comum: 'Compartilhada', especifica: 'Específica' };
    const estado = (x) => (x.proximo ? 'falta' : x.situacao);
    $('matriz').innerHTML = `<table><thead><tr><th scope="col">Sistema</th>${D.FORNECEDORES.map(f => `<th scope="col">${f.icone}<br>${esc(f.nome)}</th>`).join('')}</tr></thead><tbody>${sistemas.map(s => `<tr><th scope="row">${esc(s)}</th>${D.FORNECEDORES.map(f => {
      const u = base.filter(x => x.sistema === s && x.apis.some(a => porId.get(a).fornecedor === f.id));
      const k = Object.keys(sinal).find(o => u.some(x => estado(x) === o));
      return `<td>${k ? `<span class="selo ${cor[k]}" title="${esc(u.map(x => `${x.rotina}: ${dica[estado(x)]}`).join('\n'))}" aria-label="${dica[k]}">${sinal[k]} ${u.length}</span>` : ''}</td>`;
    }).join('')}</tr>`).join('')}</tbody></table><p class="legenda"><span>● Compartilhada</span><span>◐ Compartilhada, falta concluir a troca</span><span>○ Específica</span><span>O número é a quantidade de rotinas.</span></p>`;
    $('componentes').innerHTML = `<table class="tab-simples"><thead><tr><th>Componente</th><th>Para que usar</th><th>Arquivo</th></tr></thead><tbody>${D.COMPONENTES.map(c => `<tr><td><strong>${esc(c.nome)}</strong></td><td>${esc(c.para)}</td><td><code>${esc(c.arquivo)}</code></td></tr>`).join('')}</tbody></table>`;
    grade('uso', base.filter(u => !filtroUso || u.situacao === filtroUso).map((u, i) => ({ i, tambem: [...new Set(D.USOS.filter(x => x.sistema !== u.sistema && x.apis.some(a => u.apis.includes(a))).map(x => x.sistema))].join(', ') || 'Só este sistema', _p: u.proximo, _c: u.chave, passo: u.proximo || (u.outros ? `${u.outros.hoje ? 'Outro sistema já pode usar.' : 'Outro sistema ainda não pode usar.'} ${u.outros.texto}` : 'Nada.'), sistema: u.sistema, rotina: u.rotina, quem: [...new Set(u.apis.map(a => fornecedor(porId.get(a).fornecedor).nome))].join(', '), situacao: SITUACAO_USO[u.situacao][0], _s: u.situacao, motivo: u.motivo, proximo: u.proximo || '—', _a: u.apis })), [
      { title: 'Rotina', field: 'rotina', widthGrow: 2, minWidth: 210, formatter: (c) => `<div class="dois"><strong>${esc(c.getValue())}</strong></div>` },
      { title: 'Sistema', field: 'sistema', width: 120 },
      { title: 'Integração', field: 'quem', width: 140, formatter: (c) => `<div class="dois">${esc(c.getValue())}</div>` },
      { title: 'API também usada por', field: 'tambem', width: 190, formatter: (c) => `<div class="dois">${esc(c.getValue())}</div>` },
      { title: 'Situação', field: 'situacao', width: 165, formatter: (c) => seloUso({ situacao: c.getData()._s, proximo: c.getData()._p, chave: c.getData()._c }) },
      { title: 'Por quê', field: 'motivo', widthGrow: 3, minWidth: 230, formatter: (c) => `<div class="dois">${esc(c.getValue())}</div>` },
      { title: 'O que falta ou como outro sistema usa', field: 'passo', widthGrow: 3, minWidth: 230, formatter: (c) => `<div class="dois">${esc(c.getValue())}</div>` },
    ], { grupos: [['sistema', 'Sistema'], ['situacao', 'Situação'], ['quem', 'Integração']], singular: 'rotina', varios: 'rotinas', vazio: 'Nenhuma rotina com este filtro.', clique: (d) => ir(`#api/${encodeURIComponent(d._a[0])}`) });
  }

  // ── Chaves Antigo/Novo ─────────────────────────────────────────────────────
  const telaChaves = seguro(async () => { mostrar('chaves'); desenharChaves(await api(`/chaves${empresaAtual ? `?empresa_id=${empresaAtual.id}` : ''}`)); });
  const NOME_MODO = { antigo: 'Antigo', novo: 'Novo' };
  /** Seletor de duas posições: as duas opções sempre à vista, com a atual destacada. */
  const seletor = (nome, opcoes, atual, extra = '') => `<div class="seletor2" role="group" aria-label="${esc(nome)}" ${extra}>${opcoes.map(([v, t], i) => `<button type="button" class="${i ? 'lig' : ''}" data-v="${v}" aria-pressed="${v === atual}">${t}</button>`).join('')}</div>`;
  // Rotinas com as APIs à vista; continua aberta depois de trocar a chave.
  const abertas = new Set();
  const linhaApi = (id) => { const a = D.APIS.find(x => x.id === id); return `<button type="button" class="api-uso" data-api="${esc(id)}"><strong>${esc(a?.nome || id)}</strong><span>${esc(D.FORNECEDORES.find(x => x.id === a?.fornecedor)?.nome || '')}</span></button>`; };
  let filtroChaves = ''; // '' = todas
  function desenharChaves(dados) {
    const { rotinas, chaves, usos = [], pronto = { rotinas: {}, conexoes: [] } } = dados;
    const falta = (id) => pronto.rotinas[id];
    const prontaTexto = (id, ligada) => (falta(id) === undefined ? '' : falta(id) === null ? `<small class="pronta">${ligada ? 'Ligada' : 'Pronta para ligar'}</small>` : `<small class="falta">${esc(falta(id))}</small>`);
    const de = (r, e) => chaves.find(c => c.rotina === r && c.empresa_id === e);
    const modoDe = (r) => (de(r.id, r.global ? 0 : empresa())?.modo === 'novo' ? 'novo' : 'antigo');
    const visiveis = rotinas.filter(r => !filtroChaves || modoDe(r) === filtroChaves);
    const botao = (r, e, nome) => {
      const c = de(r.id, e), ligado = c?.modo === 'novo';
      return `${seletor(`${r.nome}, ${nome}`, Object.entries(NOME_MODO), ligado ? 'novo' : 'antigo', `data-r="${r.id}" data-e="${e}"`)}${prontaTexto(r.id, ligado)}${c ? `<small>${esc(`${dataHora(c.em)}, ${c.por || 'desconhecido'}`)}</small>` : ''}`;
    };
    const uso = (r, e) => {
      const u = usos.find(x => x.rotina === r.id && x.empresa_id === e), c = de(r.id, e);
      if (!u) return '<small>Ainda sem registro</small>';
      const res = u.ok ? 'deu certo' : u.indeterminado ? 'sem resposta, confira no destino' : 'falhou';
      return `${selo([NOME_MODO[u.caminho] || u.caminho, u.caminho === 'novo' ? 'azul' : ''])} <small>${esc(dataHora(u.em))}, ${res}${u.motivo ? `: ${esc(u.motivo)}` : ''}${c && c.em > u.em ? '<br><strong>Antes da última troca. Ainda não rodou depois dela.</strong>' : ''}</small>`;
    };
    const outras = (r) => { const n = chaves.filter(c => c.rotina === r.id && c.modo === 'novo' && c.empresa_id && c.empresa_id !== empresa()).length; return n ? `Novo em ${plural(n, 'outra empresa', 'outras empresas')}` : 'Antigo em todas'; };
    $('chaves').innerHTML = `${empresaAtual ? '' : `<p class="aviso atencao">${SEM_EMPRESA}</p>`}<table class="tab-simples"><thead><tr><th>Rotina</th><th>${esc(empresaAtual?.nome || 'Empresa')}</th><th>Último uso real</th><th>Outras empresas</th></tr></thead><tbody>${visiveis.length ? '' : `<tr><td colspan="4">Nenhuma rotina em ${NOME_MODO[filtroChaves]}.</td></tr>`}${visiveis.map(r => `<tr><td><div class="rot"><button type="button" class="mais" data-mais="${r.id}" aria-controls="apis-${r.id}" aria-expanded="${abertas.has(r.id)}" aria-label="APIs de ${esc(r.nome)}" title="Ver as APIs"></button><div><strong>${esc(r.nome)}</strong><br><small>${esc(r.sistema)}${r.nota ? `. ${esc(r.nota)}` : ''}</small></div></div></td>${r.global ? `<td>${botao(r, 0, 'geral')}</td><td>${uso(r, 0)}</td><td><small>Uma chave só, vale para todas</small></td>` : `<td>${empresaAtual ? botao(r, empresaAtual.id, empresaAtual.nome) : ''}</td><td>${empresaAtual ? uso(r, empresaAtual.id) : ''}</td><td><small>${outras(r)}</small></td>`}</tr><tr class="apis" id="apis-${r.id}" ${abertas.has(r.id) ? '' : 'hidden'}><td colspan="4">${r.apis.map(linhaApi).join('')}${r.apoio ? `<small>${esc(r.apoio)}</small>` : ''}</td></tr>`).join('')}</tbody></table>${pronto.conexoes.length ? `<h2 class="sub-conexoes">Conexões de ${esc(empresaAtual?.nome || 'empresa')} usadas pelas APIs</h2><table class="tab-simples conexoes"><tbody>${pronto.conexoes.map(c => `<tr><td><strong>${esc(c.nome)}</strong></td><td>${c.falta ? selo(['Falta cadastrar', 'atencao']) : selo(['Pronta', 'bom'])}</td><td><small>${esc(c.falta || `Vem de: ${c.de}${c.nota ? `. ${c.nota}` : ''}`)}</small></td></tr>`).join('')}</tbody></table>` : ''}`;
    const marcarTodas = () => { const todas = visiveis.length > 0 && visiveis.every(r => abertas.has(r.id)); const nome = todas ? 'Recolher as APIs das rotinas' : 'Mostrar as APIs de todas as rotinas'; IaServiceGrade.botaoIcone($('abrirTodas'), { icone: todas ? 'fechar_linhas' : 'abrir_linhas', nome, dica: nome }); $('abrirTodas').setAttribute('aria-expanded', todas); };
    const abrirApis = (id, sim) => { abertas[sim ? 'add' : 'delete'](id); $(`apis-${id}`).hidden = !sim; $('chaves').querySelector(`[data-mais="${id}"]`).setAttribute('aria-expanded', sim); marcarTodas(); };
    $('chaves').querySelectorAll('[data-mais]').forEach(b => { b.onclick = () => abrirApis(b.dataset.mais, !abertas.has(b.dataset.mais)); });
    $('abrirTodas').onclick = () => { const sim = !visiveis.every(r => abertas.has(r.id)); visiveis.forEach(r => abrirApis(r.id, sim)); };
    marcarTodas();
    const noNovo = rotinas.filter(r => modoDe(r) === 'novo').length;
    $('filtro-chaves').innerHTML = [['', 'Todas', rotinas.length], ['antigo', 'Antigo', rotinas.length - noNovo], ['novo', 'Novo', noNovo]].map(([v, nome, n]) => `<button type="button" data-v="${v}" aria-pressed="${v === filtroChaves}">${nome} (${n})</button>`).join('');
    $('filtro-chaves').querySelectorAll('button').forEach(b => { b.onclick = () => { filtroChaves = b.dataset.v; desenharChaves(dados); $('filtro-chaves').querySelector('[aria-pressed="true"]').focus(); }; });
    IaServiceGrade.telaCheia($('cx-chaves'), $('cx-chaves').querySelector('[data-tela-cheia-grade]'));
    $('chaves').querySelectorAll('[data-api]').forEach(b => { b.onclick = () => ir(`#api/${encodeURIComponent(b.dataset.api)}`); });
    $('chaves').querySelectorAll('.seletor2 button').forEach(b => { b.onclick = seguro(async () => {
      const modo = b.dataset.v, cx = b.parentElement;
      if (b.getAttribute('aria-pressed') === 'true') return;
      if (modo === 'novo' && !confirm(`Passar para o caminho novo: "${cx.getAttribute('aria-label')}"?${falta(cx.dataset.r) ? `\n\nAtenção: ${falta(cx.dataset.r)}` : ''}`)) return;
      b.disabled = true;
      try { desenharChaves(await api('/chave', { rotina: cx.dataset.r, empresa_id: Number(cx.dataset.e), empresa_atual: empresaAtual?.id || null, modo })); toast(modo === 'novo' ? 'Rotina no caminho novo.' : 'Rotina de volta ao caminho antigo.'); } finally { b.disabled = false; }
    }); });
  }

  // ── Acessos: sistemas de fora e limites ────────────────────────────────────
  const MODO = { desligado: ['Desligado', ''], teste: ['Teste', 'atencao'], ligado: ['Ligado', 'bom'] };
  const limiteTexto = (v) => (v === null ? 'Sem limite' : v.toLocaleString('pt-BR'));
  let A = null, tokenNovo = null;
  const linhaLimite = (id, nome, ajuda, valor, semLimite) => `<div class="lim"><label for="l-${id}">${esc(nome)}${ajuda ? `<small>${esc(ajuda)}</small>` : ''}</label><input class="form-control" type="number" min="1" id="l-${id}" value="${valor ?? ''}" ${valor === null ? 'disabled' : ''}>${semLimite ? `<label class="marcar"><input type="checkbox" data-sem="l-${id}" ${valor === null ? 'checked' : ''}> Sem limite</label>` : '<span></span>'}</div>`;
  const ligarSemLimite = (raiz) => raiz.querySelectorAll('[data-sem]').forEach(c => { c.onchange = () => { const i = $(c.dataset.sem); i.disabled = c.checked; if (c.checked) i.value = ''; else i.focus(); }; });
  const lerLimite = (id) => ($(`l-${id}`).disabled ? null : Number($(`l-${id}`).value));

  const telaAcessos = seguro(async () => { mostrar('acessos'); desenharAcessos(await api('/acessos')); });
  function desenharAcessos(d) {
    A = d;
    $('porta').innerHTML = `<div class="caixa interno"><div class="porta">${seletor('Porta de entrada', [['0', 'Desligada'], ['1', 'Ligada']], d.ligada ? '1' : '0')}<p><strong>Porta de entrada para sistemas de fora.</strong> Ao desligar, todos eles param na hora. Os sistemas do IAHub não são afetados.</p></div></div>`;
    $('porta').querySelectorAll('.seletor2 button').forEach(b => { b.onclick = seguro(async () => {
      if (b.getAttribute('aria-pressed') === 'true') return;
      if (!d.ligada && !confirm('Ligar a porta de entrada? Os sistemas em Teste ou Ligado passam a ser atendidos.')) return;
      desenharAcessos(await api('/acessos/config', { ligada: !d.ligada })); toast(d.ligada ? 'Porta desligada.' : 'Porta ligada.');
    }); });
    $('btn-sistema').disabled = !empresaAtual;
    grade('acessos', d.sistemas.filter(s => s.empresa_id === empresa()).map(s => ({ id: s.id, nome: s.nome, situacao: MODO[s.modo][0], _m: s.modo, apis: s.apis.length, minuto: limiteTexto(s.limite_minuto), dia: `${s.usadas_hoje.toLocaleString('pt-BR')}${s.limite_dia === null ? '' : ` de ${limiteTexto(s.limite_dia)}`}`, token: s.tem_token ? `${s.token_prefixo}…` : 'Sem token', validade: s.valido_ate ? s.valido_ate.split('-').reverse().join('/') : 'Sem prazo', uso: dataHora(s.ultimo_uso_em) || 'Nunca' })), [
      { title: 'Sistema', field: 'nome', widthGrow: 2, minWidth: 180, formatter: (c) => `<div class="dois"><strong>${esc(c.getValue())}</strong></div>` },
      { title: 'Situação', field: 'situacao', width: 120, formatter: (c) => selo(MODO[c.getData()._m]) }, { title: 'APIs', field: 'apis', width: 80, minWidth: 70 },
      { title: 'Por minuto', field: 'minuto', width: 115 }, { title: 'Hoje', field: 'dia', width: 150 }, { title: 'Token', field: 'token', width: 130 }, { title: 'Validade', field: 'validade', width: 115 }, { title: 'Último uso', field: 'uso', width: 140 },
    ], { grupos: [['situacao', 'Situação']], singular: 'sistema', varios: 'sistemas', vazio: empresaAtual ? `Nenhum sistema de fora cadastrado em ${esc(empresaAtual.nome)}.` : SEM_EMPRESA, clique: (l) => ir(`#sistema/${l.id}`) });
    $('limites').innerHTML = `<form id="f-limites">${d.limites.map(l => linhaLimite(l.id, l.nome, l.ajuda, l.valor, l.semLimite)).join('')}<div class="pe" style="margin-top:12px"><button class="btn btn-primary" type="submit">Salvar limites</button></div></form>`;
    ligarSemLimite($('limites'));
    $('f-limites').onsubmit = (e) => { e.preventDefault(); seguro(async () => { desenharAcessos(await api('/acessos/config', { limites: Object.fromEntries(d.limites.map(l => [l.id, lerLimite(l.id)])) })); toast('Limites salvos. Valem em até 15 segundos.'); })(); };
  }

  const telaSistema = seguro(async (id) => {
    A = await api('/acessos');
    const novo = id === 'novo', padrao = (k) => A.limites.find(l => l.id === k).valor;
    const s = novo ? { nome: '', empresa_id: empresa(), modo: 'desligado', limite_minuto: padrao('padrao_minuto'), limite_dia: padrao('padrao_dia'), limite_ia_dia: padrao('padrao_ia_dia'), ia_hoje: 0, apis: [] } : A.sistemas.find(x => x.id === Number(id));
    if (!s || !empresaAtual || s.empresa_id !== empresa()) { toast(empresaAtual ? 'Sistema não encontrado nesta empresa.' : SEM_EMPRESA, true); return ir('#acessos'); }
    mostrar('sistema');
    const el = $('v-sistema'), tem = new Map(s.apis.map(a => [a.api, a.fixos])), listas = new Map(s.apis.map(a => [a.api, a.permitidos || {}])), exemplo = s.apis[0]?.api || 'codigo-da-api', grava = A.apis.find(a => a.id === exemplo)?.leitura === false;
    el.innerHTML = `<div class="cab-det"><h2>${novo ? 'Novo sistema' : esc(s.nome)} ${selo(MODO[s.modo])}</h2><div class="acoes"><button class="btn btn-ghost" type="button" id="s-voltar">← Voltar</button>${!novo && s.modo === 'desligado' ? '<button class="btn btn-ghost" type="button" id="s-excluir">Excluir</button>' : ''}</div></div>
      <form id="f-sis" class="duas" autocomplete="off"><div>
        <div class="bloco"><h2>Sistema</h2>
          <div class="campo"><label for="s-nome">Nome</label><input class="form-control" id="s-nome" maxlength="80" value="${esc(s.nome)}"></div>
          <div class="meio"><div class="campo"><span class="rotulo">Empresa</span><p>${esc(empresaAtual.nome)}</p>${novo ? '<small>Não muda depois de salvar.</small>' : ''}</div>
          <div class="campo"><label for="s-validade">Validade do token</label><input class="form-control" type="date" id="s-validade" value="${s.valido_ate || ''}"><small>Vazio: sem prazo.</small></div></div>
          <div class="campo"><label for="s-modo">Situação</label><select class="form-control" id="s-modo">${Object.entries(MODO).map(([k, [t]]) => `<option value="${k}" ${k === s.modo ? 'selected' : ''}>${t}</option>`).join('')}</select><small>Teste confere tudo, mas não envia ao destino.</small></div></div>
        <div class="bloco"><h2>Limites</h2>${linhaLimite('s-minuto', 'Chamadas por minuto', '', s.limite_minuto, true)}${linhaLimite('s-dia', 'Chamadas por dia', '', s.limite_dia, true)}${linhaLimite('s-ia', 'Tokens de IA por dia', novo ? 'Só para APIs de inteligência artificial.' : `Usados hoje: ${s.ia_hoje.toLocaleString('pt-BR')}.`, s.limite_ia_dia, true)}</div>
        <div class="bloco"><h2>APIs permitidas</h2>${A.apis.map(a => `<div class="api-perm"><label class="marcar"><input type="checkbox" data-api="${esc(a.id)}" ${tem.has(a.id) ? 'checked' : ''}><span><strong>${esc(a.nome)}</strong> ${selo(a.leitura ? ['Consulta', 'azul'] : ['Gravação', 'atencao'])}${a.custo ? ` ${selo(['Tem custo', 'atencao'])}` : ''}${a.situacao !== 'ativa' ? ` ${selo(SITUACAO_API[a.situacao])}` : ''}</span></label><div data-fixo ${tem.has(a.id) ? '' : 'hidden'}>${a.listas?.length ? `<div class="listas">${a.listas.map(l => `<label>${esc(l.nome)} permitid${/^(Processos|Formulários|Campos|E-mails|Tipos|Celulares)/.test(l.nome) ? 'os' : 'as'}${l.obrigatoria ? '' : ' (opcional)'}<input class="form-control" data-lista="${l.id}" value="${esc((listas.get(a.id)?.[l.id] || []).join(', '))}" placeholder="Separe por vírgula"></label>`).join('')}</div>` : ''}<textarea ${a.listas?.length ? 'hidden' : ''} class="form-control" rows="2" aria-label="Valores fixos de ${esc(a.nome)}" placeholder='Valores fixos, opcional. Exemplo: {"processo":"ITSM-02"}'>${Object.keys(tem.get(a.id) || {}).length ? esc(JSON.stringify(tem.get(a.id))) : ''}</textarea></div></div>`).join('') || '<p>Nenhuma API disponível.</p>'}<p style="margin-top:10px"><small>O valor fixo restringe o sistema: ele não consegue informar outro. O que não estiver nas listas é recusado.</small></p></div>
        <div class="pe"><button class="btn btn-primary" type="submit">Salvar</button></div>
      </div><div class="lateral">${novo ? '<p class="aviso">Salve o sistema para gerar o token.</p>' : `
        <div class="bloco"><h2>Token</h2><p>${s.tem_token ? `Começa com <code>${esc(s.token_prefixo)}</code>, criado em ${esc(dataHora(s.token_em))}.` : 'Este sistema ainda não tem token.'}</p><div class="acoes"><button class="btn btn-ghost" type="button" id="s-token">${s.tem_token ? 'Trocar token' : 'Gerar token'}</button>${s.tem_token ? '<button class="btn btn-ghost" type="button" id="s-cancelar">Cancelar token</button>' : ''}</div></div>
        ${tokenNovo?.id === s.id ? `<p class="aviso atencao">Copie agora. Este token não aparece de novo.</p>${codigo('Token', tokenNovo.token)}` : ''}
        ${codigo('Como chamar', `curl -X POST ${location.origin}/api/central/v1/${exemplo} \\\n  -H "Authorization: Bearer SEU_TOKEN" \\\n${grava ? '  -H "Idempotency-Key: codigo-unico-do-pedido" \\\n' : ''}  -H "Content-Type: application/json" \\\n  -d '{"dados":{}}'`)}`}</div></form>`;
    tokenNovo = null;
    ligarCopiar(el); ligarSemLimite(el);
    const f = $('f-sis');
    f.oninput = () => { alterado = true; };
    el.querySelectorAll('[data-api]').forEach(c => { c.onchange = () => { c.closest('.api-perm').querySelector('[data-fixo]').hidden = !c.checked; }; });
    $('s-voltar').onclick = () => ir('#acessos');
    f.onsubmit = (e) => { e.preventDefault(); seguro(async () => {
      const apis = [...el.querySelectorAll('[data-api]:checked')].map(c => {
        const cx = c.closest('.api-perm'), t = cx.querySelector('textarea').value.trim();
        const permitidos = Object.fromEntries([...cx.querySelectorAll('[data-lista]')].map(i => [i.dataset.lista, i.value.split(',').map(x => x.trim()).filter(Boolean)]));
        try { return { api: c.dataset.api, fixos: t ? JSON.parse(t) : {}, permitidos }; } catch { throw new Error('Um dos valores fixos não é um JSON válido.'); }
      });
      const r = await api('/acessos/sistema', { id: novo ? undefined : s.id, nome: $('s-nome').value, empresa_id: empresa(), modo: $('s-modo').value, valido_ate: $('s-validade').value || null, limite_minuto: lerLimite('s-minuto'), limite_dia: lerLimite('s-dia'), limite_ia_dia: lerLimite('s-ia'), apis });
      alterado = false; toast('Sistema salvo.'); ir(`#sistema/${r.id}`);
    })(); };
    if (novo) return;
    const token = (cancelar) => seguro(async () => {
      if (!podeSair()) return;
      if (s.tem_token && !confirm(cancelar ? 'Cancelar o token? O sistema para na hora.' : 'Trocar o token? O atual para na hora.')) return;
      const r = await api('/acessos/token', { id: s.id, cancelar }); alterado = false;
      if (r.token) tokenNovo = { id: s.id, token: r.token };
      telaSistema(String(s.id));
    });
    $('s-token').onclick = token(false); if ($('s-cancelar')) $('s-cancelar').onclick = token(true);
    if ($('s-excluir')) $('s-excluir').onclick = seguro(async () => { if (!confirm(`Excluir ${s.nome}?`)) return; await api('/acessos/excluir', { id: s.id }); alterado = false; ir('#acessos'); });
  });

  // ── Consultas prontas ──────────────────────────────────────────────────────
  let C = null;
  const lerConsultas = async () => { C = empresa() ? await api(`/consultas?empresa_id=${empresa()}`) : { consultas: [], tipos: {} }; };
  const LIGADA = (v) => (v ? ['Ligada', 'bom'] : ['Desligada', '']);
  const telaConsultas = seguro(async () => {
    mostrar('consultas'); await lerConsultas();
    $('btn-consulta').disabled = !empresaAtual;
    grade('consultas', C.consultas.map(q => ({ id: q.id, nome: q.nome, codigo: q.codigo, conexao: q.conexao, campos: q.campos.map(x => x.nome).join(', ') || 'Nenhum', situacao: LIGADA(q.ativa)[0], _a: q.ativa, alterada: q.atualizado_em, por: q.atualizado_por || '' })), [
      { title: 'Consulta', field: 'nome', widthGrow: 2, minWidth: 200, formatter: (x) => `<div class="dois"><strong>${esc(x.getValue())}</strong><small>${esc(x.getData().codigo)}</small></div>` },
      { title: 'Conexão', field: 'conexao', widthGrow: 1 }, { title: 'Campos', field: 'campos', widthGrow: 1, formatter: (x) => `<div class="dois">${esc(x.getValue())}</div>` },
      { title: 'Situação', field: 'situacao', width: 120, formatter: (x) => selo(LIGADA(x.getData()._a)) },
      { title: 'Alterada em', field: 'alterada', width: 150, formatter: (x) => esc(dataHora(x.getValue())), headerFilterFunc: (f, v) => dataHora(v).includes(f) }, { title: 'Por', field: 'por', width: 130 },
    ], { grupos: [['situacao', 'Situação'], ['conexao', 'Conexão']], singular: 'consulta', varios: 'consultas', vazio: empresaAtual ? `Nenhuma consulta pronta em ${esc(empresaAtual.nome)}.` : SEM_EMPRESA, clique: (l) => ir(`#consulta/${l.id}`) });
  });
  const telaConsulta = seguro(async (id) => {
    await lerConsultas();
    const nova = id === 'nova', q = nova ? { codigo: '', nome: '', conexao: '', sql: '', campos: [], ativa: false } : C.consultas.find(x => x.id === Number(id));
    if (!q || !empresaAtual) { toast(empresaAtual ? 'Consulta não encontrada nesta empresa.' : SEM_EMPRESA, true); return ir('#consultas'); }
    mostrar('consulta');
    const el = $('v-consulta');
    el.innerHTML = `<div class="cab-det"><h2>${nova ? 'Nova consulta' : esc(q.nome)} ${selo(LIGADA(q.ativa))}</h2><div class="acoes"><button class="btn btn-ghost" type="button" id="q-voltar">← Voltar</button>${nova ? '' : '<button class="btn btn-ghost" type="button" id="q-excluir">Excluir</button>'}</div></div>
      <form id="f-consulta" class="duas" autocomplete="off"><div><div class="bloco"><h2>Consulta de ${esc(empresaAtual.nome)}</h2>
        <div class="meio"><div class="campo"><label for="q-nome">Nome</label><input class="form-control" id="q-nome" maxlength="80" value="${esc(q.nome)}"></div><div class="campo"><label for="q-codigo">Código</label><input class="form-control" id="q-codigo" maxlength="60" value="${esc(q.codigo)}" placeholder="pedidos-em-aberto"></div></div>
        <div class="campo"><label for="q-conexao">Conexão do Agente Local</label><input class="form-control" id="q-conexao" maxlength="100" value="${esc(q.conexao)}"><small>O mesmo código de conexão cadastrado no agente.</small></div>
        <div class="campo"><label for="q-sql">SELECT</label><textarea class="form-control" id="q-sql" rows="14" spellcheck="false">${esc(q.sql)}</textarea><small>Use @campo onde o valor muda, sem aspas em volta. Se o banco tem mais de uma empresa ou filial, filtre aqui.</small></div>
        <label class="marcar"><input type="checkbox" id="q-ativa" ${q.ativa ? 'checked' : ''}><span><strong>Ligada</strong><br>Desligada, nenhum sistema consegue usar.</span></label></div>
        <div class="pe"><button class="btn btn-primary" type="submit">Salvar</button></div></div>
      <div class="lateral"><div class="bloco"><h2>Campos</h2><div id="q-campos"></div><button class="btn btn-ghost" type="button" id="q-campo">Adicionar campo</button></div>
        ${nova ? '' : codigo('Dados que o sistema envia', { consulta: q.codigo, campos: Object.fromEntries(q.campos.map(x => [x.nome, { texto: 'valor', numero: 1, data: '2026-12-31' }[x.tipo]])) })}</div></form>`;
    ligarCopiar(el);
    const cx = $('q-campos'), linha = (x = { nome: '', tipo: 'texto' }) => { const l = document.createElement('div'); l.className = 'cab-linha'; l.innerHTML = `<input class="form-control" aria-label="Nome do campo" placeholder="filial" value="${esc(x.nome)}"><select class="form-control" aria-label="Tipo do campo">${Object.entries(C.tipos).map(([k, t]) => `<option value="${k}" ${k === x.tipo ? 'selected' : ''}>${t}</option>`).join('')}</select><button class="btn btn-ghost" type="button" aria-label="Remover campo">Remover</button>`; l.querySelector('button').onclick = () => { l.remove(); alterado = true; }; cx.append(l); };
    q.campos.forEach(linha); $('q-campo').onclick = () => { linha(); cx.lastChild.querySelector('input').focus(); };
    const f = $('f-consulta'); f.oninput = () => { alterado = true; };
    $('q-voltar').onclick = () => ir('#consultas');
    f.onsubmit = (e) => { e.preventDefault(); seguro(async () => {
      const r = await api('/consultas/salvar', { empresa_id: empresa(), id: nova ? undefined : q.id, nome: $('q-nome').value, codigo: $('q-codigo').value, conexao: $('q-conexao').value, sql: $('q-sql').value, ativa: $('q-ativa').checked, campos: [...cx.children].map(l => ({ nome: l.children[0].value.trim(), tipo: l.children[1].value })) });
      alterado = false; toast('Consulta salva.'); ir(`#consulta/${r.id}`);
    })(); };
    if (!nova) $('q-excluir').onclick = seguro(async () => { if (!confirm(`Excluir a consulta "${q.nome}"? Os sistemas que usam param de conseguir.`)) return; await api('/consultas/excluir', { empresa_id: empresa(), id: q.id }); alterado = false; ir('#consultas'); });
  });

  // ── Publicações que aguardam aprovação ─────────────────────────────────────
  const ESTADO = { aguardando: ['Aguardando', 'atencao'], publicando: ['Publicando', 'azul'], publicado: ['Publicado', 'bom'], recusado: ['Recusado', ''], falhou: ['Falhou', 'ruim'], duvida: ['Conferir na rede', 'atencao'] };
  const lerPublicacoes = async () => (empresa() ? (await api(`/publicacoes?empresa_id=${empresa()}`)).publicacoes : []);
  const telaPublicacoes = seguro(async () => {
    mostrar('publicacoes');
    grade('publicacoes', (await lerPublicacoes()).map(p => ({ id: p.id, pedido: p.criado_em, rede: p.rede, origem: p.origem, legenda: p.legenda.slice(0, 160), situacao: ESTADO[p.estado][0], _e: p.estado, por: p.decidido_por || '' })), [
      { title: 'Pedido em', field: 'pedido', width: 150, formatter: (x) => esc(dataHora(x.getValue())), headerFilterFunc: (f, v) => dataHora(v).includes(f) },
      { title: 'Rede', field: 'rede', width: 120 }, { title: 'Quem pediu', field: 'origem', widthGrow: 1 }, { title: 'Texto', field: 'legenda', widthGrow: 3, minWidth: 220, formatter: (x) => `<div class="dois">${esc(x.getValue())}</div>` },
      { title: 'Situação', field: 'situacao', width: 150, formatter: (x) => selo(ESTADO[x.getData()._e]) }, { title: 'Decidido por', field: 'por', width: 140 },
    ], { grupos: [['situacao', 'Situação'], ['rede', 'Rede'], ['origem', 'Quem pediu']], singular: 'pedido', varios: 'pedidos', vazio: empresaAtual ? `Nenhum pedido de publicação em ${esc(empresaAtual.nome)}.` : SEM_EMPRESA, clique: (l) => ir(`#publicacao/${l.id}`) });
  });
  const telaPublicacao = seguro(async (id) => {
    const p = (await lerPublicacoes()).find(x => x.id === id);
    if (!p) { toast(empresaAtual ? 'Pedido não encontrado nesta empresa.' : SEM_EMPRESA, true); return ir('#publicacoes'); }
    mostrar('publicacao');
    const el = $('v-publicacao'), espera = p.estado === 'aguardando';
    el.innerHTML = `<div class="cab-det"><h2>Publicação no ${esc(p.rede)} ${selo(ESTADO[p.estado])}</h2><div class="acoes"><button class="btn btn-ghost" type="button" id="p-voltar">← Voltar</button>${espera ? '<button class="btn btn-ghost" type="button" id="p-recusar">Recusar</button><button class="btn btn-primary" type="button" id="p-aprovar">Aprovar e publicar</button>' : ''}</div></div>
      <div class="duas"><div><div class="bloco"><h2>Texto</h2>${p.titulo ? `<p><strong>${esc(p.titulo)}</strong></p>` : ''}<p>${esc(p.legenda)}</p></div>
        <div class="bloco"><h2>Pedido</h2><p>${esc(p.origem)}, em ${esc(dataHora(p.criado_em))}.</p>${p.decidido_em ? `<p>Decidido por ${esc(p.decidido_por)}, em ${esc(dataHora(p.decidido_em))}.</p>` : ''}${p.motivo ? `<p class="aviso atencao">${esc(p.motivo)}</p>` : ''}${/^https:/.test(p.endereco || '') ? `<p><a href="${esc(p.endereco)}" target="_blank" rel="noopener">Abrir a publicação</a></p>` : ''}</div></div>
      <div class="lateral"><div class="bloco"><h2>Imagem</h2>${['publicado', 'recusado'].includes(p.estado) ? '<p>A imagem é apagada depois da decisão.</p>' : `<img class="previa-img" alt="Imagem do pedido" src="${API}/publicacoes/imagem?empresa_id=${empresa()}&id=${encodeURIComponent(p.id)}">`}</div></div></div>`;
    $('p-voltar').onclick = () => ir('#publicacoes');
    if (!espera) return;
    const decidir = (aprovar) => seguro(async () => {
      if (!confirm(aprovar ? `Publicar agora no ${p.rede} de ${empresaAtual.nome}? Fica visível para todos.` : 'Recusar este pedido?')) return;
      $('p-aprovar').disabled = $('p-recusar').disabled = true;
      try { await api('/publicacoes/decidir', { empresa_id: empresa(), id: p.id, aprovar }); } finally { telaPublicacao(id); }
    });
    $('p-aprovar').onclick = decidir(true); $('p-recusar').onclick = decidir(false);
  });

  // Mesmo padrão das Solicitações WhatsApp da Jaade: filtrar desmarca tudo, então linha escondida nunca vai junto.
  let marcarTodas;
  function caixaMarcarTodas() {
    marcarTodas = Object.assign(document.createElement('input'), { type: 'checkbox', title: 'Marcar todas as que aparecem no filtro' });
    marcarTodas.setAttribute('aria-label', marcarTodas.title);
    marcarTodas.onchange = (e) => (e.target.checked ? grades.chamadas.selectRow('active') : grades.chamadas.deselectRow());
    return marcarTodas;
  }
  function ligarExclusao(t) {
    const bt = $('excluir-chamadas'), marcadas = () => t.getSelectedData().map(c => c.id);
    const atualizar = () => { const n = marcadas().length, visiveis = t.getDataCount('active'); marcarTodas.checked = n > 0 && n === visiveis; marcarTodas.indeterminate = n > 0 && n < visiveis; bt.disabled = !n; $('n-marcadas').textContent = n ? ` · ${plural(n, 'selecionada', 'selecionadas')}` : ''; };
    t.on('rowSelectionChanged', atualizar);
    t.on('dataFiltered', () => { t.deselectRow(); queueMicrotask(atualizar); });
    bt.onclick = seguro(async () => {
      const ids = marcadas();
      if (!ids.length || !confirm(`Excluir ${plural(ids.length, 'chamada', 'chamadas')} do histórico? Não dá para desfazer.\n\nO "Último uso real" da aba Chaves vem deste histórico e pode voltar para "Ainda sem registro". As chaves não mudam.`)) return;
      bt.disabled = true;
      try { const { excluidas } = await api('/chamadas/excluir', { empresa_id: empresa(), ids }); t.deselectRow(); await telaChamadas(); toast(`${plural(excluidas, 'chamada excluída', 'chamadas excluídas')}.`); } finally { atualizar(); }
    });
  }
  const telaChamadas = seguro(async () => {
    mostrar('chamadas');
    const { chamadas } = empresa() ? await api(`/chamadas?empresa_id=${empresa()}`) : { chamadas: [] };
    const nomes = new Map(todas().map(a => [a.id, a.nome]));
    const nova = !grades.chamadas, t = grade('chamadas', chamadas.map(c => ({ ...c, por: NOME_MODO[c.caminho] || 'Central', quando: c.em, nome: nomes.get(c.api) || c.api, resultado: c.ok ? 'Certo' : c.indeterminado ? 'Conferir no destino' : 'Falhou' })), [
      { formatter: 'rowSelection', titleFormatter: caixaMarcarTodas, width: 44, minWidth: 44, hozAlign: 'center', headerHozAlign: 'center', headerSort: false, headerFilter: false, headerTooltip: false },
      { title: 'Quando', field: 'quando', width: 140, formatter: (c) => esc(dataHora(c.getValue())), headerFilterFunc: (f, v) => dataHora(v).includes(f) },
      { title: 'API', field: 'nome', widthGrow: 2, minWidth: 180 }, { title: 'Origem', field: 'origem', widthGrow: 2 }, { title: 'Caminho', field: 'por', width: 120, formatter: (c) => selo([c.getValue(), c.getValue() === 'Antigo' ? '' : 'azul']) }, { title: 'Usuário', field: 'usuario', width: 120 },
      { title: 'Resultado', field: 'resultado', width: 160, formatter: (c) => selo([c.getValue(), c.getData().ok ? 'bom' : c.getData().indeterminado ? 'atencao' : 'ruim']) },
      { title: 'Código', field: 'status', width: 95 }, { title: 'Tempo (ms)', field: 'ms', width: 115 }, { title: 'Motivo', field: 'motivo', widthGrow: 2, formatter: (c) => `<div class="dois">${esc(c.getValue() || '')}</div>` },
    ], { grupos: [['nome', 'API'], ['por', 'Caminho'], ['resultado', 'Resultado'], ['origem', 'Origem']], singular: 'chamada', varios: 'chamadas', vazio: empresaAtual ? `Nenhuma chamada feita pela Central em ${esc(empresaAtual.nome)}.` : SEM_EMPRESA });
    if (nova) ligarExclusao(t); else t.deselectRow();
  });

  // ── Detalhe ────────────────────────────────────────────────────────────────
  const codigo = (titulo, texto) => `<div class="codigo"><header><span>${esc(titulo)}</span><button type="button" data-copiar>Copiar</button></header><pre tabindex="0">${esc(bonito(texto))}</pre></div>`;
  function ligarCopiar(raiz) { raiz.querySelectorAll('[data-copiar]').forEach(b => { b.onclick = seguro(async () => { await navigator.clipboard.writeText(b.closest('.codigo').querySelector('pre').textContent); b.textContent = 'Copiado'; setTimeout(() => { b.textContent = 'Copiar'; }, 1500); }); }); }

  function detalhe(id) {
    const a = todas().find(x => x.id === id);
    if (!a) { toast('API não encontrada.', true); return ir('#catalogo'); }
    mostrar('detalhe');
    const f = fornecedor(a.fornecedor), usos = usosDe(id), testavel = a.cadastrada || D.piloto.includes(id), http = !['SMTP', 'IMAP'].includes(a.metodo);
    const modelo = a.modelo || (a.cadastrada ? a.corpo : ''), exemplo = a.cadastrada ? a.exemplo : a.exemplos[0]?.corpo;
    const cab = (a.cabecalhos || []).map(h => `${h.nome}: ${h.valor}`).join('\n');
    const el = $('v-detalhe');
    el.innerHTML = `
      <div class="cab-det"><div><h2>${esc(a.nome)} ${selo(SITUACAO_API[a.situacao])} ${selo(a.leitura ? ['Consulta', 'azul'] : ['Gravação', 'atencao'])}</h2><div class="endereco"><b>${esc(a.metodo)}</b>${esc((a.base || '') + enderecoDe(a))}</div></div>
      <div class="acoes"><button class="btn btn-ghost" type="button" id="voltar">← Voltar</button>${a.cadastrada ? `${a.situacao === 'rascunho' ? '<button class="btn btn-ghost" type="button" id="excluir">Excluir</button>' : ''}<button class="btn btn-ghost" type="button" id="editar">Editar</button>${a.situacao === 'ativa' ? '<button class="btn btn-ghost" type="button" id="situacao" data-s="inativa">Inativar</button>' : '<button class="btn btn-primary" type="button" id="situacao" data-s="ativa">Ativar</button>'}` : ''}${http ? '<button class="btn btn-ghost" type="button" id="modelo">Usar como modelo</button>' : ''}</div></div>
      <div class="duas"><div>
        <div class="bloco"><h2>Para que serve</h2><p>${esc(a.objetivo)}</p>${a.quando ? `<p><strong>Quando usar:</strong> ${esc(a.quando)}</p>` : ''}${a.onde_usar ? `<p><strong>Onde usar:</strong> ${esc(a.onde_usar)}</p>` : ''}${a.docs ? `<p><a href="${esc(a.docs)}" target="_blank" rel="noopener">Abrir o guia completo</a></p>` : ''}</div>
        ${a.cuidados?.length ? `<div class="bloco"><h2>Cuidados</h2><ul>${a.cuidados.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
        ${a.campos?.length ? `<div class="bloco"><h2>Campos</h2><table class="tab-simples"><thead><tr><th>Campo</th><th>Tipo</th><th>Explicação</th></tr></thead><tbody>${a.campos.map(c => `<tr><td><code>${esc(c.nome)}</code>${c.obrigatorio ? ' <span class="selo azul">obrigatório</span>' : ''}</td><td>${esc(c.tipo)}</td><td>${esc(c.descricao)}</td></tr>`).join('')}</tbody></table></div>` : ''}
        ${a.cadastrada && a.variaveis.dados.length + a.variaveis.listas.length ? `<div class="bloco"><h2>Dados que o sistema informa</h2><p>${[...a.variaveis.dados, ...a.variaveis.listas.map(l => `${l} (lista)`)].map(v => `<code>${esc(v)}</code>`).join(' ')}</p></div>` : ''}
        <div class="bloco"><h2>É pública?</h2><p>${seloPublica(publica(a))} ${esc(publica(a).texto)}</p>${publica(a).equivalente ? `<p><a href="#api/${esc(publica(a).equivalente)}">Abrir a API pública que faz isso</a></p>` : ''}</div>
        ${f ? `<div class="bloco"><h2>Acesso</h2><p>${esc(f.autenticacao)}</p><p><strong>Onde configurar:</strong> ${esc(f.onde)}</p></div>` : ''}
        ${a.cadastrada ? '<div class="bloco" id="conexao"></div>' : `<div class="bloco"><h2>Quem usa hoje</h2>${usos.length ? `<table class="tab-simples"><tbody>${usos.map(u => `<tr><td><strong>${esc(u.sistema)}</strong><br>${esc(u.rotina)}</td><td>${seloUso(u)}</td><td>${esc(u.motivo)}</td></tr>`).join('')}</tbody></table>` : '<p>Está disponível, mas nenhuma rotina nossa usa.</p>'}</div>`}
        ${a.pronta ? `<div class="bloco"><h2>Como um sistema chama</h2><p><strong>Sistema de fora:</strong> crie o sistema na aba Acessos, marque esta API e use o token dele. A porta de entrada precisa estar ligada.</p>${codigo('Com token', `curl -X POST ${location.origin}/api/central/v1/${a.id} \\\n  -H "Authorization: Bearer SEU_TOKEN" \\\n${a.leitura ? '' : '  -H "Idempotency-Key: codigo-unico-do-pedido" \\\n'}  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify({ dados: exemplo })}'`)}<p><strong>Sistema do IAHub:</strong> não precisa de token.</p>${codigo('Node.js', `const { executar } = require('<raiz>/apps/IAHUB/backend/central-apis/executor');\n\nconst r = await executar({\n  api: '${a.id}',\n  empresaId,\n  dados: ${JSON.stringify(exemplo)},\n  origem: 'Sistema: rotina',\n});${a.leitura ? '' : '\nif (r.indeterminado) { /* pode ter gravado: confira no SoftExpert antes de repetir */ }'}`)}</div>` : ''}
        ${a.cadastrada ? `<div class="bloco"><h2>Como um sistema chama</h2><p>Para o programador. Só funciona com a API ativa e a conexão da empresa cadastrada.</p>${codigo('Node.js', `const { executar } = require('<raiz>/apps/IAHUB/backend/central-apis/executor');\n\nconst r = await executar({\n  api: '${a.id}',\n  empresaId,\n  dados: ${JSON.stringify(a.exemplo, null, 2).replace(/\n/g, '\n  ')},\n  origem: 'Sistema: rotina',\n});\nif (r.indeterminado) { /* confira no destino antes de repetir */ }`)}</div><div class="bloco"><h2>Versões</h2><div id="versoes">Carregando…</div></div>` : ''}
      </div><div class="lateral">
        ${testavel ? `<div class="bloco"><h2>Testar</h2>${a.pronta ? (a.leitura ? `<p>Consulta de verdade na fonte. Não muda nada.${a.custo ? ' Cada teste gasta o crédito de IA da empresa.' : ''}</p>` : `<p class="aviso atencao">${a.fornecedor === 'softexpert' ? 'Grava de verdade. Use “Ver sem enviar” para conferir antes. O envio só sai com a gravação ligada em Parâmetros.' : a.fornecedor === 'meta' ? 'Cria um pedido na aba Publicações. Nada é publicado sem aprovação.' : 'Envia de verdade ao destino informado. Use “Ver sem enviar” para conferir antes.'}</p>`) : D.piloto.includes(id) ? '<p>Consulta de verdade ao IA Talk, com o token que a empresa já tem em Parâmetros. Não muda nada.</p>' : ''}<div class="campo"><label for="t-dados">Dados do teste (JSON)</label><textarea class="form-control" id="t-dados" rows="${a.pronta ? (a.fornecedor === 'softexpert' ? 10 : 5) : D.piloto.includes(id) ? 2 : 7}" spellcheck="false">${esc(bonito(a.cadastrada ? a.exemplo : a.pronta ? exemplo : {}))}</textarea></div><div class="pe"><button class="btn btn-ghost" type="button" id="previa">Ver sem enviar</button><button class="btn btn-primary" type="button" id="testar" ${a.situacao === 'inativa' ? 'disabled' : ''}>Enviar teste</button></div><div id="t-saida" aria-live="polite"></div></div>` : ''}
        ${cab ? codigo('Cabeçalhos', cab) : ''}
        ${modelo ? codigo(a.formato === 'xml' ? 'Modelo do XML' : 'Modelo do JSON', modelo) : ''}
        ${modelo && exemplo && Object.keys(exemplo).length ? codigo('Dados de exemplo', exemplo) : ''}
        ${!modelo && !a.cadastrada && !a.pronta ? a.exemplos.map(e => codigo(e.titulo, e.corpo)).join('') : ''}
        ${a.resposta ? codigo(`Resposta ${a.resposta.codigo}`, a.resposta.corpo) : a.resposta_exemplo ? codigo('Resposta de exemplo', a.resposta_exemplo) : ''}
        ${a.erros?.length ? `<div class="bloco"><h2>Códigos de erro</h2><p>${a.erros.map(e => `<span class="selo">${e}</span>`).join(' ')}</p></div>` : ''}
        ${!cab && !modelo && !testavel && !a.exemplos?.length && !a.resposta ? '<div class="bloco"><p>Sem exemplo: o formato é montado pela rotina que usa esta integração.</p></div>' : ''}
      </div></div>`;
    ligarCopiar(el);
    $('voltar').onclick = () => ir(ultimaLista);
    if ($('modelo')) $('modelo').onclick = () => { hashAtual = '#nova'; history.pushState(null, '', '#nova'); formulario(null, comoModelo(a)); };
    if (testavel) {
      const dados = () => { let v; try { v = JSON.parse($('t-dados').value || '{}'); } catch { throw new Error('Os dados do teste não são um JSON válido.'); } if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Os dados do teste precisam estar entre { e }.'); return v; };
      $('previa').onclick = seguro(async () => { const p = await api('/previa', { api: id, empresa_id: empresa(), dados: dados() }); $('t-saida').innerHTML = `<br>${p.faltando.length ? `<p class="aviso atencao">Falta informar: ${esc(p.faltando.join(', ').replaceAll('segredo.', ''))}</p>` : ''}${codigo('Nada foi enviado', `${p.metodo} ${p.url}\n${Object.entries(p.cabecalhos).map(([n, v]) => `${n}: ${v}`).join('\n')}${p.corpo ? `\n\n${p.corpo}` : ''}`)}`; ligarCopiar($('t-saida')); });
      $('testar').onclick = seguro(async () => {
        const d = dados(), nome = empresaAtual?.nome;
        if (!a.leitura && !confirm(`Esta chamada GRAVA no destino, de verdade, com os dados da empresa ${nome}. Enviar?`)) return;
        $('testar').disabled = true;
        try {
          const r = await api('/testar', { api: id, empresa_id: empresa(), dados: d, confirmado: !a.leitura });
          let corpo = r.corpo; try { corpo = JSON.stringify(JSON.parse(corpo), null, 2); } catch { /* não é JSON */ }
          $('t-saida').innerHTML = `<br><p class="aviso ${r.ok ? '' : r.indeterminado ? 'atencao' : 'ruim'}">${r.ok ? 'Funcionou.' : esc(r.motivo)} ${r.indeterminado ? '<strong>A gravação pode ter acontecido. Confira no destino antes de repetir.</strong>' : ''} Código ${r.status || '—'}, ${r.ms} ms.</p>${corpo ? codigo(r.cortado ? 'Resposta (início)' : 'Resposta', corpo) : ''}`;
          ligarCopiar($('t-saida'));
        } finally { $('testar').disabled = false; }
      });
    }
    if (!a.cadastrada) return;
    $('editar').onclick = () => ir(`#editar/${encodeURIComponent(id)}`);
    $('situacao').onclick = seguro(async (e) => { const s = e.target.dataset.s; if (!confirm(s === 'ativa' ? 'Ativar esta API? Os sistemas passam a poder usar.' : 'Inativar? Os sistemas que usam esta API vão parar de conseguir chamar.')) return; await api('/situacao', { id, situacao: s, versao: a.versao }); await carregar(); toast(s === 'ativa' ? 'API ativada.' : 'API inativada.'); });
    if ($('excluir')) $('excluir').onclick = seguro(async () => { if (!confirm(`Excluir o rascunho "${a.nome}"? Não dá para desfazer.`)) return; await api('/excluir', { id }); hashAtual = '#catalogo'; history.replaceState(null, '', '#catalogo'); await carregar(); toast('Rascunho excluído.'); });
    conexao(a);
    api(`/versoes?api=${encodeURIComponent(id)}`).then(({ versoes }) => { $('versoes').innerHTML = `<table class="tab-simples"><tbody>${versoes.map(v => `<tr><td>Versão ${v.versao}</td><td>${selo(SITUACAO_API[v.situacao])}</td><td>${esc(dataHora(v.em))}</td><td>${esc(v.por)}</td></tr>`).join('')}</tbody></table>`; }).catch(e => { $('versoes').textContent = e.message; });
  }

  const conexao = seguro(async (a) => {
    const el = $('conexao'), id = empresa();
    if (!id) { el.innerHTML = `<h2>Conexão</h2><p>${SEM_EMPRESA}</p>`; return; }
    const c = await api(`/conexao?api=${encodeURIComponent(a.id)}&empresa_id=${id}`);
    if (empresa() !== id || !el.isConnected) return;
    el.innerHTML = `<h2>Conexão de ${esc(empresaAtual.nome)}</h2><form autocomplete="off"><div class="campo"><label for="c-base">Endereço do servidor</label><input class="form-control" id="c-base" value="${esc(c.base)}" placeholder="https://servidor.empresa.com.br"><small>Só o começo do endereço. Se trocar o servidor, informe os segredos de novo.</small></div>
      ${c.segredos.map(s => `<div class="campo"><label for="c-s-${esc(s.nome)}">Segredo: ${esc(s.nome)}</label><input class="form-control" type="password" autocomplete="new-password" id="c-s-${esc(s.nome)}" data-segredo="${esc(s.nome)}" placeholder="${s.definido ? 'Já cadastrado. Preencha só para trocar.' : 'Ainda não cadastrado'}"></div>`).join('')}
      <div class="pe"><button class="btn btn-primary" type="submit">Salvar conexão</button></div></form>${c.atualizado_em ? `<small>Alterada em ${esc(dataHora(c.atualizado_em))} por ${esc(c.atualizado_por)}.</small>` : ''}`;
    el.querySelector('form').onsubmit = seguro(async (e) => { e.preventDefault(); await api('/conexao', { api: a.id, empresa_id: id, base: $('c-base').value, segredos: Object.fromEntries([...el.querySelectorAll('[data-segredo]')].map(i => [i.dataset.segredo, i.value])) }); toast('Conexão salva.'); await conexao(a); });
  });

  // ── Cadastro ───────────────────────────────────────────────────────────────
  const VAZIA = { nome: '', objetivo: '', fornecedor: '', onde_usar: '', metodo: 'GET', caminho: '', formato: 'nenhum', cabecalhos: [], corpo: '', exemplo: {}, resposta_exemplo: '', sucesso: { campo: '', valor: '' }, leitura: true };
  function comoModelo(a) {
    if (a.cadastrada) return { ...a, nome: `${a.nome} (cópia)`, id: undefined };
    const exemplo = a.exemplos[0]?.corpo, caminho = a.endereco.replace(/(^|[^{])\{([\w]+)\}(?!\})/g, '$1{{$2}}');
    return { ...VAZIA, nome: a.nome, objetivo: a.objetivo, fornecedor: nomeForn(a), metodo: a.metodo, caminho, formato: a.metodo === 'GET' ? 'nenhum' : a.formato, cabecalhos: a.cabecalhos || [], corpo: a.modelo || (a.metodo !== 'GET' && exemplo ? bonito(exemplo) : ''), exemplo: a.modelo || a.metodo === 'GET' ? exemplo || {} : {}, resposta_exemplo: a.resposta ? bonito(a.resposta.corpo) : '', sucesso: a.sucesso || VAZIA.sucesso, leitura: a.leitura };
  }
  const escolherModelo = seguro(async () => {
    mostrar('form');
    const el = $('v-form');
    el.innerHTML = `<div class="cab-det"><h2>Nova API: por onde começar?</h2><button class="btn btn-ghost" type="button" id="cancelar">Cancelar</button></div><div class="bloco"><div class="modelos"><button type="button" data-m="json"><strong>Em branco, REST</strong><small>Envia ou recebe JSON. O caso mais comum.</small></button><button type="button" data-m="xml"><strong>Em branco, SOAP</strong><small>Envia XML, como o SoftExpert.</small></button><button type="button" data-m="get"><strong>Em branco, consulta</strong><small>Só busca dados, sem gravar.</small></button></div></div>
      <div class="bloco"><h2>A partir de uma que já existe</h2><div class="campo"><label for="m-lista">API do catálogo</label><select class="form-control" id="m-lista"><option value="">Escolha…</option>${D.FORNECEDORES.map(f => `<optgroup label="${esc(f.nome)}">${D.APIS.filter(a => a.fornecedor === f.id && !['SMTP', 'IMAP'].includes(a.metodo)).map(a => `<option value="${esc(a.id)}">${esc(a.nome)}</option>`).join('')}</optgroup>`).join('')}</select></div></div>
      <div class="bloco"><h2>Do IA Recruit (SE Flow API)</h2><div id="m-recruit">Carregando…</div></div>`;
    $('cancelar').onclick = () => ir('#catalogo');
    const branco = { json: { metodo: 'POST', formato: 'json', leitura: false, corpo: '{\n  "campo": "{{campo}}"\n}', exemplo: { campo: 'valor' }, cabecalhos: [{ nome: 'Authorization', valor: 'Bearer {{segredo.token}}' }] }, xml: { metodo: 'POST', formato: 'xml', leitura: false, corpo: '', cabecalhos: [{ nome: 'Authorization', valor: '{{segredo.chave}}' }, { nome: 'Content-Type', valor: 'text/xml; charset=utf-8' }] }, get: {} };
    el.querySelectorAll('[data-m]').forEach(b => { b.onclick = () => formulario(null, { ...VAZIA, ...branco[b.dataset.m] }); });
    $('m-lista').onchange = (e) => { const a = D.APIS.find(x => x.id === e.target.value); if (a) formulario(null, comoModelo(a)); };
    const alvo = $('m-recruit');
    if (!empresa()) { alvo.textContent = SEM_EMPRESA; return; }
    try {
      const { cadastros } = await api(`/recruit?empresa_id=${empresa()}`);
      alvo.innerHTML = cadastros.length ? `<p>Cadastros desta empresa. Copiar não muda nada no IA Recruit.</p><div class="modelos">${cadastros.map((c, i) => `<button type="button" data-r="${i}"><strong>${esc(c.nome)}</strong><small>${esc(c.descricao || c.modelo_nome || '')}${c.fluxos.length ? ` Fluxo: ${esc(c.fluxos.join(', '))}.` : ''} ${plural(c.campos.length, 'campo', 'campos')}.${c.ativo ? '' : ' Inativa.'}</small></button>`).join('')}</div>` : '<p>Esta empresa não tem cadastro no SE Flow API do IA Recruit.</p>';
      alvo.querySelectorAll('[data-r]').forEach(b => { b.onclick = () => { const c = cadastros[b.dataset.r]; formulario(null, { ...VAZIA, nome: c.nome, objetivo: c.descricao || '', fornecedor: 'SoftExpert', metodo: c.metodo, caminho: c.caminho, formato: 'xml', leitura: false, corpo: c.modelo, cabecalhos: c.cabecalhos.map(n => ({ nome: n, valor: /^authorization$/i.test(n) ? '{{segredo.chave}}' : /^content-type$/i.test(n) ? 'text/xml; charset=utf-8' : '' })), exemplo: c.exemplo, sucesso: { campo: 'Status', valor: 'SUCCESS' } }); }; });
    } catch (e) { alvo.textContent = e.message; }
  });

  function formulario(existente, modelo) {
    const d = existente || modelo;
    if (!d) { toast('API não encontrada.', true); return ir('#catalogo'); }
    mostrar('form');
    const el = $('v-form');
    const campo = (id, rotulo, controle, ajuda = '') => `<div class="campo" data-campo="${id}"><label for="f-${id}">${rotulo}</label>${controle}${ajuda ? `<small>${ajuda}</small>` : ''}<small class="erro" role="alert"></small></div>`;
    const opcoes = (l, v) => l.map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${t}</option>`).join('');
    el.innerHTML = `<div class="cab-det"><h2>${existente ? `Editar: ${esc(d.nome)}` : 'Nova API'}</h2><button class="btn btn-ghost" type="button" id="cancelar">Cancelar</button></div>
      ${existente?.situacao === 'ativa' ? '<p class="aviso atencao">Esta API está ativa. Ao salvar, os sistemas passam a usar a versão nova na hora.</p>' : ''}
      <form id="f" class="duas" autocomplete="off" novalidate><div>
        <div class="bloco"><h2>1. O que é</h2>
          ${campo('nome', 'Nome', `<input class="form-control" id="f-nome" maxlength="120" value="${esc(d.nome)}">`)}
          ${campo('objetivo', 'Para que serve', `<textarea class="form-control prosa" id="f-objetivo" rows="2">${esc(d.objetivo)}</textarea>`, 'Escreva para quem não conhece a integração.')}
          <div class="meio">${campo('fornecedor', 'De quem é', `<input class="form-control" id="f-fornecedor" list="l-forn" value="${esc(d.fornecedor)}"><datalist id="l-forn">${D.FORNECEDORES.map(f => `<option value="${esc(f.nome)}">`).join('')}</datalist>`)}${campo('onde_usar', 'Onde será usada', `<input class="form-control" id="f-onde_usar" value="${esc(d.onde_usar)}">`)}</div></div>
        <div class="bloco"><h2>2. A chamada</h2>
          <div class="linha">${campo('metodo', 'Método', `<select class="form-control" id="f-metodo">${opcoes(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(m => [m, m]), d.metodo)}</select>`)}${campo('caminho', 'Caminho', `<input class="form-control" id="f-caminho" value="${esc(d.caminho)}" placeholder="/v1/clientes/{{codigo}}">`, 'Só o que vem depois do servidor. O servidor é informado na conexão de cada empresa.')}${campo('formato', 'Corpo', `<select class="form-control" id="f-formato">${opcoes([['nenhum', 'Sem corpo'], ['json', 'JSON'], ['xml', 'XML']], d.formato)}</select>`)}</div>
          <div class="campo" data-campo="cabecalhos"><span class="rotulo">Cabeçalhos</span><div id="cabs"></div><button class="btn btn-ghost" type="button" id="add-cab">Adicionar cabeçalho</button><small>Para senha ou token, escreva {{segredo.nome}}.</small><small class="erro" role="alert"></small></div>
          ${campo('corpo', 'Modelo do corpo', `<textarea class="form-control" id="f-corpo" rows="14" spellcheck="false">${esc(d.corpo)}</textarea>`, 'Use {{nome}} no lugar do que muda.')}
          <label class="marcar"><input type="checkbox" id="f-leitura" ${d.leitura ? 'checked' : ''}><span><strong>Só consulta, não grava nada</strong><br>Desmarcado, a Central pede confirmação no teste e avisa quando a gravação ficar em dúvida.</span></label></div>
        <div class="bloco"><h2>3. Exemplo e resposta</h2>
          ${campo('exemplo', 'Dados de exemplo (JSON)', `<textarea class="form-control" id="f-exemplo" rows="6" spellcheck="false">${esc(bonito(d.exemplo))}</textarea>`, 'Use dados fictícios: ficam visíveis na documentação.')}
          <div class="meio">${campo('sucesso_campo', 'Campo que confirma o sucesso', `<input class="form-control" id="f-sucesso_campo" value="${esc(d.sucesso.campo)}" placeholder="Status">`, 'Opcional. No JSON, use ponto: dados.situacao.')}${campo('sucesso_valor', 'Valor esperado', `<input class="form-control" id="f-sucesso_valor" value="${esc(d.sucesso.valor)}" placeholder="SUCCESS">`)}</div>
          ${campo('resposta_exemplo', 'Resposta de exemplo', `<textarea class="form-control" id="f-resposta_exemplo" rows="6" spellcheck="false">${esc(d.resposta_exemplo)}</textarea>`)}</div>
        <div class="pe"><button class="btn btn-primary" type="submit">${existente ? 'Salvar' : 'Salvar rascunho'}</button></div>
      </div><div class="lateral"><div id="f-previa"></div></div></form>`;
    const cabs = $('cabs');
    const linhaCab = (h = { nome: '', valor: '' }) => { const l = document.createElement('div'); l.className = 'cab-linha'; l.innerHTML = `<input class="form-control" aria-label="Nome do cabeçalho" placeholder="Nome" value="${esc(h.nome)}"><input class="form-control" aria-label="Valor do cabeçalho" placeholder="Valor" value="${esc(h.valor)}"><button class="btn btn-ghost" type="button" aria-label="Remover cabeçalho" title="Remover cabeçalho">×</button>`; l.querySelector('button').onclick = () => { l.remove(); mudou(); }; cabs.append(l); };
    d.cabecalhos.forEach(linhaCab);
    $('add-cab').onclick = () => { linhaCab(); cabs.lastChild.querySelector('input').focus(); };
    const ler = () => {
      let exemplo; try { exemplo = JSON.parse($('f-exemplo').value || '{}'); } catch { throw Object.assign(new Error('Os dados de exemplo não são um JSON válido.'), { erros: { exemplo: 'JSON inválido.' } }); }
      const v = (n) => $(`f-${n}`).value;
      return { nome: v('nome'), objetivo: v('objetivo'), fornecedor: v('fornecedor'), onde_usar: v('onde_usar'), metodo: v('metodo'), caminho: v('caminho').trim(), formato: v('formato'), corpo: v('corpo'), exemplo, resposta_exemplo: v('resposta_exemplo'), sucesso: { campo: v('sucesso_campo'), valor: v('sucesso_valor') }, leitura: $('f-leitura').checked, cabecalhos: [...cabs.children].map(l => ({ nome: l.children[0].value.trim(), valor: l.children[1].value.trim() })).filter(h => h.nome || h.valor) };
    };
    let relogio, pedido = 0;
    const previa = async () => {
      const n = ++pedido, alvo = $('f-previa');
      if (!alvo) return;
      try {
        const def = ler(), p = await api('/previa', { definicao: def, dados: def.exemplo });
        if (n !== pedido || !alvo.isConnected) return;
        const faltam = p.faltando.filter(x => !x.startsWith('segredo.'));
        alvo.innerHTML = `${faltam.length ? `<p class="aviso atencao">Falta no exemplo: ${esc(faltam.join(', '))}</p>` : ''}${codigo('Como a chamada vai sair', `${p.metodo} ${p.url}\n${Object.entries(p.cabecalhos).map(([k, v]) => `${k}: ${v}`).join('\n')}${p.corpo ? `\n\n${p.corpo}` : ''}`)}`;
        ligarCopiar(alvo);
      } catch (e) { if (n === pedido) alvo.innerHTML = `<p class="aviso atencao">${esc(e.message)}</p>`; }
    };
    const ajustar = () => { const get = $('f-metodo').value === 'GET'; if (get) { $('f-formato').value = 'nenhum'; $('f-leitura').checked = true; } $('f-formato').disabled = $('f-leitura').disabled = get; el.querySelector('[data-campo="corpo"]').hidden = $('f-formato').value === 'nenhum'; };
    const mudou = () => { alterado = true; ajustar(); clearTimeout(relogio); relogio = setTimeout(previa, 450); };
    $('f').addEventListener('input', (e) => { const c = e.target.closest('.com-erro'); if (c) { c.classList.remove('com-erro'); c.querySelector('.erro').textContent = ''; } mudou(); }); $('f').addEventListener('change', mudou);
    $('cancelar').onclick = () => ir(existente ? `#api/${encodeURIComponent(d.id)}` : '#catalogo');
    $('f').onsubmit = async (e) => {
      e.preventDefault();
      const botao = e.submitter || el.querySelector('[type=submit]');
      el.querySelectorAll('.campo').forEach(c => { c.classList.remove('com-erro'); const x = c.querySelector('.erro'); if (x) x.textContent = ''; });
      botao.disabled = true;
      try {
        const a = await api('/salvar', { id: existente?.id, versao: existente?.versao, definicao: ler() });
        alterado = false; hashAtual = `#api/${encodeURIComponent(a.id)}`; history.replaceState(null, '', hashAtual);
        await carregar(); toast(existente ? 'API salva.' : 'Rascunho salvo. Agora cadastre a conexão e teste.');
      } catch (err) {
        for (const [k, m] of Object.entries(err.erros || {})) { const c = el.querySelector(`[data-campo="${k}"]`); if (c) { c.hidden = false; c.classList.add('com-erro'); c.querySelector('.erro').textContent = m; } }
        el.querySelector('.com-erro')?.scrollIntoView({ block: 'center' });
        toast(err.message, true); botao.disabled = false;
      }
    };
    ajustar(); previa();
  }

  // ── Início ─────────────────────────────────────────────────────────────────
  async function carregar() {
    const [dados, id] = await Promise.all([api('/dados'), descobrirEmpresa()]);
    D = dados; empresaAtual = D.empresas.find(e => e.id === id) || null;
    if (!$('sistema').options.length) $('sistema').innerHTML = `<option value="">Todos</option>${[...new Set(D.USOS.map(u => u.sistema))].sort((x, y) => x.localeCompare(y, 'pt-BR')).map(s => `<option>${esc(s)}</option>`).join('')}`;
    $('erro').hidden = true;
    rotear();
  }
  const iniciar = () => carregar().catch(e => { $('erro').textContent = e.message; $('erro').hidden = false; });
  try {
    const pai = window.parent !== window && window.parent.document.documentElement;
    if (pai) { const tema = () => { document.documentElement.dataset.theme = pai.dataset.theme || 'light'; }; tema(); new MutationObserver(tema).observe(pai, { attributes: true, attributeFilter: ['data-theme'] }); }
  } catch { /* fora do IAHub */ }
  document.querySelectorAll('[data-aba]').forEach(b => { b.onclick = () => ir(`#${b.dataset.aba}`); });
  $('btn-sistema').onclick = () => ir('#sistema/novo');
  $('btn-consulta').onclick = () => ir('#consulta/nova');
  $('btn-nova').onclick = () => ir('#nova');
  $('btn-atualizar').onclick = () => { if (podeSair()) { alterado = false; iniciar(); } };
  $('sistema').onchange = () => { if (!$('v-catalogo').hidden || !$('v-uso').hidden) rotear(); };
  window.addEventListener('hashchange', rotear);
  window.addEventListener('beforeunload', (e) => { if (alterado) e.preventDefault(); });
  iniciar();
})();
