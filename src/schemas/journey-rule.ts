import {z} from 'zod';
import {controlLabel,validControlLabels} from '../journey/control.js';
import {httpTest,pagePredicateSchema,pageTest,predicateSchema} from '../journey/predicate.js';

// JSON Schema readers can check domains and outputs without the original
// prompt. Preparation additionally binds the exact choices and source.
const tests=predicateSchema.shape.cases.element.shape.test.options;
const browserTest=z.union(tests.filter(test=>['text','element'].includes(test.shape.kind.value)));
function rule(domain:'browser'|'http',test:typeof httpTest|typeof browserTest){
  const yes=z.strictObject({test,value:z.literal(true)});
  const label=yes.extend({value:z.string().regex(controlLabel)});
  return predicateSchema.extend({
    domain:z.literal(domain),
    cases:z.union([z.tuple([yes]),z.array(label).min(2).max(100).refine(rows=>validControlLabels(rows.map(row=>row.value)))]),
  });
}
const oldRules=[rule('http',httpTest),rule('browser',browserTest)] as const;
export const publishedPredicate=z.union(oldRules);
// Lock 1.6.0 also reads rules of version 2, which have more page tests. Older locks keep the schema above.
const pageRule=(()=>{
  const yes=z.strictObject({test:pageTest,value:z.literal(true)});
  const label=yes.extend({value:z.string().regex(controlLabel)});
  return pagePredicateSchema.extend({cases:z.union([z.tuple([yes]),z.array(label).min(2).max(100).refine(rows=>validControlLabels(rows.map(row=>row.value)))])});
})();
// One flat union: a reader of the older shape still sees every older branch unchanged.
export const publishedAnyPredicate=z.union([...oldRules,pageRule]);
