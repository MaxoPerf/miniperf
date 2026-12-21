import {createServer} from 'node:http';

const nav=(label,to,order)=>`<div style="margin:36px"><button onclick="${order?`fetch('/order',{method:'POST'}).then(()=>location.href='${to}')`:`location.href='${to}'`}">${label}</button></div>`;
const field=(id,label)=>`<div style="margin:12px"><label for="${id}">${label}</label> <input id="${id}" type="text"></div>`;
const pages={
  '/':'<h1 id="title">Eco Handbook</h1>'+nav('Add to cart','/shipping'),
  '/shipping':'<h1 id="step">Shipping</h1>'+field('fullname','Full name')+field('street','Street')+nav('Continue to payment','/payment'),
  '/payment':'<h1 id="step">Payment</h1>'+field('card','Card number')+field('exp','Expiry')+field('cvv','Security code')+nav('Review order','/review'),
  '/review':'<h1 id="step">Review</h1><p data-testid="cart-subtotal">$73.42</p>'+nav('Place order','/confirmation',true),
  '/confirmation':'<h1 id="done">Thanks</h1><p data-testid="order-id">ORD-1</p>',
};

/** The checkout store. `traffic` lists every request path, `orders` counts placed orders. */
export async function shop(t,overrides={}){
  const traffic=[];
  const state={orders:0};
  const server=createServer((req,res)=>{
    traffic.push(req.method+' '+req.url);
    if(req.url==='/order'){state.orders++;return res.end('ok');}
    const body=overrides[req.url];
    if(body?.startsWith('redirect:'))return res.writeHead(302,{location:body.slice(9)}).end();
    res.setHeader('content-type','text/html');
    res.end(body??pages[req.url]??'<h1>Missing</h1>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return {origin:'http://127.0.0.1:'+server.address().port,traffic,state};
}
