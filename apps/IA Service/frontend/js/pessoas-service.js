(() => {
  const rotinas = new Map([
    ['service-numeros', ['svc-numeros-autorizados','/app/ia-service/numeros-autorizados.html','Números Autorizados','📱']],
    ['service-consultores', ['svc-consultores','/app/ia-service/consultores.html','Consultores e SoftExpert','👤']]
  ]);
  window.PessoasService = window.criarNavegacaoPessoas?.({
    produto:'Service',rotinas,extra:'service-consultores',referencia:'service-numeros'
  });
})();
