import { Ajv2020 } from 'ajv/dist/2020.js';
import type { Awaitable } from './index.js';

/** Metadata listed by the MCP server; evaluation receives only the host-selected result or diagnostics. */
export interface McpReadTool {
  schemaVersion: '1.0.0';
  source: 'results' | 'diagnostics';
  description: string;
  inputSchema: Record<string, unknown>;
  evaluate(options: Readonly<Record<string, unknown>>, context: {
    data: Readonly<Record<string, unknown>>;
    signal: AbortSignal;
  }): Awaitable<Record<string, unknown>>;
}
export const mcpReadToolSchema: Record<string,unknown> = {
  $schema:'https://json-schema.org/draft/2020-12/schema', $id:'urn:miniperf:mcp-read-tool:1.0.0',
  type:'object', properties:{
    schemaVersion:{const:'1.0.0'}, source:{enum:['results','diagnostics']},
    description:{type:'string',minLength:1,maxLength:1024},
    inputSchema:{type:'object',properties:{
      type:{const:'object'}, additionalProperties:{const:false},
      properties:{type:'object',maxProperties:32,propertyNames:{pattern:'^[a-zA-Z][a-zA-Z0-9_]{0,63}$'},additionalProperties:{
        type:'object',properties:{type:{enum:['string','number','integer','boolean']},description:{type:'string',maxLength:512},
          minimum:{type:'number'},maximum:{type:'number'},minLength:{type:'integer',minimum:0},maxLength:{type:'integer',minimum:0}},
        required:['type'],additionalProperties:false}},
      required:{type:'array',maxItems:32,uniqueItems:true,items:{type:'string'}}},
      required:['type','properties','additionalProperties'],additionalProperties:false}
  }, required:['schemaVersion','source','description','inputSchema'],additionalProperties:true,
};

let validator:ReturnType<Ajv2020['compile']>;
export function describeMcpReadTool(tool: McpReadTool): Omit<McpReadTool,'evaluate'> {
  if (typeof tool?.evaluate !== 'function') throw new Error('MCP read tool requires evaluate()');
  const {schemaVersion,source,description,inputSchema} = tool;
  const metadata = {schemaVersion,source,description,inputSchema};
  validator ??= new Ajv2020({strict:false}).compile(mcpReadToolSchema);
  if (!validator(metadata)) throw new Error(`Invalid MCP read tool: ${validator.errors?.map(e=>e.instancePath+' '+e.message).join('; ')}`);
  if ((inputSchema.required as string[] | undefined)?.some(key => !Object.hasOwn(inputSchema.properties as object,key))) {
    throw new Error('Required MCP tool option has no declared property');
  }
  return metadata;
}
