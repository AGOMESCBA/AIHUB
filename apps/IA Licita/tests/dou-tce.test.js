'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { listarEntradasZip, abrirStreamEntradaZip } = require('../backend/lib/zip-stream');
const { parseLinhaCsv, normalizarItemTceRs, ConectorTceRs } = require('../backend/lib/tce-rs');
const { extrairAtosXmlDou, normalizarAtoDou, ConectorDouInlabs } = require('../backend/lib/dou-inlabs');

function montarZipMinimo(arquivos) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { nome, conteudo } of arquivos) {
    const nameBuf = Buffer.from(nome, 'utf8');
    const rawBuf = Buffer.isBuffer(conteudo) ? conteudo : Buffer.from(conteudo, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);

    localParts.push(lfh, nameBuf, compBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);

    cdParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(arquivos.length, 8);
  eocd.writeUInt16LE(arquivos.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('zip-stream lista entradas e descompacta em streaming', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'licita-zip-'));
  const zipPath = path.join(dir, 'teste.zip');
  try {
    const zipBuf = montarZipMinimo([{ nome: 'dados.txt', conteudo: 'Linha 1\nLinha 2' }]);
    fs.writeFileSync(zipPath, zipBuf);

    const entradas = await listarEntradasZip(zipPath);
    assert.equal(entradas.length, 1);
    assert.equal(entradas[0].nome, 'dados.txt');

    const stream = await abrirStreamEntradaZip(zipPath, entradas[0]);
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    assert.equal(Buffer.concat(chunks).toString('utf8'), 'Linha 1\nLinha 2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TCE-RS parseLinhaCsv e normalizarItemTceRs convertem registro oficial', () => {
  const cols = parseLinhaCsv('123;"PREFEITURA DE PORTO ALEGRE";"10/2026";2026;"Pregão Eletrônico";"Contratação de software SaaS";"150000,50";"2026-12-20";"2026-12-05"', ';');
  assert.equal(cols.length, 9);
  assert.equal(cols[1], 'PREFEITURA DE PORTO ALEGRE');

  const item = normalizarItemTceRs({
    CD_ORGAO: '123',
    NM_ORGAO: cols[1],
    NR_LICITACAO: '10',
    ANO_LICITACAO: '2026',
    DS_TIPO_MODALIDADE: cols[4],
    DS_OBJETO: cols[5],
    VL_LICITACAO: cols[6],
    DT_ABERTURA: cols[7],
    DT_PUBLICACAO: cols[8],
    NM_MUNICIPIO: 'Porto Alegre',
  });
  assert.equal(item.uf, 'RS');
  assert.equal(item.valor_estimado, 150000.5);
  assert.equal(item.municipio_nome, 'Porto Alegre');
});

test('ConectorTceRs coleta em streaming e remove o arquivo ZIP temporário ao final', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'licita-tcers-'));
  const hojeIso = new Date().toISOString().slice(0, 10);
  const csv = [
    'CD_ORGAO,NM_ORGAO,NR_LICITACAO,ANO_LICITACAO,DS_TIPO_MODALIDADE,DS_OBJETO,VL_LICITACAO,DT_ABERTURA,DT_PUBLICACAO,NM_MUNICIPIO',
    `99,MUNICIPIO DE CAXIAS DO SUL,42,2026,Pregão Eletrônico,Licenciamento de software de gestão,${'250000.00'},${hojeIso},${hojeIso},Caxias do Sul`,
  ].join('\n');
  const zipBuf = montarZipMinimo([{ nome: 'licitacao.csv', conteudo: csv }]);

  const fetchOriginal = global.fetch;
  global.fetch = async () => new Response(zipBuf, { status: 200 });
  try {
    const conector = new ConectorTceRs({ tmpDir });
    const { itens } = await conector.coletar({ ano: 2026, maxItens: 10 });
    assert.equal(itens.length, 1);
    assert.equal(itens[0].razao_social_orgao, 'MUNICIPIO DE CAXIAS DO SUL');
    assert.equal(itens[0].valor_estimado, 250000);
    assert.equal(fs.readdirSync(tmpDir).length, 0);
  } finally {
    global.fetch = fetchOriginal;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ConectorDouInlabs exige credenciais e extrai apenas atos de licitação removendo o ZIP temporário', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'licita-dou-'));
  const conector = new ConectorDouInlabs({ tmpDir });
  await assert.rejects(() => conector.autenticar({ usuario: '', senha: '' }), /Credenciais do INLabs/);

  const xml = `
    <xml>
      <article pubDate="06/12/2026" artCategory="Ministério da Gestão" name="Aviso">
        <Identifica>AVISO DE LICITAÇÃO - PREGÃO ELETRÔNICO Nº 12/2026</Identifica>
        <Org>Ministério da Gestão</Org>
        <Texto>Objeto: Contratação de solução SaaS de gestão documental.</Texto>
      </article>
      <article pubDate="06/12/2026" artCategory="Outro" name="Portaria">
        <Identifica>PORTARIA DE PESSOAL Nº 99</Identifica>
        <Org>Órgão X</Org>
        <Texto>Nomeia servidor para cargo em comissão conforme legislação vigente.</Texto>
      </article>
    </xml>
  `;
  const atos = extrairAtosXmlDou(xml);
  assert.equal(atos.length, 2);
  const norm = normalizarAtoDou(atos[0], '2026-12-06');
  assert.equal(norm.uf, 'DF');
  assert.equal(norm.numero_processo, '12/2026');

  const zipBuf = montarZipMinimo([{ nome: '2026-12-06-DO3-001.xml', conteudo: xml }]);
  const fetchOriginal = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('logar.php')) {
      return new Response('', {
        status: 302,
        headers: { 'set-cookie': 'inlabs_session_cookie=abc123; Path=/' },
      });
    }
    return new Response(zipBuf, {
      status: 200,
      headers: { 'content-type': 'application/zip' },
    });
  };

  try {
    const { itens } = await conector.coletar({ usuario: 'user@teste.com', senha: '123', dataIso: '2026-12-06' });
    assert.equal(itens.length, 1);
    assert.match(itens[0].objeto, /PREGÃO ELETRÔNICO Nº 12\/2026/);
    assert.equal(fs.readdirSync(tmpDir).length, 0);
  } finally {
    global.fetch = fetchOriginal;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
