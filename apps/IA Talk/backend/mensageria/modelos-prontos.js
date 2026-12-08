'use strict';

// Modelos de mensagem prontos (mensageria, contratos §17.2) — J2A Consultoria.
// Catálogo que acompanha a publicação: a tela Modelos de mensagem oferece cada um para a empresa
// criar com um clique, escolhendo só o canal. Nada é gravado sozinho no banco (cada empresa tem os
// próprios canais e decide se quer usar). Depois de criado, é um modelo comum: pode ser editado.

const PRONTOS = Object.freeze([
  Object.freeze({
    codigo: 'msg_iaservice_noticia',
    nome: 'Notícia de sistema',
    descricao: 'Notícias e atualizações coletadas pelo IA Service para pessoas ou grupos autorizados.',
    texto: '📰 *NOVIDADE NO SEU SISTEMA*\n\n🔹 *Sistema:* {{sistema}}\n🌐 *Fonte:* {{fonte}}\n📅 *Publicado em:* {{data}}\n\n📌 *{{titulo}}*\n\nAcesse a publicação oficial para conferir os detalhes e documentos disponíveis:\n🔗 {{url}}\n\n_IA Service · Informação para sua equipe_',
    variaveis: Object.freeze([
      { nome: 'sistema', obrigatoria: true, se_vazia: 'remover_linha', descricao: 'Sistema relacionado à notícia.', exemplo: 'TOTVS Protheus' },
      { nome: 'fonte', obrigatoria: false, se_vazia: 'remover_linha', descricao: 'Nome da fonte que publicou a notícia.', exemplo: 'TOTVS Informa — Geral (RSS)' },
      { nome: 'data', obrigatoria: false, se_vazia: 'remover_linha', descricao: 'Data de publicação da notícia (opcional: sem ela, a linha não aparece).', exemplo: '08/12/2026' },
      { nome: 'titulo', obrigatoria: true, se_vazia: 'remover_linha', descricao: 'Título da notícia.', exemplo: 'Atualização de rotina fiscal' },
      { nome: 'url', obrigatoria: true, se_vazia: 'remover_linha', descricao: 'Endereço da publicação original.', exemplo: 'https://exemplo.com/noticia' },
    ].map(Object.freeze)),
  }),
  Object.freeze({
    codigo: 'msg_se_chamado',
    nome: 'Chamado do SoftExpert',
    descricao: 'Aviso de abertura, andamento ou retorno de chamado enviado pelo SoftExpert à pessoa ou ao grupo do cliente.',
    texto: '*Chamado:* {{chamado}}\n*Cliente:* {{cliente}}\n*Usuário:* {{usuario}}\n*Descrição:* {{descricao}}\n*Retorno:* {{retorno}}',
    variaveis: Object.freeze([
      { nome: 'chamado', obrigatoria: true, se_vazia: 'remover_linha', descricao: 'Número do chamado no SoftExpert.', exemplo: '36901' },
      { nome: 'cliente', obrigatoria: true, se_vazia: 'remover_linha', descricao: 'Nome do cliente.', exemplo: 'Empresa Exemplo' },
      { nome: 'usuario', obrigatoria: true, se_vazia: 'remover_linha', descricao: 'Nome do usuário que abriu o chamado.', exemplo: 'Maria Silva' },
      { nome: 'descricao', obrigatoria: true, se_vazia: 'remover_linha', descricao: 'Descrição resumida do chamado.', exemplo: 'Erro ao acessar o sistema' },
      { nome: 'retorno', obrigatoria: false, se_vazia: 'remover_linha', descricao: 'Retorno do atendente (opcional: sem ele, a linha não aparece).', exemplo: 'Acesso restabelecido.' },
    ].map(Object.freeze)),
  }),
]);

/** Modelo pronto pelo código, ou null. */
const pronto = (codigo) => PRONTOS.find(p => p.codigo === codigo) || null;

module.exports = { PRONTOS, pronto };
