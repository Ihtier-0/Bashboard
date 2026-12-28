import { setTimeout as delay } from 'node:timers/promises';
import { discover } from '../core/discover.ts';
import type { Request, Reply, Snapshot } from '../core/model.ts';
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
      const snapshot = async () => (await client.request({ action: 'snapshot' })) as Snapshot;
      const before = await snapshot();
      const ru = before.preferences.language === 'ru';
      const removing =
        request.action === 'delete' ? before.scripts.find((s) => s.id === request.id) : undefined;
      const running = removing?.startedAt !== undefined;
      const prompts = {
        discard: ['Discard unsaved changes?', 'Отменить несохранённые изменения?'],
        stopAll: [
          'Stop all scripts for this configuration in all windows?',
          'Остановить все скрипты этой конфигурации во всех окнах?',
        ],
        delete: [
          (running ? 'Stop and remove ' : 'Remove ') +
            '“' +
            removing?.name +
            '”? ' +
            (removing?.path ? 'The file will be kept.' : 'The inline code will be deleted.'),
          (running ? 'Остановить и удалить ' : 'Удалить ') +
            '«' +
            removing?.name +
            '»? ' +
            (removing?.path ? 'Файл останется на диске.' : 'Встроенный код будет удалён.'),
        ],
      };
      if (request.action === 'delete' && !removing) throw new Error('Script not found');
      const answer = await native.confirm(prompts[request.action][ru ? 1 : 0], ru);
      if (!answer || request.action === 'discard') return { ok: true, value: answer };
      if (request.action === 'delete' && removing) {
        const current = async () => (await snapshot()).scripts.find((s) => s.id === request.id);
        const row = await current();
        if (!row || row.name !== removing.name || row.path !== removing.path)
          throw new Error('The script changed. Try again.');
        if (running && row.startedAt !== undefined) {
          // A different client may have restarted this script during the prompt.
          await client.request({ action: 'stop', id: row.id, startedAt: removing.startedAt });
          const end = Date.now() + 6000;
          while ((await current())?.startedAt === removing.startedAt) {
            if (Date.now() > end) throw new Error('The script is still stopping. Try again.');
            await delay(50);
          }
        }
      }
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
