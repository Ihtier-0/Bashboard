import type { RuleTarget } from '../core/model.ts';
import type { ExportTarget } from '../core/model.ts';
// Navigation stays in the VS Code host. Only the dashboard executes a routed action.
export type LibraryDialog =
  | { view: 'transfer'; target?: ExportTarget }
  | { view: 'automation'; target: RuleTarget }
  | { view: 'settings' | 'processes' }
  | { view: 'category'; category: string; scope?: string };
export type FlowSelection = {
  plan?: string;
  run?: string;
  node?: number;
  create?: boolean;
  template?: string;
};
export type Destination =
  | LibraryDialog
  | { view: 'workflow'; flow: FlowSelection; start?: boolean }
  | { view: 'dashboard' | 'discover' }
  | { view: 'add'; project?: string; template?: string }
  | { view: 'output' | 'edit' | 'run' | 'copy' | 'delete'; id: string };
