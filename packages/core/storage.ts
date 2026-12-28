import type { Workflow } from './workflow.ts';
import { MAX_ARCHIVE } from './log-buffer.ts';
import { DatabaseSync } from 'node:sqlite';
import { closeSync, lstatSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readJson } from './config.ts';
import {
  historyLimit,
  notificationKeys,
  validRetention,
  type Preferences,
  type Run,
  type RunSummary,
} from './model.ts';

export class Storage {
  private db: DatabaseSync;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const file = path + '.sqlite';
    if (!existsSync(file)) closeSync(openSync(file, 'wx', 0o600));
    if (!lstatSync(file).isFile()) throw new Error('Expected a regular SQLite file');
    this.db = new DatabaseSync(file);
    try {
      this.db.exec(`
       PRAGMA trusted_schema = OFF;
       PRAGMA busy_timeout = 2500;
       CREATE TABLE IF NOT EXISTS workflows(id TEXT PRIMARY KEY, definition TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS scripts(id TEXT PRIMARY KEY, source TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS runs(
         script TEXT NOT NULL, id TEXT NOT NULL, startedAt INTEGER NOT NULL,
         finishedAt INTEGER NOT NULL, exitCode INTEGER, status TEXT NOT NULL,
         outputBytes INTEGER NOT NULL, log TEXT NOT NULL, PRIMARY KEY(script,id));
       CREATE INDEX IF NOT EXISTS by_script ON runs(script,finishedAt DESC);
     `);
      const fields = new Set(
        this.db
          .prepare('PRAGMA table_info(runs)')
          .all()
          .map((row) => row.name),
      );
      for (const name of ['cpuMs', 'peakRssBytes', 'waitMs']) {
        if (!fields.has(name)) this.db.exec('ALTER TABLE runs ADD COLUMN ' + name + ' INTEGER');
      }
      if (!this.get('migrated')) {
        this.transaction(() => {
          const old = readJson(path + '.runs.json', {});
          for (const [id, runs] of Object.entries(old)) {
            if (!Array.isArray(runs)) throw new Error('Invalid run history');
            for (const run of runs.slice(0, historyLimit.default).reverse()) this.insert(id, run);
          }
          const settings = join(dirname(path), 'settings.json');
          if (settings !== path) {
            try {
              const prior = readJson(settings, {});
              this.preferences({
                language: prior.language === 'ru' ? 'ru' : 'en',
                theme: ['dark', 'light', 'system'].includes(prior.theme) ? prior.theme : 'dark',
              });
            } catch {
              /* A broken legacy preferences file must not block startup. */
            }
          }
          this.set('migrated', '1');
        });
      }
      // Preserve the shared choice once, then let each client change independently.
      if (this.get('vscodeTheme') === undefined) this.set('vscodeTheme', this.preferences().theme);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close() {
    this.db.close();
  }
  transaction<T>(work: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private get(k: string) {
    return this.db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
  }
  private set(k: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(k, value);
  }
  preferences(change: Partial<Preferences> = {}): Preferences {
    if (change.retention !== undefined) {
      if (!validRetention(change.retention)) throw new Error('Unsupported history limit');
      this.set('retention', String(change.retention));
    }
    const limit = Number(this.get('retention'));
    if (change.language) this.set('language', change.language);
    if (change.theme) this.set('theme', change.theme);
    if (change.vscodeTheme) this.set('vscodeTheme', change.vscodeTheme);
    for (const key of notificationKeys)
      if (typeof change[key] === 'boolean') this.set(key, change[key] ? '1' : '0');
    const theme = this.get('theme');
    const vscodeTheme = this.get('vscodeTheme');
    return {
      notifySuccess: this.get('notifySuccess') === '1',
      notifyFailure: this.get('notifyFailure') === '1',
      notifyWaiting: this.get('notifyWaiting') === '1',
      retention: validRetention(limit) ? limit : historyLimit.default,
      language: this.get('language') === 'ru' ? 'ru' : 'en',
      theme: theme === 'system' || theme === 'light' ? theme : 'dark',
      vscodeTheme: vscodeTheme === 'system' || vscodeTheme === 'light' ? vscodeTheme : 'dark',
    };
  }
  workflows(): Workflow[] {
    return this.db
      .prepare('SELECT definition FROM workflows ORDER BY rowid')
      .all()
      .map((row) => JSON.parse(String(row.definition)));
  }
  saveWorkflow(item: Workflow) {
    this.db
      .prepare(
        'INSERT INTO workflows VALUES(?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition',
      )
      .run(item.id, JSON.stringify(item));
  }
  deleteWorkflow(id: string) {
    this.db.prepare('DELETE FROM workflows WHERE id=?').run(id);
  }
  content(id: string) {
    const text = this.db.prepare('SELECT source FROM scripts WHERE id=?').get(id)?.source;
    if (typeof text !== 'string')
      throw new Error('Missing inline source. Restore the matching .sqlite file.');
    return text;
  }
  write(id: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO scripts VALUES(?,?)').run(id, value);
  }
  remove(id: string) {
    this.db.prepare('DELETE FROM scripts WHERE id=?').run(id);
  }
  private insert(script: string, r: Run) {
    this.db
      .prepare(
        'INSERT INTO runs(script,id,startedAt,finishedAt,exitCode,status,outputBytes,log,cpuMs,peakRssBytes,waitMs) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        script,
        r.id,
        r.startedAt,
        r.finishedAt,
        r.exitCode,
        r.status,
        r.outputBytes,
        r.log.slice(-MAX_ARCHIVE),
        r.cpuMs ?? null,
        r.peakRssBytes ?? null,
        r.waitMs ?? null,
      );
  }
  record(script: string, r: Run) {
    this.transaction(() => {
      this.insert(script, r);
      this.db
        .prepare(
          'DELETE FROM runs WHERE rowid IN (SELECT rowid FROM runs WHERE script=? ORDER BY finishedAt DESC,rowid DESC LIMIT -1 OFFSET ?)',
        )
        .run(script, this.preferences().retention);
    });
  }
  history(script: string) {
    return this.db
      .prepare(
        'SELECT id,startedAt,finishedAt,exitCode,status,outputBytes,cpuMs,peakRssBytes,waitMs FROM runs WHERE script=? ORDER BY finishedAt DESC,rowid DESC LIMIT ?',
      )
      .all(script, historyLimit.max)
      .map((row) => ({ ...row }) as unknown as RunSummary);
  }
  log(script: string, run: string) {
    const value = this.db
      .prepare('SELECT log FROM runs WHERE script=? AND id=?')
      .get(script, run)?.log;
    if (typeof value !== 'string') throw new Error('Run not found');
    return value;
  }
}
