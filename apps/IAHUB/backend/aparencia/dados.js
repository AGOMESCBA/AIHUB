// Aparência por usuário (Clássica x Aurora) e preferências de navegação: última empresa, rotinas
// favoritas e rotinas recentes. Fica em arquivo próprio porque o PUT /api/usuarios/:id regrava o
// cadastro com valores padrão e apagaria campos que não conhece.
const fs = require('fs');
const { appDataFile } = require('../data-paths');

const SKINS = ['classica', 'aurora'];
const MAX_FAVORITAS = 60;
const MAX_RECENTES = 12;

function criarDados(arquivo = () => appDataFile('aparencia.json')) {
  let cache = null;
  let marca = '';

  // Arquivo ausente = vazio. Arquivo ilegível = erro: quem lê cai na Clássica e quem grava desiste,
  // para nunca trocar as preferências de todos por um arquivo vazio.
  function ler() {
    const fp = arquivo();
    let st;
    try { st = fs.statSync(fp); } catch (e) { if (e.code === 'ENOENT') return { login: 'classica', usuarios: {} }; throw e; }
    const agora = `${st.mtimeMs}:${st.size}`;
    if (!cache || marca !== agora) {
      const d = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (!d || typeof d !== 'object' || typeof d.usuarios !== 'object' || !d.usuarios || Array.isArray(d.usuarios)) throw new Error('aparencia.json inválido');
      cache = d;
      marca = agora;
    }
    return structuredClone(cache);
  }

  // Leitura, mudança e gravação no mesmo passo síncrono: dois pedidos não se atropelam. A troca pelo
  // rename evita arquivo pela metade se o serviço parar no meio.
  function mudar(fn) {
    const d = ler();
    fn(d);
    const fp = arquivo();
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2), 'utf8');
    fs.renameSync(tmp, fp);
    cache = null;
  }
  const mudarUsuario = (id, fn) => mudar((d) => { fn(d.usuarios[String(id)] ||= {}); });

  function doUsuario(id) {
    const u = ler().usuarios[String(id)] || {};
    return {
      skin: SKINS.includes(u.skin) ? u.skin : 'classica',
      ultima_empresa_id: Number(u.ultima_empresa_id) || null,
      favoritas: Array.isArray(u.favoritas) ? u.favoritas : [],
      recentes: Array.isArray(u.recentes) ? u.recentes : [],
    };
  }

  // Usada para decidir a tela: qualquer falha entrega a Clássica.
  function skinDe(id) {
    try { return id ? doUsuario(id).skin : 'classica'; } catch (_) { return 'classica'; }
  }
  function skinLogin() {
    try { return ler().login === 'aurora' ? 'aurora' : 'classica'; } catch (_) { return 'classica'; }
  }

  // A pessoa só troca a própria aparência depois que o administrador libera, em Identidade.
  function trocaLivre() {
    try { return ler().troca_livre === true; } catch (_) { return false; }
  }

  return {
    skinDe,
    trocaLivre,
    skinLogin,
    doUsuario,
    skins() {
      const { usuarios } = ler();
      return Object.fromEntries(Object.entries(usuarios).filter(([, u]) => u.skin === 'aurora').map(([id]) => [id, 'aurora']));
    },
    definirSkin(id, skin) { mudarUsuario(id, (u) => { u.skin = skin; }); },
    liberarTroca(livre) { mudar((d) => { d.troca_livre = livre === true; }); },
    definirLogin(skin) { mudar((d) => { d.login = skin; }); },
    esquecer(id) { if (ler().usuarios[String(id)]) mudar((d) => { delete d.usuarios[String(id)]; }); },
    lembrarEmpresa(id, empresaId) {
      if (doUsuario(id).ultima_empresa_id === Number(empresaId)) return;
      mudarUsuario(id, (u) => { u.ultima_empresa_id = Number(empresaId); });
    },
    favoritar(id, chave, marcada) {
      mudarUsuario(id, (u) => {
        const resto = (u.favoritas || []).filter((f) => f !== chave);
        u.favoritas = marcada ? [...resto, chave].slice(-MAX_FAVORITAS) : resto;
      });
    },
    lembrarRotina(id, chave, empresaId) {
      mudarUsuario(id, (u) => {
        const resto = (u.recentes || []).filter((r) => r.chave !== chave);
        u.recentes = [{ chave, empresa_id: Number(empresaId) || null, em: new Date().toISOString() }, ...resto].slice(0, MAX_RECENTES);
      });
    },
  };
}

module.exports = { SKINS, criarDados, ...criarDados() };
