/**
 * CSV reading for the Meta Lead Ads import. The file is untrusted: it is only ever parsed into
 * strings. Nothing here evaluates a cell, and errors never carry cell text.
 */

export type CsvErrorCode = 'csv_malformed' | 'csv_too_large' | 'not_csv';

export class CsvError extends Error {
  constructor(
    readonly code: CsvErrorCode,
    readonly limit?: 'rows' | 'bytes',
  ) {
    super(code);
  }
}

/**
 * Bytes to text. Handles a UTF-8 BOM and UTF-16 (Meta's own downloads are sometimes UTF-16 with a
 * BOM and tabs). A file with NUL bytes (not UTF-16), or a zip or PDF (an .xlsx saved by mistake),
 * is `not_csv`.
 */
export function decodeCsv(bytes: Uint8Array): string {
  const b = bytes;
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(b.subarray(2));
  }
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(b.subarray(2));
  }
  const zip = b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
  const pdf = b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
  if (zip || pdf || b.includes(0)) throw new CsvError('not_csv');
  // Lenient: a stray byte becomes U+FFFD in one cell instead of refusing the whole file.
  return new TextDecoder('utf-8').decode(b).replace(/^\uFEFF/, '');
}

const DELIMITERS = [',', '\t', ';'] as const;

/** The header line's delimiter: whichever of comma, tab and semicolon is most common outside quotes. */
function detectDelimiter(text: string): string {
  const sep = /^sep=(.)\r?\n/i.exec(text);
  if (sep) return sep[1]!;
  const counts = new Map<string, number>(DELIMITERS.map((d) => [d, 0]));
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
  }
  return DELIMITERS.reduce((best, d) => (counts.get(d)! > counts.get(best)! ? d : best), ',');
}

/**
 * RFC 4180: quoted cells, "" for a quote, CRLF, LF or CR line ends, a BOM. The delimiter is
 * detected (comma, tab or semicolon). Blank lines are skipped. Returns the header row and then at
 * most `maxRows` data rows; more throws `csv_too_large`, an unclosed quote `csv_malformed`.
 */
export function parseCsv(text: string, maxRows: number): string[][] {
  let src = text.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(src);
  if (/^sep=.\r?\n/i.test(src)) src = src.replace(/^sep=.\r?\n/i, '');

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let wasQuoted = false;

  const endCell = () => {
    row.push(cell);
    cell = '';
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c.trim() !== '')) {
      rows.push(row);
      if (rows.length > maxRows + 1) throw new CsvError('csv_too_large', 'rows');
    }
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '' && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
    } else if (ch === delimiter) {
      endCell();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else {
      cell += ch;
    }
  }
  if (quoted) throw new CsvError('csv_malformed');
  if (cell !== '' || row.length > 0) endRow();
  if (rows.length === 0) throw new CsvError('csv_malformed');
  return rows;
}
