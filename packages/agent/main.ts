import { startAgent } from './server.ts';
import { locate } from './endpoint.ts';
import { dirname } from 'node:path';

declare const __BASHBOARD_VERSION__: string;
if (process.argv.length === 3 && process.argv[2] === '--version') {
  console.log(__BASHBOARD_VERSION__);
  process.exit(0);
}
const [, , config, file, idle] = process.argv;
if (!config || !file || !Number.isSafeInteger(Number(idle)) || Number(idle) <= 0)
  throw new Error('Invalid Bashboard Agent launch parameters');
delete process.env.ELECTRON_RUN_AS_NODE;
const location = locate(config, dirname(file));
if (location.file !== file) throw new Error('Configuration path changed during launch');
startAgent(location, Number(idle)).catch((error) => {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
});
