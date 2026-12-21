import {PNG} from 'pngjs';

export function maskImage(raw:string,metadata:{viewport:{width:number;height:number};masks:number[][]}) {
  const bytes=Buffer.from(raw,'base64');
  if(bytes.length>2*1024*1024||bytes.length<24||bytes.readUInt32BE(16)!==metadata.viewport.width||
    bytes.readUInt32BE(20)!==metadata.viewport.height||metadata.viewport.width>2048||metadata.viewport.height>2048)
    throw Error('RUNTIME_AI_EVIDENCE_UNAVAILABLE');
  const image=PNG.sync.read(bytes,{checkCRC:true});
  if(!metadata.masks.length)return bytes;
  const black=Buffer.from([0,0,0,255]);
  for(const [x,y,w,h] of metadata.masks){
    const left=Math.max(0,Math.floor(x)-1),right=Math.min(image.width,Math.ceil(x+w)+1),bottom=Math.min(image.height,Math.ceil(y+h)+1);
    if(w<=0||h<=0||right<=left)continue;
    for(let row=Math.max(0,Math.floor(y)-1);row<bottom;row++)
      image.data.fill(black,4*(row*image.width+left),4*(row*image.width+right));
  }
  const png=PNG.sync.write(image);
  if(png.length>2*1024*1024)throw Error('RUNTIME_AI_EVIDENCE_UNAVAILABLE');
  return png;
}
