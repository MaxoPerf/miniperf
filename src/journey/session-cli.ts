/** `miniperf browser`: the command-line surface of local and remote session providers. */
import {createInterface} from 'node:readline';
import {parseArgs} from '../cli-options.js';
import {configuredSessions} from './session-remote.js';
import {CliArgumentError} from '../arguments.js';
import {durationMs} from '../plan.js';
import {BrowserSessionManager} from './session-provider.js';
import {providerPart} from './builtin-providers.js';
import type {BrowserSessionProvider} from './session-provider.js';

const usage=`miniperf browser list                     List local browsers and whether each is installed
miniperf browser sessions PROVIDER list
miniperf browser sessions PROVIDER inspect|pause|takeover|resume|close SESSION
  Set MINIPERF_FLEET_SESSIONS_URL, _RUN_ID, _TOKEN and _ACCOUNT_ID for fleet.
  For third-party use MINIPERF_THIRD_PARTY_SESSIONS_ with the same suffixes (account optional).
miniperf browser install NAME             Download a Playwright build: chromium, firefox or webkit
miniperf browser serve NAME [options]     Keep a browser open for journeys to connect to with browser.wsEndpoint
  --lease DURATION   Close the browser after this long, such as 10m (default: until Ctrl+C)
  --version VERSION  Refuse any other browser version
  --headed           Show the browser window
  --cdp              Also open a DevTools endpoint (chrome, edge, chromium). The browser
                     then listens on a loopback debugging port that local processes can reach
  --webdriver        Also start chromedriver (chrome, chromium; msedgedriver for edge) for
                     WebDriver clients. Implies --cdp. MINIPERF_CHROMEDRIVER names the binary
While serving, type a command and press Enter:
  inspect            Print the session
  pause              Hold everything clients send until resume
  takeover           Hold clients while you use the window (needs --headed)
  resume             Let clients continue
  close              Close the browser and exit`;

export async function browserCommand(argv:string[]):Promise<number> {
  if(!argv.length||argv.some(arg=>['--help','-help','-h'].includes(arg))) {process.stdout.write(usage+'\n');return 0;}
  if(argv[0]==='sessions'){
    const [,provider,action,id]=argv;
    if(provider!=='fleet'&&provider!=='third-party'||(action==='list'?argv.length!==3:argv.length!==4)||
      action!=='list'&&action!=='inspect'&&action!=='pause'&&action!=='takeover'&&action!=='resume'&&action!=='close')
      throw new CliArgumentError(usage);
    const client=configuredSessions(provider);
    const result=action==='list'?await client.discover():action==='inspect'?await client.inspect(id):await client.control(id,action);
    process.stdout.write(JSON.stringify(result)+'\n');
    return 0;
  }
  let parsed;
  try {parsed=parseArgs({args:argv,allowPositionals:true,options:{lease:{type:'string'},version:{type:'string'},headed:{type:'boolean'},cdp:{type:'boolean'},webdriver:{type:'boolean'}}});}
  catch(error) {throw new CliArgumentError((error as Error).message+'\n'+usage);}
  const {values,positionals:[action,name,extra]}=parsed;
  const serving=action==='serve';
  if(!(action==='list'?!name:(serving||action==='install')&&name&&!extra)||!serving&&Object.keys(values).length)
    throw new CliArgumentError(usage);
  const manager=new BrowserSessionManager(await Promise.all(['installed','download'].map(async name=>
    (await providerPart<Promise<()=>BrowserSessionProvider>>('sessionProviders',name))())));
  const provider=name==='chrome'||name==='edge'?'installed':'downloaded';
  const stop=new AbortController();
  if(action==='list') {
    for(const {id} of manager.report())
      for(const browser of await manager.discover(id,stop.signal)) process.stdout.write(JSON.stringify({provider:id,...browser})+'\n');
    return 0;
  }
  if(!serving) {
    const result=await manager.install(provider,name!,stop.signal);
    process.stdout.write(JSON.stringify(result)+'\n');
    return result.installed?0:1;
  }
  const leaseMs=values.lease===undefined?undefined:durationMs(values.lease);
  const onSignal=()=>stop.abort();
  process.once('SIGINT',onSignal);process.once('SIGTERM',onSignal);
  try {
    const session=await manager.launch(provider,{browser:name!,leaseMs,version:values.version,headless:!values.headed,cdp:values.cdp,webdriver:values.webdriver},stop.signal);
    process.stdout.write(JSON.stringify(session)+'\n');
    const commands=createInterface({input:process.stdin});
    commands.on('line',line=>{void (async()=>{
      const command=line.trim();
      if(!command) return;
      if(command==='close') return stop.abort();
      try {
        if(command==='pause'||command==='takeover'||command==='resume') await manager[command](session.id);
        else if(command!=='inspect') throw Error(`Unknown session command ${command}. Use inspect, pause, takeover, resume or close.`);
        process.stdout.write(JSON.stringify(manager.inspect(session.id))+'\n');
      } catch(error) {process.stderr.write((error as Error).message+'\n');}
    })();});
    stop.signal.addEventListener('abort',()=>commands.close(),{once:true});
    await new Promise<void>(resolve=>{
      if(stop.signal.aborted) return resolve();
      const timer=leaseMs===undefined?undefined:setTimeout(resolve,leaseMs);
      stop.signal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});
    });
    commands.close();
    // A piped stdin keeps the process alive even when paused.
    process.stdin.destroy();
  } finally {
    process.off('SIGINT',onSignal);process.off('SIGTERM',onSignal);
    await manager.closeAll();
  }
  return 0;
}
