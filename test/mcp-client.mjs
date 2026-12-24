import {appendFileSync} from 'node:fs';
import {Client as SdkClient} from '@modelcontextprotocol/sdk/client/index.js';

// Keep only the names of completed calls. Arguments and results may contain secrets.
export const exercised=new Set();
export class Client extends SdkClient {
  async callTool(request,...options){
    const result=await super.callTool(request,...options);
    if(!result.isError){
      exercised.add(request.name);
      const report=process.env.MINIPERF_TEST_REPORT;
      if(report)appendFileSync(report,JSON.stringify({mcpTool:request.name})+'\n');
    }
    return result;
  }
}
