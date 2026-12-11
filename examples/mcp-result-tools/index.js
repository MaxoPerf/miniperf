/** @type {import('@maxoperf/miniperf-sdk').Plugin} */
export default {
  manifest: {
    id: 'latency', packageVersion: '1.0.0', sdkVersion: '^0.1.0',
    configSchema: {type:'object'}, hooks: [], sampleKinds: [], controls: [], capabilities: ['mcp:read'],
  },
  contributions: {
    mcpTools: {
      budget: {
        schemaVersion: '1.0.0', source: 'results', description: 'Compare the selected p95 with a millisecond budget.',
        inputSchema: {type:'object', properties:{budgetMs:{type:'number',minimum:0}}, required:['budgetMs'], additionalProperties:false},
        evaluate(options, context) {
          const p95Ms = context.data.p95Ms;
          return {p95Ms, budgetMs:options.budgetMs, overBudget:typeof p95Ms === 'number' ? p95Ms > Number(options.budgetMs) : null};
        },
      },
    },
  },
};
