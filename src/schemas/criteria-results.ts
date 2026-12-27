const object = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });
export const criteriaResultsSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'urn:miniperf:criteria-results:1.0.0',
  title: 'Outcome of every pass or fail rule of a run',
  ...object({
    schema_version: { const: '1.0.0' },
    criteria: { type: 'array', maxItems: 1000, items: object({
      rule: { type: 'integer', minimum: 1 }, execution: { type: 'integer', minimum: 1 },
      threshold: { type: 'number' },
      written: { type: 'object', additionalProperties: false, required: ['subject', 'condition', 'threshold'],
        properties: Object.fromEntries(['subject', 'condition', 'threshold', 'label', 'logic', 'timeframe'].map(key => [key, { type: 'string', maxLength: 200 }])) },
      label: { type: 'string', maxLength: 200 }, text: { type: 'string', maxLength: 200 },
      outcome: { enum: ['breached', 'ok', 'no-data', 'skipped'] }, fail: { type: 'boolean' },
      actual: { type: ['number', 'null'] }, unit: { enum: ['s', '%', 'bytes', 'count'] },
    }, ['rule', 'text', 'outcome', 'fail', 'actual', 'unit', 'threshold']) },
  }, ['schema_version', 'criteria']),
};
