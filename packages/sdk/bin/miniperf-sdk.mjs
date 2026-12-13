#!/usr/bin/env node
import {sdkCommand} from './commands.mjs';
try { await sdkCommand(process.argv.slice(2)); }
catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
