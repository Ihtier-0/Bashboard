import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { VERSION } from '../../packages/agent/protocol.ts';

// Run both sides of the actual transport with an adjacent protocol number,
// without adding a version override to either production entry point.
export async function peer(dir: string, version = VERSION - 1) {
  const root = join(dir, 'peer-' + version);
  for (const folder of ['agent', 'core'])
    cpSync(join('packages', folder), join(root, folder), { recursive: true });
  const file = join(root, 'agent', 'protocol.ts');
  const source = readFileSync(file, 'utf8');
  const line = 'export const VERSION = ' + VERSION + ';';
  if (!source.includes(line)) throw Error('Protocol declaration not found');
  writeFileSync(file, source.replace(line, 'export const VERSION = ' + version + ';'));
  const server: typeof import('../../packages/agent/server.ts') = await import(
    pathToFileURL(join(root, 'agent', 'server.ts')).href
  );
  const client: typeof import('../../packages/agent/client.ts') = await import(
    pathToFileURL(join(root, 'agent', 'client.ts')).href
  );
  return { startAgent: server.startAgent, AgentClient: client.AgentClient };
}
