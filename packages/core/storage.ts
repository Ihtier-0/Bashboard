import { targetKey } from './automation.ts';
import type { Rule, RuleTarget } from './model.ts';
import type { StoredProfile } from './profiles.ts';
import { summarize, type Workflow, type WorkflowRun, type WorkflowSummary } from './workflow.ts';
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
       CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, definition TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS automation(target TEXT PRIMARY KEY, definition TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS automation_v2(target TEXT PRIMARY KEY, definition TEXT NOT NULL);
       CREATE TRIGGER IF NOT EXISTS replace_newer_rule AFTER INSERT ON automation
       BEGIN DELETE FROM automation_v2 WHERE target=NEW.target; END;
       CREATE TABLE IF NOT EXISTS workflow_runs(
         workflow TEXT NOT NULL, id TEXT PRIMARY KEY, finishedAt INTEGER NOT NULL,
         summary TEXT NOT NULL, graph TEXT NOT NULL);
       CREATE INDEX IF NOT EXISTS by_workflow ON workflow_runs(workflow,finishedAt DESC);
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
                theme: ['dark', 'light', 'system'].includes(prior.theme) ? prior.theme : 'system',
              });
            } catch {
              /* A broken legacy preferences file must not block startup. */
            }
          }
          this.set('migrated', '1');
        });
      }
      // The extension follows its window until the user chooses a fixed palette.
      if (this.get('vscodeTheme') === undefined) this.set('vscodeTheme', 'system');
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
    if (typeof change.closeToTray === 'boolean')
      this.set('closeToTray', change.closeToTray ? '1' : '0');
    for (const key of notificationKeys)
      if (typeof change[key] === 'boolean') this.set(key, change[key] ? '1' : '0');
    const theme = this.get('theme');
    const vscodeTheme = this.get('vscodeTheme');
    return {
      notifySuccess: this.get('notifySuccess') !== '0',
      notifyFailure: this.get('notifyFailure') !== '0',
      notifyWaiting: this.get('notifyWaiting') !== '0',
      notifySlowdown: this.get('notifySlowdown') !== '0',
      closeToTray: this.get('closeToTray') === '1',
      retention: validRetention(limit) ? limit : historyLimit.default,
      language: this.get('language') === 'ru' ? 'ru' : 'en',
      theme: theme === 'dark' || theme === 'light' ? theme : 'system',
      vscodeTheme: vscodeTheme === 'dark' || vscodeTheme === 'light' ? vscodeTheme : 'system',
    };
  }
  rules(): Rule[] {
    return this.db
      .prepare('SELECT definition FROM automation UNION ALL SELECT definition FROM automation_v2')
      .all()
      .map((row) => JSON.parse(String(row.definition)));
  }
  saveRule(rule: Rule) {
    // Older Agents must never arm a paused rule, or treat a weekly rule as daily.
    // An edit by a legacy client replaces the newer rule through the trigger.
    if (rule.paused || rule.schedule.kind === 'weekly' || rule.schedule.kind === 'folder') {
      this.transaction(() => {
        const key = targetKey(rule.target);
        this.db.prepare('DELETE FROM automation WHERE target=?').run(key);
        this.db
          .prepare('INSERT OR REPLACE INTO automation_v2 VALUES(?,?)')
          .run(key, JSON.stringify(rule));
      });
      return;
    }
    this.db
      .prepare('INSERT OR REPLACE INTO automation VALUES(?,?)')
      .run(targetKey(rule.target), JSON.stringify(rule));
  }
  // Called inside the library transaction, only for freshly allocated IDs.
  insertPaused(rule: Rule) {
    // A test library may include a dormant webhook template, never a live address.
    if (!rule.paused || rule.url !== undefined) throw Error('Invalid paused rule.');
    this.db
      .prepare('INSERT INTO automation_v2(target,definition) VALUES(?,?)')
      .run(targetKey(rule.target), JSON.stringify(rule));
  }
  removeRule(target: RuleTarget) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM automation WHERE target=?').run(targetKey(target));
      this.db.prepare('DELETE FROM automation_v2 WHERE target=?').run(targetKey(target));
    });
  }
  profiles(): StoredProfile[] {
    return this.db
      .prepare('SELECT definition FROM profiles ORDER BY rowid')
      .all()
      .map((row) => JSON.parse(String(row.definition)));
  }
  saveProfile(profile: StoredProfile) {
    this.db
      .prepare(
        'INSERT INTO profiles VALUES(?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition',
      )
      .run(profile.id, JSON.stringify(profile));
  }
  deleteProfile(id: string) {
    this.db.prepare('DELETE FROM profiles WHERE id=?').run(id);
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
  deleteWorkflow({ id, position }: Workflow) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM workflows WHERE id=?').run(id);
      this.db.prepare('DELETE FROM workflow_runs WHERE workflow=?').run(id);
      // Positioned workflows use offsets in the combined library, including scripts.
      if (position !== undefined)
        for (const other of this.workflows()) {
          if (other.position !== undefined && other.position > position)
            this.saveWorkflow({ ...other, position: other.position - 1 });
        }
    });
  }
  recordWorkflow(run: WorkflowRun) {
    if (!run.workflowId) return;
    const id = run.workflowId;
    const summary = summarize(run);
    this.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO workflow_runs(workflow,id,finishedAt,summary,graph) VALUES(?,?,?,?,?)',
        )
        .run(id, run.id, summary.finishedAt, JSON.stringify(summary), JSON.stringify(run));
      this.db
        .prepare(
          'DELETE FROM workflow_runs WHERE rowid IN (SELECT rowid FROM workflow_runs WHERE workflow=? ORDER BY finishedAt DESC,rowid DESC LIMIT -1 OFFSET ?)',
        )
        .run(id, this.preferences().retention);
    });
  }
  workflowHistory(id: string): WorkflowSummary[] {
    return this.db
      .prepare(
        'SELECT summary FROM workflow_runs WHERE workflow=? ORDER BY finishedAt DESC,rowid DESC LIMIT ?',
      )
      .all(id, historyLimit.max)
      .map((r) => JSON.parse(String(r.summary)));
  }
  workflowRun(id: string, runId: string): WorkflowRun {
    const row = this.db
      .prepare('SELECT graph FROM workflow_runs WHERE workflow=? AND id=?')
      .get(id, runId);
    if (!row) throw Error('Run not found');
    return JSON.parse(String(row.graph));
  }
  recentWorkflows(limit: number): WorkflowRun[] {
    return this.db
      .prepare('SELECT graph FROM workflow_runs ORDER BY finishedAt DESC,rowid DESC LIMIT ?')
      .all(limit)
      .map((r) => JSON.parse(String(r.graph)));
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
