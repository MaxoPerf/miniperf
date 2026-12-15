#!/usr/bin/env node
import { runConverter } from "./core.js";
process.exitCode = runConverter("swagger2yaml", process.argv.slice(2));
