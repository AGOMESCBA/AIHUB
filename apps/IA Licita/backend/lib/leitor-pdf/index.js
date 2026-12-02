'use strict';

// J2A Consultoria — Extrator de texto de PDFs (Editais e Termos de Referência) com detecção de necessidade de OCR.

const pdfParse = require('pdf-parse');

/**
 * Extrai texto de um Buffer PDF preservando quebras por página quando disponíveis.
 * @param {Buffer} buffer
 * @returns {Promise<{ texto: string, paginas: Array<{ pagina: number, texto: string }>, total_paginas: number, precisa_ocr: boolean }>}
 */
async function extrairTextoPdf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Buffer PDF vazio ou inválido.');
  }

  const paginas = [];
  let paginaAtual = 0;

  const opcoes = {
    pagerender(pageData) {
      paginaAtual += 1;
      const num = paginaAtual;
      return pageData.getTextContent().then((textContent) => {
        const textoPag = textContent.items
          .map((item) => item.str)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        paginas.push({ pagina: num, texto: textoPag });
        return `\n[Página ${num}]\n${textoPag}`;
      });
    },
  };

  const resultado = await pdfParse(buffer, opcoes);
  const texto = String(resultado.text || '').trim();
  const totalPaginas = Number(resultado.numpages || paginas.length || 1);

  // Se há páginas mas quase nenhum caractere legível, indica PDF digitalizado (imagem)
  const mediaCaracteres = texto.replace(/\[Página \d+\]/g, '').trim().length / Math.max(1, totalPaginas);
  const precisaOcr = mediaCaracteres < 40;

  return {
    texto,
    paginas: paginas.sort((a, b) => a.pagina - b.pagina),
    total_paginas: totalPaginas,
    precisa_ocr: precisaOcr,
  };
}

module.exports = { extrairTextoPdf };
