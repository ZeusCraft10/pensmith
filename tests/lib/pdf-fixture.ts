// tests/lib/pdf-fixture.ts — a small PDF holding a given text, for tests that
// serve an open-access PDF from an undici MockAgent.
//
// Not a test file (the runner collects only *.test.ts).

// The characters Windows-1252 (the PDF's WinAnsiEncoding) holds outside
// Latin-1, by their byte: a real first page prints dashes and curly quotes.
const WIN_ANSI_EXTRA: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a,
  '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

/** `line` as a PDF string's contents in WinAnsiEncoding: delimiters escaped, other bytes in octal. */
function pdfString(line: string): string {
  let out = '';
  for (const c of line) {
    const code = c.codePointAt(0)!;
    const byte = WIN_ANSI_EXTRA[c] ?? (code >= 0x20 && code <= 0xff && !(code >= 0x7f && code <= 0x9f) ? code : undefined);
    if (byte === undefined) throw new Error(`textPdf cannot print ${JSON.stringify(c)} (U+${code.toString(16)})`);
    if (c === '(' || c === ')' || c === '\\') out += `\\${c}`;
    else if (byte < 0x80) out += c;
    else out += `\\${byte.toString(8).padStart(3, '0')}`;
  }
  return out;
}

/**
 * An uncompressed PDF holding `text`, one line of the page per string when it
 * is several. Any character Windows-1252 has may be printed. A comment pads
 * it past 4 KB: pdf-parse misreads a smaller one intermittently, and a real
 * OA PDF is never that small.
 */
export function textPdf(text: string | readonly string[]): Buffer {
  const lines = typeof text === 'string' ? [text] : text;
  const content = `BT /F1 10 Tf 14 TL 20 760 Td ${lines.map((l) => `(${pdfString(l)}) Tj`).join(' T* ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2000 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let out = `%PDF-1.4\n%${'x'.repeat(5000)}\n`;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
