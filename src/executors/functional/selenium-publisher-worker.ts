import {createInterface} from 'node:readline';
import {TestDataPublisher} from './selenium-publisher.js';

let publisher:TestDataPublisher|undefined;
for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  try {
    const message=JSON.parse(line);
    if (!publisher) publisher=new TestDataPublisher(message.endpoint);
    else await publisher.perform(message.action,message.rowIndex);
    process.stdout.write('{"ok":true}\n');
  } catch (error) {
    const message=error instanceof SyntaxError ? 'Invalid test data orchestration message' : (error as Error).message;
    process.stdout.write(JSON.stringify({error:message})+'\n');
  }
}
