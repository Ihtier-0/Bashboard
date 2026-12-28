// Navigation stays in the VS Code host. Only the dashboard executes a routed action.
export type LibraryDialog =
  { view: 'settings' | 'processes' } | { view: 'category'; category: string };
export type FlowSelection = { plan?: string; run?: string; node?: number; create?: boolean };
export type Destination =
  | LibraryDialog
  | { view: 'workflow'; flow: FlowSelection; start?: boolean }
  | { view: 'dashboard' | 'discover' | 'add' }
  | { view: 'output' | 'edit' | 'run' | 'copy' | 'delete'; id: string };
