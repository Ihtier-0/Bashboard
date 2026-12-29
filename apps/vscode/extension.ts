import { testEdition } from '../../packages/core/config.ts';
import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { AgentClient } from '../../packages/agent/client.ts';
import { deletionDialog, handle, type NativeActions } from '../../packages/agent/host.ts';
import type { Change, Request, RunAlert } from '../../packages/core/model.ts';
import type { Destination } from '../../packages/ui/navigation.ts';

import { hostPath, remoteLabel } from './paths.ts';

function workspaceUri() {
  return vscode.workspace.workspaceFolders?.find(
    ({ uri }) => uri.scheme === 'file' || (vscode.env.remoteName && uri.scheme === 'vscode-remote'),
  )?.uri;
}
function asHostPath(uri?: vscode.Uri) {
  const root = workspaceUri();
  return hostPath(uri, root?.scheme === 'vscode-remote' ? root.authority : undefined);
}
function inEditor(path: string) {
  const root = workspaceUri();
  const file = vscode.Uri.file(path);
  return root?.scheme === 'vscode-remote'
    ? file.with({ scheme: root.scheme, authority: root.authority })
    : file;
}
const native: NativeActions = {
  async pickWorkspace() {
    const roots = vscode.workspace.workspaceFolders;
    if (!roots?.length) throw Error('Open a workspace folder first.');
    const folder = roots.length === 1 ? roots[0] : await vscode.window.showWorkspaceFolderPick();
    return asHostPath(folder?.uri);
  },
  async saveFolder(name) {
    const base = workspaceUri() ?? vscode.Uri.file(homedir());
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(base, name),
      filters: { Bashboard: ['json'] },
    });
    return asHostPath(uri);
  },
  async pickFolderFile() {
    const uri = (
      await vscode.window.showOpenDialog({
        defaultUri: workspaceUri(),
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        filters: { Bashboard: ['json'] },
      })
    )?.[0];
    return asHostPath(uri);
  },
  async saveLog() {
    const uri = await vscode.window.showSaveDialog({
      defaultUri: workspaceUri(),
      filters: { Log: ['log', 'txt'] },
    });
    return asHostPath(uri);
  },
  async reveal(path, line) {
    const doc = await vscode.workspace.openTextDocument(inEditor(path));
    const pos = new vscode.Position(Math.min(line, doc.lineCount) - 1, 0);
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos) });
  },
  async confirm(message, ru) {
    const yes = ru ? 'Подтвердить' : 'Confirm';
    return (await vscode.window.showWarningMessage(message, { modal: true }, yes)) === yes;
  },
  async pickFile(directory = false) {
    return asHostPath(
      (
        await vscode.window.showOpenDialog({
          defaultUri: workspaceUri(),
          canSelectMany: false,
          canSelectFiles: !directory,
          canSelectFolders: directory,
        })
      )?.[0],
    );
  },
  copy(text) {
    return vscode.env.clipboard.writeText(text);
  },
  open(path) {
    return vscode.window.showTextDocument(inEditor(path));
  },
};
export function activate(context: vscode.ExtensionContext) {
  if (!vscode.workspace.isTrusted) return;
  const prefix = testEdition ? 'bashboard-test' : 'bashboard';
  const config = testEdition
    ? undefined
    : vscode.workspace.getConfiguration('bashboard').get<string>('configPath');
  if (config && !isAbsolute(config)) {
    void vscode.window.showErrorMessage('Bashboard requires an absolute config path.');
    return;
  }
  const views = new Set<vscode.Webview>();
  let client: AgentClient | undefined;
  const disconnect = () => {
    client?.close();
    client = undefined;
  };
  context.subscriptions.push({ dispose: disconnect });
  function getClient() {
    if (!client) {
      client = new AgentClient({
        reviewUpdates: true,
        alerts: 'vscode',
        config,
        entry: join(context.extensionPath, 'dist', 'agent.cjs'),
      });
      client.on('change', (change: Change) => {
        if (vscode.workspace.isTrusted) for (const view of views) void view.postMessage({ change });
      });
      client.on('alert', ({ kind, message }: RunAlert) => {
        if (!vscode.workspace.isTrusted) return;
        if (kind === 'notifyFailure') void vscode.window.showErrorMessage(message);
        else if (kind === 'notifySlowdown') void vscode.window.showWarningMessage(message);
        else void vscode.window.showInformationMessage(message);
      });
      client.on('warning', (msg) => vscode.window.showWarningMessage(String(msg)));
    }
    return client;
  }
  async function dispatch(r: Request, actions: NativeActions) {
    try {
      if (!vscode.workspace.isTrusted)
        throw new Error('Trust this workspace before using Bashboard');
      return await handle(getClient(), actions, r);
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }
  // A hidden webview can miss deltas while the host stays connected.
  function refresh(view: vscode.Webview) {
    if (!client || !vscode.workspace.isTrusted) return;
    if (client.update) {
      void view.postMessage({ change: { kind: 'disconnected', update: client.update } });
      return;
    }
    if (!client.pid) return;
    void client.request({ action: 'snapshot' }).then(
      (snapshot) => {
        if (views.has(view)) void view.postMessage({ change: { kind: 'snapshot', snapshot } });
      },
      () => {
        /* A successful reconnect publishes a fresh snapshot. */
      },
    );
  }
  let panel: vscode.WebviewPanel | undefined;
  let library: vscode.WebviewView | undefined;
  let selected: { script?: string; workflow?: string } | undefined;
  function syncViews() {
    if (ready && panel) void panel.webview.postMessage({ libraryVisible: !!library?.visible });
    if (library?.visible && selected) void library.webview.postMessage({ selected });
  }
  let ready = false;
  let pending: Destination | undefined;
  function navigate() {
    if (!ready || !panel || !pending) return;
    void panel.webview.postMessage({ destination: pending });
    pending = undefined;
  }
  const attach = (webview: vscode.Webview, disposables: vscode.Disposable[], sidebar: boolean) => {
    const base = vscode.Uri.joinPath(context.extensionUri, 'dist');
    webview.options = { enableScripts: true, localResourceRoots: [base] };
    const nonce = randomBytes(18).toString('base64');
    const js = webview.asWebviewUri(vscode.Uri.joinPath(base, 'ui.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(base, 'ui.css'));
    const editorJs = webview.asWebviewUri(vscode.Uri.joinPath(base, 'editor.js'));
    const editorCss = webview.asWebviewUri(vscode.Uri.joinPath(base, 'editor.css'));
    webview.html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} data:; worker-src blob:;"><link rel="stylesheet" href="${editorCss}"><link rel="stylesheet" href="${css}"></head><body class="vscode" data-remote="${remoteLabel(vscode.env.remoteName)}" data-view="${sidebar ? 'sidebar' : 'dashboard'}"><div id="root"></div><script data-editor="${editorJs}" nonce="${nonce}" src="${js}"></script></body></html>`;
    const deletion = deletionDialog((prompt) => webview.postMessage({ deletion: prompt }));
    const actions = { ...native, confirmDelete: deletion.confirmDelete };
    views.add(webview);
    disposables.push(
      webview.onDidReceiveMessage(async (m) => {
        if (!vscode.workspace.isTrusted) return;
        if (sidebar && m?.destination) return openDashboard(m.destination);
        if (sidebar && m?.ready) return syncViews();
        if (
          !sidebar &&
          (typeof m?.selected?.script === 'string' || typeof m?.selected?.workflow === 'string') &&
          panel?.webview === webview
        ) {
          selected = { script: m.selected.script, workflow: m.selected.workflow };
          if (library?.visible) void library.webview.postMessage({ selected });
          return;
        }
        if (!sidebar && m?.ready && panel?.webview === webview) {
          ready = true;
          syncViews();
          return navigate();
        }
        if (m?.decision && vscode.workspace.isTrusted)
          return deletion.answer(m.decision.token, m.decision.choice);
        if (typeof m?.id !== 'number' || !m.request) return;
        await webview.postMessage({ id: m.id, reply: await dispatch(m.request, actions) });
      }),
      {
        dispose: () => {
          deletion.cancel();
          views.delete(webview);
          if (!views.size) disconnect();
        },
      },
    );
  };
  function openDashboard(destination?: Destination) {
    if (!vscode.workspace.isTrusted) return;
    if (destination && destination.view !== 'dashboard') pending = destination;
    if (panel) {
      panel.reveal(panel.viewColumn);
      navigate();
      return;
    }
    const p = vscode.window.createWebviewPanel(
      prefix + '.dashboard',
      testEdition ? 'Bashboard Test' : 'Bashboard',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    panel = p;
    const ds: vscode.Disposable[] = [];
    attach(p.webview, ds, false);
    ds.push(
      p.onDidChangeViewState(() => {
        if (p.visible) {
          syncViews();
          refresh(p.webview);
        }
      }),
    );
    p.onDidDispose(() => {
      panel = undefined;
      pending = undefined;
      ready = false;
      ds.forEach((d) => d.dispose());
    });
  }
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(prefix + '.scripts', {
      resolveWebviewView(view) {
        library = view;
        const ds: vscode.Disposable[] = [];
        attach(view.webview, ds, true);
        syncViews();
        ds.push(
          view.onDidChangeVisibility(() => {
            syncViews();
            if (view.visible) refresh(view.webview);
          }),
        );
        view.onDidDispose(() => {
          if (library === view) library = undefined;
          syncViews();
          ds.forEach((d) => d.dispose());
        });
      },
    }),
    vscode.commands.registerCommand(prefix + '.open', () => openDashboard()),
  );
}
