import { discover } from '../core/discover.ts';
import type { Request, Reply } from '../core/model.ts';
import type { AgentClient } from './client.ts';

export interface NativeActions {
  confirm(message: string, ru?: boolean): Promise<boolean>;
  pickFile(directory?: boolean): Promise<string | undefined>;
  copy(text: string): void | PromiseLike<void>;
  open(path: string): PromiseLike<unknown>;
}

export async function handle(
  client: AgentClient,
  native: NativeActions,
  request: Request,
): Promise<Reply> {
  try {
    if (request.action === 'discover') {
      const folder = await native.pickFile(true);
      return { ok: true, value: folder ? await discover(folder) : undefined };
    }
    if (request.action === 'pickFile' || request.action === 'pickDirectory')
      return { ok: true, value: await native.pickFile(request.action === 'pickDirectory') };
    if (
      request.action === 'discard' ||
      request.action === 'stopAll' ||
      request.action === 'delete'
    ) {
      const ru =
        ((await client.request({ action: 'snapshot' })) as import('../core/model.ts').Snapshot)
          .preferences.language === 'ru';
      const prompts = {
        discard: ['Discard unsaved changes?', 'Отменить несохранённые изменения?'],
        stopAll: [
          'Stop all scripts for this configuration in all windows?',
          'Остановить все скрипты этой конфигурации во всех окнах?',
        ],
        delete: [
          'Remove the script and its inline source? External files will be kept.',
          'Удалить скрипт вместе со встроенным кодом? Внешние файлы сохранятся.',
        ],
      };
      const answer = await native.confirm(prompts[request.action][ru ? 1 : 0], ru);
      if (!answer || request.action === 'discard') return { ok: true, value: answer };
    }
    const value = await client.request(request);
    if (request.action === 'copy' || request.action === 'open' || request.action === 'openDraft') {
      if (typeof value !== 'string') throw new Error('Unexpected response');
      if (request.action === 'copy') await native.copy(value);
      else await native.open(value);
      return { ok: true };
    }
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
