#!/usr/bin/env node
import { main } from './cli/main.ts';
import { factoryVersion } from './factory-version.ts';

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
  console.log(factoryVersion());
} else process.exitCode = await main(args);
