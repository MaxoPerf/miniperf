#!/usr/bin/env node
import { runConverter } from "./core.js";
process.exitCode = runConverter("soapui2yaml", process.argv.slice(2));
