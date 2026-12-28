// Navigation stays in the VS Code host. Only the dashboard executes a routed action.
export type LibraryDialog =
  { view: 'settings' | 'workflows' | 'processes' } | { view: 'category'; category: string };
export type Destination =
  | LibraryDialog
  | { view: 'dashboard' | 'discover' | 'add' }
  | { view: 'output' | 'edit' | 'run' | 'copy' | 'delete'; id: string };
