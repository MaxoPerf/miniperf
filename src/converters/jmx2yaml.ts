#!/usr/bin/env node
import { runConverter } from "./core.js";
process.exitCode = runConverter("jmx2yaml", process.argv.slice(2));
