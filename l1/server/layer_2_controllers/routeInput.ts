/// <mls fileReference="_102034_/l1/server/layer_2_controllers/routeInput.ts" enhancement="_blank" />
import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';

/** What a route accepts, in JSON Schema. Only the words the generator writes. */
export type RouteInputSchema = ObjectSchema;

interface ObjectSchema {
  type: 'object';
  properties: Readonly<Record<string, ValueSchema>>;
  required?: readonly string[];
  additionalProperties: boolean;
  nullable?: true;
}

interface ListSchema {
  type: 'array';
  items: ValueSchema;
  nullable?: true;
}

interface TextSchema {
  type: 'string';
  minLength?: number;
  pattern?: string;
  enum?: ReadonlyArray<string | null>;
  nullable?: true;
}

interface NumericSchema {
  type: 'number' | 'integer';
  minimum?: number;
  nullable?: true;
}

interface FlagSchema {
  type: 'boolean';
  nullable?: true;
}

type ValueSchema = ObjectSchema | ListSchema | TextSchema | NumericSchema | FlagSchema;

interface InputFailure {
  path: string;
  rule: string;
}

const ERROR_LIMIT = 20;
const NAME_LIMIT = 60;

const ajv = new Ajv({
  strict: true,
  allErrors: true,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  ownProperties: true,
});

const validators = new WeakMap<RouteInputSchema, ValidateFunction>();

function validatorFor(schema: RouteInputSchema): ValidateFunction {
  const cached = validators.get(schema);
  if (cached) return cached;
  const compiled = ajv.compile(schema);
  validators.set(schema, compiled);
  return compiled;
}

function unescapePointer(part: string): string {
  return part.replace(/~1/g, '/').replace(/~0/g, '~');
}

function pointerToPath(instancePath: string): string {
  if (instancePath === '') return '';
  let path = '';
  for (const raw of instancePath.split('/').slice(1)) {
    const part = unescapePointer(raw);
    if (/^\d+$/.test(part)) path += `[${part}]`;
    else path = joinPath(path, part);
  }
  return path;
}

function joinPath(base: string, name: string): string {
  if (base === '') return name;
  return `${base}.${name}`;
}

/** Extra names come from the caller and reach the assistant in the phrase. */
function sanitizeName(name: string): string {
  return name.slice(0, NAME_LIMIT).replace(/[^\p{L}\p{N}_$-]/gu, '?');
}

function stringParam(error: ErrorObject, key: string): string {
  const value = error.params[key];
  return typeof value === 'string' ? value : '';
}

function typeReason(expected: string): string {
  if (expected === 'object') return 'must be an object';
  if (expected === 'array') return 'must be an array';
  if (expected === 'integer') return 'must be an integer';
  if (expected === 'string') return 'must be a string';
  if (expected === 'number') return 'must be a number';
  if (expected === 'boolean') return 'must be a boolean';
  if (expected === '') return 'is invalid';
  return `must be ${expected}`;
}

function failureOf(error: ErrorObject): InputFailure {
  const base = pointerToPath(error.instancePath);
  if (error.keyword === 'required') {
    return { path: joinPath(base, stringParam(error, 'missingProperty')), rule: 'is required' };
  }
  if (error.keyword === 'additionalProperties') {
    return { path: joinPath(base, sanitizeName(stringParam(error, 'additionalProperty'))), rule: 'is not allowed' };
  }
  if (error.keyword === 'type') return { path: base, rule: typeReason(stringParam(error, 'type')) };
  if (error.keyword === 'minLength') return { path: base, rule: 'must not be empty' };
  if (error.keyword === 'enum') return { path: base, rule: 'is not an allowed option' };
  if (error.keyword === 'pattern') return { path: base, rule: 'has an invalid format' };
  if (error.keyword === 'minimum') return { path: base, rule: 'is below the minimum' };
  return { path: base, rule: 'is invalid' };
}

function phrase(failure: InputFailure): string {
  if (failure.path === '') return `Invalid input: ${failure.rule}.`;
  return `Invalid input: ${failure.path} ${failure.rule}.`;
}

/** Refuses with 400 before anything is read or written. Never changes `params`. */
export function checkRouteInput(params: unknown, schema: RouteInputSchema, message?: string): void {
  const validate = validatorFor(schema);
  if (validate(params)) return;
  const errors = (validate.errors ?? []).slice(0, ERROR_LIMIT).map(failureOf);
  const first = errors[0];
  throw new AppError('VALIDATION_ERROR', message ?? (first ? phrase(first) : 'Invalid input.'), 400, { errors });
}
