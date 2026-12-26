'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const Database = require('better-sqlite3');
const migrations = require('../backend/database/migrations');
const { coletar, configuracao, reprocessar, extrair, trecho } = require('../backend/services/radar-log-service');

const env = { SVC_LOG_IMAP_EMPRESA_ID: '1', SVC_LOG_IMAP_FONTE_ID: 'fonte',
  SVC_LOG_IMAP_HOST: 'imap.invalid', SVC_LOG_IMAP_USUARIO: 'teste', SVC_LOG_IMAP_SENHA: 'teste' };
const cfg = configuracao(1, 'fonte', env);
const bloco = 'THREAD ERROR ([123], job, host)   15/12/2026   14:48:25\r\nFalha na conexão\r\n' +
  ' on FINAL(MSFINAL.PRW) 09/12/2026 10:16:37 line : 290\r\n[environment: teste]\r\n[build: 123]\r\n' +
  'Called from CONNECT(APLIB070.PRW) line : 376\r\n';
const original = Buffer.from(bloco + bloco.replace('123]', '124]'), 'latin1');

function banco(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE jade_pa_config (id INTEGER); INSERT INTO jade_pa_config VALUES(1)');
  db.exec(migrations.find(m => m.version === 106).sql);
  db.exec(migrations.find(m => m.version === 107).sql);
  assert.equal(db.prepare('SELECT coletar_logs FROM jade_pa_config').get().coletar_logs, 0);
  return db;
}

class Caixa extends EventEmitter {
  constructor(uids, conteudo = original) {
    super();
    this.uids = uids;
    this.conteudo = conteudo;
    this.validade = 15n;
  }
  async connect() {}
  async mailboxOpen(pasta, opcoes) {
    assert.equal(pasta, 'INBOX');
    assert.equal(opcoes.readOnly,false);
    return { uidValidity: this.validade, uidNext: Math.max(0, ...this.uids) + 1 };
  }
  // Leitura pelos não lidos (19/12/2026): this.lidas guarda os UIDs já lidos na caixa.
  async search(criterio, opts) {
    assert.deepEqual(criterio, { seen: false });
    assert.equal(opts.uid, true);
    (this.buscas ||= []).push(criterio);
    return this.uids.filter(n => !this.lidas?.has(n));
  }
  async fetchAll(range, query, opts) {
    assert.ok(opts.uid && query.bodyStructure);
    // coletar pede a lista de UIDs não lidos; reprocessar pede um UID (n:n).
    const pedidos = new Set(range.split(',').flatMap(p => {
      const [a, b = a] = p.split(':').map(Number);
      assert.ok(Number.isSafeInteger(a) && Number.isSafeInteger(b) && b - a < 100, 'FETCH inesperado: ' + range);
      return Array.from({ length: b - a + 1 }, (_, i) => a + i);
    }));
    return this.uids.filter(n => pedidos.has(n)).map(uid => ({
      uid, flags: new Set(['\\Seen']), envelope: { from: [{ address: 'erp@example.org' }], subject: 'TOTVS ERROR.LOG', messageId: 'id1' },
      internalDate: new Date(), bodyStructure: { childNodes: [
        { part: '1', type: 'text/plain' }, { part: '2', type: 'text/plain', disposition: 'attachment',
          dispositionParameters: { filename: '../error.log.txt' } }
      ] }
    }));
  }
  async download(uid, parte, opts) {
    if (parte === '1') return { content: Readable.from([Buffer.from('Segue o arquivo.')]) };
    assert.equal(parte, '2');
    assert.ok(opts.uid && opts.maxBytes);
    return { content: Readable.from([this.conteudo]) };
  }
  async messageFlagsAdd(uid, flags, opts) {
    assert.deepEqual(flags,['\\Seen']);
    assert.equal(opts.uid,true);
    (this.marcadas ||= []).push(uid);
    (this.lidas ||= new Set()).add(uid);
    return true;
  }
  close() { this.fechou = true; }
}
const ler = (db, client, opcoes = cfg) => coletar(opcoes, () => {}, db, client);

test('somente log gravado sem rejeição recebe Seen, e mudar a flag não repete a coleta',async t=>{
  const db = banco(t);
  const c = new Caixa([1]);
  const imediato=t.mock.method(require('../backend/services/jaade-abertura-imediata'),'solicitar',()=>{});
  const marcar = c.messageFlagsAdd.bind(c);
  c.messageFlagsAdd = async (...args)=>{
    assert.equal(db.prepare('SELECT count(*) n FROM radar_log_ocorrencias').get().n,2);
    return marcar(...args);
  };
  await ler(db,c,{...cfg,uidInicial:1});
  assert.deepEqual(c.marcadas,[1]);
  const repetida = new Caixa([1]);
  repetida.fetchAll = async()=>{throw Error('Não deve reler o UID');};
  assert.equal((await ler(db,repetida)).emails,0);
  assert.equal(repetida.marcadas,undefined);
  assert.deepEqual(imediato.mock.calls.map(c=>c.arguments),[[cfg.empresaId,cfg.fonteId,'IA-EMAIL']]);
  const rejeitada = new Caixa([2],Buffer.from('MZ'));
  await ler(db,rejeitada);
  assert.equal(rejeitada.marcadas,undefined);
  const falha = new Caixa([3],Buffer.from(bloco));
  falha.messageFlagsAdd = async()=>{throw Error('STORE indisponível');};
  assert.equal((await ler(db,falha)).falhasMarcacao,1);
  assert.equal((await ler(db,falha)).emails,0);
});

const exemplo = 'THREAD ERROR ([5432], Portaria01, BTG-PORTARIA05)   16/12/2026 07:47:34\n' +
  'type mismatch in array subscriptor - expected N->C on STDQRCOD(INTEGRASANTANDER.PRW) 18/08/2026 08:22:32 line : 67\n' +
  '[TOTVS build: 7.00.240223P-20261125]\nCalled from U_STDINTEGRA(INTEGRASANTANDER.PRW) 18/08/2026 08:22:32 line : 37';

function mensagem(partes) {
  const caixa = new Caixa([1]);
  const nos = partes.map(([type,,nome],i)=>({type,part:String(i+1),...(nome?{disposition:'attachment',dispositionParameters:{filename:nome}}:{})}));
  caixa.fetchAll = async()=>[{uid:1, envelope:{subject:'TOTVS Manufatura ERROR.LOG'},bodyStructure:nos.length===1?nos[0]:{childNodes:nos}}];
  caixa.download = async(uid,parte)=>({content:Readable.from([Buffer.from(partes[Number(parte)-1][1])])});
  return caixa;
}

test('corpo em texto ou HTML reconhece o log do Protheus e não arquiva o restante da caixa', async t=>{
  for (const tipo of ['text/plain','text/html']) {
    const db = banco(t);
    const html = '<html><body>Mensagem particular<br>'+exemplo.replaceAll('\n','<br>').replace('->','-&gt;')+'</body></html>';
    const r = await ler(db,mensagem([[tipo,tipo==='text/plain'?'Mensagem particular\n'+exemplo:html]]),{...cfg,uidInicial:1});
    assert.equal(r.corpos,1);
    assert.equal(r.anexos,0);
    assert.equal(r.ocorrencias,1);
    const o = db.prepare('SELECT * FROM radar_log_ocorrencias').get();
    assert.equal(JSON.parse(o.metadados_json).build,'7.00.240223P-20261125');
    const p = JSON.parse(o.pilha_json)[0];
    assert.equal(p.funcao,'STDQRCOD');
    assert.equal(p.linha,67);
    assert.equal(p.customizadaProvavel,true);
    assert.equal(db.prepare('SELECT original FROM radar_log_anexos').get().original.toString(),exemplo);
  }
  assert.equal((await ler(banco(t),mensagem([['text/plain','Sem log']]),{...cfg,uidInicial:1})).emails,0);
});

test('preserva anexo, elimina cópias no corpo e aceita outra ocorrência no HTML', async t=>{
  const caixa = mensagem([['text/plain',exemplo],['text/html',exemplo.replaceAll('\n','<br>')+'<br>'+bloco.replaceAll('\r\n','<br>')],['text/plain',exemplo,'error.log']]);
  const r = await ler(banco(t),caixa,{...cfg,uidInicial:1});
  assert.equal(r.anexos,1);
  assert.equal(r.corpos,1);
  assert.equal(r.ocorrencias,2);
});

test('corpo acima do limite gera aviso sem arquivar e-mail alheio nem marcar leitura parcial', async t=>{
  for (const comAnexo of [false,true]) {
    const db = banco(t);
    const caixa = mensagem([['text/plain',Buffer.alloc(5*1024*1024+1)],...(comAnexo ? [['text/plain',bloco,'error.log']] : [])]);
    const r = await ler(db,caixa,{...cfg,uidInicial:1});
    assert.equal(r.corposExcedidos,1);
    assert.equal(caixa.marcadas,undefined);
    assert.equal(r.ocorrencias,Number(comAnexo));
    assert.deepEqual(db.prepare("SELECT motivo FROM radar_log_emails WHERE situacao<>'fora_radar'").pluck().all(),comAnexo ? ['limite_de_bytes'] : []);
    // Sem log: fica só a marca de conferido, sem remetente nem assunto.
    assert.deepEqual(db.prepare("SELECT remetente, assunto, message_id FROM radar_log_emails WHERE situacao='fora_radar'").all(),
      comAnexo ? [] : [{ remetente:null, assunto:null, message_id:null }]);
  }
});

test('cópias entre partes preservam ambientes distintos e a quantidade real de repetições', async t=>{
  const db = banco(t);
  const corpo = bloco + bloco + bloco.replace('environment: teste','environment: prod');
  const caixa = mensagem([['text/plain',corpo],['text/html',corpo.replaceAll('\r\n','<br>')],['text/plain',bloco,'error.log']]);
  const r = await ler(db,caixa,{...cfg,uidInicial:1});
  assert.equal(r.ocorrencias,3);
  assert.deepEqual(db.prepare('SELECT ambiente FROM radar_log_ocorrencias ORDER BY id').pluck().all(),['teste','teste','prod']);
  assert.equal(r.corpos,1);
});

test('e-mail Protheus sem charset e com Publicas sem Variables in use preserva acentos e isola binários', async t=>{
  const db = banco(t);
  const corpo = Buffer.from(exemplo + '\r\n[TOTVS Environment RPODB: TOP]\r\nPublicas\r\n  Public 1: CUSERNAME(C) :João\r\n    Field 1: TESTE(C) :\x1f\x08\r\n','latin1');
  const r = await ler(db,mensagem([['text/plain',corpo]]),{...cfg,uidInicial:1});
  assert.equal(r.ocorrencias,1);
  const meta = JSON.parse(db.prepare('SELECT metadados_json FROM radar_log_ocorrencias').get().metadados_json);
  assert.equal(meta.CUSERNAME,'João');
  assert.equal(meta.rpodb,'TOP');
  const original = db.prepare('SELECT original FROM radar_log_anexos').get().original;
  assert.doesNotMatch(trecho(original,'corpo-email.log.txt',1),/João|Publicas/);
});

test('diagnóstico da ocorrência usa apenas evidências técnicas e preserva a sessão local', async () => {
  const { analisarOcorrencia } = require('../backend/services/analise-log-service');
  let enviado;
  const dados = { explicacao:'Explicação', causaProvavel:'Hipótese', solucoes:'Verificar', validacao:'Validar', informacoesFaltantes:'Versão' };
  const resultado = await analisarOcorrencia(1, {
    mensagem:'Falha de licença', linha:12, pilha_json:JSON.stringify([{funcao:'FINAL',fonte:'MSFINAL.PRW',linha:290}]),
    metadados_json:JSON.stringify({ build:'24.3', CUSERNAME:'USUARIO_PRIVADO', CSERVERIP:'192.0.2.22' })
  }, {
    config:{ resolverKeysEOrdem:()=>({keys:[],cfg:{}}) },
    client:{ chamarIA:async (keys,cfg,system,entrada)=>{
      enviado = entrada;
      return { texto:JSON.stringify({analises:[{id:'erro-1', ...dados}]}) };
    }}
  });
  assert.deepEqual(resultado,dados);
  assert.match(enviado,/MSFINAL.PRW/);
  assert.match(enviado,/24\.3/);
  assert.doesNotMatch(enviado,/USUARIO_PRIVADO|192\.0\.2\.22/);
});

test('metadados de sessão ficam na ocorrência correta e o trecho omite dumps e a próxima thread', () => {
  const bytes = Buffer.from(bloco + '[service name: Protheus-A]\n* GIT Revision: abcdef1234\nVariables in use\n' +
    '  Public 1: CUSERNAME(C) :operador\n  Local 2: CSERVERIP(C) :192.0.2.10\n  Local 3: NPORT(N) :1234\n' +
    '  Local 4: CPASSWORD(C) :segredo-interno\n' + bloco.replace('123]', '987]'));
  const [a,b] = extrair(bytes,'error.log');
  assert.equal(a.meta.CUSERNAME,'operador');
  assert.equal(a.meta.usuarioThread,'job');
  assert.equal(a.meta.estacaoThread,'host');
  assert.equal(a.meta.CSERVERIP,'192.0.2.10');
  assert.equal(a.meta['service name'],'Protheus-A');
  assert.equal(a.meta.revisao,'abcdef1234');
  assert.equal(a.pilha[0].dataFonte,'09/12/2026 10:16:37');
  assert.equal(a.meta.NPORT,'1234'); // porta do serviço entra na descrição do chamado
  assert.equal(b.meta.CSERVERIP,undefined);
  assert.equal(b.meta.CUSERNAME,undefined);
  assert.doesNotMatch(JSON.stringify(a),/segredo-interno/);
  assert.doesNotMatch(trecho(bytes,'error.log',1),/segredo-interno|Variables in use|987\]/);
  assert.match(trecho(bytes,'error.log',b.linha),/987\]/);
});

test('recupera mensagem ignorada com dump binário sem duplicar nem mover o cursor', async t => {
  const db = banco(t);
  const bytes = Buffer.from(bloco + 'Variables in use\r\n  Local 1: \x01' + 'x'.repeat(127580) + '\r\n' + bloco);
  assert.throws(() => extrair(Buffer.from(bloco + '\x01'), 'error.log'));
  assert.throws(() => extrair(Buffer.from('MZ\n' + bloco + 'Variables in use\n\x01'), 'error.log'));
  assert.equal(extrair(bytes,'error.log')[1].linha, bloco.split('\n').length + 2);
  await ler(db, new Caixa([1,2], Buffer.from('MZ')), { ...cfg, uidInicial:1 });
  const id = db.prepare('SELECT id FROM radar_log_emails WHERE uid=1').get().id;
  const tentar = (client, opts=cfg) => reprocessar(opts,id,db,client);
  await assert.rejects(tentar(new Caixa([1],bytes),{...cfg,empresaId:2}), /conta selecionada/);
  await assert.rejects(tentar(new Caixa([1],bytes),{...cfg,fonteId:'outra'}), /conta selecionada/);
  const outra = new Caixa([1],bytes);
  outra.validade = 16n;
  await assert.rejects(tentar(outra), /identificação da pasta/);
  await assert.rejects(tentar(new Caixa([])), /não encontrada/);
  await assert.rejects(tentar(new Caixa([1],Buffer.from('MZ'))), /Nenhum log/);
  const rs = await Promise.allSettled([tentar(new Caixa([1],bytes)), tentar(new Caixa([1],bytes))]);
  assert.equal(rs.filter(r => r.status === 'fulfilled').length,1);
  assert.equal(db.prepare('SELECT ultimo_uid FROM radar_log_caixas').get().ultimo_uid,2);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_emails').get().n,2);
  assert.equal(db.prepare('SELECT situacao FROM radar_log_emails WHERE id=?').get(id).situacao,'identificacao_pendente');
  assert.deepEqual(db.prepare('SELECT original FROM radar_log_anexos WHERE email_id=?').get(id).original,bytes);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_ocorrencias').get().n,2);
});

test('IMAP exige vínculo explícito com empresa e fonte e usa TLS', () => {
  assert.throws(() => configuracao(2, 'fonte', env));
  assert.throws(() => configuracao(1, 'outra', env));
  assert.ok(cfg.opcoes.secure && cfg.opcoes.tls.rejectUnauthorized);
});

test('e-mail já lido não é buscado, bytes originais, duas threads e reentrega', async t => {
  const db = banco(t);
  const lida = new Caixa([8]);
  lida.lidas = new Set([8]);
  lida.fetchAll = async () => { throw Error('Não deve buscar e-mail já lido'); };
  assert.equal((await ler(db, lida)).emails, 0);
  assert.deepEqual(lida.buscas, [{ seen: false }]);
  const caixa = new Caixa([10, 8, 9]);
  caixa.lidas = new Set([8]);
  assert.deepEqual(await ler(db, caixa), { emails: 2, anexos: 1, ocorrencias: 2, rejeitados: 0, pendente: false });
  assert.ok(caixa.fechou);
  assert.equal((await ler(db, caixa)).emails, 0);
  const a = db.prepare('SELECT * FROM radar_log_anexos').get();
  assert.deepEqual(a.original, original);
  assert.equal(a.nome, 'error.log.txt');
  const rows = db.prepare('SELECT * FROM radar_log_ocorrencias ORDER BY id').all();
  assert.deepEqual(rows.map(r => r.thread), ['123','124']);
  assert.equal(rows[0].mensagem, 'Falha na conexão');
  assert.equal(rows[0].ambiente, 'teste');
  assert.equal(rows[0].ocorrido_em_local, '2026-12-15 14:48:25');
  assert.equal(JSON.parse(rows[0].pilha_json)[0].linha, 290);
  assert.equal(rows[0].assinatura, rows[1].assinatura);
  await assert.rejects(ler(db, caixa, { ...cfg, empresaId: 2 }));
  // Pasta recriada no servidor (UIDVALIDITY novo): recomeça pelos não lidos sem duplicar.
  caixa.validade = 16n;
  const relida = await ler(db, caixa);
  assert.equal(relida.ocorrencias, 0);
  assert.deepEqual(db.prepare('SELECT validade, ultimo_uid FROM radar_log_caixas').get(), { validade:'16', ultimo_uid:9 });
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_ocorrencias').get().n, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_anexos').get().n, 1);
  assert.deepEqual(db.prepare("SELECT uid, situacao FROM radar_log_emails WHERE validade='16'").all(), [{ uid:9, situacao:'duplicado' }]);
});

test('transação falha sem avanço do cursor, depois recupera e isola binário', async t => {
  const db = banco(t);
  db.exec("CREATE TRIGGER falha BEFORE INSERT ON radar_log_ocorrencias BEGIN SELECT RAISE(ABORT,'teste'); END");
  const opts = { ...cfg, uidInicial: 1 };
  await assert.rejects(ler(db, new Caixa([1]), opts), /teste/);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_emails').get().n, 0);
  assert.equal(db.prepare('SELECT ultimo_uid FROM radar_log_caixas').get().ultimo_uid, 0);
  db.exec('DROP TRIGGER falha');
  assert.equal((await ler(db, new Caixa([1]), opts)).anexos, 1);
  assert.equal((await ler(db, new Caixa([2], Buffer.from('MZ\n'+bloco)))).rejeitados, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_anexos').get().n, 1);
});

test('duas leituras concorrentes não duplicam dados', async t => {
  const db = banco(t);
  const opcoes = { ...cfg, uidInicial: 1 };
  const rs = await Promise.allSettled([ler(db, new Caixa([1]), opcoes), ler(db, new Caixa([1]), opcoes)]);
  assert.ok(rs.every(r => r.status === 'fulfilled'));
  assert.equal(rs.reduce((n, r) => n + r.value.emails, 0), 1);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_emails').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_ocorrencias').get().n, 2);
});

test('falha de download fecha a conexão e preserva o UID para nova tentativa', async t => {
  const db = banco(t);
  const caixa = new Caixa([1]);
  caixa.download = async () => { throw new Error('interrompido'); };
  await assert.rejects(ler(db, caixa, { ...cfg, uidInicial: 1 }), /interrompido/);
  assert.ok(caixa.fechou);
  assert.equal((await ler(db, new Caixa([1]))).ocorrencias, 2);
});

test('lê 25 não lidos por vez, do mais novo, e continua na próxima leitura', async t => {
  const db = banco(t);
  const caixa = new Caixa([...Array.from({ length: 30 }, (_, i) => 40 - i), 5]);
  caixa.lidas = new Set([5, 39]);
  assert.ok((await ler(db, caixa)).pendente);
  assert.deepEqual(db.prepare('SELECT uid FROM radar_log_emails ORDER BY id').pluck().all(),
    [40, ...Array.from({ length: 24 }, (_, i) => 38 - i)]);
  assert.equal((await ler(db, caixa)).pendente, false);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_emails').get().n, 29);
  assert.equal((await ler(db, caixa)).emails, 0);
});

test('busca de não lidos que falha aparece como erro, não como caixa vazia', async t => {
  const db = banco(t);
  const caixa = new Caixa([1]);
  caixa.search = async () => false;
  await assert.rejects(ler(db, caixa), /não lidos/);
  assert.ok(caixa.fechou);
});

test('e-mail com defeito não trava os demais e volta no próximo ciclo', async t => {
  const db = banco(t);
  const caixa = new Caixa([1, 2, 3]);
  caixa.usable = true;
  const baixar = caixa.download.bind(caixa);
  caixa.download = async (uid, ...resto) => { if (uid === 2) throw new Error('parte ilegível'); return baixar(uid, ...resto); };
  const r = await ler(db, caixa);
  assert.equal(r.falhasLeitura, 1);
  assert.equal(r.pendente, true);
  assert.deepEqual(db.prepare('SELECT uid FROM radar_log_emails ORDER BY uid').pluck().all(), [1, 3]);
  caixa.download = baixar;
  assert.equal((await ler(db, caixa)).falhasLeitura, undefined);
  assert.deepEqual(db.prepare('SELECT uid FROM radar_log_emails ORDER BY uid').pluck().all(), [1, 2, 3]);
  // Só falhas no ciclo: erro visível.
  const sozinha = new Caixa([7]);
  sozinha.usable = true;
  sozinha.download = async () => { throw new Error('parte ilegível'); };
  await assert.rejects(ler(db, sozinha), /parte ilegível/);
});

test('e-mails sem log (propaganda) ou com assunto vazio não gravam no banco e são marcados como lidos', async t => {
  const db = banco(t);
  const caixa = new Caixa([1]);
  caixa.fetchAll = async () => [{ uid:1, envelope:{ subject:'Assunto particular' },
    bodyStructure:{ type:'application/pdf', dispositionParameters:{ filename:'arquivo.pdf' } } }];
  const r = await ler(db, caixa, { ...cfg, uidInicial:1 });
  assert.equal(r.emails, 0);
  assert.equal(r.foraDoRadar, 1);
  assert.equal(caixa.marcadas, undefined); // continua não lido para quem usa a caixa
  assert.deepEqual(db.prepare('SELECT situacao, motivo, remetente, assunto, message_id, recebido_em FROM radar_log_emails').all(),
    [{ situacao:'fora_radar', motivo:'sem_log', remetente:null, assunto:null, message_id:null, recebido_em:null }]);
  assert.equal(db.prepare('SELECT count(*) n FROM radar_log_anexos').get().n, 0);
  assert.equal(db.prepare('SELECT ultimo_uid FROM radar_log_caixas').get().ultimo_uid, 1);
  caixa.fetchAll = async () => { throw Error('Não deve reler e-mail alheio já conferido'); };
  assert.equal((await ler(db, caixa)).emails, 0);
});
