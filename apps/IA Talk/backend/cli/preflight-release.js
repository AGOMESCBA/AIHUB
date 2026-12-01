'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { avaliarArquivos } = require('../homologacao/escopo-release');

function git(raiz, argumentos) {
  return execFileSync('git', argumentos, { cwd: raiz, encoding: 'utf8', windowsHide: true });
}

function separarZero(texto) {
  return String(texto || '').split('\0').filter(Boolean);
}

function gruposIntegrados(composicao) {
  return /new\s+SupervisorCanais\s*\(\s*\{[^}]*\bgrupos\s*:/s.test(composicao);
}

function localizarRaiz(inicio = process.cwd()) {
  return git(inicio, ['rev-parse', '--show-toplevel']).trim();
}

function executar({ base, raiz = localizarRaiz(), exigirLimpo = true } = {}) {
  if (!base) throw new Error('Informe a referência base da release (ex.: HEAD^).');
  git(raiz, ['rev-parse', '--verify', `${base}^{commit}`]);

  const alterados = separarZero(git(raiz, ['diff', '--name-only', '-z', `${base}...HEAD`]));
  const presentes = separarZero(git(raiz, ['ls-files', '-z', '--', 'apps/IA Talk']));
  const resultado = avaliarArquivos({ alterados, presentes });
  const pendencias = exigirLimpo ? separarZero(git(raiz, ['status', '--porcelain=v1', '-z'])) : [];

  if (pendencias.length) {
    resultado.bloqueios.push({ codigo: 'arvore_trabalho_suja', quantidade: pendencias.length });
    resultado.pronto = false;
  }

  const servidor = path.join(raiz, 'apps', 'IA Talk', 'backend', 'servidor.js');
  if (!fs.existsSync(servidor)) throw new Error(`Servidor do IA Talk não encontrado: ${servidor}`);
  const composicao = fs.readFileSync(servidor, 'utf8');
  if (!gruposIntegrados(composicao)) {
    resultado.bloqueios.push({ codigo: 'grupos_nao_integrados_no_servidor' });
    resultado.pronto = false;
  }

  return { base, cabeca: git(raiz, ['rev-parse', 'HEAD']).trim(), ...resultado };
}

if (require.main === module) {
  try {
    const resultado = executar({ base: process.argv[2] });
    process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
    process.exitCode = resultado.pronto ? 0 : 2;
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { executar, localizarRaiz, separarZero, gruposIntegrados };
