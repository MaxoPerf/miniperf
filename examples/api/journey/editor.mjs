import { importAIEditorLines, inspectJourney } from '@maxoperf/miniperf';
import assert from 'node:assert/strict';

const rows = [
  { lineId: 'gate', text: 'If loop.first:', depth: 1 },
  { lineId: 'pick', text: 'Click Reserve', depth: 2, executionMode: 'compiled',
    guidance: ['Use the catalog'], pin: [{ by: 'id', value: 'reserve' }] },
  { lineId: 'other', text: 'Otherwise:', depth: 1 },
  { lineId: 'review', text: 'Check the title', depth: 2, executionMode: 'runtime' },
];
const { yaml, lines, separators } = importAIEditorLines([
  { lineId: 'visits', text: 'Repeat 2 times:' },
  ...rows,
]);
assert.deepEqual(separators, [{ line: 4, id: 'other', parentId: 'gate' }]);
assert.equal(lines.find(row => row.id === 'pick').line, 3);
const selected = inspectJourney(yaml).steps.find(step => step.path.includes('then'));
assert.equal(selected.readOnly, false);
console.log('pick maps from row 3 to YAML line ' + selected.line + '. other belongs to gate.');
