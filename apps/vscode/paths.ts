import { isAbsolute } from 'node:path';

type Selection = {
  scheme: string;
  authority: string;
  fsPath: string;
  query?: string;
  fragment?: string;
};

export function hostPath(uri: Selection | undefined, authority: string | undefined) {
  if (!uri) return;
  // A workspace extension can see file: URIs already translated by the
  // remote extension host. Never treat another server's path as our own.
  if (
    (uri.scheme !== 'file' &&
      !(uri.scheme === 'vscode-remote' && authority && uri.authority === authority)) ||
    (uri.scheme === 'file' && uri.authority && process.platform !== 'win32') ||
    uri.query ||
    uri.fragment ||
    !isAbsolute(uri.fsPath) ||
    uri.fsPath.includes('\0')
  )
    throw Error('Choose a file or folder on the extension host.');
  return uri.fsPath;
}

// Return only literal values suitable for a webview attribute.
export function remoteLabel(name?: string) {
  switch (name) {
    case undefined:
    case '':
      return '';
    case 'wsl':
      return 'WSL';
    case 'ssh-remote':
      return 'SSH';
    case 'dev-container':
    case 'attached-container':
      return 'Container';
    case 'codespaces':
      return 'Codespaces';
    default:
      return 'Remote';
  }
}
