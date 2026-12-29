import type { RuleTarget } from '../core/model.ts';
import type { ExportTarget } from '../core/model.ts';
// The tray only opens existing views, never executes a script.
export type TrayDestination = { view: 'processes' } | { view: 'output'; id: string; runId: string };
export type LibraryDialog =
  | { view: 'transfer'; target?: ExportTarget }
  | { view: 'automation'; target: RuleTarget }
  | { view: 'settings' | 'processes' }
  | { view: 'category'; category: string; scope?: string };
export type FlowSelection = {
  plan?: string;
  run?: string;
  node?: number;
  timeline?: boolean;
  create?: boolean;
  template?: string;
};
export type Destination =
  | TrayDestination
  | LibraryDialog
  | { view: 'workflow'; flow: FlowSelection; start?: boolean }
  | { view: 'dashboard' | 'discover' }
  | { view: 'add'; project?: string; template?: string }
  | { view: 'output' | 'edit' | 'run' | 'copy' | 'delete'; id: string };
