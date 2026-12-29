import type { Script } from '../core/model.ts';
import type { Workflow } from '../core/workflow.ts';

// A workflow can use scripts from several projects. Only show it as global
// when none of its steps is tied to a specific project.
export function inScope(row: Script | Workflow, scope: string | undefined, scripts: Script[]) {
  if (!scope) return true;
  if (!('steps' in row)) return scope === 'global' ? !row.project : row.project === scope;
  const projects = row.steps
    .map((step) => scripts.find((s) => s.id === step.script)?.project)
    .filter(Boolean);
  return scope === 'global' ? !projects.length : projects.includes(scope);
}
