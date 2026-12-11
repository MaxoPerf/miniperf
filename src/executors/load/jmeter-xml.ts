import { SaxesParser } from 'saxes';

export interface JmeterSample {
  timestampMs:number; elapsedMs:number; label:string; success:boolean; code:string; message:string;
  groupThreads?:string; assertion?:string; method?:string; url?:string; requestHeaders?:string; responseHeaders?:string;
  requestBody?:string; responseBody?:string;
}
type Entry = { attrs:Record<string,string>; fields:Record<string,string>; depth:number };
/** Incrementally reads native JTL without expanding entities or buffering the entire run. */
export class JmeterXmlReader {
  private parser = new SaxesParser();
  private depth = 0;
  private samples:Entry[] = [];
  private path:string[] = [];
  private output:JmeterSample[] = [];
  private entityTail = '';
  constructor() {
    this.parser.on('opentag', tag => {
      this.depth++; this.path.push(tag.name);
      const active=this.samples[0];
      if (active && this.depth > active.depth) { const key=this.path.slice(active.depth).join('/'); active.fields[key] ??= ''; }
      if ((tag.name === 'httpSample' || tag.name === 'sample') && this.samples.length === 0) {
        this.samples.push({attrs:tag.attributes as Record<string,string>,fields:{},depth:this.depth});
      }
    });
    const text = (value:string) => {
      const sample=this.samples[0];
      if (!sample) return;
      const key=this.path.slice(sample.depth).join('/');
      if (!key) return;
      sample.fields[key]=(sample.fields[key] ?? '')+value;
      if (sample.fields[key].length > 8*1024*1024) throw new Error('JMeter XML field exceeds 8 MiB');
    };
    this.parser.on('text',text); this.parser.on('cdata',text);
    this.parser.on('closetag', tag => {
      const current=this.samples[0];
      if (current && this.depth === current.depth && (tag.name === 'httpSample' || tag.name === 'sample')) {
        this.samples.shift();
        const a=current.attrs, f=current.fields, timestampMs=Number(a.ts), elapsedMs=Number(a.t);
        if (!Number.isFinite(timestampMs) || !Number.isFinite(elapsedMs) || !['true','false'].includes(a.s)) throw new Error('Invalid JMeter XML timing or outcome');
        this.output.push({timestampMs,elapsedMs,...(a.gt===undefined?{}:{groupThreads:a.gt}),label:a.lb ?? '',success:a.s==='true',code:a.rc ?? '',message:a.rm ?? '', assertion:f['assertionResult/failureMessage'],method:f.method,url:f['java.net.URL'],requestHeaders:f.requestHeader,responseHeaders:f.responseHeader,requestBody:f.queryString,responseBody:f.responseData});
      }
      this.path.pop(); this.depth--;
    });
  }
  write(text:string, final=false):JmeterSample[] {
    let chunk=this.entityTail + text; this.entityTail='';
    const last=chunk.lastIndexOf('&');
    if (!final && last >= 0 && chunk.indexOf(';',last) < 0 && chunk.length-last < 20) {
      this.entityTail=chunk.slice(last); chunk=chunk.slice(0,last);
    }
    // JMeter can emit XML 1.0-invalid numeric entities for binary response data.
    // Replace only illegal code points so that the sample count survives; callers
    // must mark a response containing the replacement as unavailable.
    chunk=chunk.replace(/&#(?:x([0-9a-f]+)|(\d+));/gi,(entity,hex,dec) => {
      const point=parseInt(hex ?? dec, hex ? 16 : 10);
      return point === 9 || point === 10 || point === 13 || (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) || (point >= 0x10000 && point <= 0x10ffff) ? entity : '\uFFFD';
    }).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'\uFFFD');
    this.parser.write(chunk);
    if (final) this.parser.close();
    return this.output.splice(0);
  }
}
