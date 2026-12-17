import type {LifecycleModule} from '@maxoperf/miniperf-sdk';
import {externalExecutor} from './classic/external.js';
import {grinderExecutor} from './classic/grinder.js';
import {tsungExecutor} from './classic/tsung.js';
import {vegetaExecutor} from './classic/vegeta.js';
import {siegeExecutor} from './classic/siege.js';
import {gatlingExecutor} from './classic/gatling.js';
import {abExecutor} from './classic/ab.js';
export const classicExecutors:Record<string,LifecycleModule> = {ab:abExecutor,gatling:gatlingExecutor,siege:siegeExecutor,vegeta:vegetaExecutor,tsung:tsungExecutor,grinder:grinderExecutor,external:externalExecutor};
