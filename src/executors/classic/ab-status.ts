// ApacheBench's verbose stream includes raw headers and can include body bytes. Retain only a
// bounded window in memory. Persist numeric counters from the native summary.
const limit = 64 * 1024;
const summaryKeys = ['Complete requests','Failed requests','Non-2xx responses','Write errors'] as const;

export class AbSingleResponse {
  private bytes: Buffer = Buffer.alloc(0);
  private overflow = false;

  append(chunk: Buffer): void {
    this.overflow ||= this.bytes.length + chunk.length > limit;
    this.bytes = Buffer.concat([this.bytes, chunk]).subarray(-limit);
  }

  finish(): {summary:string; code?:string} {
    const text = this.bytes.toString('latin1');
    this.bytes = Buffer.alloc(0);
    const end = text.lastIndexOf('\n..done\n');
    if (end < 0) return {summary:''};
    const report = text.slice(end);
    const counters = new Map<string,number>();
    for (const key of summaryKeys) {
      const match = new RegExp('^'+key+':[ \\t]*(\\d+)$','m').exec(report);
      if (match) counters.set(key,Number(match[1]));
    }
    const summary = [...counters].map(([key,value]) => key+': '+value).join('\n')+'\n';
    if (this.overflow || counters.get('Complete requests') !== 1 || counters.get('Failed requests') !== 0
        || counters.get('Write errors') || !text.startsWith('This is ApacheBench, Version 2.3 ')) return {summary};
    const parts = text.slice(0,end).split('\nLOG: header received:\n');
    if (parts.length !== 2) return {summary}; // repeated fragments or lookalike response content
    const response = parts[1]!;
    const headerEnd = response.indexOf('\r\n\r\n');
    const status = /^HTTP\/1\.[01] ([1-5]\d\d)(?: [^\r\n]*)?\r\n/.exec(response)?.[1];
    if (headerEnd < 0 || !status) return {summary};
    const verdicts = [...response.matchAll(/^(?:LOG: Response code = (\d{3})|WARNING: Response code not 2xx \((\d{3})\))$/gm)];
    const verdict = verdicts[0];
    const passed = status.startsWith('2');
    if (verdicts.length !== 1 || !verdict || verdict.index < headerEnd + 4
        || !response.endsWith('\n'+verdict[0]) || (passed ? verdict[1] : verdict[2]) !== status
        || (counters.get('Non-2xx responses') ?? 0) !== Number(!passed)) return {summary};
    return {summary,code:status};
  }
}
