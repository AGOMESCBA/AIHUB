'use strict';
// Cenários sintéticos. Nenhum identificador vem de cadastros do IAHub.
function amostra(quantidade = 4) {
  return Array.from({length: quantidade}, (_, i) => {
    const empresa = 'sim-' + (i + 1);
    const produtos = i % 4 === 0 ? ['IAHub','IA Command','IA Talk','IA Service']
      : [['IA Command'],['IA Talk','IA Command'],['IA Service']][i % 4 - 1];
    const nomes = ['Lia Nunes','Davi Reis','Inês Melo','João Luz','Mara Dias','Ivo Lima','Lia Nunes','Nara Prado'];
    const registros = nomes.flatMap((nome, j) => {
      if (!j && i % 4 === 3) return [];
      const tipos = j === 0 ? [['Colaboradores'],['Clientes'],['Colaboradores','Clientes']][i % 4]
        : j === 1 && produtos.includes('IA Command') ? ['Clientes'] : ['Colaboradores'];
      const cliente = tipos.includes('Clientes');
      const papeis = cliente ? ['Cliente'] : ['Vendedor'];
      if (j === 1 || tipos.length === 2) papeis.push('Vendedor','Aprovador');
      const fontes = {
        IAHub: { Conta: { Perfil:'Operador', Situação:'Ativa' } },
        'IA Command': {
          'Perfil e ERP': { Papéis:papeis.join(', '), Cliente:cliente?'C002':'—', Loja:cliente?'02':'—',
            Vendedor:papeis.includes('Vendedor')?'V04':'—', Aprovador:papeis.includes('Aprovador')?'A09':'—', Gestor:'Não' },
          Módulos:{ Financeiro:'Consulta', Compras:j===1?'Aprovação':'Sem liberação' },
          'Empresas e filiais':{ Empresa:'Grupo local', Filiais:'01' },
          Agendamentos:{ Ativos:j===1?'1':'0' }
        },
        'IA Talk': { Perfil:{ Papel:'Atendente', Administrador:'Não', Consultor:'Sim' },
          Setores:{ Equipes:'Suporte' }, Canais:{ Atendimento:'Canal interno', 'Empresa atendida':empresa } },
        'IA Service': { 'Analista e SoftExpert':{ Papel:'Analista', 'ID SoftExpert':'SE-'+j, 'Chat web':'Liberado' },
          Grupos:{ Participação:'Suporte' }, Preferências:{ Resposta:'Objetiva' } }
      };
      const comuns = { empresa,nome,telefone:'(00) 90000-000'+(j===6 && i%4!==3?0:j),tipos,ativo:j!==5,versao:1 };
      return produtos.filter(p => cliente && tipos.length===1 ? p==='IA Command' : p!=='IAHub'||j%2===0)
        .map(sistema => ({...comuns,sistema,entidade:{IAHub:'usuarios','IA Command':'whatsapp_allowed_numbers',
          'IA Talk':'membros','IA Service':'platform_whatsapp_identities'}[sistema],
          id:String(j),campos:fontes[sistema]}));
    });
    return {empresa, nome:'Oficina '+(i+1), produtos, registros};
  });
}
module.exports = amostra;
