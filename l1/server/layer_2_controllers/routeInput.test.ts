/// <mls fileReference="_102034_/l1/server/layer_2_controllers/routeInput.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { checkRouteInput, type RouteInputSchema } from '/_102034_/l1/server/layer_2_controllers/routeInput.js';

const mesa: RouteInputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['mesa'],
  properties: {
    mesa: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: { id: { type: 'string', minLength: 1 } },
    },
  },
};

const page: RouteInputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { page: { type: 'integer', minimum: 1 } },
};

function refusal(params: unknown, schema: RouteInputSchema, message?: string): AppError {
  assert.throws(() => checkRouteInput(params, schema, message), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.equal(error.statusCode, 400);
    return true;
  });
  try {
    checkRouteInput(params, schema, message);
  } catch (error) {
    return error as AppError;
  }
  throw new Error('unreachable');
}

function dumped(error: AppError): string {
  return JSON.stringify({ code: error.code, message: error.message, details: error.details });
}

test('a valid input passes and stays the same', () => {
  const params = { mesa: { id: 'm1' }, note: undefined };
  const schema: RouteInputSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['mesa'],
    properties: {
      mesa: mesa.properties.mesa,
      note: { type: 'string' },
    },
  };
  const before = { mesa: { id: 'm1' }, note: undefined };
  checkRouteInput(params, schema);
  assert.deepEqual(params, before);
});

test('missing field', () => {
  const error = refusal({ mesa: {} }, mesa);
  assert.equal(error.message, 'Invalid input: mesa.id is required.');
  assert.deepEqual(error.details, { errors: [{ path: 'mesa.id', rule: 'is required' }] });
});

test('wrong type', () => {
  const error = refusal({ mesa: { id: 1 } }, mesa);
  assert.equal(error.message, 'Invalid input: mesa.id must be a string.');
});

test('null where it is not allowed', () => {
  const error = refusal({ mesa: { id: null } }, mesa);
  assert.equal(error.message, 'Invalid input: mesa.id must be a string.');
});

test('empty id', () => {
  const error = refusal({ mesa: { id: '' } }, mesa);
  assert.equal(error.message, 'Invalid input: mesa.id must not be empty.');
});

test('option outside the list', () => {
  const schema: RouteInputSchema = {
    type: 'object',
    additionalProperties: false,
    properties: { status: { type: 'string', enum: ['open', 'closed'] } },
  };
  const error = refusal({ status: 'other' }, schema);
  assert.equal(error.message, 'Invalid input: status is not an allowed option.');
});

test('wrong item in a list', () => {
  const schema: RouteInputSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      itens: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['quantidade'],
          properties: { quantidade: { type: 'integer', minimum: 1 } },
        },
      },
    },
  };
  const error = refusal({ itens: [{ quantidade: 1 }, { quantidade: 'x' }] }, schema);
  assert.equal(error.message, 'Invalid input: itens[1].quantidade must be an integer.');
});

test('extra field', () => {
  const error = refusal({ mesa: { id: 'm1', extra: 'no' } }, mesa);
  assert.equal(error.message, 'Invalid input: mesa.extra is not allowed.');
});

test('body that is not an object', () => {
  const error = refusal([], mesa);
  assert.equal(error.message, 'Invalid input: must be an object.');
  assert.deepEqual(error.details, { errors: [{ path: '', rule: 'must be an object' }] });
});

test('null is allowed, with and without enum', () => {
  const plain: RouteInputSchema = {
    type: 'object',
    additionalProperties: false,
    properties: { note: { type: 'string', nullable: true } },
  };
  const listed: RouteInputSchema = {
    type: 'object',
    additionalProperties: false,
    properties: { status: { type: 'string', enum: ['open', null], nullable: true } },
  };
  const plainParams = { note: null };
  const listedParams = { status: null };
  checkRouteInput(plainParams, plain);
  checkRouteInput(listedParams, listed);
  assert.deepEqual(plainParams, { note: null });
  assert.deepEqual(listedParams, { status: null });
});

test('a numeric string is not coerced', () => {
  const params = { page: '3' };
  const error = refusal(params, page);
  assert.equal(params.page, '3');
  assert.equal(error.message, 'Invalid input: page must be an integer.');
});

test('an optional undefined passes', () => {
  const params = { page: undefined };
  checkRouteInput(params, page);
  assert.deepEqual(params, { page: undefined });
});

test('message replaces the phrase', () => {
  const error = refusal({ mesa: {} }, mesa, 'Choose a table.');
  assert.equal(error.message, 'Choose a table.');
  assert.deepEqual(error.details, { errors: [{ path: 'mesa.id', rule: 'is required' }] });
});

test('the received value is nowhere in the response', () => {
  const secret = 'zebra-secret-value';
  const error = refusal({ mesa: { id: secret } }, {
    type: 'object',
    additionalProperties: false,
    required: ['mesa'],
    properties: {
      mesa: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: { id: { type: 'integer' } },
      },
    },
  });
  assert.equal(dumped(error).includes(secret), false);
  const extra = refusal({ id: 'ok', leak: secret }, {
    type: 'object',
    additionalProperties: false,
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1 } },
  });
  assert.equal(dumped(extra).includes(secret), false);
});

test('a long extra name with a newline is cut and cleaned', () => {
  const raw = `aa\nbb dd$${ 'z'.repeat(70) }`;
  const expected = `aa?bb?dd$${ 'z'.repeat(51) }`;
  const error = refusal({ [raw]: 1 }, { type: 'object', additionalProperties: false, properties: {} });
  assert.equal(expected.length, 60);
  assert.equal(error.message, `Invalid input: ${expected} is not allowed.`);
  assert.deepEqual(error.details, { errors: [{ path: expected, rule: 'is not allowed' }] });
});

test('more than 20 errors return 20', () => {
  const params: Record<string, number> = {};
  for (let i = 0; i < 25; i += 1) params[`f${i}`] = i;
  const error = refusal(params, { type: 'object', additionalProperties: false, properties: {} });
  const errors = (error.details as { errors: unknown[] }).errors;
  assert.equal(errors.length, 20);
});

test('wrong format', () => {
  const schema: RouteInputSchema = {
    type: 'object',
    additionalProperties: false,
    properties: { price: { type: 'string', pattern: '^-?[0-9]+(\\.[0-9]+)?$' } },
  };
  const error = refusal({ price: '12.3.4' }, schema);
  assert.equal(error.message, 'Invalid input: price has an invalid format.');
  assert.equal(dumped(error).includes('12.3.4'), false);
});

test('below the minimum', () => {
  const error = refusal({ page: 0 }, page);
  assert.equal(error.message, 'Invalid input: page is below the minimum.');
});

test('a wrong word in the schema throws', () => {
  const schema = { type: 'object', properties: {}, additionalProperties: false, notAWord: true } as RouteInputSchema;
  assert.throws(() => checkRouteInput({}, schema));
});
