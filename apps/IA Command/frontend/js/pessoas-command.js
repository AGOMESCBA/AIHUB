(() => {
  // A matriz de módulos usa o mesmo editor oficial de Números Autorizados.
  const numeros = '/app/ia-command/admin-numeros-whatsapp.html';
  const rotinas = new Map([
    ['command-numeros',['iac-admin-numeros-whatsapp',numeros,'Números Autorizados','📱']],
    ['command-modulos',['iac-admin-numeros-whatsapp',numeros,'Permissões por módulo','🔐']],
    ['command-empresas',['iac-admin-usuarios-protheus-web','/app/ia-command/admin-protheus-web-users.html','Usuários Protheus','🏭']]
  ]);
  window.PessoasCommand = window.criarNavegacaoPessoas?.({
    produto:'Command',rotinas,extra:'command-modulos',referencia:'command-numeros'
  });
})();
