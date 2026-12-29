'use strict';

// Serviço interno. Identificadores de contato e telefone vêm do evento assinado,
// nunca de uma mensagem digitada ou de um vínculo técnico do Radar.
const crypto = require('node:crypto');
const { getDB } = require('../database');
const fontes = require('../repositories/agente-local-repository');
const agente = require('./agente-local-service');
const clientes = require('./radar-clientes-service');
const correio = require('./radar-email-service');
const fila = require('./jaade-talk-fila');
const minuto = 60000;
const CACHE_IDENTIFICAR_MS = 5 * minuto;
const _cacheIdentificar = new Map();
const _cacheTel = new Map();
const pendente = () => ({status:'verificacao_necessaria'});
const normal = v => String(v||'').trim().toLowerCase();
function marca(...partes) {
  const chave=process.env.SVC_DATA_CRYPTO_KEY;
  if (!chave || chave.length<32) throw new Error('Chave de proteção de contatos indisponível.');
  return crypto.createHmac('sha256',chave).update(JSON.stringify(['jaade-contato-v1',...partes])).digest('hex');
}

function escopo(ctx) {
  const {empresa,fonte,aplicacao,canal,contato,telefone}=ctx;
  const cfg=fila.configuracao(empresa);
  if (!cfg || cfg.aplicacao!==aplicacao || cfg.canal!==canal || !fonte ||
      typeof telefone!=='string' || !/^\+?[1-9]\d{9,14}$/.test(telefone) ||
      typeof contato!=='string' || !/^[\w-]{1,110}$/.test(contato)) return null;
  const origem=fontes.getFonte(empresa,fonte);
  if (!origem?.ativo || String(origem.sistemaOrigem||'').toLowerCase()!=='softexpert') return null;
  return [empresa,fonte,marca(empresa,fonte,aplicacao,canal,contato,telefone.replace(/^\+/,''))];
}

const filtro='empresa=? AND fonte=? AND contato=?';
function buscar(chave) {
  return getDB().prepare('SELECT * FROM jaade_talk_contatos WHERE '+filtro).get(...chave);
}

function mascararEmail(email) {
  const [local, dom] = normal(email).split('@');
  if (!local || !dom) return '';
  const visivel = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visivel}***@${dom}`;
}

function normalizarDigitosTel(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  if (d.startsWith('0') && d.length >= 11) d = d.slice(1);
  return d;
}

async function localizarPorTelefone(empresa, fonte, telefone) {
  const semDdi = normalizarDigitosTel(telefone);
  if (semDdi.length < 10) return [];
  const ddd = semDdi.slice(0, 2);
  const ultimos8 = semDdi.slice(-8);
  if (/^0+$/.test(ultimos8)) return [];
  const cacheKey = `${empresa}:${fonte}:${ddd}${ultimos8}`;
  const cached = _cacheTel.get(cacheKey);
  if (cached && cached.ate > Date.now()) return cached.rows;
  const sql = "SELECT TOP 20 CDUSER, DSUSEREMAIL, IDPHONE FROM ADUSER WHERE FGUSERENABLED=1 AND DSUSEREMAIL IS NOT NULL " +
    "AND IDPHONE LIKE @tel";
  const rows = await agente.executarSelectNaFonte(empresa, fonte, { sql, params: { tel: `%${ddd}%${ultimos8.slice(-4)}%` }, limit: 20 });
  const filtradas = rows.filter(r => {
    const d = normalizarDigitosTel(r.IDPHONE);
    return d.length >= 10 && d.slice(0, 2) === ddd && d.slice(-8) === ultimos8;
  });
  _cacheTel.set(cacheKey, { ate: Date.now() + CACHE_IDENTIFICAR_MS, rows: filtradas });
  if (_cacheTel.size > 500) _cacheTel.delete(_cacheTel.keys().next().value);
  return filtradas;
}

// O nome só restringe a busca. A posse do e-mail continua obrigatória.
async function localizar(empresa,fonte,email,cliente) {
  const sql=cliente
    ? 'SELECT TOP 2 u.CDUSER FROM ADUSER u JOIN ADUSERDEPTPOS p ON p.CDUSER=u.CDUSER AND p.FGDEFAULTDEPTPOS=1 '+
      'JOIN ADDEPARTMENT d ON d.CDDEPARTMENT=p.CDDEPARTMENT WHERE u.FGUSERENABLED=1 AND u.DSUSEREMAIL=@email AND d.NMDEPARTMENT=@cliente'
    : 'SELECT TOP 2 CDUSER FROM ADUSER WHERE FGUSERENABLED=1 AND DSUSEREMAIL=@email';
  return agente.executarSelectNaFonte(empresa,fonte,{sql,params:cliente?{email,cliente}:{email},limit:2});
}

async function solicitar(ctx,endereco,cliente='') {
  const chave=escopo(ctx), email=normal(endereco);
  if (!chave || email.length>254 || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,63}$/.test(email)) return pendente();
  const [empresa,fonte,contato]=chave;
  const db=getDB(), hash=marca(empresa,fonte,email);
  const limitado=()=>db.prepare(`SELECT 1 FROM jaade_talk_contatos WHERE empresa=? AND fonte=?
    AND (contato=? OR email_hash=?) AND criado>?`).get(...chave,hash,Date.now()-minuto);
  if (limitado()) return pendente();
  const rows=await localizar(empresa,fonte,email,cliente);
  if (rows.length!==1) return pendente();
  const pessoas=await clientes.buscar(empresa,fonte,rows[0].CDUSER,true);
  const p=pessoas[0];
  if (pessoas.length!==1 || !p.cddepartment || !p.cduser || !p.iduser || normal(p.email)!==email ||
      (cliente && normal(p.cliente)!==normal(cliente)) ||
      !escopo(ctx) || limitado()) return pendente();
  const codigo=String(crypto.randomInt(100000,1000000));
  const agora=Date.now(), desafio=marca(...chave,agora,codigo);
  const criado=db.transaction(()=>{
    if (limitado()) return false;
    db.prepare(`INSERT INTO jaade_talk_contatos
      (empresa,fonte,contato,departamento,usuario,email_hash,desafio,tentativas,criado,expira)
      VALUES (?,?,?,?,?,?,?,0,?,?) ON CONFLICT(empresa,fonte,contato) DO UPDATE SET
      departamento=excluded.departamento,usuario=excluded.usuario,email_hash=excluded.email_hash,
      desafio=excluded.desafio,tentativas=0,criado=excluded.criado,expira=excluded.expira,
      verificado=NULL WHERE revogado IS NULL`).run(empresa,fonte,contato,p.cddepartment,p.cduser,hash,desafio,agora,agora+5*minuto);
    return buscar(chave)?.desafio===desafio;
  }).immediate();
  if (criado) {
    try { await correio.enviarCodigo(empresa,fonte,p.email,codigo); }
    catch { db.prepare('UPDATE jaade_talk_contatos SET desafio=NULL WHERE '+filtro+' AND desafio=?').run(...chave,desafio); }
  }
  return pendente();
}

async function identificar(ctx,codigo) {
  const chave=escopo(ctx);
  if (!chave) return pendente();
  const db=getDB(), r=buscar(chave);
  if (!r || r.revogado || r.expira<=Date.now()) return pendente();
  if (codigo!=null) {
    if (!r.desafio || r.tentativas>=5 || !/^\d{6}$/.test(String(codigo))) return pendente();
    const valido=crypto.timingSafeEqual(Buffer.from(r.desafio),Buffer.from(marca(...chave,r.criado,String(codigo))));
    if (!valido) {
      db.prepare('UPDATE jaade_talk_contatos SET tentativas=tentativas+1 WHERE '+filtro+' AND desafio=?').run(...chave,r.desafio);
      return pendente();
    }
    const agora=Date.now();
    if (!db.prepare(`UPDATE jaade_talk_contatos SET desafio=NULL,verificado=?,expira=?
      WHERE ${filtro} AND desafio=? AND tentativas<5 AND revogado IS NULL AND expira>?`)
      .run(agora,agora+30*86400000,...chave,r.desafio,agora).changes) return pendente();
  } else if (!r.verificado) return pendente();
  if (codigo==null) {
    const cacheKey=chave.join(':');
    const hit=_cacheIdentificar.get(cacheKey);
    if (hit && hit.expira>Date.now() && hit.criado===r.criado && hit.departamento===r.departamento) return hit.valor;
  }
  const pessoas=await clientes.buscar(ctx.empresa,ctx.fonte,r.usuario,true,{aberturaRadar:true});
  const p=pessoas[0], atual=buscar(chave);
  if (!escopo(ctx) || !atual?.verificado || atual.revogado || atual.criado!==r.criado || atual.expira<=Date.now() ||
      pessoas.length!==1 || p.cduser!==r.usuario || p.cddepartment!==r.departamento ||
      marca(ctx.empresa,ctx.fonte,normal(p.email))!==r.email_hash) return pendente();
  const solicitante={id:p.cduser,iduser:p.iduser,nome:p.solicitante,cddepartment:p.cddepartment,
    ...(p.documento?{documento:p.documento}:{}),...(p.funcao?{funcao:p.funcao}:{}),...(p.cargo?{cargo:p.cargo}:{})};
  const res={status:'verificado',fonte:ctx.fonte,cliente:p.cliente,solicitante};
  _cacheIdentificar.set(chave.join(':'),{criado:r.criado,departamento:r.departamento,expira:Date.now()+CACHE_IDENTIFICAR_MS,valor:res});
  return res;
}

function revogar(ctx) {
  const chave=escopo(ctx);
  if (chave) _cacheIdentificar.delete(chave.join(':'));
  _cacheTel.clear();
  return !!chave && getDB().prepare('UPDATE jaade_talk_contatos SET desafio=NULL,verificado=NULL,revogado=? WHERE '+filtro)
    .run(Date.now(),...chave).changes===1;
}

// Limitar candidatos às fontes ativas da empresa que já têm conta de e-mail da Jaade.
// O ID da fonte nunca é aceito diretamente de um texto enviado pelo contato.
async function resolver(ctx) {
  const candidatos=fontes.listarFontes(ctx.empresa,{ativo:true})
    .map(f=>({...ctx,fonte:f.id}))
    .filter(x=>escopo(x) && getDB().prepare('SELECT 1 FROM radar_email_config WHERE empresa_id=? AND fonte_id=?').get(x.empresa,x.fonte));
  const texto=String(ctx.texto||'').trim();
  const partes=texto.split('|').map(v=>v.trim());
  const email=partes[0].length<=254 && /^[\w.+-]+@[\w.-]+\.[a-z]{2,63}$/i.test(partes[0]) ? normal(partes[0]) : null;
  const linhas=candidatos.map(x=>({x,r:buscar(escopo(x))}));
  if (email) {
    const cliente=partes[1]||'';
    if (partes.length>2 || (partes.length===2 && (!cliente || cliente.length>150 || /[\x00-\x1f]/.test(cliente))))
      return {status:'codigo_solicitado'};
    const possiveis=[];
    for (const x of candidatos) {
      const rows=await localizar(x.empresa,x.fonte,email,cliente);
      if (rows.length>1) return {status:'codigo_solicitado'};
      if (rows.length) possiveis.push(x);
    }
    if (possiveis.length===1) await solicitar(possiveis[0],email,cliente);
    return {status:'codigo_solicitado'};
  }
  const ativos=linhas.filter(({r})=>r && !r.revogado && r.expira>Date.now());
  const desafios=ativos.filter(({r})=>r.desafio && r.tentativas<5);
  if (desafios.length) {
    if (!/^\d{6}$/.test(texto)) return {status:'aguardando_codigo'};
    const [recente,...outros]=desafios.sort((a,b)=>b.r.criado-a.r.criado);
    if (outros[0]?.r.criado===recente.r.criado) return {status:'selecao_necessaria'};
    const resultado=await identificar(recente.x,texto);
    if (resultado.status==='verificado') {
      for (const {x,r} of outros) getDB().prepare('UPDATE jaade_talk_contatos SET desafio=NULL WHERE '+filtro+' AND desafio=?')
        .run(...escopo(x),r.desafio);
    }
    return resultado.status==='verificado' ? {...resultado,confirmadoAgora:true} : {status:'aguardando_codigo'};
  }
  const vinculos=ativos.filter(({r})=>r.verificado);
  if (vinculos.length>1) {
    // A seleção vale apenas para esta conversa e os vínculos já comprovados.
    const escolhido=vinculos.find(({x})=>x.fonte===ctx.fonteSelecionada);
    if (escolhido) return identificar(escolhido.x);
    return {status:'selecao_necessaria'};
  }
  if (vinculos.length===1) {
    const resVinculo=await identificar(vinculos[0].x);
    if (resVinculo.status==='verificado' || !ctx.tentarPorTelefone) return resVinculo;
  }
  if (ctx.tentarPorTelefone) {
    const todasFontes=fontes.listarFontes(ctx.empresa,{ativo:true});
    const fontesTel=todasFontes.map(f=>({...ctx,fonte:f.id})).filter(x=>escopo(x));
    if (!fontesTel.length) {
      console.warn('[Jaade telefone] nenhuma fonte elegivel:', todasFontes.map(f=>({id:f.id,sis:f.sistemaOrigem,adp:f.adapter,ativo:f.ativo})));
    }
    const achados=[];
    for (const x of fontesTel) {
      let rows=[];
      try { rows=await localizarPorTelefone(x.empresa,x.fonte,ctx.telefone); }
      catch (err) { console.warn('[Jaade telefone] erro consulta ADUSER:', err?.message || err); continue; }
      if (rows.length>1) { console.warn('[Jaade telefone] multiplos usuarios:', rows.length); return pendente(); }
      if (rows.length===1 && /^[\w.+-]+@[\w.-]+\.[a-z]{2,63}$/i.test(normal(rows[0].DSUSEREMAIL))) {
        achados.push({x,email:normal(rows[0].DSUSEREMAIL),cduser:String(rows[0].CDUSER)});
      }
    }
    console.log('[Jaade telefone] fontes:', fontesTel.length, 'achados:', achados.length);
    if (achados.length===1) {
      const {x,email,cduser}=achados[0];
      const chave=escopo(x);
      if (chave) {
        const pessoas=await clientes.buscar(x.empresa,x.fonte,cduser,true).catch(()=>[]);
        const p=pessoas[0];
        console.log('[Jaade telefone] pessoas:', pessoas.length, 'dept:', !!p?.cddepartment);
        if (pessoas.length===1 && p.cddepartment && p.cduser && p.iduser && normal(p.email)===email) {
          const db=getDB(), now=Date.now(), hash=marca(x.empresa,x.fonte,email);
          db.prepare(`INSERT INTO jaade_talk_contatos
            (empresa,fonte,contato,departamento,usuario,email_hash,desafio,tentativas,criado,expira,verificado)
            VALUES (?,?,?,?,?,?,NULL,0,?,?,?) ON CONFLICT(empresa,fonte,contato) DO UPDATE SET
            departamento=excluded.departamento,usuario=excluded.usuario,email_hash=excluded.email_hash,
            desafio=NULL,tentativas=0,criado=excluded.criado,expira=excluded.expira,verificado=excluded.verificado
            WHERE revogado IS NULL`).run(...chave,p.cddepartment,p.cduser,hash,now,now+86400000,now);
          return identificar(x);
        }
      }
    }
  }
  return pendente();
}

// A fila conserva somente a referência opaca do vínculo, sem telefone.
function referencia(ctx) { return escopo(ctx)?.[2]; }
function vigente(empresa,fonte,ref,p) {
  if (!ref) return false;
  const r=buscar([empresa,fonte,ref]);
  return !!r?.verificado && !r.revogado && r.expira>Date.now() && r.usuario===p.cduser &&
    r.departamento===p.cddepartment && marca(empresa,fonte,normal(p.email))===r.email_hash;
}
// Fase 5 (consulta): referência pesquisável do solicitante do SoftExpert (HMAC, nunca o código em claro).
// Usuário + departamento: o mesmo usuário em outro cliente é outra referência.
function referenciaSolicitante(empresa,fonte,p) {
  const usuario=String(p?.id??p?.cduser??'').trim(), departamento=String(p?.cddepartment??'').trim();
  if (!fonte || !usuario || !departamento) return null;
  return marca(empresa,fonte,'solicitante',usuario,departamento);
}
module.exports={solicitar,identificar,revogar,resolver,referencia,referenciaSolicitante,vigente,localizarPorTelefone};
