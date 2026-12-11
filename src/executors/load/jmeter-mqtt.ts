import { durationMs } from '../../plan.js';
import { bool, element, prop } from './jmeter-elements.js';

type Command = 'connect' | 'publish' | 'subscribe' | 'disconnect';
const samplers: Record<Command, string> = {
  connect: 'ConnectSampler',
  publish: 'PubSampler',
  subscribe: 'SubSampler',
  disconnect: 'DisConnectSampler',
};

function scalar(value: unknown, field: string): string {
  if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)))
    return String(value);
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  throw new Error('Invalid MQTT ' + field);
}

function minimumCount(value: unknown): number | undefined {
  if (value === undefined || value === null || value === false || value === 0 || value === '') return;
  const count = Number(value);
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^\d+$/.test(String(value)) ||
    !Number.isSafeInteger(count) ||
    count > 2147483647
  )
    throw new Error('MQTT min-count must be a nonnegative integer');
  return count;
}

function countCheck(count: number): string {
  // The sampler records the count in its result message. An unrelated plugin error keeps its native verdict.
  const script = `def result = prev.getResponseMessage() =~ /Received (\\d+) of message./
if (result.find() && result.group(1).toInteger() < ${count}) {
    prev.setResponseMessage('Number of received messages is too low: ' + result.group(1))
    prev.setSuccessful(false)
}`;
  return element(
    'JSR223PostProcessor',
    'TestBeanGUI',
    'JSR223PostProcessor',
    prop('scriptLanguage', 'groovy') + prop('cacheKey', 'true') + prop('script', script),
  );
}

export function mqttSampler(
  request: Record<string, unknown>,
  commonChildren = '',
  checks?: MqttCheckResults,
): string {
  const cmd = request.cmd;
  if (typeof cmd !== 'string' || !Object.hasOwn(samplers, cmd)) throw new Error('Unsupported MQTT cmd');
  const supported = [
    'cmd',
    'label',
    ...(cmd === 'connect'
      ? ['addr']
      : cmd === 'publish'
        ? ['topic', 'message']
        : cmd === 'subscribe'
          ? ['topic', 'time', 'min-count']
          : []),
  ];
  const unknown = Object.keys(request).filter((key) => !supported.includes(key));
  if (unknown.length) throw new Error('Unsupported MQTT ' + cmd + ' fields: ' + unknown.join(', '));
  const label = scalar(request.label ?? cmd, 'label');
  let properties = '',
    children = commonChildren;
  switch (cmd) {
    case 'connect':
      properties =
        prop('mqtt.server', scalar(request.addr ?? '127.0.0.1', 'addr')) +
        prop('mqtt.port', '1883') +
        prop('mqtt.version', '3.1') +
        prop('mqtt.conn_timeout', '10') +
        prop('mqtt.protocol', 'TCP') +
        prop('mqtt.ws_path', '') +
        bool('mqtt.dual_ssl_authentication', false) +
        prop('mqtt.clientcert_file_path', '') +
        prop('mqtt.clientcert_password', '') +
        prop('mqtt.client_id_prefix', 'conn_') +
        bool('mqtt.client_id_suffix', true) +
        prop('mqtt.conn_keep_alive', '300') +
        prop('mqtt.conn_attampt_max', '0') +
        prop('mqtt.reconn_attampt_max', '0') +
        prop('mqtt.conn_clean_session', 'true');
      break;
    case 'publish':
    case 'subscribe':
      if (request.topic === undefined) throw new Error('MQTT topic is required for ' + cmd);
      properties = prop('mqtt.topic_name', scalar(request.topic, 'topic')) + prop('mqtt.qos_level', '0');
      if (cmd === 'publish') {
        properties +=
          bool('mqtt.add_timestamp', true) +
          prop('mqtt.message_type', 'String') +
          prop('mqtt.message_type_fixed_length', '1024') +
          prop('mqtt.message_to_sent', scalar(request.message ?? '', 'message')) +
          bool('mqtt.retained_message', false);
      } else {
        const interval = Math.floor(durationMs(request.time ?? 1) / 1000) * 1000;
        properties +=
          bool('mqtt.add_timestamp', false) +
          bool('mqtt.debug_response', false) +
          prop('mqtt.sample_condition', 'specified elapsed time (ms)') +
          prop('mqtt.sample_condition_value', interval);
        const minimum = minimumCount(request['min-count']);
        if (minimum !== undefined) {
          children += countCheck(minimum);
          checks?.record(label, minimum);
        }
      }
      break;
  }
  const klass = samplers[cmd as Command];
  return element(
    'net.xmeter.samplers.' + klass,
    'net.xmeter.gui.' + klass + 'UI',
    label,
    properties,
    children,
  );
}

// A native 200 is a plugin result code. The exact generated postprocessor can still fail its authored check.
export class MqttCheckResults {
  private readonly maximum = new Map<string, number>();
  record(label: string, minimum: number) {
    this.maximum.set(label, Math.max(minimum, this.maximum.get(label) ?? 0));
  }
  failed(label: string, code: string | undefined, message: string | undefined): boolean {
    const minimum = this.maximum.get(label);
    if (minimum === undefined || code !== '200') return false;
    const match = /^Number of received messages is too low: (\d+)$/.exec(message ?? '');
    return match !== null && Number(match[1]) < minimum;
  }
}
