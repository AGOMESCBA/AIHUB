@echo off
setlocal
cd /d "%~dp0..\..\..\.."
echo Pessoas e acessos - ambiente isolado com dados ficticios
echo Mantenha esta janela aberta. Fechar o navegador encerra a simulacao.
node apps\IAHUB\tests\pessoas\shell.test.js --visualizar
if errorlevel 1 pause
