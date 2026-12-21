// The same order states, decisions and effects run on each supported driver.
// Bind reads and actions to a shop's URLs before passing the steps to MiniPerf.
export function orderScenario(shop, browser) {
  const question = 'Is the current order status confirmed? Pending or cancelled means no.';
  const request = (url, status = 200) => browser ? {go:url} : {request:{url,status}};
  const effect = name => request(shop.effect(name));
  const orderAction = name => browser ? {click:'#' + name} : effect(name);
  const evidence = (state, name) =>
    request(browser ? shop.page(state, {name}) : shop.http(state, {name}), 202);
  const poll = (name, state) => ({
    timeout:'90s', interval:'250ms',
    ...(!browser && {refresh:{method:'GET',url:shop.http(state,{name})}}),
  });

  const steps = [
    evidence('pending','waiting'),
    {id:'save',decide:{ai:question},save:'ready'},
    {if:'${ready}',then:[effect('wrong')],else:[effect('notify')]},
    evidence('pending','order'),
    {id:'negative',if:{ai:question},
      then:[evidence('confirmed','skipped'),{id:'dormant',decide:{ai:question},save:'unused'}],
      else:[orderAction('hold')]},
    evidence('confirmed','ready'),
    {id:'positive',if:{ai:question},then:[orderAction('ship')],else:[effect('wrong')]},
    evidence('cancelled','state'),
    {id:'choose',switch:{ai:'What is the current order status?'},cases:{
      confirmed:[effect('wrong')],pending:[effect('wrong')],cancelled:[effect('return')]}},
    ...(browser ? [evidence('confirmed','wait')] : []),
    {id:'wait',waitFor:{ai:question,...poll('wait','confirmed'),maxAttempts:1}},
    ...(browser ? [evidence('pending','before')] : []),
    {id:'before',while:{ai:question},...poll('before','pending'),maxAttempts:1,steps:[effect('wrong')]},
    {id:'after',repeat:1,until:{ai:question},...poll('after','confirmed'),
      steps:[effect('body'),...(browser ? [evidence('confirmed','after')] : [])]},
    effect('done'),
  ];

  return {
    steps,
    events:['waiting','notify','order','hold','ready','ship','state','return','wait','before','body','after','done'],
    visits:[
      {id:'save',values:[false]},
      {id:'negative',values:[false],skipped:['then']},
      {id:'positive',values:[true],skipped:['else']},
      {id:'choose',values:['cancelled'],skipped:['cases.confirmed','cases.pending']},
      {id:'wait',values:[true]},
      {id:'before',values:[false],skipped:['steps']},
      {id:'after',values:[true],bodyCount:1},
    ],
    demand:8,
  };
}
