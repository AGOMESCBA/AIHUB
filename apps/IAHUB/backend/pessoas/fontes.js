'use strict';
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const SQLite=require('better-sqlite3');
const {createHash}=require('node:crypto');
const {chave}=require('./previa');
const {normalizarEstilo}=require('../estilos-resposta');
const apps=join(__dirname,'../../..');
const dados=join(apps,'IAHUB','data');
const lista=nome=>{
  const a=JSON.parse(readFileSync(join(dados,nome+'.json'),'utf8'));
  if(!Array.isArray(a)) throw Error('Cadastro indisponível');
  return a;
};
function consultar(app,arquivo,ler) {
  const db=new SQLite(join(apps,app,'data',arquivo+'.db'),{readonly:true,fileMustExist:true,timeout:1200});
  try {
    db.pragma('query_only=ON');
    return db.transaction(()=>ler((sql,...args)=>db.prepare(sql).all(...args)))();
  } finally {db.close();}
}
const juntar=xs=>xs.filter(Boolean).join(' · ') || '—';
const sim=v=>v?'Sim':'Não';
const estado=v=>v?'Ativo':'Inativo';
const papel=r=>juntar([r.sistema || r.erp,r.modulo,r.papel,r.codigo_identidade,r.liberado?'Liberado':'Bloqueado']);
function tipos(papeis) {
  const a=[];
  if(papeis.some(p=>['gestor','vendedor','analista','aprovador','consultor'].includes(p))) a.push('Colaboradores');
  if(papeis.some(p=>p==='cliente'||p==='cliente_gestor')) a.push('Clientes');
  return a;
}
function registro(entidade,r,vinculos,campos) {
  const obj={entidade,id:String(r.id),nome:r.nome || 'Sem nome',telefone:r.numero || '',ativo:!!r.ativo,tipos:vinculos,campos};
  obj.versao=parseInt(createHash('sha256').update(JSON.stringify([obj,r.atualizado_em])).digest('hex').slice(0,12),16)+1;
  return obj;
}
function usuariosDaEmpresa(eid) {
  return lista('usuarios').filter(u=>u.empresas==='all'||(Array.isArray(u.empresas)&&u.empresas.includes(eid)));
}
function hub(eid,produtos,exclusivas) {
  const contas=usuariosDaEmpresa(eid)
    .map(u=>{
      const conta=registro('usuarios',{id:u.id,nome:u.nome,numero:u.celular,ativo:u.ativo},['Colaboradores'],
        {Conta:{Perfil:u.role,Situação:estado(u.ativo)}});
      if(u.role==='usuario'&&u.nome?.trim()&&Array.isArray(u.empresas)&&u.empresas.length===1&&u.empresas[0]===eid)
        exclusivas.add(chave({...conta,empresa:String(eid),sistema:'IAHub'}));
      return conta;
    });
  const sistemas=produtos.includes('IA Command')?['protheus','softexpert','ia-command']:[];
  const identidades=consultar('IAHUB','iahub-platform',q=>{
    const roles=q('SELECT identity_id,sistema,modulo,papel,codigo_identidade,liberado FROM platform_identity_roles WHERE empresa_id=? ORDER BY id',eid)
      .filter(r=>sistemas.includes(r.sistema));
    return q('SELECT id,nome,numero,ativo,atualizado_em FROM platform_whatsapp_identities WHERE empresa_id=? ORDER BY id',eid)
      .flatMap(i=>{
        const rs=roles.filter(r=>r.identity_id===i.id);
        if(!rs.length) return [];
        return [registro('platform_whatsapp_identities',i,tipos(rs.map(r=>r.papel)),
          {Conta:{Perfil:'Identidade da plataforma',Situação:estado(i.ativo),'Papéis de plataforma':juntar(rs.map(papel))}})];
      });
  });
  return contas.concat(identidades);
}

function command(eid) {
  return consultar('IA Command','ia-command',q=>{
    const modulos=q('SELECT numero_id,erp,modulo,papel,codigo_identidade,liberado FROM whatsapp_numero_modulos WHERE empresa_id=? ORDER BY id',eid);
    const destinatarios=q(`SELECT r.numero_id,COUNT(DISTINCT j.id) AS n FROM scheduled_question_recipients r
      JOIN scheduled_question_jobs j ON j.id=r.job_id AND j.empresa_id=r.empresa_id
      WHERE r.empresa_id=? AND r.ativo=1 AND j.ativo=1 GROUP BY r.numero_id`,eid);
    const permissoes=q('SELECT celular,empresas_permitidas_json,filiais_permitidas_json FROM protheus_web_user_permissions WHERE empresa_id=? AND ativo=1',eid);
    const temLid=q("PRAGMA table_info(whatsapp_allowed_numbers)").some(c=>c.name==='wa_lid');
    const lid=temLid?"CASE WHEN coalesce(wa_lid,'')<>'' THEN 1 ELSE 0 END":"NULL";
    return q(`SELECT id,nome,numero,ativo,atualizado_em,${lid} AS tem_lid,erp_tipo,erp_id,cod_cliente_erp,cod_aprov_erp,
      modulo_financeiro,modulo_compras,modulo_comissao,modulo_faturamento,modulo_estoque
      FROM whatsapp_allowed_numbers WHERE empresa_id=? ORDER BY id`,eid).map(r=>{
      const ms=modulos.filter(m=>m.numero_id===r.id);
      const perfis=[...new Set([r.erp_tipo,r.erp_id&&'vendedor',r.cod_aprov_erp&&'aprovador',
        r.cod_cliente_erp&&'cliente',...ms.map(m=>m.papel)].filter(Boolean))];
      // Mesmo índice de consulta do cadastro legado. Não é evidência de identidade.
      const candidatas=permissoes.filter(p=>p.celular && p.celular.replace(/\D/g,'')===r.numero.replace(/\D/g,''));
      const escopo=candidatas.length===1?candidatas[0]:null;
      const aviso=candidatas.length?'Ambíguo':'Não informado';
      const listar=nome=>juntar(ms.filter(m=>m.modulo===nome).map(papel));
      return registro('whatsapp_allowed_numbers',r,tipos(perfis),{
        'Perfil e ERP':{Papéis:juntar(perfis),Cliente:r.cod_cliente_erp||'—',Loja:'Não informada na origem',
          Vendedor:r.erp_id||'—',Aprovador:r.cod_aprov_erp||'—',Gestor:sim(r.erp_tipo==='gestor')},
        Módulos:{Financeiro:listar('financeiro'),Compras:listar('compras'),'Por ERP':juntar(ms.map(papel)),
          Legado:juntar(['financeiro','compras','comissao','faturamento','estoque'].map(m=>m+' '+sim(r['modulo_'+m])))},
        'Empresas e filiais':{Empresa:escopo?.empresas_permitidas_json || aviso,Filiais:escopo?.filiais_permitidas_json || aviso},
        WhatsApp:{'Vínculo LID':r.tem_lid===null?'Não disponível':sim(r.tem_lid),'Tipo ERP':r.erp_tipo||'Não informado'},
        Agendamentos:{Ativos:String(destinatarios.find(d=>d.numero_id===r.id)?.n || 0)}
      });
    });
  });
}

function talk(eid) {
  return consultar('IA Talk','ia-talk',q=>{
    const empresas=q('SELECT id FROM empresas WHERE hub_empresa_id=?',eid);
    if(empresas.length!==1) throw Error('Vínculo Talk não comprovado');
    const id=empresas[0].id;
    const canais=q(`SELECT DISTINCT sm.usuario_id,s.nome AS setor,c.nome AS canal
      FROM setores s JOIN setor_membros sm ON s.id=sm.setor_id
      LEFT JOIN canal_setores cs ON cs.setor_id=s.id AND cs.empresa_id=s.empresa_id
      LEFT JOIN canais c ON c.id=cs.canal_id AND c.atendimento_empresa_id=s.empresa_id
      WHERE s.empresa_id=? ORDER BY s.id,c.id`,id);
    return q(`SELECT m.id,m.usuario_id,m.papel,u.nome,u.telefone numero,m.atualizado_em,
      m.situacao='ativo' AND u.situacao='ativo' AS ativo FROM membros m
      JOIN usuarios u ON u.id=m.usuario_id WHERE m.empresa_id=? ORDER BY m.id`,id).map(r=>{
      const itens=canais.filter(c=>c.usuario_id===r.usuario_id);
      const membro=registro('membros',r,['Colaboradores'],{
        Perfil:{Papel:r.papel,Administrador:sim(r.papel==='admin_empresa'),Consultor:'Sem inferência por telefone'},
        Setores:{Equipes:juntar([...new Set(itens.map(x=>x.setor))])},
        Canais:{Atendimento:juntar(itens.map(x=>x.canal)),'Empresa atendida':String(eid)}
      });
      // O editor do Talk recebe o usuário, não o identificador do vínculo.
      return {...membro,usuarioTalk:String(r.usuario_id)};
    });
  });
}

function service(eid) {
  const {grupos,consultores}=consultar('IA Service','ia-service',q=>({
    grupos:q(`SELECT m.identidade_id,l.nome FROM svc_listas_destinatarios_membros m
      JOIN svc_listas_destinatarios l ON l.empresa_id=m.empresa_id AND l.id=m.lista_id
      WHERE m.empresa_id=? AND l.ativa=1 ORDER BY l.id`,eid),
    // Mesma precedência de consultor-service.getNomeExibicao. A chave do
    // técnico inclui a empresa e a origem, até quando o código SE se repete.
    consultores:q(`SELECT c.id,c.usuario_id_iahub,c.telefone numero,c.ativo,c.id_softexpert,c.atualizado_em,t.nome nome_tecnico
      FROM consultores c LEFT JOIN tecnicos t ON t.empresa_id=c.empresa_id
        AND t.sistema_origem='softexpert' AND t.id_origem=c.id_softexpert
      WHERE c.empresa_id=? ORDER BY c.id`,eid)
  }));
  const usuarios=new Map(usuariosDaEmpresa(eid).map(u=>[u.id,u.nome?.trim()]));
  const nomeConsultor=r=>r.nome_tecnico?.trim() || usuarios.get(r.usuario_id_iahub) ||
    (r.id_softexpert?'Consultor SE #'+r.id_softexpert:'Consultor sem nome');
  const chat=consultar('IAHUB','iahub-platform',q=>q(`SELECT r.id,i.id identidade,i.nome,i.numero,i.ativo AND r.liberado ativo,
    r.papel,r.codigo_identidade,r.atualizado_em,coalesce(json_extract(i.metadata_json,'$.iaService.estiloResposta'),json_extract(r.metadata_json,'$.estiloResposta')) estilo,
    coalesce(json_extract(i.metadata_json,'$.iaService.usuarioIdIahub'),json_extract(r.metadata_json,'$.usuarioIdIahub')) usuario,
    coalesce(json_extract(i.metadata_json,'$.iaService.preAnaliseAutomatica'),1) AND coalesce(json_extract(r.metadata_json,'$.preAnaliseAutomatica'),1) pre,
    json_extract(r.metadata_json,'$.idSoftexpert') se_role,
    json_extract(i.metadata_json,'$.iaService.idSoftexpert') se FROM platform_identity_roles r
    JOIN platform_whatsapp_identities i ON i.id=r.identity_id AND i.empresa_id=r.empresa_id
    WHERE r.empresa_id=? AND lower(r.sistema)='ia-service' AND lower(r.modulo)='chat-web' ORDER BY r.id`,eid));
  return [...chat.map(r=>registro('platform_identity_roles',r,['Colaboradores'],{
    'Analista e SoftExpert':{Papel:r.papel||'—','ID SoftExpert':String(r.se||r.se_role||r.codigo_identidade||'—'),'Chat web':estado(r.ativo),
      'Usuário IAHub':usuarios.has(Number(r.usuario))?String(r.usuario):'—','Pré-análise':sim(r.pre)},
    Grupos:{Participação:juntar(grupos.filter(g=>g.identidade_id===r.identidade).map(g=>g.nome))},
    Preferências:{Resposta:normalizarEstilo(r.estilo)}
  })),...consultores.map(r=>registro('consultores',{...r,nome:nomeConsultor(r)},['Colaboradores'],{
    'Analista e SoftExpert':{Papel:'Consultor','ID SoftExpert':String(r.id_softexpert||'—'),'Chat web':'Não inferido',
      'Usuário IAHub':usuarios.has(r.usuario_id_iahub)?String(r.usuario_id_iahub):'—','Pré-análise':'Não informada'}
  }))];
}

function carregar(empresa) {
  const eid=Number(empresa);
  const emp=lista('empresas').find(e=>e.id===eid);
  if(!emp || String(eid)!==empresa) throw Error('Empresa inválida');
  const sistemas=lista('systems'), vinculos=lista('company_systems');
  const ativos=code=>sistemas.find(s=>s.code===code)?.active===true &&
    vinculos.find(v=>v.company_id===eid && v.system_code===code)?.active===true;
  const adaptadores=[['IAHub',hub],['IA Command',command,'ia-command'],['IA Talk',talk,'ia-talk'],['IA Service',service,'ia-service']]
    .filter(([,fn,code])=>!code || ativos(code));
  const produtos=adaptadores.map(([s])=>s);
  const registros=[],indisponiveis=[];
  const exclusivas=new Set();
  let catalogoService;
  for(const [sistema,ler] of adaptadores) {
    try {
      if(sistema==='IA Service'){
        const restrito=sistemas.find(s=>s.code==='ia-service').admin_only;
        const acessos=new Set(lista('user_systems').filter(v=>Number(v.company_id)===eid&&v.system_code==='ia-service'&&v.active).map(v=>Number(v.user_id)));
        const usuarios=usuariosDaEmpresa(eid).filter(u=>u.ativo&&(u.role==='admin'||(!restrito&&acessos.has(Number(u.id)))))
          .map(u=>({id:String(u.id),nome:u.nome}));
        const grupos=consultar('IA Service','ia-service',q=>q('SELECT CAST(id AS TEXT) id,nome FROM svc_listas_destinatarios WHERE empresa_id=? AND ativa=1 ORDER BY nome',eid));
        catalogoService={usuarios,grupos};
      }
      registros.push(...ler(eid,produtos,exclusivas).map(r=>({...r,empresa,sistema})));}
    catch {indisponiveis.push(sistema);}
  }
  return {base:{empresa,nome:emp.razao_social,produtos,registros},provas:new Map(),catalogoService,indisponiveis,exclusivas};
}
module.exports={carregar,lista};
