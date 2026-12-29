import { dirname, resolve } from 'node:path';
import { stat, writeFile, readFile } from 'node:fs/promises';
import { readFolder, folderLimit } from '../core/folder.ts';
import { writeJson } from '../core/config.ts';
import { sourcePath } from '../core/source.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { discover } from '../core/discover.ts';
import type { Request, Reply, Snapshot, DeletePrompt } from '../core/model.ts';
import type { AgentClient } from './client.ts';

export interface NativeActions {
  pickWorkspace?: () => Promise<string | undefined>;
  saveFolder?: (name: string) => Promise<string | undefined>;
  pickFolderFile?: () => Promise<string | undefined>;
  saveLog?: () => Promise<string | undefined>;
  reveal?: (path: string, line: number) => PromiseLike<unknown> | void;
  confirmDelete?: (script: Omit<DeletePrompt, 'token'>) => Promise<boolean>;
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
    if (request.action === 'readFolder') {
      const path = await native.pickFolderFile?.();
      if (!path) return { ok: true, value: false };
      const info = await stat(path);
      if (!info.isFile() || !/\.json$/i.test(path)) throw Error('Choose a valid Bashboard file.');
      if (info.size > folderLimit) throw Error('Bashboard files are limited to 3 MiB.');
      let data: unknown;
      try {
        data = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
      } catch {
        throw Error('Choose a valid Bashboard file.');
      }
      return { ok: true, value: readFolder(data) };
    }
    if (request.action === 'exportFolder') {
      const folder = readFolder(
        await client.request({
          action: 'folderData',
          target: request.target,
          options: { preferences: !!request.preview.preferences, rules: !!request.preview.rules },
        }),
      );
      if (JSON.stringify(folder) !== JSON.stringify(readFolder(request.preview)))
        throw Error('Library changed. Review the export again.');
      const name =
        folder.name
          .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
          .slice(0, 100)
          .trim() || 'Folder';
      const file = await native.saveFolder?.(name + '.bashboard.json');
      if (!file) return { ok: true, value: false };
      if (!/\.json$/i.test(file)) throw Error('Choose a .json file.');
      const state = (await client.request({ action: 'snapshot' })) as Snapshot;
      sourcePath(state.configPath, file);

      const text = JSON.stringify(folder, null, 2) + '\n';
      if (Buffer.byteLength(text) > folderLimit)
        throw Error('Bashboard files are limited to 3 MiB.');
      writeJson(file, folder);
      return { ok: true, value: true };
    }
    if (request.action === 'exportLog') {
      if (!native.saveLog || typeof request.text !== 'string') throw new Error('Cannot export log');
      const path = await native.saveLog();
      if (!path) return { ok: true, value: false };
      if (!/\.(log|txt)$/i.test(path)) throw new Error('Choose a .log or .txt file');
      await writeFile(path, request.text, { encoding: 'utf8', mode: 0o600 });
      return { ok: true, value: true };
    }
    if (request.action === 'openLogPath') {
      const { path, line = 1 } = request;
      if (
        !native.reveal ||
        typeof path !== 'string' ||
        !path ||
        path.length > 4096 ||
        /[\x00-\x1f]|^[\\/]{2}|^[a-z][a-z0-9+.-]+:/i.test(path) ||
        !Number.isSafeInteger(line) ||
        line < 1
      )
        throw new Error('Invalid local path');
      const state = (await client.request({ action: 'snapshot' })) as Snapshot;
      const script = state.scripts.find((s) => s.id === request.id);
      if (!script) throw new Error('Script not found');
      const base = dirname(state.configPath);
      const cwd = script.cwd
        ? resolve(script.project ?? base, script.cwd)
        : script.path
          ? dirname(resolve(base, script.path))
          : (script.project ?? base);
      const target = resolve(cwd, path);
      if (/^[\\/]{2}/.test(target) || !(await stat(target)).isFile())
        throw new Error('Invalid local path');
      await native.reveal(target, line);
      return { ok: true, value: true };
    }
    if (request.action === 'discover') {
      const folder = await native.pickFile(true);
      return { ok: true, value: folder ? await discover(folder) : undefined };
    }
    if (request.action === 'pickWorkspace')
      return { ok: true, value: await native.pickWorkspace?.() };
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
      if (removing?.workflowRunId) throw Error('Stop the workflow first.');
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
      const answer =
        removing && native.confirmDelete
          ? await native.confirmDelete({ name: removing.name, path: removing.path, running })
          : await native.confirm(prompts[request.action][ru ? 1 : 0], ru);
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

// Each window owns its prompt. Closing it, a failed post or an expired request cancels deletion.
export function deletionDialog(post: (prompt: DeletePrompt) => void | PromiseLike<boolean>) {
  let pending: { token: string; complete: (answer: boolean) => void } | undefined;
  function cancel() {
    pending?.complete(false);
  }
  function answer(token: string, choice: boolean) {
    if (pending && pending.token === token) pending.complete(choice === true);
  }
  async function confirmDelete(script: Omit<DeletePrompt, 'token'>) {
    if (pending) return false;
    const token = randomUUID();
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => answer(token, false), 55000);
      pending = {
        token,
        complete: (choice) => {
          clearTimeout(timer);
          pending = undefined;
          resolve(choice);
        },
      };
      try {
        Promise.resolve(post({ ...script, token })).then(
          (sent) => {
            if (sent === false) answer(token, false);
          },
          () => answer(token, false),
        );
      } catch {
        answer(token, false);
      }
    });
  }
  return { cancel, answer, confirmDelete };
}
