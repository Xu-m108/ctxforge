#!/usr/bin/env node
import { main } from '../src/cli/index.js';

main(process.argv.slice(2)).catch((error) => {
  console.error(`ctxforge: ${error.message}`);
  process.exitCode = 1;
});
