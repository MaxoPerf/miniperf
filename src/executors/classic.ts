import type {LifecycleModule} from '@maxoperf/miniperf-sdk';
import {vegetaExecutor} from './classic/vegeta.js';
import {siegeExecutor} from './classic/siege.js';
import {gatlingExecutor} from './classic/gatling.js';
import {abExecutor} from './classic/ab.js';
export const classicExecutors:Record<string,LifecycleModule> = {ab:abExecutor,gatling:gatlingExecutor,siege:siegeExecutor,vegeta:vegetaExecutor};
