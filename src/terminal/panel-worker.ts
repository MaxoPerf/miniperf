import { parentPort, workerData } from 'node:worker_threads';
import type { PanelSelection } from '@maxoperf/miniperf-sdk';
import { loadPlugins, runtimePluginCapabilities } from '../plugins.js';

interface PanelRequest { projectDir:string; packageName:string; id:string; selection:PanelSelection; settings?:unknown }

if (parentPort) {
  const {projectDir, packageName, id, selection, settings} = workerData as PanelRequest;
  const controller = new AbortController();
  parentPort.once('message', () => controller.abort());
  try {
    const {registry} = await loadPlugins({projectDir, packages:[packageName], capabilities:runtimePluginCapabilities, settings});
    const panel = registry.panels.get(id);
    if (!panel?.renderView) throw new Error('Installed plugin no longer provides this terminal view');
    const text = await panel.renderView(Object.freeze(selection), controller.signal);
    if (typeof text !== 'string') throw new Error('Panel must return text');
    if (Buffer.byteLength(text) > 16384) throw new Error('Panel output exceeds 16 KiB');
    parentPort.postMessage({result:JSON.stringify(text)});
  } catch (error) {
    parentPort.postMessage({error:error instanceof Error ? error.message.slice(0,512) : 'Panel failed'});
  } finally { parentPort.close(); }
}
