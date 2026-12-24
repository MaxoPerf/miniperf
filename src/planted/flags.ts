import {parseArgs} from 'node:util';

export const planted=(args:string[])=>parseArgs({args,options:{'planted-one':{type:'boolean'},'planted-two':{type:'boolean'}}});
