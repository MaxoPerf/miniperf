import {createHash} from 'node:crypto';

type Header={name:string;value:string};
type Entry={request:{method:string;url:string;headers?:Header[];postData?:{text?:string}};
  response:{status:number;headers?:Header[];content?:{text?:string;encoding?:string}}};
export type RecordedResponse={method:string;url:string;status:number;headers:Record<string,string>;body:string};

// Same posture as publishHar: never keep credentials or connection-specific headers. HAR content.text is already decoded, so content-encoding would make the browser decode it twice.
const dropped=/^(cookie|set-cookie|authorization|proxy-authorization|host|content-length|content-encoding|connection|transfer-encoding|:.*)$/i;
const lower=(headers:Header[]=[])=>Object.fromEntries(headers.filter(h=>!dropped.test(h.name)).map(h=>[h.name.toLowerCase(),h.value]));

/** HAR 1.2 -> request steps (redirect hops folded: the client follows them) plus the response manifest. */
export function convertHarToSteps(source:string) {
  let entries:Entry[];
  try {entries=JSON.parse(source).log.entries;} catch {throw Error('Not a HAR 1.2 file');}
  if (!Array.isArray(entries)) throw Error('Not a HAR 1.2 file');
  const steps:Record<string,unknown>[]=[];
  const manifest:RecordedResponse[]=[];
  for (const {request,response} of entries) {
    // An aborted request has no status; skip it like publishHar does.
    if (!response?.status) continue;
    const url=URL.parse(request.url);
    if (!url || !['http:','https:'].includes(url.protocol)) continue;
    const content=response.content??{};
    manifest.push({method:request.method,url:request.url,status:response.status,headers:lower(response.headers),
      body:content.encoding==='base64'?content.text??'':Buffer.from(content.text??'').toString('base64')});
    if (response.status>=300 && response.status<400) continue;
    const headers=lower(request.headers);
    const fields:Record<string,unknown>={url:request.url,method:request.method};
    if (Object.keys(headers).length) fields.headers=headers;
    const text=request.postData?.text;
    if (text) {
      let json:unknown;
      try {json=JSON.parse(text);} catch {/* not JSON */}
      if (json!==undefined && /json/.test(headers['content-type']??'')) fields.json=json;
      else fields.body=text;
    }
    steps.push({request:fields});
  }
  if (!manifest.length) throw Error('The HAR has no completed requests');
  const sha256=createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  return {steps,manifest,recordedResponses:{sha256,count:manifest.length}};
}
