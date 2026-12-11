import type {LifecycleModule} from '@maxoperf/miniperf-sdk';
import {abExecutor} from './classic/ab.js';
export const classicExecutors:Record<string,LifecycleModule> = {ab:abExecutor};
