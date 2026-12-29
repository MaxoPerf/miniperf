import type { PanelSelection } from '@maxoperf/miniperf-sdk';
import type { ReadStream } from 'node:tty';
import { ConcurrencySheet } from './controls.js';
import type { ControlCommand } from '../control.js';
import type { RegistryReceipt, ControlEvent } from '../controls/registry.js';
import { measuredTier, sampleKinds, type ResultAggregator, type SampleKind } from '../results.js';
import type { ErrorBodyItem } from '../schemas/index.js';
import type { InspectionVerdict } from '../schemas/run-verdict.js';
import type { RunSummary } from '../journey/failures.js';
import { Canvas, detectLook, fit, safe, wrap, type Look } from './chart.js';
import {miniperf} from '../command.js';
import { ended, exchangeScope, renderScreen, terminalFilters, windowScope,
  type RunMeta, type TerminalFilter, type TerminalState, type TerminalStatus, type TerminalWindow } from './views.js';

export { terminalFilters };
export type { RunMeta, TerminalFilter, TerminalState, TerminalStatus, TerminalWindow };
export interface TerminalPanel { id: string; title: string; render(selection: PanelSelection, signal: AbortSignal): string | Promise<string>; dispose?(): void | Promise<void> }
export interface TerminalControlTarget { registrationId?: string; canRefreshObservation?: boolean; actorId: string; runId: string; sessionId: string; runnerId: string; scenarioId: string; revision: number | undefined; observed?: unknown; observationError?: string; capabilities: readonly {kind: string; unit?: string; direction?: 'increase-only'}[] }
export interface TerminalControls { refreshRevisions?():Promise<void>; refreshSnapshots?(timeoutMs?:number):Promise<void>; targets(): readonly TerminalControlTarget[]; command(actorId: string, command: ControlCommand): Promise<RegistryReceipt>; subscribe?(listener: (event: ControlEvent) => void): () => void }
export interface TerminalOptions {
  /** Local project and results offered for the managed handoff sheet. */
  handoff?: {project?: string; results?: string};
  run?: RunSummary; runNote?: string;
  runVerdict?:InspectionVerdict; initialFilter?: TerminalFilter; initialTier?: SampleKind; onExit?: (reason:'quit'|'interrupt') => void; evidenceNotice?: string; controls?: TerminalControls; aggregator: ResultAggregator; input?: NodeJS.ReadStream; output?: NodeJS.WriteStream; onStop?: () => void; evidence?: () => readonly ErrorBodyItem[]; evidenceEnabled?: boolean; panels?: readonly TerminalPanel[]; meta?: RunMeta;
  /** Active virtual users and early stops, measured by the runner. */
  users?: () => {active: number; stopped: number} | undefined }
function observedText(value: unknown): string {
  if (!value || typeof value !== 'object') return value === undefined ? 'unavailable' : safe(value);
  const object=value as Record<string,unknown>; const fields=['target','vus','active','busy','draining','paused','stopped','complete','completed','failed'];
  const items=fields.filter(key=>object[key]!==undefined).map(key=>`${key} ${safe(object[key])}`);
  if(Array.isArray(object.workers))items.unshift(`workers ${object.workers.length}`);
  return items.length ? items.join(' · ') : safe(JSON.stringify(value));
}

/** Render a read-only selection of the canonical result population as plain text. */
export function renderTerminal(state: TerminalState, columns = 80, rows = 24, look?: Look): string {
  return renderScreen(state, state.aggregator.scopeIndex(state.tier ?? 'transaction'), columns, rows, look).canvas.lines().join('\n');
}

function bindings(hasControls:boolean, status: TerminalStatus, hasHandoff=false): string[] {
  const keys = [
    '↑/↓ or k/j   Select a scenario or label',
    'Tab          Switch between scenarios and their steps or labels',
    'f            Cycle the outcome filter',
    't            Cycle transaction, step and request tiers',
    'w            Time window: whole run, latest second, last 30 seconds',
    ', / .        View the previous or next observed second',
    'a            Explain the selected scope',
    'e or Enter   Enter opens the steps, then the exchange; e opens the exchange',
    'r            Next captured sample',
    '[ / ]        Scroll the selected detail pane',
    'p            Cycle extension panels',
  ];
  if (hasHandoff) keys.push('m            Run on MaxoPerf');
  if (hasControls && status !== 'saved') keys.push('c            Open workload controls');
  keys.push(status === 'running' || status === 'starting' ? 'q            Confirm stopping the run' : 'q            Exit the view');
  return keys;
}

const matching = (lines:string[], query:string) => lines.filter(line => line.toLowerCase().includes(query.toLowerCase()));
const paletteKeys:Record<string,string> = {'↑/↓ or k/j':'j','Tab':'\t','f':'f','t':'t','w':'w',', / .':',','a':'a','e or Enter':'e','r':'r','[ / ]':']','p':'p','c':'c','m':'m','q':'q'};
function paletteKey(hasControls:boolean, status:TerminalStatus, query:string, hasHandoff:boolean) {
  const match = matching(bindings(hasControls,status,hasHandoff),query)[0];
  return match === undefined ? undefined : paletteKeys[match.slice(0,13).trim()];
}

function keyboardHelp(hasControls:boolean, query: string, status: TerminalStatus, columns: number, rows: number, look: Look, hasHandoff: boolean): Canvas {
  const matches = matching(bindings(hasControls,status,hasHandoff),query);
  const content = [`Search bindings  ${query || '(type to filter, Enter runs the first match)'}`, '', ...(matches.length ? matches : ['No matching bindings.'])];
  return sheet('Keyboard help', content, 'Esc or ? returns to the selected scenario', columns, rows, look);
}

const shellWord = (value: string) => /^[\w./:@-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/** Managed handoff. Text only: the dashboard sends nothing, `miniperf cloud` previews and submits. */
function handoffSheet(from: NonNullable<TerminalOptions['handoff']>, columns: number, rows: number, look: Look): Canvas {
  return sheet('Run on MaxoPerf', [
    'Nothing was sent. Commands preview first and need --apply to send.',
    'DEST is --origin URL --account ID --project ID --name NAME',
    '  --token-env VARIABLE (the variable that holds your MaxoPerf token)',
    '',
    `${miniperf} cloud push ${from.project ? shellWord(from.project) : 'PROJECT.yaml'} DEST`,
    `${miniperf} cloud upload-results ${from.results ? shellWord(from.results) : 'RESULTS_DIRECTORY'} DEST`,
    '',
    'Load: cloud register shows regions and workers.',
    'Only cloud run with --authorize-load starts a billable run and links it.',
    'All options: '+miniperf+' cloud --help',
  ], 'Esc or m returns to the results', columns, rows, look);
}

/** A boxed list with one line of instruction under it. Long lines wrap. */
function sheet(title: string, content: readonly string[], hint: string, columns: number, rows: number, look: Look): Canvas {
  const canvas = new Canvas(columns, rows, look);
  const body = content.flatMap(line => [...wrap(safe(line), Math.max(10, columns-4))]);
  const shown = body.slice(0, Math.max(1, rows-4));
  canvas.box(0, 0, columns, shown.length+2, title);
  shown.forEach((line, i) => canvas.put(2, 1+i, line));
  [...wrap(hint, columns)].slice(0, 2).forEach((line, i) => canvas.put(0, shown.length+2+i, line, 'dim'));
  return canvas;
}

/** Attach to a real TTY. The caller owns the aggregator and adds each observation once. */
export function attachTerminal(options: TerminalOptions) {
  const input=options.input ?? process.stdin, output=options.output ?? process.stdout;
  const tty=Boolean(input.isTTY && output.isTTY); let disposed=false;
  const look = detectLook(output);
  let status: TerminalStatus='starting', filter: TerminalFilter=options.initialFilter ?? 'all', selectedId: string | undefined, detail=false, explain=false, panelText='';
  let tier: SampleKind = options.initialTier ?? 'transaction', tierChosen = options.initialTier !== undefined, window: TerminalWindow = 'run';
  let selectedLabel:string|null|undefined;
  // Entering a scenario shows its steps. Leaving restores the tier chosen before.
  let tierBeforeDrill: SampleKind | undefined;
  let visibleOrder:string[]=[];
  let helpOpen = false, helpQuery = '', handoffOpen = false;
  let panelIndex=-1, lastFrame='', confirmStop=false;
  let panelRequest: AbortController | undefined;
  let detailScroll=0, evidenceIndex=0;
  let startedAt: number | undefined, endedAt: number | undefined, outcome: TerminalState['outcome'];
  let release: (() => void) | undefined, leaving = false;
  const userHistory: {atMs:number; active:number}[] = [];
  let stoppedUsers = 0, frameCost = 0;
  const observeUsers = () => {
    const seen = options.users?.();
    if (!seen || endedAt !== undefined) return;
    stoppedUsers = seen.stopped;
    const at = Date.now(), previous = userHistory.at(-1);
    // One reading per second is as fine as the charts get.
    if (previous && Math.floor(previous.atMs/1000) === Math.floor(at/1000)) previous.active = seen.active;
    else userHistory.push({atMs:at, active:seen.active});
  };
  const render=() => {
    if(!tty || disposed)return;
    const began = performance.now();
    observeUsers();
    const columns = output.columns || 80, rows = output.rows || 24;
    let base: Canvas | undefined;
    if (!controls.open && !helpOpen && !handoffOpen) {
      if (!tierChosen) tier = measuredTier(options.aggregator, endedAt === undefined ? 5 : 1);
      const index = options.aggregator.scopeIndex(tier);
      selectedId ??= [...index.scenarios.keys()].sort()[0];
      let evidence: readonly ErrorBodyItem[] | undefined, evidenceError: string | undefined;
      const scenario = selectedId ? index.scenarios.get(selectedId) : undefined;
      if ((detail || explain || selectedLabel !== undefined) && scenario && !scenario.multipleExecutors && exchangeScope(window,filter) && options.evidenceEnabled) {
        try { evidence = options.evidence?.(); } catch(error) { evidenceError=error instanceof Error ? error.message : String(error); }
      }
      const rendered = renderScreen({hasControls:Boolean(options.controls),hasHandoff:Boolean(options.handoff),hasPanels:Boolean(options.panels?.length),aggregator:options.aggregator,runVerdict:options.runVerdict,run:options.run,runNote:options.runNote,status,filter,tier,window,selectedId,selectedLabel,evidence,evidenceError,
        evidenceEnabled:options.evidenceEnabled,evidenceNotice:options.evidenceNotice,detail,explain,detailScroll,evidenceIndex,panelText,meta:options.meta,outcome,
        users:userHistory.length ? userHistory : undefined, stoppedUsers, elapsedMs:startedAt === undefined ? undefined : (endedAt ?? Date.now()) - startedAt},
        index,columns,rows,look);
      base = rendered.canvas;
      visibleOrder = rendered.ids;
      if (selectedLabel === null && rendered.focused) selectedLabel = rendered.focused;
      detailScroll = rendered.scroll;
    }
    let canvas = base!;
    if (controls.open) {
      const lines = controls.lines(rows);
      canvas = sheet(lines[0], lines.slice(1,-1), lines.at(-1)!, columns, rows, look);
    }
    if (handoffOpen) canvas = handoffSheet(options.handoff!,columns,rows,look);
    if (helpOpen) canvas = keyboardHelp(Boolean(options.controls),helpQuery,status,columns,rows,look,Boolean(options.handoff));
    const painted = canvas.painted();
    if (confirmStop) painted[painted.length-1] = fit('Stop the running test? y confirm · n cancel', columns);
    const frame = painted.join('\n');
    if(frame!==lastFrame){
      output.write(`\x1b[H\x1b[2J${frame}`);
      lastFrame=frame;
    }
    frameCost = performance.now() - began;
  };
  const controls = new ConcurrencySheet(options.controls,()=>!disposed && status==='running',render,observedText);
  const stop=() => { if(status==='stopping'||ended(status))return;status='stopping';render();options.onStop?.(); };
  const leave = (reason: 'quit'|'interrupt') => { if (release) release(); else options.onExit?.(reason); };
  const openDrill = () => {
    const index = options.aggregator.scopeIndex('step');
    if (tier === 'transaction' && selectedId && options.aggregator.groups({sampleKind:'step', scenarioId:selectedId}, () => 0).size && index.scenarios.has(selectedId)) {
      tierBeforeDrill = tier;
      tierChosen = true;
      tier = 'step';
    }
    selectedLabel = null;
  };
  const closeDrill = () => {
    selectedLabel = undefined;
    tier = tierBeforeDrill ?? tier;
    tierBeforeDrill = undefined;
  };
  const closePanel = () => {
    panelRequest?.abort();
    panelRequest = undefined;
    panelText = '';
  };
  const showPanel = async (panel: TerminalPanel) => {
    closePanel();
    const request = new AbortController();
    panelRequest = request;
    const index = options.aggregator.scopeIndex(tier, filter);
    const scenarioId = selectedId && index.scenarios.has(selectedId) ? selectedId : [...index.scenarios.keys()].sort()[0];
    const bounds = windowScope(window, index.latestMs).bounds;
    const stats = scenarioId ? options.aggregator.snapshot({sampleKind:tier, outcome:filter, scenarioId, ...bounds}) : undefined;
    const selection: PanelSelection = {
      schemaVersion:'1.0.0', sampleKind:tier, outcome:filter, window, scenarioId, fromMs:bounds.fromMs, toMs:bounds.toMs,
      count:stats?.selectionUnavailable ? null : stats?.count ?? 0,
      knownFailures:stats?.selectionUnavailable ? null : stats?.knownFailures ?? 0,
      p95Ms:stats?.p95Ms ?? null, p99Ms:stats?.p99Ms ?? null,
    };
    panelText = `${safe(panel.title)}: loading`;
    render();
    try {
      const result = await panel.render(selection, request.signal);
      if (!request.signal.aborted) panelText = `${safe(panel.title)}\n${result.slice(0,16384)}`;
    } catch (error) {
      if (!request.signal.aborted) panelText = `${safe(panel.title)}: ${safe(error instanceof Error ? error.message : error)}`;
    }
    if (!request.signal.aborted) render();
  };
  // The overview lists the failed steps, and that list scrolls too.
  const listed=() => Boolean(options.run?.failures?.length) && selectedLabel===undefined;
  const handleKey=(value: string) => {
    // Ctrl+C also means: do not stay on the final screen.
    if(value==='\x03'){if(ended(status)||status==='stopping')leave('interrupt');else{leaving=true;stop();}return;}
    if(confirmStop){if(value==='y'){confirmStop=false;stop();}else if(value==='n'||value==='\x1b'){confirmStop=false;render();}return;}
    if (helpOpen) {
      // The filtered help doubles as a command palette: Enter runs the first match.
      if (value === '\r') {
        const command = helpQuery ? paletteKey(Boolean(options.controls),status,helpQuery,Boolean(options.handoff)) : undefined;
        helpOpen = false; helpQuery = '';
        if (command !== undefined) handleKey(command); else render();
        return;
      }
      if (value === '\x1b' || value === '?') { helpOpen = false; helpQuery = ''; }
      else if (value === '\x7f' || value === '\b') helpQuery = helpQuery.slice(0,-1);
      else if (/^[ -~]$/.test(value) && helpQuery.length < 48) helpQuery += value;
      render();
      return;
    }
    if(controls.open){controls.key(value);return;}
    // q falls through so that leaving works from the sheet too.
    if(handoffOpen){handoffOpen=false;if(value!=='q'){render();return;}}
    if(value==='m' && options.handoff){handoffOpen=true;closePanel();render();return;}
    if(options.controls && value==='c' && status!=='saved'){controls.show();return;}
    if(value==='q'){if(ended(status)){leave('quit');}else if(status==='running'||status==='starting'){confirmStop=true;render();}return;}
    if (value === '?' || value === ':') { helpOpen = true; helpQuery = ''; render(); return; }
    if (['\x1b[A','k','\x1b[B','j'].includes(value)) {
      const all = visibleOrder;
      const direction = value === '\x1b[A' || value === 'k' ? -1 : 1;
      const index = Math.max(0, all.indexOf(selectedLabel ?? selectedId ?? all[0]));
      const next = all[Math.max(0, Math.min(all.length-1, index+direction))];
      if(selectedLabel===undefined)selectedId=next;
      else selectedLabel=next??null;
      detailScroll = evidenceIndex = 0;
    } else if (value === '\t') {
      if (selectedLabel === undefined) openDrill(); else closeDrill();
      detailScroll = evidenceIndex = 0;
      detail=explain=false;
      closePanel();
    } else if (value === 'f') {
      filter = terminalFilters[(terminalFilters.indexOf(filter)+1) % terminalFilters.length];
      detailScroll = evidenceIndex = 0;
    } else if (value === 't') {
      selectedLabel = undefined;
      tierBeforeDrill = undefined;
      tierChosen = true;
      tier = sampleKinds[(sampleKinds.indexOf(tier)+1) % sampleKinds.length];
      detailScroll = evidenceIndex = 0;
    } else if (value === 'w') {
      window = window === 'run' ? 'latest' : window === 'latest' ? 'last30s' : 'run';
      detailScroll = evidenceIndex = 0;
    } else if (value === ',' || value === '.') {
      const {observedSeconds, latestMs} = options.aggregator.scopeIndex(tier,filter);
      if (latestMs !== undefined && observedSeconds.length) {
        const at = typeof window === 'number' ? window : latestMs;
        window = value === ',' ? observedSeconds.findLast(second => second < at) ?? observedSeconds[0] :
          observedSeconds.find(second => second > at) ?? 'latest';
      }
      detailScroll = evidenceIndex = 0;
    }
    else if(value==='a'){explain=!explain;detail=false;detailScroll=0;closePanel();}
    else if(value==='e'||value==='\r'){
      // Enter goes overview, steps, exchange and back. e opens the exchange directly.
      if(detail||explain)detail=explain=false;
      else if(value==='\r' && selectedLabel===undefined)openDrill();
      else detail=true;
      detailScroll=0;closePanel();
    }
    else if(value==='r' && (detail||selectedLabel!==undefined)){evidenceIndex++;detailScroll=0;}
    else if(value===']' && (detail||explain||listed()))detailScroll++;
    else if(value==='[' && (detail||explain||listed()))detailScroll=Math.max(0,detailScroll-1);
    else if(value==='\x1b'){
      if(detail||explain)detail=explain=false;
      else if(selectedLabel!==undefined){closeDrill();evidenceIndex=0;}
      closePanel();
    }
    else if(value==='p' && options.panels?.length){
      // PanelSelection carries scenario totals, not a label.
      if(selectedLabel!==undefined){closeDrill();detailScroll=evidenceIndex=0;}
      detail=explain=false;
      void showPanel(options.panels[++panelIndex % options.panels.length]);
    }
    if (panelRequest && ['k','j','\x1b[A','\x1b[B','t','f','w',',','.'].includes(value)) closePanel();
    render();
  };
  let keyBuffer='', escapeTimer: NodeJS.Timeout | undefined;
  const key=(data: Buffer | string) => {
    keyBuffer+=data.toString();
    if(escapeTimer){clearTimeout(escapeTimer);escapeTimer=undefined;}
    while(keyBuffer){
      if(keyBuffer.startsWith('\x1b')){
        if(keyBuffer==='\x1b'||keyBuffer==='\x1b['){escapeTimer=setTimeout(()=>{keyBuffer='';handleKey('\x1b');},25);return;}
        if(keyBuffer.startsWith('\x1b[A')||keyBuffer.startsWith('\x1b[B')){handleKey(keyBuffer.slice(0,3));keyBuffer=keyBuffer.slice(3);continue;}
        handleKey('\x1b');keyBuffer=keyBuffer.slice(1);continue;
      }
      handleKey(keyBuffer[0]);keyBuffer=keyBuffer.slice(1);
    }
  };
  const resize=()=>render();
  const unsubscribe=options.controls?.subscribe?.(()=>render());
  let nextSampleFrame = 0;
  const originalRaw=Boolean((input as ReadStream).isRaw);
  let ticker: NodeJS.Timeout | undefined;
  if(tty){ticker=setInterval(()=>{if(controls.open)controls.tick();else render();},1000);ticker.unref();(input as ReadStream).setRawMode(true);input.resume();input.on('data',key);output.on('resize',resize);output.write('\x1b[?1049h\x1b[?25l');render();}
  return {
    /** True when this view owns the screen. */
    interactive: tty,
    refresh(){
      if(status==='starting'){status='running';startedAt=Date.now();}
      if(!tty)return;
      const now=performance.now();
      if(now<nextSampleFrame)return;
      render();
      // A long run costs more to summarize: redraw at most a fifth of the time.
      nextSampleFrame=now+Math.max(100,frameCost*5);
    },
    /** The dashboard has its own criteria view; `_before` is for the plain stream. */
    finish(next: 'completed'|'failed'|'saved', result?: TerminalState['outcome'], _before?: string){
      observeUsers();
      if(next!=='saved')endedAt??=Date.now();
      outcome=result;status=next;render();
    },
    /** Keep the final figures on screen until the user quits. Never waits without a terminal or in CI. */
    hold(): Promise<void> {
      // A run that failed before measuring anything has nothing to keep open.
      if(!tty||disposed||leaving||process.env.CI||status!=='completed'&&!options.aggregator.scopeIndex('transaction').scenarios.size)return Promise.resolve();
      return new Promise<void>(resolve=>{
        const done=()=>{release=undefined;process.off('SIGINT',done);process.off('SIGTERM',done);input.off('end',done);input.off('close',done);resolve();};
        release=done;
        process.once('SIGINT',done);process.once('SIGTERM',done);input.once('end',done);input.once('close',done);
        input.resume();render();
      });
    },
    dispose(){if(disposed)return;release?.();disposed=true;closePanel();unsubscribe?.();if(escapeTimer)clearTimeout(escapeTimer);if(ticker)clearInterval(ticker);if(tty){input.off('data',key);output.off('resize',resize);(input as ReadStream).setRawMode(originalRaw);input.pause();output.write('\x1b[?25h\x1b[?1049l');}for(const panel of options.panels??[])Promise.resolve().then(()=>panel.dispose?.()).catch(()=>{});},
  };
}
