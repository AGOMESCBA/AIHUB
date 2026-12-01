'use strict';
// Cria um checkout e commit locais de candidato, sem alterar o índice ou o histórico de origem.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const raiz = path.resolve(__dirname, '..');
const pasta = fs.mkdtempSync(path.join(__dirname, 'iatalk-candidato-'));
const checkout = path.join(pasta, 'checkout');
const git = (cwd, ...args) => cp.execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
git(raiz, 'clone', '--shared', '--no-checkout', '--', raiz, checkout);
git(checkout, 'sparse-checkout', 'init', '--cone');
git(checkout, 'sparse-checkout', 'set', 'apps/IA Talk', 'deploy/ia-talk');
git(checkout, 'checkout', '--detach', 'HEAD');
const base = git(checkout, 'rev-parse', 'HEAD').trim();
const nomes = git(raiz, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'apps/IA Talk/backend', 'apps/IA Talk/frontend', 'apps/IA Talk/package-versao.json', 'deploy/ia-talk').split('\0').filter(Boolean);
const adiados = ['apps/IA Talk/backend/lib/acesso-hibrido/', 'apps/IA Talk/backend/lib/associacao-atendimento/', 'apps/IA Talk/backend/lib/configuracao-atuacao/', 'apps/IA Talk/backend/lib/inativacao-atendente/', 'apps/IA Talk/backend/lib/operacoes-externas/', 'apps/IA Talk/backend/lib/permissoes-conversa/'];
let copiados = 0;
for (const nome of new Set(nomes)) {
  if (adiados.some(p => nome.startsWith(p))) continue;
  const origem = path.resolve(raiz, nome);
  const destino = path.resolve(checkout, nome);
  if (!origem.startsWith(raiz + path.sep) || !destino.startsWith(checkout + path.sep)) throw new Error(`Caminho fora do checkout: ${nome}`);
  if (!fs.existsSync(origem)) throw new Error(`Arquivo de produto ausente: ${nome}`);
  if (!fs.lstatSync(origem).isFile()) throw new Error(`Arquivo de produto inválido: ${nome}`);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.copyFileSync(origem, destino);
  copiados++;
}
git(checkout, 'add', '-A', '--', 'apps/IA Talk/backend', 'apps/IA Talk/frontend', 'apps/IA Talk/package-versao.json', 'deploy/ia-talk');
git(checkout, '-c', 'user.name=IA Talk Candidato Local', '-c', 'user.email=candidato-local@invalid', 'commit', '-m', 'build(ia-talk): candidato local para homologação');
const cabeca = git(checkout, 'rev-parse', 'HEAD').trim();
const preflight = cp.spawnSync(process.execPath, [path.join(checkout, 'apps/IA Talk/backend/cli/preflight-release.js'), base], { cwd: checkout, encoding: 'utf8', windowsHide: true });
fs.writeFileSync(path.join(pasta, 'preflight-release.json'), preflight.stdout);
if (preflight.status !== 0) throw new Error(`Preflight reprovado: ${preflight.stdout || preflight.stderr}`);
const zip = path.join(pasta, 'ia-talk-candidato.zip');
const pacote = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(checkout, 'deploy/ia-talk/0-gerar-pacote.ps1'), '-Saida', zip], { cwd: checkout, encoding: 'utf8', windowsHide: true });
if (pacote.status !== 0) throw new Error(`Falha ao gerar pacote: ${pacote.stderr || pacote.stdout}`);
console.log(JSON.stringify({ pasta, checkout, base, cabeca, copiados, zip, preflight: JSON.parse(preflight.stdout) }, null, 2));
