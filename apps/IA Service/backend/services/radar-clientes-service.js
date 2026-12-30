'use strict';

const { getDB } = require('../database');
const agente = require('./agente-local-service');

function erro(mensagem) { throw Object.assign(new Error(mensagem), { radar:true }); }
const normal = s => String(s || '').trim().toLowerCase();
const texto = s => String(s ?? '').trim();
const compartilhados = new Set(('gmail.com googlemail.com hotmail.com hotmail.com.br outlook.com outlook.com.br live.com msn.com yahoo.com yahoo.com.br icloud.com me.com proton.me protonmail.com bol.com.br terra.com.br uol.com.br ig.com.br globo.com globomail.com email-ssl.com.br').split(' '));
function dominio(email) {
  const partes = normal(email).split('@');
  if (partes.length !== 2 || !/^[^\s,;<>]+$/.test(partes[0])) return '';
  return '@'+partes[1];
}

async function buscar(empresa, fonte, termo, porCodigo = false, { aberturaRadar = false } = {}) {
  const q = texto(termo);
  if (porCodigo ? !/^\d{1,12}$/.test(q) : q.length < 3 || q.length > 100 || /[\x00-\x1f]/.test(q)) {
    erro('Informe o CDUSER ou pelo menos três caracteres do nome do cliente ou do solicitante.');
  }
  const sql = 'SELECT TOP 51 u.CDUSER, u.IDUSER, u.NMUSER, u.DSUSEREMAIL, u.IDPHONE, d.CDDEPARTMENT, d.IDDEPARTMENT, d.NMDEPARTMENT ' +
    (aberturaRadar ? ', cargo.NMPOSITION, cargo.IDPOSITION, CAST(d.CDDEPTOWNER AS int) AS AREA, superior.NMDEPARTMENT AS AREANOME ' : '') +
    'FROM ADUSER u JOIN ADUSERDEPTPOS p ON p.CDUSER=u.CDUSER ' +
    'JOIN ADDEPARTMENT d ON d.CDDEPARTMENT=p.CDDEPARTMENT ' +
    (aberturaRadar ? 'LEFT JOIN ADPOSITION cargo ON cargo.CDPOSITION=p.CDPOSITION ' +
      'LEFT JOIN ADDEPARTMENT superior ON superior.CDDEPARTMENT=d.CDDEPTOWNER ' : '') +
    'WHERE u.FGUSERENABLED=1 AND d.FGDEPTENABLED=1 AND ' +
    (porCodigo
      ? 'u.CDUSER=@termo'
      : '(u.NMUSER LIKE @termo OR d.NMDEPARTMENT LIKE @termo OR u.DSUSEREMAIL LIKE @termo)') +
    ' ORDER BY CASE WHEN d.CDDEPTOWNER IN (52,53) THEN 0 ELSE 1 END, CASE WHEN p.CDPOSITION IN (71,77) THEN 0 ELSE 1 END, CASE WHEN p.FGDEFAULTDEPTPOS=1 THEN 0 ELSE 1 END, d.NMDEPARTMENT,u.NMUSER,u.CDUSER';
  let rows;
  try {
    const termoLike = q.replace(/[\[%_]/g, c=>'['+c+']');
    rows = await agente.executarSelectNaFonte(empresa, fonte, { sql, params:{termo:porCodigo ? q : '%'+termoLike+'%'}, limit:51 });
  } catch { erro('Não foi possível consultar o SoftExpert. Verifique a conexão da fonte selecionada.'); }
  const porUsuario = new Map();
  const unicos = [];
  for (const r of rows) {
    const u = texto(r.CDUSER), d = texto(r.CDDEPARTMENT);
    if (!u) { unicos.push(r); continue; }
    const prev = porUsuario.get(u);
    if (!prev) { porUsuario.set(u, d); unicos.push(r); }
    // Mesmo usuário e departamento com outra posição: só na busca por código (a abertura confere o cargo).
    // Na busca por nome, uma linha por usuário (a mais bem classificada), sem repetição na lista.
    else if (prev === d && porCodigo) unicos.push(r);
  }
  return unicos.map(r => ({
    cduser:texto(r.CDUSER), iduser:texto(r.IDUSER), solicitante:texto(r.NMUSER), email:texto(r.DSUSEREMAIL),
    cddepartment:texto(r.CDDEPARTMENT), documento:texto(r.IDDEPARTMENT), cliente:texto(r.NMDEPARTMENT),
    telefone:texto(r.IDPHONE), // busca por nome também traz o telefone (destinatários de retorno, 23/12)
    ...(aberturaRadar ? (() => {
      const areaBruta = texto(r.AREA);
      const area = (areaBruta === '52' || areaBruta === '53') ? areaBruta : '53';
      const areaNome = (areaBruta === '52' || areaBruta === '53') ? texto(r.AREANOME) : 'SETOR PRIVADO';
      return { cargo:texto(r.NMPOSITION), funcao:texto(r.IDPOSITION), area, areaNome };
    })() : {})
  }));
}

function _lerDestinatariosWhatsapp(raw) {
  if (!raw) return [];
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(arr)) return [];
    const vistos = new Set();
    const out = [];
    for (const item of arr) {
      const nome = texto(item?.nome || item?.solicitante);
      const tel = texto(item?.telefone).replace(/\D/g, '');
      const cduser = texto(item?.cduser);
      const email = texto(item?.email).toLowerCase();
      if (!nome || tel.length < 10) continue;
      const chave = tel.slice(-8);
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      out.push({ nome, telefone: tel, ...(cduser ? { cduser } : {}), ...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? { email } : {}) });
    }
    return out;
  } catch { return []; }
}

function buscarVinculosPorCliente(empresa, fonte, termo) {
  const q = texto(termo).toLowerCase();
  if (!q) return [];
  const rows = getDB().prepare(`SELECT cddepartment, cliente, documento, cduser, iduser, solicitante, email, ambiente
    FROM radar_log_clientes
    WHERE empresa_id=? AND fonte_id=? AND ativo=1 AND (LOWER(cliente) LIKE ? OR documento LIKE ?)
    ORDER BY CASE WHEN ambiente='' THEN 0 ELSE 1 END, cliente, id`).all(empresa, fonte, `%${q}%`, `%${q}%`);
  const porDept = new Map();
  for (const r of rows) {
    if (!porDept.has(r.cddepartment)) porDept.set(r.cddepartment, r);
  }
  return [...porDept.values()];
}

function listar(empresa, fonte) {
  return getDB().prepare('SELECT * FROM radar_log_clientes WHERE empresa_id=? AND fonte_id=? ORDER BY cliente,remetente,ambiente')
    .all(empresa, fonte)
    .map(r => ({ ...r, destinatariosWhatsapp: _lerDestinatariosWhatsapp(r.destinatarios_whatsapp) }));
}

function destinatariosWhatsappDoCliente(empresa, fonte, { cddepartment } = {}) {
  const dept = texto(cddepartment);
  if (!dept) return [];
  const rows = getDB().prepare('SELECT destinatarios_whatsapp FROM radar_log_clientes WHERE empresa_id=? AND fonte_id=? AND cddepartment=? AND ativo=1')
    .all(empresa, fonte, dept);
  const vistos = new Set();
  const out = [];
  for (const r of rows) {
    for (const d of _lerDestinatariosWhatsapp(r.destinatarios_whatsapp)) {
      const chave = d.telefone.slice(-8);
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      out.push(d);
    }
  }
  return out;
}
function acompanhamento(empresa, fonte) {
  const registros = listar(empresa,fonte).map(c=>({...c,recebidos:0,ultimo:null}));
  if (!registros.length) return registros;
  const resolver = criarResolutor(registros);
  const mensagens = getDB().prepare(`SELECT m.remetente, COALESCE(m.recebido_em,m.processado_em) data,
    json_group_array(DISTINCT o.ambiente) ambientes_json FROM radar_log_emails m
    JOIN radar_log_anexos a ON a.email_id=m.id JOIN radar_log_ocorrencias o ON o.anexo_id=a.id
    WHERE m.empresa_id=? AND m.fonte_id=? GROUP BY m.id`).iterate(empresa,fonte);
  for (const m of mensagens) {
    for (const c of new Set(resolver(m))) {
      c.recebidos++;
      if (!c.ultimo || m.data > c.ultimo) c.ultimo=m.data;
    }
  }
  return registros;
}
function excluir(empresa, fonte, id, versao) {
  const r = getDB().prepare('DELETE FROM radar_log_clientes WHERE empresa_id=? AND fonte_id=? AND id=? AND versao=?')
    .run(empresa,fonte,id,versao);
  if (!r.changes) erro('Vínculo alterado ou indisponível. Atualize a lista.');
  return { ok:true };
}
async function salvar(empresa, fonte, id, dados) {
  const remetente = normal(dados.remetente), ambiente = normal(dados.ambiente);
  const porDominio = dados.tipo === 'dominio';
  if (porDominio) {
    const host = remetente.slice(1);
    if (!remetente.startsWith('@') || host.length > 253 || !/^[a-z]{2,63}$/.test(host.split('.').pop()) ||
        !host.includes('.') || host.split('.').some(p=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)) ||
        compartilhados.has(host) || /^[a-z]+\.br$/.test(host)) erro('Use um domínio corporativo exclusivo ou cadastre o e-mail exato.');
  } else if (remetente.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(remetente)) erro('Informe um único e-mail de origem.');
  if (ambiente.length > 128 || /[\x00-\x1f,;]/.test(ambiente)) erro('Informe um ambiente por vínculo.');
  const pessoas = await buscar(empresa,fonte,dados.cduser,true);
  const pessoa = pessoas[0];
  if (pessoas.length !== 1 || pessoa.cddepartment !== texto(dados.cddepartment) || pessoa.cduser !== texto(dados.cduser) ||
      !pessoa.cliente || !pessoa.cddepartment || !pessoa.iduser || !pessoa.solicitante) {
    erro('Solicitante indisponível ou empresa divergente. Consulte novamente o SoftExpert.');
  }
  if (porDominio && dados.ativo !== false && dominio(pessoa.email)!==remetente) {
    erro('O domínio deve coincidir com o e-mail do solicitante no SoftExpert. Para outro domínio, use o e-mail exato.');
  }
  const db = getDB();
  const ativo = dados.ativo === false ? 0 : 1;
  const extrasLista = Array.isArray(dados.destinatariosWhatsapp) ? _lerDestinatariosWhatsapp(dados.destinatariosWhatsapp) : [];
  const extrasJson = extrasLista.length ? JSON.stringify(extrasLista) : null;
  const campos = [remetente,ambiente,pessoa.cddepartment,pessoa.cliente,pessoa.documento,pessoa.cduser,pessoa.iduser,
    pessoa.solicitante,pessoa.email,ativo,extrasJson,empresa,fonte];
  return db.transaction(() => {
    const conflito = db.prepare("SELECT 1 FROM radar_log_clientes WHERE empresa_id=? AND fonte_id=? AND remetente=? AND id<>? AND (ambiente=? OR (ativo=1 AND ?=1 AND (ambiente='' OR ?='')))")
      .get(empresa,fonte,remetente,id || 0,ambiente,ativo,ambiente);
    if (conflito) erro('Este remetente já possui um vínculo coincidente. Para compartilhar o endereço, informe ambientes distintos.');
    if (id) {
      const r = db.prepare('UPDATE radar_log_clientes SET remetente=?, ambiente=?, cddepartment=?, cliente=?, documento=?, cduser=?, iduser=?, solicitante=?, email=?, ativo=?, destinatarios_whatsapp=?, versao=versao+1 WHERE empresa_id=? AND fonte_id=? AND id=? AND versao=?')
        .run(...campos,id,dados.versao);
      if (!r.changes) erro('Vínculo alterado ou indisponível. Atualize a lista.');
      return { id };
    }
    const r = db.prepare('INSERT INTO radar_log_clientes (remetente,ambiente,cddepartment,cliente,documento,cduser,iduser,solicitante,email,ativo,destinatarios_whatsapp,empresa_id,fonte_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...campos);
    return { id:r.lastInsertRowid };
  }).immediate();
}

// O remetente sugere o cadastro. Não autentica o cliente nem autoriza abertura automática.
function criarResolutor(registros) {
  const porEmail = new Map();
  const excecoes = new Map();
  for (const c of registros) {
    if (!porEmail.has(c.remetente)) porEmail.set(c.remetente, new Map());
    if (!c.ativo) continue;
    porEmail.get(c.remetente).set(c.ambiente,c);
    const host = dominio(c.remetente);
    if (host) {
      if (!excecoes.has(host)) excecoes.set(host,[]);
      excecoes.get(host).push(c);
    }
  }
  return m => {
    const email = normal(m.remetente), host = dominio(email);
    if (!host) return [];
    // Um endereço reservado, mesmo inativo, nunca herda a regra ampla.
    const exato = porEmail.has(email);
    const regras = porEmail.get(exato ? email : host);
    if (!regras?.size) return [];
    const ambientes = JSON.parse(m.ambientes_json || '[]');
    const escolhas = ambientes.map(a => regras.get(normal(a)) || regras.get(''));
    const c = escolhas[0];
    if (!c || !escolhas.every(i=>i && i.cddepartment===c.cddepartment && i.cduser===c.cduser)) return [];
    if (!exato && excecoes.get(host)?.some(i=>i.cddepartment!==c.cddepartment &&
        ambientes.some(a=>!a || !i.ambiente || normal(a)===i.ambiente))) return [];
    return escolhas;
  };
}
function associar(empresa, fonte, emails) {
  const resolver = criarResolutor(listar(empresa,fonte));
  for (const m of emails) {
    const [c] = resolver(m);
    if (c) {
      m.identificacao = c.remetente.startsWith('@') ? 'Domínio' : 'E-mail exato';
      m.cliente = c.cliente;
      m.cddepartment = c.cddepartment;
      m.solicitante = c.solicitante;
      m.cduser = c.cduser;
      m.iduser = c.iduser;
      m.emailSolicitante = c.email;
      m.documento = c.documento;
    }
  }
  return emails;
}

async function catalogoProtheus(empresa, fonte, { triagemWhatsapp = false } = {}) {
  // O catálogo manual mantém o filtro histórico. A triagem também precisa classificar customizações.
  const filtroManual = triagemWhatsapp ? '' : " AND s.IDLEVEL NOT IN ('FSW')";
  const consultar = sql => agente.executarSelectNaFonte(empresa,fonte,{sql,params:{},limit:501});
  let servicos, modulos;
  try {
    servicos = await consultar(`SELECT TOP 501 s.OID AS OIDSERVICO,s.SERVICO AS SERVICOS,l.CDLEVEL,
      l.IDLEVEL AS IDSLA,l.QTRESOLUTIONTIME AS MINUTOS,l.FGRESOLUTIONUNIT AS UNIDADE
      FROM DYNSERVICOS s LEFT JOIN GNSLALEVEL l ON l.CDLEVEL=s.CDLEVEL AND l.CDSLA=s.CDSLA AND l.IDLEVEL=s.IDLEVEL
      WHERE s.FGENABLED=1 AND s.PRODUTO='Protheus'${filtroManual} ORDER BY s.SERVICO,s.OID`);
    modulos = await consultar(`SELECT TOP 501 t.MODULO AS MD,t.FAMILIA,r.IDROLE AS PAPELFUNCIONAL
      FROM DYNITSM01 t LEFT JOIN ADROLE r ON r.IDROLE=t.FAMILIA
      WHERE t.FGENABLED=1 AND t.PRODUTO='Protheus' ORDER BY t.MODULO,t.FAMILIA`);
  } catch { erro('Não foi possível consultar o catálogo do Protheus na fonte selecionada.'); }
  if ([servicos,modulos].some(itens=>!itens.length || itens.length>500)) erro('Catálogo vazio ou acima do limite de consulta.');
  return {
    servicos:servicos.map(s=>({
      oid:texto(s.OIDSERVICO), nome:texto(s.SERVICOS), nivel:texto(s.CDLEVEL), sla:texto(s.IDSLA),
      horas:Number(s.UNIDADE)===1 && Number(s.MINUTOS)>0 ? Number(s.MINUTOS)/60 : null
    })),
    modulos:modulos.map(m=>({nome:texto(m.MD),familia:texto(m.FAMILIA),papel:texto(m.PAPELFUNCIONAL)}))
  };
}

// Módulos e serviços do produto SoftExpert (DYNITSM01 + DYNSERVICOS): FAMILIA e papel funcional vêm vazios no cadastro.
async function modulosSoftexpert(empresa, fonte) {
  const consultar = sql => agente.executarSelectNaFonte(empresa,fonte,{sql,params:{},limit:501});
  let servicos, modulos;
  try {
    servicos = await consultar(`SELECT TOP 501 s.OID AS OIDSERVICO,s.SERVICO AS SERVICOS,l.CDLEVEL,
      l.IDLEVEL AS IDSLA,l.QTRESOLUTIONTIME AS MINUTOS,l.FGRESOLUTIONUNIT AS UNIDADE
      FROM DYNSERVICOS s LEFT JOIN GNSLALEVEL l ON l.CDLEVEL=s.CDLEVEL AND l.CDSLA=s.CDSLA AND l.IDLEVEL=s.IDLEVEL
      WHERE s.FGENABLED=1 AND s.PRODUTO='SoftExpert' ORDER BY s.SERVICO,s.OID`);
    modulos = await consultar(`SELECT TOP 501 t.MODULO AS MD,t.FAMILIA
      FROM DYNITSM01 t WHERE t.FGENABLED=1 AND t.PRODUTO='SoftExpert' ORDER BY t.MODULO`);
  } catch { erro('Não foi possível consultar o catálogo do SoftExpert na fonte selecionada.'); }
  if (!modulos.length || modulos.length>500 || servicos.length>500) erro('Catálogo de módulos do SoftExpert vazio ou acima do limite de consulta.');
  return {
    servicos:servicos.map(s=>({
      oid:texto(s.OIDSERVICO), nome:texto(s.SERVICOS), nivel:texto(s.CDLEVEL), sla:texto(s.IDSLA),
      horas:Number(s.UNIDADE)===1 && Number(s.MINUTOS)>0 ? Number(s.MINUTOS)/60 : null
    })),
    modulos:modulos.map(m=>({nome:texto(m.MD),familia:texto(m.FAMILIA)}))
  };
}

// Serviço escolhido pela regra automática (pode ser FSW, fora da lista manual). Ativo e do produto.
async function servicoPorOid(empresa, fonte, oid, produto = 'Protheus') {
  let linhas;
  try {
    linhas = await agente.executarSelectNaFonte(empresa,fonte,{ sql:`SELECT TOP 2 s.OID AS OIDSERVICO,s.SERVICO AS SERVICOS,l.CDLEVEL,
      l.IDLEVEL AS IDSLA,l.QTRESOLUTIONTIME AS MINUTOS,l.FGRESOLUTIONUNIT AS UNIDADE
      FROM DYNSERVICOS s LEFT JOIN GNSLALEVEL l ON l.CDLEVEL=s.CDLEVEL AND l.CDSLA=s.CDSLA AND l.IDLEVEL=s.IDLEVEL
      WHERE s.OID=@oid AND s.FGENABLED=1 AND s.PRODUTO=@produto`, params:{ oid, produto }, limit:2 });
  } catch { erro('Não foi possível consultar o serviço do chamado no SoftExpert.'); }
  if (linhas.length !== 1) return null;
  const s = linhas[0];
  return { oid:texto(s.OIDSERVICO), nome:texto(s.SERVICOS), nivel:texto(s.CDLEVEL), sla:texto(s.IDSLA),
    horas:Number(s.UNIDADE)===1 && Number(s.MINUTOS)>0 ? Number(s.MINUTOS)/60 : null };
}

// 24/12 (consultor pelo WhatsApp): busca sem acento e por palavra. O banco do SoftExpert é
// Latin1_General_CI_AS (diferencia acento); cada palavra do termo vira um LIKE próprio com COLLATE _CI_AI,
// então "joao domingos", "Domingos João" e "J2A EMPRESA" acham "João Domingos" / "J2A EMPRESA".
const CI_AI = ' COLLATE Latin1_General_CI_AI';
const semAcento = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const escLike = v => v.replace(/[\[%_]/g, ch => '[' + ch + ']');
function palavrasBusca(termo) {
  const t = texto(termo);
  if (t.length > 100 || /[\x00-\x1f]/.test(t)) return [];
  return [...new Set(semAcento(t).split(/\s+/).filter(p => p.length >= 2))].slice(0, 5);
}
// 29/12 (produção, J2A): o áudio escreve "Murilo" e o cadastro é "Murillo". Quando a busca de sempre não acha
// ninguém, procura de novo pelo som do nome: letra dobrada vale uma (ll=l), th=t, ph=f, y=i, k=c, w=v e o "h"
// do começo não conta. O SQL só traz candidatos com as letras firmes do nome, na ordem (sem REPLACE, que o
// Agente Local pode recusar), e a conferência pelo som é feita aqui. J2A Consultoria.
const som = s => semAcento(s).toLowerCase().replace(/^h/, '').replace(/ph/g, 'f').replace(/th/g, 't')
  .replace(/lh/g, 'i').replace(/y/g, 'i').replace(/w/g, 'v').replace(/k/g, 'c').replace(/([a-z])\1+/g, '$1');
const padraoSom = p => {
  const letras = som(p).split('').filter(ch => /[a-z0-9]/.test(ch) && !'cifvth'.includes(ch));
  return letras.length >= 2 ? '%' + letras.join('%') + '%' : null;
};
const somBate = (textoCadastro, palavra) => semAcento(textoCadastro).split(/[^A-Za-z0-9]+/).filter(Boolean)
  .some(x => som(x).includes(som(palavra)));
const LIMITE_SOM = 200;
function condicaoPalavras(prefixo, palavras, colunas, params, porSom = false) {
  return palavras.map((p, i) => {
    const k = prefixo + i;
    params[k] = porSom ? padraoSom(p) : '%' + escLike(p) + '%';
    return '(' + colunas.map(c => c + CI_AI + ' LIKE @' + k).join(' OR ') + ')';
  }).join(' AND ');
}

function _mapearUsuario(r, aberturaRadar) {
  return {
    cduser: texto(r.CDUSER), iduser: texto(r.IDUSER), solicitante: texto(r.NMUSER), email: texto(r.DSUSEREMAIL),
    cddepartment: texto(r.CDDEPARTMENT), documento: texto(r.IDDEPARTMENT), cliente: texto(r.NMDEPARTMENT),
    telefone: texto(r.IDPHONE),
    ...(aberturaRadar ? (() => {
      const areaBruta = texto(r.AREA);
      const area = (areaBruta === '52' || areaBruta === '53') ? areaBruta : '53';
      const areaNome = (areaBruta === '52' || areaBruta === '53') ? texto(r.AREANOME) : 'SETOR PRIVADO';
      return { cargo: texto(r.NMPOSITION), funcao: texto(r.IDPOSITION), area, areaNome };
    })() : {})
  };
}

// Usuários ativos de departamentos ativos: por cliente (palavras), por departamento (código) e/ou por
// usuário (palavras). Uma linha por usuário em cada departamento.
async function _buscarUsuarios(empresa, fonte, { cliente = null, cddepartment = null, usuario = null, aberturaRadar = true, limite = 20, porSom = false }) {
  if (porSom && [...(cliente || []), ...(usuario || [])].some(p => !padraoSom(p))) return [];
  const params = {};
  const filtros = ['u.FGUSERENABLED=1', 'd.FGDEPTENABLED=1'];
  if (cliente) filtros.push(condicaoPalavras('c', cliente, ['d.NMDEPARTMENT', 'd.IDDEPARTMENT'], params, porSom));
  if (cddepartment) { filtros.push('d.CDDEPARTMENT=@dept'); params.dept = cddepartment; }
  else filtros.push('d.CDDEPTOWNER IN (52,53)');
  // Pelo som, só o nome conta (o e-mail não se fala).
  if (usuario) filtros.push(condicaoPalavras('u', usuario, porSom ? ['u.NMUSER'] : ['u.NMUSER', 'u.DSUSEREMAIL'], params, porSom));
  // Quem tem as palavras no nome vem primeiro; o e-mail só conta quando nenhum nome bate (teste real 24/12:
  // "edson" trazia "Henrique Borges" pelo e-mail).
  const nomeBate = usuario ? usuario.map((_, i) => 'u.NMUSER' + CI_AI + ' LIKE @u' + i).join(' AND ') : '';
  const top = (porSom ? LIMITE_SOM : limite) + 1;
  const sql = `SELECT TOP ${top} u.CDUSER, u.IDUSER, u.NMUSER, u.DSUSEREMAIL, u.IDPHONE, d.CDDEPARTMENT, d.IDDEPARTMENT, d.NMDEPARTMENT ` +
    (aberturaRadar ? ', cargo.NMPOSITION, cargo.IDPOSITION, CAST(d.CDDEPTOWNER AS int) AS AREA, superior.NMDEPARTMENT AS AREANOME ' : '') +
    'FROM ADUSER u JOIN ADUSERDEPTPOS p ON p.CDUSER=u.CDUSER ' +
    'JOIN ADDEPARTMENT d ON d.CDDEPARTMENT=p.CDDEPARTMENT ' +
    (aberturaRadar ? 'LEFT JOIN ADPOSITION cargo ON cargo.CDPOSITION=p.CDPOSITION ' +
      'LEFT JOIN ADDEPARTMENT superior ON superior.CDDEPARTMENT=d.CDDEPTOWNER ' : '') +
    'WHERE ' + filtros.join(' AND ') + ' ' +
    'ORDER BY ' + (nomeBate ? 'CASE WHEN ' + nomeBate + ' THEN 0 ELSE 1 END, ' : '') + 'd.NMDEPARTMENT,u.NMUSER,u.CDUSER';
  let rows;
  try {
    rows = await agente.executarSelectNaFonte(empresa, fonte, { sql, params, limit: top });
  } catch { erro('Não foi possível consultar o SoftExpert. Verifique a conexão da fonte selecionada.'); }
  const vistos = new Set();
  const unicos = [];
  for (const r of rows || []) {
    const chave = texto(r.CDUSER) + '|' + texto(r.CDDEPARTMENT);
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    unicos.push(_mapearUsuario(r, aberturaRadar));
  }
  if (porSom) {
    return unicos.filter(x => (usuario || []).every(p => somBate(x.solicitante, p)) &&
      (cliente || []).every(p => somBate(x.cliente, p) || somBate(x.documento, p))).slice(0, limite + 1);
  }
  if (usuario) {
    const palavras = usuario.map(p => p.toLowerCase());
    const peloNome = unicos.filter(x => { const n = semAcento(x.solicitante).toLowerCase(); return palavras.every(p => n.includes(p)); });
    if (peloNome.length) return peloNome;
  }
  return unicos;
}

async function buscarPorClienteEUsuario(empresa, fonte, cliente, usuario, { aberturaRadar = true } = {}) {
  const c = palavrasBusca(cliente), u = palavrasBusca(usuario);
  if (!c.length || !u.length) erro('Informe pelo menos dois caracteres do nome do cliente e do usuário.');
  const achados = await _buscarUsuarios(empresa, fonte, { cliente: c, usuario: u, aberturaRadar });
  return achados.length ? achados : _buscarUsuarios(empresa, fonte, { cliente: c, usuario: u, aberturaRadar, porSom: true });
}

// Clientes (departamentos ativos com pelo menos um usuário ativo) cujo nome ou documento tem todas as palavras.
async function buscarDepartamentos(empresa, fonte, termo, { limite = 20, porSom = false } = {}) {
  const palavras = palavrasBusca(termo);
  if (!palavras.length) erro('Informe pelo menos dois caracteres do nome do cliente.');
  if (porSom && palavras.some(p => !padraoSom(p))) return [];
  const params = {};
  const top = (porSom ? LIMITE_SOM : limite) + 1;
  const sql = `SELECT TOP ${top} d.CDDEPARTMENT, d.IDDEPARTMENT, d.NMDEPARTMENT, COUNT(DISTINCT u.CDUSER) AS USUARIOS ` +
    'FROM ADDEPARTMENT d JOIN ADUSERDEPTPOS p ON p.CDDEPARTMENT=d.CDDEPARTMENT ' +
    'JOIN ADUSER u ON u.CDUSER=p.CDUSER ' +
    'WHERE d.FGDEPTENABLED=1 AND u.FGUSERENABLED=1 AND d.CDDEPTOWNER IN (52,53) AND ' + condicaoPalavras('c', palavras, ['d.NMDEPARTMENT', 'd.IDDEPARTMENT'], params, porSom) + ' ' +
    'GROUP BY d.CDDEPARTMENT, d.IDDEPARTMENT, d.NMDEPARTMENT ORDER BY d.NMDEPARTMENT, d.CDDEPARTMENT';
  let rows;
  try {
    rows = await agente.executarSelectNaFonte(empresa, fonte, { sql, params, limit: top });
  } catch { erro('Não foi possível consultar o SoftExpert. Verifique a conexão da fonte selecionada.'); }
  const deps = (rows || []).map(r => ({
    cddepartment: texto(r.CDDEPARTMENT), documento: texto(r.IDDEPARTMENT), cliente: texto(r.NMDEPARTMENT),
    usuarios: Number(r.USUARIOS) || 0,
  }));
  if (porSom) return deps.filter(d => palavras.every(p => somBate(d.cliente, p) || somBate(d.documento, p))).slice(0, limite + 1);
  // Nenhum cliente com essas letras: procura de novo pelo som do nome (29/12).
  return deps.length ? deps : buscarDepartamentos(empresa, fonte, termo, { limite, porSom: true });
}

// Usuários de um cliente já escolhido; sem termo, todos (para escolher direto quando há um só).
async function buscarUsuariosDoDepartamento(empresa, fonte, cddepartment, termo = '', { aberturaRadar = true } = {}) {
  const dept = texto(cddepartment);
  if (!/^\d{1,12}$/.test(dept)) erro('Cliente inválido.');
  const u = texto(termo) ? palavrasBusca(termo) : null;
  if (u && !u.length) erro('Informe pelo menos dois caracteres do nome do usuário.');
  const achados = await _buscarUsuarios(empresa, fonte, { cddepartment: dept, usuario: u, aberturaRadar });
  return achados.length || !u ? achados : _buscarUsuarios(empresa, fonte, { cddepartment: dept, usuario: u, aberturaRadar, porSom: true });
}

// Usuário em todos os clientes (quando não está no cliente informado).
// comParecidos: junta os de nome com o mesmo som mesmo quando a busca de sempre achou (para só seguir direto
// quando houver uma pessoa só: "Murilo Antunes" achado letra a letra não esconde o "Murillo Carvalho").
async function buscarUsuarioEmTodos(empresa, fonte, termo, { aberturaRadar = true, comParecidos = false } = {}) {
  const u = palavrasBusca(termo);
  if (!u.length) erro('Informe pelo menos dois caracteres do nome do usuário.');
  const achados = await _buscarUsuarios(empresa, fonte, { usuario: u, aberturaRadar, limite: 10 });
  if (achados.length && !comParecidos) return achados;
  const parecidos = await _buscarUsuarios(empresa, fonte, { usuario: u, aberturaRadar, limite: 10, porSom: true });
  const chave = p => p.cduser + '|' + p.cddepartment;
  const vistos = new Set(achados.map(chave));
  return [...achados, ...parecidos.filter(p => !vistos.has(chave(p)))];
}

async function departamentoPorCodigo(empresa, fonte, cddepartment) {
  const dept = texto(cddepartment);
  if (!/^\d{1,12}$/.test(dept)) return null;
  const sql = 'SELECT TOP 1 d.CDDEPARTMENT, d.IDDEPARTMENT, d.NMDEPARTMENT, CAST(d.CDDEPTOWNER AS int) AS AREA ' +
    'FROM ADDEPARTMENT d WHERE d.FGDEPTENABLED=1 AND d.CDDEPARTMENT=@dept';
  const rows = await agente.executarSelectNaFonte(empresa, fonte, { sql, params: { dept }, limit: 1 }).catch(() => []);
  const r = rows?.[0];
  if (!r) return null;
  const areaBruta = texto(r.AREA);
  return {
    cddepartment: texto(r.CDDEPARTMENT),
    documento: texto(r.IDDEPARTMENT),
    cliente: texto(r.NMDEPARTMENT),
    area: (areaBruta === '52' || areaBruta === '53') ? areaBruta : '53'
  };
}

module.exports = { buscar, buscarPorClienteEUsuario, buscarDepartamentos, buscarUsuariosDoDepartamento, buscarUsuarioEmTodos, departamentoPorCodigo, palavrasBusca, buscarVinculosPorCliente, listar, acompanhamento, salvar, excluir, associar, catalogoProtheus, modulosSoftexpert, servicoPorOid, destinatariosWhatsappDoCliente };
