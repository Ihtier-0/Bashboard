import { Automation } from './automation.ts';
import { TerminalSession } from './terminal.ts';
import type { RuleTarget } from './model.ts';
import { bind, definitions, type Values } from './parameters.ts';
import { WorkflowRunner, type StepExecution } from './workflow-runner.ts';
import { LogBuffer } from './log-buffer.ts';
import { inspectProcesses, checkPort } from './processes.ts';
import { ResourceMonitor, type Resources } from './resources.ts';
import { invocation, copyCommand, shellInput } from './command.ts';
import { publicScript, savedEnvironment, redact } from './environment.ts';
import { Profiles, projectPath, systemStore, type Store, type StoredProfile } from './profiles.ts';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync, readlinkSync, existsSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonicalPath } from './paths.ts';
import { StringDecoder } from 'node:string_decoder';
import { configPath, loadScripts, saveScripts } from './config.ts';
import { definition, MAX_LOG, durationTrend } from './model.ts';
import type {
  Script,
  ProcessInfo,
  AlertKind,
  Run,
  Snapshot,
  Status,
  Request,
  RunSummary,
  Preferences,
  SourceEdit,
  RunInput,
  Rule,
} from './model.ts';
import { Storage } from './storage.ts';
import { move, flatten, ordered, entries, type Entry } from './library.ts';
import { WorkingFiles, sourcePath, checkContent, saveContent, readText } from './source.ts';
import { addExamples, hasExamples } from './examples.ts';
import { prepareImport, exportFolder } from './folder.ts';
type Active = {
  child: ChildProcessWithoutNullStreams | TerminalSession;
  portCheck?: Script['portCheck'];
  wsl?: boolean;
  startedAt: number;
  log: LogBuffer;
  bytes: number;
  status: Status;
  cancelled: boolean;
  error: boolean;
  timer?: ReturnType<typeof setInterval>;
  waitSince?: number;
  waitMs: number;
  sample?: Resources;
  sampledAt?: number;
  cpuPercent?: number;
  runId: string;
  restart?: { values?: Values };
};
export class Engine extends EventEmitter {
  readonly path: string;
  private scripts: Script[];
  private profiles: Profiles;
  private automation: Automation;
  private readonly timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  private monitor = new ResourceMonitor();
  private active = new Map<string, Active>();
  private inspection?: Promise<ProcessInfo[]>;
  private histories: Record<string, RunSummary[]> = Object.create(null);
  private logs = new Map<string, string>();
  private storage: Storage;
  private workflows: WorkflowRunner;
  private working: WorkingFiles;
  private preferences: Preferences;
  private privateDir?: string;
  constructor(path = configPath(), privateDir?: string, store?: Store) {
    super();
    this.path = canonicalPath(path);
    this.privateDir = privateDir && canonicalPath(privateDir);
    this.scripts = ordered(loadScripts(this.path));
    const seed = hasExamples && !existsSync(this.path) && !existsSync(this.path + '.sqlite');
    this.storage = new Storage(this.path);
    if (seed)
      addExamples(this.path, this.storage, this.scripts, (scripts) => {
        this.scripts = ordered(scripts);
        saveScripts(this.path, this.scripts);
      });
    this.profiles = new Profiles(this.storage, store ?? systemStore(this.path));
    this.workflows = new WorkflowRunner(
      {
        name: (id) => this.script(id).name,
        active: (id) => this.active.has(id),
        preflight: (id, input) => this.preflight(id, input),
        launch: (id, step, input) => this.launch(id, step, input?.values),
        warning: (message) => this.emit('warning', message),
        stop: (id) => this.stopProcess(id),
        update: () => this.update(),
      },
      this.storage,
    );
    this.preferences = this.storage.preferences();
    this.working = new WorkingFiles(this.storage, (error) => this.emit('warning', error));
    for (const s of this.scripts) {
      const h = (this.histories[s.id] = this.storage.history(s.id));
      if (h.length) this.logs.set(s.id, this.storage.log(s.id, h[0].id).slice(-MAX_LOG));
    }
    this.automation = new Automation(this.storage, {
      path: (p) => this.file(p),
      update: () => this.update(),
      check: (target) => {
        if ('id' in target) this.checkDefaults(target.id);
        else {
          const plan = this.planFor(target);
          for (const node of plan.steps) {
            if (node.confirm)
              throw Error('Remove manual approvals before enabling automatic runs.');
            this.checkDefaults(node.script);
          }
        }
      },
      busy: (target) => {
        const reserved = (id: string) => this.active.has(id) || !!this.workflows.owner(id);
        return 'id' in target
          ? reserved(target.id)
          : !!this.workflows
              .snapshot()
              .workflows.find((w) => w.id === target.workflow)
              ?.steps.some((step) => reserved(step.script));
      },
      start: (target) => {
        if ('id' in target) this.run(target.id);
        else {
          const plan = this.planFor(target);
          this.workflows.request({ action: 'runWorkflow', id: plan.id, revision: plan.revision });
        }
      },
    });
  }
  private planFor(target: Extract<RuleTarget, { workflow: string }>) {
    const plan = this.workflows.snapshot().workflows.find((w) => w.id === target.workflow);
    if (!plan) throw Error('Item no longer exists');
    return plan;
  }
  get automated() {
    return this.automation.active;
  }
  stopScheduling() {
    this.automation.close();
  }
  close() {
    this.stopScheduling();
    this.monitor.close();
    this.working.close();
    this.storage.close();
  }
  get busy() {
    return this.active.size > 0 || this.workflows.busy;
  }
  private notify(id: string, kind: AlertKind, extra = '') {
    if (!this.preferences[kind]) return;
    const descriptions = {
      notifyFailure: ['Script failed', 'Ошибка при выполнении'],
      notifySuccess: ['Script finished', 'Скрипт выполнен'],
      notifyWaiting: ['Waiting for input', 'Ожидание ввода'],
      notifySlowdown: ['Script finished slower than usual', 'Скрипт выполнился медленнее обычного'],
    };
    const name = this.script(id)
      .name.replace(/[\x00-\x1f]/g, ' ')
      .slice(0, 128);
    this.emit('alert', {
      kind,
      message:
        name + ' · ' + descriptions[kind][this.preferences.language === 'ru' ? 1 : 0] + extra,
    });
  }
  private update() {
    this.emit('change');
  }
  snapshot(includeLogs = true): Snapshot {
    return {
      ...this.workflows.snapshot(),
      profiles: this.profiles.list(),
      rules: this.automation.list(),
      timeZone: this.timeZone,
      configPath: this.path,
      preferences: this.preferences,
      platform: process.platform,
      waitingDetection: process.platform === 'linux',
      scripts: this.scripts.map((s) => {
        const a = this.active.get(s.id),
          h = this.histories[s.id] || [];
        return {
          ...publicScript(s),
          status: a?.status || h[0]?.status || 'idle',
          pid: a?.child.pid,
          runId: a?.runId,
          workflowRunId: this.workflows.owner(s.id),
          bytes: a?.bytes,
          startedAt: a?.startedAt,
          log: includeLogs ? (this.logs.get(s.id) ?? '') : '',
          history: h,
        };
      }),
    };
  }
  script(id: string) {
    const s = this.scripts.find((s) => s.id === id);
    if (!s) throw new Error('Script not found');
    return s;
  }
  private file(path: string) {
    return sourcePath(this.path, path, this.privateDir);
  }
  source(id: string) {
    const s = this.script(id);
    return s.path ? this.file(s.path) : this.working.path(s);
  }
  private read(s: Script) {
    if (s.path) return readText(this.file(s.path));
    this.working.sync(s.id);
    return this.storage.content(s.id);
  }
  private writable = (file: string) => {
    const actual = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);
    for (const { id } of this.scripts) {
      if (!this.active.has(id) && !this.workflows.owner(id)) continue;
      if (actual(this.source(id)) === actual(file)) throw new Error('Stop before editing');
    }
  };
  save(script: Script, content?: SourceEdit) {
    const s = {
      ...definition(script),
      name: script.name.trim(),
      path: script.path.trim(),
      id: script.id || randomUUID(),
    };
    if (!s.name || !Array.isArray(s.args) || !s.args.every((a) => typeof a === 'string'))
      throw new Error('Specify a name and valid arguments.');
    this.workflows.available(s.id);
    if (this.active.has(s.id)) throw new Error('Stop the script first');
    const before = this.scripts.find((old) => old.id === s.id);
    if (s.profile) this.profiles.find(s.profile);
    if (s.project) s.project = projectPath(s.project);
    s.env = savedEnvironment(s.env, before?.env);
    const parameters = definitions(script.parameters, s);
    if (parameters.length) s.parameters = parameters;
    else delete s.parameters;
    const store = (item: Script) => {
      const next = this.scripts.slice();
      if (before) next[next.indexOf(before)] = item;
      else next.push(item);
      this.persist(next);
    };
    if (!s.path) {
      const current = before && !before.path ? this.read(before) : null;
      if (content && current !== content.original)
        throw new Error('File changed since it was opened. Reload the source before saving.');
      const text = content?.value ?? current ?? '';
      checkContent(text);
      if (['npm', 'make', 'task'].includes(s.shell))
        throw new Error('This task requires a project file.');
      this.storage.transaction(() => {
        this.storage.write(s.id, text);
        store(s);
      });
      this.working.refresh(s.id, text);
    } else {
      this.file(s.path);
      if (content) saveContent(this.path, s, content, this.writable, store, this.privateDir);
      else store(s);
      if (before && !before.path) {
        this.working.drop(s.id);
        this.storage.remove(s.id);
      }
    }
    return s.id;
  }
  private rows() {
    return entries(this.scripts, this.workflows.snapshot().workflows);
  }
  private persistRows(
    rows: Entry[],
    sources?: Map<string, string>,
    profiles: StoredProfile[] = [],
    config?: { rules: Rule[]; preferences?: Partial<Preferences> },
  ) {
    const scripts: Script[] = [];
    const prior = this.scripts;
    let updated = this.preferences;
    try {
      this.storage.transaction(() => {
        if (config?.preferences) updated = this.storage.preferences(config.preferences);
        for (const rule of config?.rules ?? []) this.storage.insertPaused(rule);
        for (const [id, source] of sources ?? []) this.storage.write(id, source);
        for (const profile of profiles) this.storage.saveProfile(profile);
        ordered(rows).forEach((row, position) => {
          if ('steps' in row) this.storage.saveWorkflow({ ...row, position });
          else scripts.push(row);
        });
        this.persist(scripts, false);
      });
    } catch (error) {
      this.scripts = prior;
      throw error;
    }
    this.workflows.reloadDefinitions();
    if (profiles.length) this.profiles.reload();
    this.preferences = updated;
    if (config) this.automation.restoreImported(config.rules);
    this.update();
  }
  private persist(next: Script[], notify = true) {
    if (existsSync(this.path) && !existsSync(this.path + '.bak'))
      writeFileSync(this.path + '.bak', readFileSync(this.path), { flag: 'wx', mode: 0o600 });
    next = ordered(next);
    saveScripts(this.path, next);
    this.scripts = next;
    if (notify) this.update();
  }
  private append(id: string, a: Active, chunk: string) {
    if (!chunk) return;
    a.log.append(chunk);
    this.logs.set(id, ((this.logs.get(id) || '') + chunk).slice(-MAX_LOG));
    this.emit('output', id, chunk, false, a.bytes);
  }
  private checkDefaults(id: string) {
    try {
      bind(this.script(id));
    } catch {
      throw Error('Provide defaults or run this script separately.');
    }
  }
  private preflight(id: string, input?: RunInput) {
    const script = this.script(id);
    if (input?.previous && !isDeepStrictEqual(publicScript(script), definition(input.previous)))
      throw Error('Run settings changed. Reopen the form.');
    if (input?.values !== undefined) {
      if (!input.previous) throw Error('Run settings changed. Reopen the form.');
      bind(script, input.values);
    } else this.checkDefaults(id);
    if (script.profile) this.profiles.resolve(script);
  }
  private invocation(id: string, args = this.script(id).args) {
    return invocation({ ...this.script(id), args }, this.source(id), dirname(this.path));
  }
  run(id: string, values?: Values) {
    this.workflows.available(id);
    return this.launch(id, undefined, values);
  }
  private launch(id: string, step?: StepExecution, values?: Values) {
    if (this.active.has(id)) throw new Error('Already running');
    const input = bind(this.script(id), values);
    const script = this.script(id);
    const command = this.invocation(id, input.args);
    const { executable, args, cwd, batch, wsl, inputFile } = command;
    const { env, secrets } = this.profiles.resolve(this.script(id));
    Object.assign(env, input.env);
    secrets.push(...input.secrets);
    secrets.sort((a, b) => b.length - a.length);
    if (step) Object.assign(env, step.env);
    const filters = [redact(secrets), redact(secrets)];
    if (wsl && Object.keys(env).length) {
      env.WSLENV = [
        process.env.WSLENV,
        ...Object.keys(env).filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)),
      ]
        .filter(Boolean)
        .join(':');
    }
    const stream = inputFile
      ? shellInput(readText(inputFile), env, this.script(id).sendEnv)
      : undefined;
    const environment = inputFile ? process.env : { ...process.env, ...env, ...batch };
    const child = script.pty
      ? new TerminalSession({ ...script, args: input.args }, command, environment, stream)
      : spawn(executable, args, {
          cwd,
          env: environment,
          windowsVerbatimArguments: !!batch,
          stdio: 'pipe',
          windowsHide: true,
          detached: process.platform !== 'win32',
        });
    const a: Active = {
      child,
      portCheck: script.portCheck,
      wsl,
      runId: randomUUID(),
      startedAt: Date.now(),
      log: new LogBuffer(),
      bytes: 0,
      status: 'running',
      waitMs: 0,
      cancelled: false,
      error: false,
    };
    this.active.set(id, a);
    const unwatch = child.pid
      ? this.monitor.watch(child.pid, (sample) => {
          const now = performance.now();
          if (a.sample && a.sampledAt !== undefined && now > a.sampledAt)
            a.cpuPercent = Math.max(
              0,
              Math.round(((sample.cpuMs - a.sample.cpuMs) * 1000) / (now - a.sampledAt)) / 10,
            );
          a.sampledAt = now;
          a.sample = {
            ...sample,
            peakRssBytes: Math.max(a.sample?.peakRssBytes ?? 0, sample.peakRssBytes),
          };
        })
      : undefined;
    const eol = script.pty ? '\r\n' : '\n';
    if (script.pty) {
      // Old control sequences must never be replayed into a new session.
      this.logs.set(id, '');
      this.emit('output', id, '', true);
    }
    this.append(id, a, eol + '--- Run ' + new Date(a.startedAt).toISOString() + ' ---' + eol);
    const decoders = [new StringDecoder('utf8'), new StringDecoder('utf8')];
    const capture = (i: number, text: string) => {
      if (i === 0) step?.stdout(text);
      this.append(id, a, text);
    };
    if (child instanceof TerminalSession) {
      child.on('data', (text: string) => {
        a.bytes += Buffer.byteLength(text);
        capture(0, filters[0](text));
      });
    } else {
      [child.stdout, child.stderr].forEach((stream, i) =>
        stream.on('data', (b: Buffer) => {
          a.bytes += b.length;
          capture(i, filters[i](decoders[i].write(b)));
        }),
      );
      child.stdin.on('error', () => {});
      if (stream !== undefined) child.stdin.end(stream);
    }
    child.on('error', (e: Error) => {
      a.error = true;
      this.append(id, a, eol + '[error: ' + e.message + ']' + eol);
    });
    child.once('close', (code: number | null) => {
      clearInterval(a.timer);
      unwatch?.();
      const finishedAt = Date.now();
      if (a.waitSince !== undefined) a.waitMs += Math.max(0, finishedAt - a.waitSince);
      decoders.forEach((d, i) => capture(i, filters[i](d.end(), true)));
      this.append(id, a, eol + '[exit code: ' + (code ?? 'none') + ']' + eol);
      const run: Run = {
        id: a.runId,
        startedAt: a.startedAt,
        finishedAt,
        waitMs: !script.pty && process.platform === 'linux' ? a.waitMs : null,
        cpuMs: a.sample?.cpuMs ?? null,
        peakRssBytes: a.sample?.peakRssBytes ?? null,
        exitCode: code,
        status: a.cancelled ? 'cancelled' : code === 0 && !a.error ? 'success' : 'failed',
        outputBytes: a.bytes,
        log: a.log.text(),
      };
      this.active.delete(id);
      const { log, ...summary } = run;
      this.histories[id] = [summary, ...(this.histories[id] || [])].slice(
        0,
        this.preferences.retention,
      );
      try {
        this.storage.record(id, run);
      } catch (e) {
        this.emit('warning', String(e));
      }
      if (run.status === 'failed') this.notify(id, 'notifyFailure');
      if (run.status === 'success') {
        const trend = durationTrend(this.histories[id]);
        if (this.preferences.notifySlowdown && trend?.regression)
          this.notify(id, 'notifySlowdown', ' (+' + Math.round(trend.change * 100) + '%)');
        else this.notify(id, 'notifySuccess');
      }
      if (step) {
        step.done(summary);
        return;
      }
      if (a.restart) {
        try {
          this.run(id, a.restart.values);
          return;
        } catch (error) {
          this.emit('warning', String(error));
        }
      }
      this.update();
    });
    if (!script.pty && process.platform === 'linux')
      a.timer = setInterval(() => {
        const status = child.pid && waiting(child.pid) ? 'waiting' : 'running';
        if (a.status !== status) {
          const now = Date.now();
          if (status === 'waiting') a.waitSince = now;
          else if (a.waitSince !== undefined) {
            a.waitMs += Math.max(0, now - a.waitSince);
            a.waitSince = undefined;
          }
          if (status === 'waiting' && !a.cancelled) this.notify(id, 'notifyWaiting');
          a.status = status;
          this.update();
        }
      }, 500);
    if (!step) this.update();
    return a.runId;
  }
  private processes() {
    if (this.inspection) return this.inspection;
    const runs = [...this.active].flatMap(([id, run]) =>
      run.child.pid ? [{ id, run, pid: run.child.pid }] : [],
    );
    this.inspection = inspectProcesses(
      runs
        .filter(({ run }) => run.child.exitCode === null && run.child.signalCode === null)
        .map((r) => r.pid),
    )
      .then((details) =>
        runs.flatMap(({ id, run, pid }): ProcessInfo[] => {
          if (this.active.get(id) !== run) return [];
          const exited = run.child.exitCode !== null || run.child.signalCode !== null;
          const info = exited ? undefined : details.get(pid);
          return [
            {
              id,
              pid,
              runId: run.runId,
              startedAt: run.startedAt,
              cpuPercent: run.cpuPercent,
              rssBytes: run.sample?.rssBytes,
              health: run.restart
                ? 'restarting'
                : run.cancelled
                  ? 'stopping'
                  : exited
                    ? 'exited'
                    : run.status === 'waiting'
                      ? 'waiting'
                      : 'alive',
              children: info?.children ?? [],
              members: info?.members ?? [],
              ...(run.portCheck
                ? {
                    portCheck: checkPort(
                      run.portCheck,
                      run.cancelled || run.wsl ? undefined : info,
                      Date.now() - run.startedAt,
                    ),
                  }
                : {}),
              ports: info?.ports ?? [],
              partial: info?.partial ?? true,
            },
          ];
        }),
      )
      .finally(() => {
        this.inspection = undefined;
      });
    return this.inspection;
  }
  stop(id: string, restart?: { values?: Values }) {
    if (this.workflows.owner(id)) throw Error('Stop the workflow first.');
    this.stopProcess(id, restart);
  }
  private stopProcess(id: string, restart?: { values?: Values }) {
    const a = this.active.get(id);
    if (!a) return;
    if (a.cancelled) {
      // Shutdown, Stop all or a delete prompt must cancel a queued restart.
      if (!restart) a.restart = undefined;
      else throw Error('The run changed. Try again.');
      return;
    }
    a.restart = restart;
    a.cancelled = true;
    const pid = a.child.pid;
    if (!pid) return;
    if (process.platform === 'win32') {
      // taskkill only accepts a PID. Never target a PID after the root has exited.
      if (a.child.exitCode !== null || a.child.signalCode !== null) return;
      const fallback = () => {
        if (this.active.get(id) === a) a.child.kill();
      };
      const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      k.on('error', fallback);
      k.on('close', (code) => {
        if (code !== 0) fallback();
      });
      const timer = setTimeout(() => {
        if (k.exitCode === null) {
          fallback();
          k.kill();
        }
      }, 1500);
      timer.unref();
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        a.child.kill();
      }
      const timer = setTimeout(() => {
        if (this.active.get(id) === a)
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {}
      }, 3000);
      timer.unref();
    }
  }
  stopAll() {
    this.workflows.stopAll();
    for (const id of this.active.keys()) this.stopProcess(id);
  }
  private category({ category, operation, targets }: Extract<Request, { action: 'category' }>) {
    const changed = () => {
      throw Error('Category changed. Review the scripts and try again.');
    };
    const { workflows, workflowRuns } = this.workflows.snapshot();
    const claimed = new Set<string>();
    const selected = new Set<string>();
    // Validate every member, including nodes outside this folder, before
    // launching or stopping anything. Repeated nodes in one plan are legal.
    const actions = targets.map((target) => {
      const { runId } = target;
      if ('workflow' in target) {
        const id = target.workflow;
        const plan = workflows.find((w) => w.id === id);
        if (
          !plan ||
          plan.category !== category ||
          plan.revision !== target.revision ||
          selected.has(id)
        )
          return changed();
        selected.add(id);
        const active = workflowRuns.filter((r) => r.workflowId === id && !r.finishedAt);
        if (operation === 'stop') {
          if (!runId || !active.some((r) => r.id === runId)) return changed();
          return () => this.workflows.cancel(runId);
        }
        if (active.length) return changed();
        for (const script of new Set(plan.steps.map((step) => step.script))) {
          if (claimed.has(script)) return changed();
          claimed.add(script);
        }
        return this.workflows.prepareCategory(id, plan.revision, target.inputs);
      }
      const { id } = target;
      const active = this.active.get(id);
      if (
        this.script(id).category !== category ||
        claimed.has(id) ||
        this.workflows.owner(id) ||
        (operation === 'run' ? !!active : !active || active.runId !== runId)
      )
        return changed();
      claimed.add(id);
      if (operation === 'stop') return () => this.stop(id);
      this.preflight(id, target);
      return () => this.run(id, target.values);
    });
    const failures: { index: number; error: string }[] = [];
    for (const [index, perform] of actions.entries()) {
      try {
        perform();
      } catch (error) {
        failures.push({ index, error: String(error) });
      }
    }
    return failures;
  }
  request(req: Request): unknown {
    if (req.action === 'automation' || req.action === 'pauseRule') return this.automation.save(req);
    if (req.action === 'saveProfile' || req.action === 'deleteProfile') {
      const id = this.profiles.change(
        req,
        this.scripts,
        (s) => this.active.has(s.id) || !!this.workflows.owner(s.id),
      );
      this.update();
      return id;
    }
    if (req.action === 'folderData')
      return exportFolder(req.target, this.rows(), (s) => this.read(s), this.profiles.list(), {
        preferences: req.options?.preferences ? this.preferences : undefined,
        rules: req.options?.rules ? this.automation.list() : undefined,
      });
    if (req.action === 'importFolder') {
      const rows = this.rows();
      const { added, sources, profiles, rules, preferences } = prepareImport(
        req.folder,
        req.category,
        rows,
        this.profiles.list(),
        req.options,
      );
      if (preferences && !isDeepStrictEqual(req.previousPreferences, this.preferences))
        throw Error('Settings changed. Review the import again.');
      if (rules.length + this.automation.list().length > 64)
        throw Error('Up to 64 automatic runs can be configured.');
      for (const row of added) if (!('steps' in row) && row.path) this.file(row.path);
      this.persistRows([...rows, ...added], sources, profiles, { rules, preferences });
      return added.length;
    }
    if (req.action === 'favoriteWorkflow') {
      const flow = this.workflows.snapshot().workflows.find((w) => w.id === req.id);
      if (!flow) throw Error('Item no longer exists');
      this.storage.saveWorkflow({ ...flow, favorite: req.value });
      this.workflows.reloadDefinitions();
      this.update();
      return true;
    }
    if (req.action === 'addExamples') {
      const addedRules = addExamples(this.path, this.storage, this.scripts, (next) =>
        this.persist(next, false),
      );
      if (addedRules) {
        this.profiles.reload();
        this.automation.restoreImported(addedRules);
        this.workflows.reloadDefinitions();
        this.update();
      }
      return addedRules ? 'added' : 'present';
    }
    if (req.action === 'snapshot') return this.snapshot();
    if (req.action === 'processes') return this.processes();
    if (req.action === 'stopAll') {
      this.stopAll();
      return true;
    }
    if (req.action === 'category') return this.category(req);
    if (req.action === 'save') {
      if (
        req.previous &&
        !isDeepStrictEqual(publicScript(this.script(req.script.id)), definition(req.previous))
      )
        throw new Error('Script changed in another window. Reopen the editor before saving.');
      return this.save(req.script, req.content);
    }
    switch (req.action) {
      case 'deleteWorkflow': {
        const result = this.workflows.request(req);
        this.automation.forget({ workflow: req.id });
        this.update();
        return result;
      }
      case 'runWorkflow':
      case 'workflowHistory':
      case 'workflowRun':
      case 'saveWorkflow':
      case 'stopWorkflow':
      case 'approveStep':
      case 'runSequence':
        return this.workflows.request(req);
      case 'discover':
        throw new Error('Host dialog required');
      case 'import': {
        const key = (s: Script) => {
          const path = this.file(s.path);
          return JSON.stringify([
            process.platform === 'win32' ? path.toLowerCase() : path,
            ...(['task', 'make', 'npm'].includes(s.shell) ? [s.shell, s.args, s.cwd] : []),
          ]);
        };
        const seen = new Set(this.scripts.filter((s) => s.path).map(key));
        const additions: Script[] = [];
        for (const candidate of req.scripts) {
          const identity = key(candidate);
          if (seen.has(identity)) continue;
          seen.add(identity);
          additions.push({
            ...definition(candidate),
            project: projectPath(candidate.project),
            id: randomUUID(),
          });
        }
        if (additions.length) this.persist([...this.scripts, ...additions]);
        return additions.length;
      }
      case 'preferences':
        this.preferences = this.storage.preferences(req.change);
        this.update();
        return true;
      case 'move':
        this.persistRows(
          move(
            this.rows(),
            req,
            this.preferences.language === 'ru' ? 'Новая категория' : 'New category',
          ),
        );
        return true;
      case 'rename': {
        const name = req.name.trim();
        if (!name || this.rows().some((s) => s.category === name))
          throw new Error('Choose a unique category name.');
        this.persistRows(
          this.rows().map((s) => (s.category === req.category ? { ...s, category: name } : s)),
        );
        return true;
      }
      case 'readDraft': {
        const file = this.file(req.path);
        return existsSync(file) ? readText(file) : null;
      }
      case 'openDraft': {
        const file = this.file(req.path);
        this.writable(file);
        readText(file);
        return file;
      }
      case 'exportFolder':
      case 'readFolder':
      case 'exportLog':
      case 'stopForUpgrade':
      case 'reconnect':
      case 'openLogPath':
      case 'pickFile':
      case 'pickDirectory':
      case 'pickWorkspace':
      case 'discard':
        throw new Error('Unsupported request');
    }
    const { id } = req;
    const script = this.script(id);
    if (
      (req.action === 'preview' || req.action === 'run' || req.action === 'copy') &&
      req.previous &&
      !isDeepStrictEqual(publicScript(script), definition(req.previous))
    )
      throw Error('Run settings changed. Reopen the form.');
    switch (req.action) {
      case 'preview': {
        // Only the static command comes back. Typed values stay in the form until submission.
        const { executable, args, cwd, batch, inputFile } = this.invocation(id);
        return {
          executable,
          cwd,
          ...(inputFile ? { inputFile } : {}),
          args: batch
            ? args.map((arg) =>
                arg.replace(/%(BASHBOARD_BATCH_\d+)%/g, (_match, key) => batch[key]),
              )
            : args,
        };
      }
      case 'run':
        return this.run(id, req.values);
      case 'restart':
      case 'stop':
        if (req.startedAt !== undefined && this.active.get(id)?.startedAt !== req.startedAt)
          throw new Error('The run changed. Try again.');
        if (req.action === 'stop') {
          this.stop(id);
          break;
        }
        if (req.runId !== undefined && this.active.get(id)?.runId !== req.runId)
          throw Error('The run changed. Try again.');
        if (script.parameters?.length && !req.previous)
          throw Error('Stop and run again to enter parameters.');
        this.preflight(id, req);
        if (!this.active.has(id)) return this.run(id, req.values);
        this.stop(id, { values: req.values });
        return true;
      case 'favorite':
        this.persist(
          this.scripts.map((s) => (s.id === id ? definition({ ...s, favorite: req.value }) : s)),
        );
        break;
      case 'delete':
        this.workflows.available(id);
        if (this.active.has(id)) throw new Error('Stop the script first');
        this.persistRows(
          flatten(
            this.rows().filter((s) => 'steps' in s || s.id !== id),
            this.script(id).category,
          ),
        );
        this.automation.forget({ id });
        this.working.drop(id);
        this.storage.remove(id);
        this.logs.delete(id);
        this.update();
        break;
      case 'terminalResize':
      case 'terminalInput': {
        const a = this.active.get(id);
        if (!a || a.runId !== req.runId || a.cancelled) throw Error('The run changed. Try again.');
        if (!(a.child instanceof TerminalSession)) throw Error('This run does not use a PTY.');
        if (req.action === 'terminalResize') a.child.resize(req.cols, req.rows);
        else a.child.write(req.value);
        break;
      }
      case 'input': {
        const a = this.active.get(id);
        if (req.runId !== undefined && req.runId !== a?.runId)
          throw new Error('The run changed. Try again.');
        if (a?.child instanceof TerminalSession) {
          if (!req.runId || a.cancelled) throw Error('The run changed. Try again.');
          a.child.write(req.value.replace(/\r?\n$/, '') + '\r');
          break;
        }
        if (!a || !a.child.stdin.writable) throw new Error('Not running');
        if (a.child.stdin.writableNeedDrain) throw new Error('Input buffer is full');
        a.child.stdin.write(req.value.endsWith('\n') ? req.value : req.value + '\n');
        break;
      }
      case 'clear':
        this.logs.set(id, '');
        this.emit('output', id, '', true);
        break;
      case 'runLog':
        return this.storage.log(id, req.runId);
      case 'copy':
        return copyCommand(this.invocation(id, bind(script, req.values, true).args));
      case 'open': {
        this.workflows.available(id);
        if (this.active.has(id)) throw new Error('Stop before editing');
        const file = this.source(id);
        this.writable(file);
        return file;
      }
      case 'readSource':
        return this.read(this.script(id));
      case 'writeSource': {
        this.workflows.available(id);
        if (this.active.has(id)) throw new Error('Stop before editing');
        const s = this.script(id);
        const before = this.read(s);
        if (req.previous !== undefined && before !== req.previous)
          throw new Error('File changed since it was opened. Reload the source before saving.');
        if (s.path) {
          saveContent(
            this.path,
            s,
            { value: req.value, original: before },
            this.writable,
            () => {},
            this.privateDir,
          );
        } else {
          checkContent(req.value);
          this.storage.write(id, req.value);
          this.working.refresh(id, req.value);
        }
        break;
      }
      default:
        throw new Error('Unsupported request');
    }
    return true;
  }
}
function waiting(pid: number): boolean {
  try {
    const fd = readlinkSync(`/proc/${pid}/fd/0`),
      queue = [pid],
      seen = new Set<number>();
    const nr = (
      { x64: '0', ia32: '3', arm64: '63', arm: '3', riscv64: '63' } as Record<string, string>
    )[process.arch];
    if (!nr) return false;
    while (queue.length) {
      const p = queue.pop()!;
      if (seen.has(p)) continue;
      seen.add(p);
      try {
        const call = readFileSync(`/proc/${p}/syscall`, 'utf8').trim().split(/\s+/);
        if (call[0] === nr && Number(call[1]) === 0 && readlinkSync(`/proc/${p}/fd/0`) === fd)
          return true;
      } catch {}
      try {
        queue.push(
          ...readFileSync(`/proc/${p}/task/${p}/children`, 'utf8')
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map(Number),
        );
      } catch {}
    }
  } catch {}
  return false;
}
