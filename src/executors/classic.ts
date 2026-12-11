import type {LifecycleModule} from '@maxoperf/miniperf-sdk';
import {gatlingExecutor} from './classic/gatling.js';
import {abExecutor} from './classic/ab.js';
export const classicExecutors:Record<string,LifecycleModule> = {ab:abExecutor,gatling:gatlingExecutor};
