import {z} from 'zod';

// Region availability belongs to the project and server catalog. Keep the
// reviewed order, which determines worker indices and CSV shard boundaries.
export const cloudRegions=z.array(z.strictObject({
  region:z.string().max(63).regex(/^[a-z]{2}(?:-[a-z]+)+-[1-9][0-9]*$/),
  count:z.int().min(1).max(10000),
  weight:z.number().positive().max(1000000)
})).min(2).max(100).refine(rows=>
  new Set(rows.map(row=>row.region)).size===rows.length&&
  rows.reduce((total,row)=>total+row.count,0)<=10000
);
