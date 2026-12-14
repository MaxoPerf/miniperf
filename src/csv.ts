export function parseCsvRows(text: string, final: boolean, source: string, dialect: {delimiter?: string; quoting?: boolean; skipBlankLines?: boolean; strict?: boolean; maxCells?: number; maxRows?: number} = {}): string[][] {
  const {delimiter = ',', quoting = true, skipBlankLines = false} = dialect;
  let started = false, cells = 0;
  function checkCell(){
    if(++cells > (dialect.maxCells ?? Infinity) || rows.length >= (dialect.maxRows ?? Infinity))
      throw Error('Too many rows or cells in '+source);
  }
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (dialect.strict && !quoted && c === '\r' && text[i+1] === '\n') continue;
    if (c !== '\n' || quoted) started = true;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        if(dialect.strict && i+1<text.length && text[i+1]!==delimiter && text[i+1]!=='\n' &&
           !(text[i+1]==='\r' && text[i+2]==='\n')) throw Error('Malformed '+source);
      }
      else cell += c;
    } else if (quoting && c === '"' && !cell) quoted = true;
    else if (dialect.strict && (c === '"' || c === '\r')) throw Error('Malformed '+source);
    else if (c === delimiter) {
      checkCell();
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      if(dialect.strict && !started && skipBlankLines) continue;
      checkCell();
      row.push(dialect.strict ? cell : cell.replace(/\r$/, ''));
      if (started || !skipBlankLines) rows.push(row);
      started = false;
      row = [];
      cell = '';
    } else cell += c;
  }
  if (final && quoted) throw new Error(`Malformed ${source}`);
  if (final && (cell || row.length || (skipBlankLines && started))) {
    checkCell();
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
