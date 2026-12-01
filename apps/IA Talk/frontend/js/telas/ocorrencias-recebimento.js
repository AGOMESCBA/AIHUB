// IA Talk — Ocorrências de recebimento do canal (docs/contratos.md §16.1). J2A Consultoria.
// Aba "Recebimento" do detalhe do canal (canais.html): falhas de gravação, lacunas que o WhatsApp não
// devolve, anexos não guardados e respostas do celular não registradas, abertas ou resolvidas.
// Somente leitura, sem conteúdo de mensagem (a API nunca o devolve). Rotina talk-canais (a da API).
//
//   const tela = TalkOcorrenciasRecebimento.montar(raiz, { canal: { id, nome }, listar: (params) => TalkApi.get(...) });
//   tela.garantir();   // carrega na primeira vez que a aba é aberta
(function () {
  const { esc, dataHora, relativo } = window.TalkUI;
  const ico = (nome) => window.TalkIcones?.svg(nome) || '';

  // Tipo → rótulo, cor e o que significa para quem administra o número.
  const TIPOS = {
    falha_gravacao: { rotulo: 'Falha de gravação', cor: 'erro',
      texto: 'A mensagem chegou, mas não foi gravada. O IA Talk tenta de novo sozinho; enquanto estiver aberta, a recuperação começa antes dela.' },
    lacuna: { rotulo: 'Lacuna de recuperação', cor: 'aviso',
      texto: 'O WhatsApp não devolveu parte do histórico. O que está fora do que ele devolve não pode ser recuperado pelo IA Talk.' },
    midia_nao_guardada: { rotulo: 'Anexo não guardado', cor: 'aviso',
      texto: 'A mensagem foi gravada, mas o arquivo não. Na conversa ela aparece com o motivo; o conteúdo do arquivo não está no servidor.' },
    saida_nao_vinculada: { rotulo: 'Resposta do celular não registrada', cor: 'neutro',
      texto: 'Uma mensagem enviada pelo celular não pôde ser ligada com segurança a um atendimento do IA Talk. O conteúdo não foi gravado.' },
  };
  const MOTIVOS = {
    erro_banco: 'Erro ao gravar no banco do IA Talk.',
    sem_destino_duravel: 'Nem a fila de nova tentativa pôde ser gravada; a mensagem será procurada de novo quando o canal reconectar.',
    janela_excedida: 'Canal ou grupo sem receber por mais tempo do que o WhatsApp devolve.',
    limite_conversas: 'Mais de 200 conversas com mensagens não lidas na reconexão.',
    limite_por_conversa: 'Mais de 50 mensagens não lidas numa mesma conversa.',
    limite_mensagens: 'Mais de 1.000 mensagens no grupo desde o último recebimento.',
    falha_recuperacao: 'O WhatsApp não devolveu o histórico quando o canal reconectou.',
    acima_do_limite: 'Arquivo acima de 16 MB.',
    tipo_nao_suportado: 'Tipo de arquivo não aceito para guarda (segurança).',
    arquivo_vazio: 'O WhatsApp entregou o arquivo vazio.',
    download_falhou: 'O WhatsApp não entregou o arquivo.',
    tempo_esgotado: 'O download passou de 60 segundos.',
    erro_armazenamento: 'O servidor não conseguiu gravar o arquivo no disco.',
    decisao_pendente: 'Ainda havia decisão pendente com o IA Command para este contato.',
    sem_confirmacao_ia_command: 'O IA Command não confirmou que a pessoa está com o IA Talk (número compartilhado).',
  };
  const RESOLUCOES = {
    gravada: 'Gravada depois, por nova tentativa ou pela recuperação.',
    apagada: 'Encerrada pela limpeza manual (a mensagem foi apagada).',
    fora_da_janela: 'Fora do que o WhatsApp devolve: ficou registrada como lacuna.',
  };
  const ESCOPOS = { individual: 'Conversa individual', grupo: 'Grupo', canal: 'Número inteiro' };

  /**
   * Monta a seção na raiz informada.
   * @param {HTMLElement} raiz
   * @param {{ canal: { id: string, nome: string }, listar: (params: object) => Promise<{ itens: object[] }> }} ad
   * @returns {{ garantir: () => void, recarregar: () => Promise<void> }}
   */
  function montar(raiz, ad) {
    let carregou = false;
    raiz.innerHTML = `
      <div class="tlk-oco">
        <p class="form-hint">Problemas no recebimento do número <strong>${esc(ad.canal.nome)}</strong>, sem o conteúdo das mensagens. Use para saber o que pode faltar no histórico e por quê.</p>
        <details class="tlk-oco-limites">
          <summary>O que o IA Talk consegue recuperar do WhatsApp</summary>
          <ul>
            <li>Com o canal fora do ar, as conversas individuais voltam pelas mensagens <strong>não lidas</strong>, até 24 horas, 200 conversas e 50 mensagens por conversa.</li>
            <li>Conversas com atendimento aberto no IA Talk são revistas mesmo se alguém já leu no celular, incluindo as respostas feitas por lá.</li>
            <li>Grupos corporativos são revistos a partir do último recebimento, até 1.000 mensagens por grupo.</li>
            <li>Mensagens apagadas no WhatsApp, edições e o que o WhatsApp não devolve não podem ser recuperados. Isso aparece aqui como lacuna.</li>
          </ul>
        </details>
        <form class="filter-bar-row tlk-oco-filtros" id="oco-filtros" role="search">
          <label class="sr-only" for="oco-situacao">Situação</label>
          <select class="form-control" id="oco-situacao" name="situacao">
            <option value="abertas">Abertas</option>
            <option value="resolvidas">Resolvidas</option>
            <option value="todas">Todas</option>
          </select>
          <label class="sr-only" for="oco-tipo">Tipo</label>
          <select class="form-control" id="oco-tipo" name="tipo">
            <option value="">Todos os tipos</option>
            ${Object.entries(TIPOS).map(([v, t]) => `<option value="${v}">${esc(t.rotulo)}</option>`).join('')}
          </select>
          <button class="btn btn-ghost" type="button" id="oco-atualizar" title="Atualizar: consulta as ocorrências de novo" aria-label="Atualizar ocorrências">${ico('atualizar')} Atualizar</button>
        </form>
        <div id="oco-resultado" aria-live="polite"></div>
      </div>`;
    const $ = (sel) => raiz.querySelector(sel);

    function cartao(o) {
      const t = TIPOS[o.tipo] || { rotulo: o.tipo, cor: 'neutro', texto: '' };
      const quando = o.periodo_de || o.periodo_ate
        ? `Período: ${o.periodo_de ? dataHora(o.periodo_de) : 'início não informado'} até ${o.periodo_ate ? dataHora(o.periodo_ate) : 'agora'}`
        : o.mensagem_em ? `Mensagem de ${dataHora(o.mensagem_em)}` : '';
      const onde = [ESCOPOS[o.escopo] || o.escopo, o.grupo_nome ? `“${o.grupo_nome}”` : null].filter(Boolean).join(' · ');
      return `<li class="tlk-oco-item" data-ocorrencia="${esc(o.id)}" data-tipo="${esc(o.tipo)}" data-resolvida="${o.resolvida_em ? '1' : '0'}">
        <div class="tlk-oco-cab">
          <span class="tlk-pill tlk-pill--${t.cor}">${esc(t.rotulo)}</span>
          ${o.resolvida_em ? '<span class="tlk-pill tlk-pill--ok">Resolvida</span>' : '<span class="tlk-pill tlk-pill--neutro">Aberta</span>'}
          ${o.quantidade > 1 ? `<span class="tlk-oco-qtd">${esc(o.quantidade)} ocorrências</span>` : ''}
          <span class="tlk-oco-quando" title="${esc(dataHora(o.criada_em))}">${esc(relativo(o.criada_em))}</span>
        </div>
        <p class="tlk-oco-motivo"><strong>${esc(MOTIVOS[o.motivo] || o.detalhe || o.motivo)}</strong></p>
        ${o.detalhe && MOTIVOS[o.motivo] && !o.detalhe.startsWith(MOTIVOS[o.motivo].replace(/\.$/, '')) ? `<p class="tlk-oco-detalhe">${esc(o.detalhe)}</p>` : ''}
        <p class="tlk-oco-explica">${esc(t.texto)}</p>
        <div class="tlk-oco-meta">${[onde, quando].filter(Boolean).map(x => `<span>${esc(x)}</span>`).join('')}</div>
        ${o.resolvida_em ? `<p class="tlk-oco-resolucao">${ico('confirmar')} ${esc(RESOLUCOES[o.resolucao] || 'Resolvida.')} <span>${esc(dataHora(o.resolvida_em))}</span></p>` : ''}
      </li>`;
    }

    async function recarregar() {
      carregou = true;
      const caixa = $('#oco-resultado');
      window.TalkUI.estado(caixa, 'carregando', { titulo: 'Consultando ocorrências…' });
      try {
        const r = await ad.listar({ situacao: $('#oco-situacao').value, tipo: $('#oco-tipo').value || undefined });
        if (!r.itens.length) {
          const situacao = $('#oco-situacao').value;
          window.TalkUI.estado(caixa, 'vazio', { titulo: situacao === 'abertas' ? 'Nenhuma ocorrência aberta' : 'Nenhuma ocorrência',
            texto: situacao === 'abertas' ? 'Tudo o que este número recebeu e o WhatsApp devolveu foi gravado.' : 'Nada encontrado com estes filtros.' });
          return;
        }
        caixa.innerHTML = `<p class="tlk-oco-total">${r.itens.length} ocorrência(s)</p><ul class="tlk-oco-lista">${r.itens.map(cartao).join('')}</ul>`;
      } catch (err) {
        window.TalkUI.estadoDoErro(caixa, err, recarregar);
      }
    }

    $('#oco-situacao').addEventListener('change', recarregar);
    $('#oco-tipo').addEventListener('change', recarregar);
    $('#oco-atualizar').addEventListener('click', recarregar);
    return { garantir: () => { if (!carregou) recarregar(); }, recarregar };
  }

  window.TalkOcorrenciasRecebimento = { montar, TIPOS, MOTIVOS };
})();
