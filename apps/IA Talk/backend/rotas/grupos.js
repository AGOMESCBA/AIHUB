'use strict';

// Grupos corporativos (§15): administração (rotina talk-canais) e o apoio da Central (talk-atendimento).
// Montado por rotas/canais.js. A empresa é sempre a da sessão; grupo de outra empresa = 404, como
// um id inexistente. Nada aqui conecta, desconecta ou troca sessão do WhatsApp, e nada lê conteúdo
// de mensagem para quem só administra: ler e enviar dependem de autorização no grupo.

const express = require('express');
const { erro } = require('../erros');
const auditoria = require('../repositorios/auditoria');
const { Contexto } = require('../repositorios/base');
const { ROTINAS } = require('../acesso/papeis');
const { exigirRotina, ipDe } = require('../acesso/middleware');
const grupos = require('../grupos-corporativos');
const atendimentoGrupo = require('../grupos/associacao-atendimento');
const { Atendimento } = require('../atendimento/servico');
const repoAtendimento = require('../atendimento/repositorio');

/**
 * @param {{db:object, empresasVinculaveis:(req:object)=>Array<{id:string,nome:string}>}} deps
 * `empresasVinculaveis`: as empresas que esta sessão pode administrar (mesma regra de Canais).
 */
function criarRotasGrupos({ db, empresasVinculaveis, supervisor = null }) {
  const r = express.Router();
  const atendimento = new Atendimento({ db });
  const acesso = req => Atendimento.acessoDe(req.contexto, req.rotinas);
  const conversaVisivel = (req, id) => atendimento.podeVer(acesso(req), repoAtendimento.buscarConversa(db, req.contexto.empresaId, id));
  const exigir = exigirRotina(ROTINAS.canais);
  const central = exigirRotina(ROTINAS.atendimento);

  // Sem a migration 17 o recurso não existe: responde como indisponível, sem tocar no banco.
  const modelo = (_req, _res, next) => (grupos.ativo(db) ? next() : next(erro('indisponivel', 'Grupos corporativos ainda não estão disponíveis neste servidor.')));
  const ctx = (req) => ({ empresaId: req.contexto.exigirEmpresa(), usuarioId: req.contexto.usuarioId });

  // Toda ação administrativa vai para a auditoria da empresa do grupo, com o antes → depois no resumo.
  function auditar(req, acao, alvoId, resumo, empresaId = req.contexto.empresaId) {
    if (!resumo) return;
    const contexto = empresaId === req.contexto.empresaId ? req.contexto
      : new Contexto({ empresaId, usuarioId: req.contexto.usuarioId, papel: req.contexto.papel, plataforma: req.contexto.plataforma });
    auditoria.registrar(db, contexto, { acao, alvoTipo: 'grupo', alvoId, resumo, ip: ipDe(req) });
  }

  /** Empresas que podem ser responsáveis por um grupo deste canal: administradas pela sessão E que usam o canal. */
  function empresasResponsaveis(req, canalId) {
    return empresasVinculaveis(req)
      .filter(e => !String(e.id).startsWith('hub:') && grupos.canalDaEmpresa(db, e.id, canalId))
      .map(e => ({ id: e.id, nome: e.nome, da_sessao: e.id === req.contexto.empresaId }));
  }

  // ── Grupos encontrados por um número ─────────────────────────────────────
  r.get('/canais/:id/grupos', exigir, modelo, async (req, res, next) => {
    try {
      const { empresaId } = ctx(req);
      const canal = grupos.canalDaEmpresa(db, empresaId, req.params.id);
      if (!canal || canal.empresa_dona_id !== empresaId) throw erro('nao_encontrado', 'Canal não encontrado.');
      // A leitura atualiza a descoberta pela sessão já conectada. Nunca inicia ou troca sessão.
      const descoberta = supervisor?.listarGrupos ? await supervisor.listarGrupos(req.params.id) : null;
      if (descoberta?.ok && Array.isArray(descoberta.grupos)) grupos.registrarDetectados(db, req.params.id, descoberta.grupos, { completa: true });
      const itens = grupos.listarDetectados(db, empresaId, req.params.id);
      res.json({ itens, empresas_responsaveis: empresasResponsaveis(req, req.params.id),
        descoberta: descoberta ? { ok: !!descoberta.ok, codigo: descoberta.codigo || null } : null });
    } catch (e) { next(e); }
  });

  // ── Grupos corporativos da empresa ───────────────────────────────────────
  r.get('/grupos', exigir, modelo, (req, res) => {
    const itens = grupos.listarDaEmpresa(db, ctx(req).empresaId);
    res.json({ itens, total: itens.length });
  });

  r.get('/grupos/:id', exigir, modelo, (req, res) => res.json(grupos.detalhe(db, ctx(req).empresaId, req.params.id)));

  r.get('/grupos/:id/participantes', exigir, modelo, (req, res) => {
    const itens = grupos.participantes(db, ctx(req).empresaId, req.params.id);
    res.json({ itens, total: itens.length });
  });

  r.get('/canais/:id/grupos/:grupoId/participantes-atuais', exigir, modelo, async (req, res, next) => {
    try {
      const { empresaId } = ctx(req);
      const canal = grupos.canalDaEmpresa(db, empresaId, req.params.id);
      if (!canal || canal.empresa_dona_id !== empresaId) throw erro('nao_encontrado', 'Canal não encontrado.');
      const grupo = grupos.detalhe(db, empresaId, req.params.grupoId);
      if (!grupo.canais.some(c => c.id === canal.id && c.participa)) throw erro('nao_encontrado', 'Grupo não encontrado neste canal.');
      const resultado = await supervisor?.listarParticipantesGrupo?.(canal.id, grupo.grupo_ref);
      if (!resultado?.ok || !Array.isArray(resultado.itens)) throw erro('indisponivel', 'Não foi possível consultar os participantes. Confira se o canal está conectado e tente novamente.');
      // Participantes do grupo NO WHATSAPP (quem está lá hoje). Não é a lista de quem lê ou envia pelo
      // IA Talk (grupo_autorizacoes): as duas são independentes (§15.3).
      const itens = resultado.itens;
      res.set('Cache-Control', 'no-store');
      res.json({ itens, origem: 'whatsapp', observacao: 'Participantes do grupo no WhatsApp. Quem lê e envia pelo IA Talk é definido em Autorizações.' });
    } catch (e) { next(e); }
  });

  // Cadastrar: empresa responsável = a da sessão, ou outra que a sessão administre e que use o canal.
  r.post('/grupos', exigir, modelo, (req, res) => {
    const base = ctx(req);
    const pedida = req.body?.empresa_id ? String(req.body.empresa_id) : base.empresaId;
    if (pedida !== base.empresaId) {
      // A sessão precisa enxergar o canal pela própria empresa antes de escolher outra responsável.
      if (!grupos.canalDaEmpresa(db, base.empresaId, req.body?.canal_id)) {
        throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { canal_id: 'Escolha um número desta empresa.' } });
      }
      if (!empresasResponsaveis(req, req.body?.canal_id).some(e => e.id === pedida)) {
        throw erro('requisicao_invalida', 'Confira os campos destacados.', { campos: { empresa_id: 'Escolha uma empresa que você administra e que usa este número.' } });
      }
    }
    const feito = grupos.cadastrar(db, { empresaId: pedida, usuarioId: base.usuarioId }, req.body || {});
    auditar(req, 'grupo.cadastrado', feito.grupo.id, feito.resumo, pedida);
    res.status(201).json({ ...feito.grupo, empresa_responsavel: pedida, da_sessao: pedida === base.empresaId });
  });

  r.put('/grupos/:id', exigir, modelo, (req, res) => {
    const feito = grupos.alterar(db, ctx(req), req.params.id, req.body || {});
    auditar(req, 'grupo.alterado', feito.grupo.id, feito.resumo);
    res.json(feito.grupo);
  });

  r.put('/grupos/:id/autorizacoes/:usuarioId', exigir, modelo, (req, res) => {
    const feito = grupos.autorizar(db, ctx(req), req.params.id, req.params.usuarioId, req.body || {});
    auditar(req, 'grupo.autorizacao_alterada', feito.grupo.id, feito.resumo);
    res.json(feito.grupo);
  });

  r.delete('/grupos/:id/autorizacoes/:usuarioId', exigir, modelo, (req, res) => {
    const feito = grupos.revogar(db, ctx(req), req.params.id, req.params.usuarioId);
    auditar(req, 'grupo.autorizacao_revogada', feito.grupo.id, feito.resumo);
    res.json(feito.grupo);
  });

  for (const [rota, situacao, acao] of [['ativar', 'ativa', 'grupo.ativado'], ['desativar', 'inativa', 'grupo.desativado']]) {
    r.post(`/grupos/:id/${rota}`, exigir, modelo, (req, res) => {
      const feito = grupos.definirSituacao(db, ctx(req), req.params.id, situacao);
      auditar(req, acao, feito.grupo.id, feito.resumo);
      res.json(feito.grupo);
    });
  }

  // Remove só a classificação: o histórico fica (mensagens, observações e participantes).
  r.delete('/grupos/:id/classificacao', exigir, modelo, (req, res) => {
    const feito = grupos.removerClassificacao(db, ctx(req), req.params.id);
    auditar(req, 'grupo.classificacao_removida', feito.grupo_id, feito.resumo);
    const { resumo, ...resto } = feito;
    res.json(resto);
  });

  // ── Central de Atendimento ────────────────────────────────────────────────
  r.get('/conversas/:id/grupo', central, modelo, (req, res) => {
    if (!conversaVisivel(req, req.params.id)) throw erro('nao_encontrado', 'Conversa não encontrada.');
    const dados = grupos.grupoDoAtendimento(db, ctx(req), req.params.id);
    if (dados.atendimentos) dados.atendimentos = dados.atendimentos.filter(a => conversaVisivel(req, a.id));
    res.json(dados);
  });

  r.post('/grupos/:id/atendimentos', central, modelo, (req, res) => {
    const feito = atendimentoGrupo.abrir(db, ctx(req), req.params.id, {
      participanteId: req.body?.participante_id, setorId: req.body?.setor_id, canalId: req.body?.canal_id,
    });
    auditar(req, 'grupo.atendimento_aberto', req.params.id,
      feito.estado === 'criado' ? `Atendimento ${feito.atendimentoId} aberto a partir do grupo.` : null);
    res.status(feito.estado === 'criado' ? 201 : 200).json({ atendimento_id: feito.atendimentoId, estado: feito.estado });
  });

  r.put('/grupos/:id/mensagens/:mensagemId/atendimento', central, modelo, (req, res) => {
    const atual = db.prepare('SELECT atendimento_id FROM conversa_mensagens WHERE id = ? AND conversa_whatsapp_id = ?').get(req.params.mensagemId, req.params.id);
    if ((atual?.atendimento_id && !conversaVisivel(req, atual.atendimento_id)) || (req.body?.atendimento_id && !conversaVisivel(req, req.body.atendimento_id)))
      throw erro('nao_encontrado', 'Conversa não encontrada.');
    const feito = grupos.corrigirAssociacao(db, ctx(req), req.params.id, req.params.mensagemId, req.body?.atendimento_id ?? null);
    auditar(req, 'grupo.associacao_corrigida', req.params.id, feito.resumo);
    const { resumo, ...resto } = feito;
    res.json(resto);
  });

  return r;
}

module.exports = { criarRotasGrupos };
