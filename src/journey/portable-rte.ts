// Kept byte-identical in the portable inspector and the managed worker.
// Accept only reviewed data. Never forward arbitrary sampler settings.
type Row = Record<string, unknown>;

function invalid(): never {
  throw Error(
    'Expected a portable JMeter terminal session with a fixed host:port, matching terminal type, explicit transport, CONNECT, ENTER and DISCONNECT.',
  );
}

function fields(value: unknown, allowed: string[]): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const result: Row = {};
  for (const [key, child] of Object.entries(value)) {
    const name = allowed.find(
      (k) => key === k || key === k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()),
    );
    if (!name || Object.hasOwn(result, name)) invalid();
    result[name] = child;
  }
  return result;
}

function timeout(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,5}(ms|s|m)$/.test(value)) invalid();
  const ms = parseInt(value, 10) * (value.endsWith('ms') ? 1 : value.endsWith('m') ? 60000 : 1000);
  if (ms > 300000) invalid();
}

function request(value: unknown, index: number, last: number) {
  const operation = index === 0 ? 'CONNECT' : index === last ? 'DISCONNECT' : 'SEND_INPUT';
  const allowed = ['label', 'rte-action'];
  if (operation !== 'DISCONNECT') allowed.push('wait-for');
  if (operation === 'SEND_INPUT') allowed.push('attention-key', 'fields');
  const row = fields(value, allowed);
  const label = row['label'];
  if (
    row['rte-action'] !== operation ||
    typeof label !== 'string' ||
    !label.trim() ||
    label.length > 256 ||
    /\p{Cc}|\$\{/u.test(label)
  )
    invalid();
  if (operation === 'SEND_INPUT') {
    if (row['attention-key'] !== 'ENTER') invalid();
    const input = row['fields'];
    if (input !== undefined && (!Array.isArray(input) || input.length)) invalid();
  }
  if (row['wait-for'] !== undefined) {
    const wait = fields(row['wait-for'], ['text']);
    const text = fields(wait['text'], ['regex', 'timeout']);
    if (typeof text['regex'] !== 'string' || !/^[\p{L}\p{N} _:/-]{1,256}$/u.test(text['regex']))
      invalid();
    timeout(text['timeout']);
    row['wait-for'] = { text };
  }
  return row;
}

export function validateRteScenario(source: Row): Row {
  const scenario = fields(source, [
    'protocol',
    'rte-server',
    'rte-protocol',
    'rte-config',
    'requests',
  ]);
  if (scenario['protocol'] !== 'rte') invalid();
  const address = scenario['rte-server'];
  if (typeof address !== 'string') invalid();
  const match = /^([a-zA-Z0-9.-]{1,253}):([1-9]\d{0,4})$/.exec(address);
  if (!match || Number(match[2]) > 65535) invalid();
  const labels = match[1]!.split('.');
  if (labels.some((s) => !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(s))) invalid();
  if (
    /^[0-9.]+$/.test(match[1]!) &&
    (labels.length !== 4 || labels.some((s) => /^0\d/.test(s) || Number(s) > 255))
  )
    invalid();
  const config = fields(scenario['rte-config'], ['ssl', 'terminal-type', 'connection-timeout']);
  if (config['ssl'] !== 'NONE' && config['ssl'] !== 'TLS') invalid();
  if (config['connection-timeout'] !== undefined) timeout(config['connection-timeout']);
  const model = config['terminal-type'];
  const protocol = scenario['rte-protocol'];
  if (
    typeof model !== 'string' ||
    !(
      (protocol === 'VT420' && model === 'VT420-7') ||
      (protocol === 'TN3270' && /^IBM-3278-M[2-5](?:-E)?$/.test(model)) ||
      (protocol === 'TN5250' && ['IBM-3179-2', 'IBM-3477-FC'].includes(model))
    )
  )
    invalid();
  const requests = scenario['requests'];
  if (!Array.isArray(requests) || requests.length < 3) invalid();
  return {
    ...scenario,
    'rte-config': config,
    requests: requests.map((item, index) => request(item, index, requests.length - 1)),
  };
}
