import type { Script } from './model.ts';

export const parameterTypes = ['string', 'number', 'boolean', 'select', 'path', 'secret'] as const;
export type ParameterType = (typeof parameterTypes)[number];
export type Values = Record<string, string>;
export interface Parameter {
  key: string;
  label?: string;
  type: ParameterType;
  target: 'arg' | 'env';
  required: boolean;
  defaultValue?: string;
  choices?: string[];
  min?: number;
  max?: number;
}
export interface CommandPreview {
  inputFile?: string;
  executable: string;
  args: string[];
  cwd: string;
}
export const parameterLimit = 32;
export const sensitive =
  /(token|password|passwd|secret|api[_-]?key|private[_-]?key|credential|authorization)/i;
export const envName = (key: string) => 'BASHBOARD_PARAM_' + key.toUpperCase();
// Project commands may reinterpret options or invoke a shell internally.
export function environmentOnly(s: Pick<Script, 'path' | 'shell'>) {
  const key = s.shell
    .toLowerCase()
    .split(/[\\/]/)
    .pop()!
    .replace(/\.exe$/, '');
  return (
    ['cmd', 'task', 'npm', 'make'].includes(key) ||
    /\.(bat|cmd)$/i.test(s.shell) ||
    (key === 'direct' && /\.(bat|cmd)$/i.test(s.path))
  );
}

function safeText(value: unknown, limit = 4096): value is string {
  return typeof value === 'string' && !/[\0\r\n]/.test(value) && value.length <= limit;
}
export function problem(field: Parameter, value: string): string | undefined {
  if (!safeText(value)) return 'Use a single line of up to 4096 characters.';
  if (value === '') return field.required ? 'Enter a value.' : undefined;
  if (field.type === 'number') {
    if (
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
      !Number.isFinite(Number(value))
    )
      return 'Enter a finite number.';
    if (
      (field.min !== undefined && Number(value) < field.min) ||
      (field.max !== undefined && Number(value) > field.max)
    )
      return 'Number outside the allowed range.';
  }
  if (field.type === 'boolean' && value !== 'true' && value !== 'false')
    return 'Expected true or false.';
  if (field.type === 'select' && !field.choices?.includes(value)) return 'Choose a listed value.';
  if ((field.required || field.type === 'path') && field.type !== 'secret' && !value.trim())
    return 'Enter a value.';
}

export function definitions(
  input: Parameter[] | undefined,
  script: Pick<Script, 'path' | 'shell' | 'env'>,
): Parameter[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > parameterLimit)
    throw Error('A script supports up to 32 parameters.');
  const used = new Set(Object.keys(script.env).map((k) => k.toUpperCase()));
  return input.map((p) => {
    if (!p || !safeText(p.key, 48) || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(p.key))
      throw Error('Use a letter or underscore first, then letters, digits or underscores.');
    const name = envName(p.key);
    if (used.has(name))
      throw Error('Parameter names must be unique and must not override environment variables.');
    used.add(name);
    if (
      !parameterTypes.includes(p.type) ||
      !['arg', 'env'].includes(p.target) ||
      typeof p.required !== 'boolean' ||
      (p.label !== undefined && !safeText(p.label, 100))
    )
      throw Error('Invalid parameter definition.');
    if (p.type !== 'secret' && sensitive.test(p.key))
      throw Error('Use a secret field for sensitive parameters.');
    if (p.type === 'secret' && (p.defaultValue !== undefined || p.target !== 'env'))
      throw Error('Secret fields cannot have defaults or command arguments.');
    if (environmentOnly(script) && p.target !== 'env')
      throw Error('This runner accepts parameters through the environment only.');
    const field: Parameter = { key: p.key, type: p.type, target: p.target, required: p.required };
    if (p.label?.trim()) field.label = p.label.trim();
    if (p.type === 'select') {
      if (
        !Array.isArray(p.choices) ||
        !p.choices.length ||
        p.choices.length > 100 ||
        p.choices.some((item) => !safeText(item, 200) || !item.trim()) ||
        new Set(p.choices).size !== p.choices.length
      )
        throw Error('Add 1 to 100 distinct, non-empty choices.');
      field.choices = [...p.choices];
    }
    if (p.type === 'number') {
      if (
        [p.min, p.max].some((n) => n !== undefined && !Number.isFinite(n)) ||
        (p.min !== undefined && p.max !== undefined && p.min > p.max)
      )
        throw Error('Check the numeric limits.');
      if (p.min !== undefined) field.min = p.min;
      if (p.max !== undefined) field.max = p.max;
    }
    if (p.defaultValue !== undefined && p.defaultValue !== '') {
      const issue = problem(field, p.defaultValue);
      if (issue) throw Error(issue);
      field.defaultValue = p.defaultValue;
    }
    return field;
  });
}
export function initialValues(fields: Parameter[]): Values {
  return Object.fromEntries(
    fields.map((f) => [f.key, f.defaultValue ?? (f.type === 'boolean' ? 'false' : '')]),
  );
}
export function bind(script: Script, values: Values = {}, copy = false) {
  const fields = script.parameters ?? [];
  const known = new Set(fields.map((f) => f.key));
  if (
    !values ||
    Array.isArray(values) ||
    typeof values !== 'object' ||
    Object.keys(values).some((key) => !known.has(key))
  )
    throw Error('Unknown run parameter.');
  const args = [...script.args],
    env: Values = {},
    secrets: string[] = [];
  for (const field of fields) {
    if (copy && field.target === 'env') continue;
    const value = Object.hasOwn(values, field.key)
      ? values[field.key]
      : (field.defaultValue ?? (field.type === 'boolean' ? 'false' : ''));
    const issue = problem(field, value);
    if (issue) throw Error(field.key + ' · ' + issue);
    if (field.target === 'arg') args.push(value);
    else env[envName(field.key)] = value;
    if (field.type === 'secret' && value) secrets.push(value);
  }
  return { args, env, secrets };
}

export const needsInput = (s: Script) =>
  s.parameters?.some((f) => f.required && f.type !== 'boolean' && !f.defaultValue) ?? false;
