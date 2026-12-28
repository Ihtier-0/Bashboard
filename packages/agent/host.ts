import type { Request, Reply } from '../core/model.ts';
import type { AgentClient } from './client.ts';

export interface NativeActions {
  confirm(message: string): Promise<boolean>;
  pickFile(): Promise<string | undefined>;
  copy(text: string): void | PromiseLike<void>;
  open(path: string): PromiseLike<unknown>;
}

export async function handle(
  client: AgentClient,
  native: NativeActions,
  request: Request,
): Promise<Reply> {
  try {
    if (request.action === 'pickFile') return { ok: true, value: await native.pickFile() };
    if (
      request.action === 'stopAll' &&
      !(await native.confirm(
        'Stop all running scripts for this configuration, including those started in other windows?',
      ))
    )
      return { ok: true, value: false };
    if (
      request.action === 'delete' &&
      !(await native.confirm('Remove this script from Bashboard in all windows?'))
    )
      return { ok: true, value: false };
    const value = await client.request(request);
    if (request.action === 'copy' || request.action === 'open') {
      if (typeof value !== 'string') throw new Error('Unexpected response');
      await native[request.action](value);
      return { ok: true };
    }
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
