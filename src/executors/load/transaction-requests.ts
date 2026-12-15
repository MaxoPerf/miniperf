import {isObject} from '../../plan.js';
import {workloadTransaction} from '../../workload-keys.js';

// The flat adapters consume only leaves. The packer uses the same traversal to
// check destinations, but keeps the authored hierarchy in the frozen archive.
export function* requestLeaves(items:unknown[],engine:string,portable=false):Generator<unknown> {
  const parents=new Set<object>();
  function* walk(list:unknown[]):Generator<unknown>{
    if(parents.has(list)||parents.size>=64)throw Error('Recursive or deeply nested '+engine+' transaction');
    parents.add(list);
    for(const item of list){
      if(!isObject(item)||!Object.hasOwn(item,'transaction')){
        yield item;
        continue;
      }
      const group=engine==='JMeter'?workloadTransaction(item):item;
      for(const [key,value] of Object.entries(group)){
        if(key==='transaction'||key==='do')continue;
        if(engine==='JMeter' && ['include-timers','force-parent-sample'].includes(key) && typeof value==='boolean')continue;
        throw Error('Unsupported '+engine+' transaction field: '+key);
      }
      if(typeof group.transaction!=='string'||!group.transaction.trim()||
         (portable && group.transaction.includes('${'))||!Array.isArray(group.do)||!group.do.length)
        throw Error(engine+' transactions require a name and a nonempty do list');
      yield* walk(group.do);
    }
    parents.delete(list);
  }
  yield* walk(items);
}
