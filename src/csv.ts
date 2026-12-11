export function parseCsvRows(text: string, final: boolean, source: string, dialect: {delimiter?: string; quoting?: boolean; skipBlankLines?: boolean} = {}): string[][] {
  const {delimiter = ',', quoting = true, skipBlankLines = false} = dialect;
  let started = false;
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '\n' || quoted) started = true;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (quoting && c === '"' && !cell) quoted = true;
    else if (c === delimiter) {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      row.push(cell.replace(/\r$/, ''));
      if (started || !skipBlankLines) rows.push(row);
      started = false;
      row = [];
      cell = '';
    } else cell += c;
  }
  if (final && quoted) throw new Error(`Malformed ${source}`);
  if (final && (cell || row.length || (skipBlankLines && started))) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
