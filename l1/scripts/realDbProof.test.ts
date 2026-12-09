/// <mls fileReference="_102034_/l1/scripts/realDbProof.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runAsCallerModule } from '/_102034_/l1/server/layer_1_external/connections/callerModule.js';
import { installCmBench } from '/_102034_/l1/server/layer_1_external/connections/cm/cmBench.js';
import { cm } from '/_102034_/l1/server/layer_1_external/connections/cm/index.js';
import type { BffResponse } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { createRequestContext } from '/_102034_/l1/server/layer_2_controllers/execBff.js';
import {
  applyCaseTemplates,
  applySeedPersonRefs,
  attachCmCaseContextToBench,
  cmScriptOf,
  judgeCase,
  judgeCmCalls,
  parseProofFile,
  postgresCommandReferences,
  ProofHarnessError,
  redactSecrets,
  resolveCmPeople,
  runRealDbProof,
  startDisposableCluster,
  truncateResponse,
  withCmCaseContext,
  type ProofCmInputMiss,
  type StoredCaseOutput,
} from '/_102034_/l1/scripts/realDbProof.js';

const DEFAULT_PG_BIN = '/opt/homebrew/opt/postgresql@17/bin';

function stored(id: string): BffResponse {
  return {
    ok: true,
    data: { id, version: 1, details: { assetVehicle: { plate: 'ABC1D23' } } },
    error: null,
  };
}

function outputs(): Map<string, StoredCaseOutput> {
  return new Map([['1', { statusCode: 200, response: stored('veh-1').data }]]);
}

test('substitutes an earlier response and keeps the value type', () => {
  const value = applyCaseTemplates({ veiculoId: '{{1.response.id}}', note: 'plate {{1.response.details.assetVehicle.plate}}' }, outputs());
  assert.deepEqual(value, { veiculoId: 'veh-1', note: 'plate ABC1D23' });
});

test('a missing earlier case is a harness error', () => {
  assert.throws(
    () => applyCaseTemplates('{{9.response.id}}', outputs()),
    /No earlier case provides/u,
  );
});

test('ok when status, fields, equals and the row delta match', () => {
  const judged = judgeCase({
    statusCode: 200,
    payload: stored('veh-1').data,
    expect: { status: 200, has: ['id', 'version'], equals: { 'details.assetVehicle.plate': 'ABC1D23' } },
    expectedDeltas: [{ table: 'Veiculo', delta: 1 }],
    measuredDeltas: [{ table: 'Veiculo', delta: 1 }],
  });
  assert.deepEqual(judged, { verdict: 'ok', difference: '' });
});

test('diverge names the status, the missing field, the value and the delta', () => {
  const judged = judgeCase({
    statusCode: 400,
    payload: { id: 'veh-1' },
    expect: { status: 200, has: ['version'], equals: { 'details.assetVehicle.plate': 'ABC1D23' } },
    expectedDeltas: [{ table: 'PlanoManutencao', delta: 0 }],
    measuredDeltas: [{ table: 'PlanoManutencao', delta: 1 }],
  });
  assert.equal(judged.verdict, 'diverge');
  assert.match(judged.difference, /status 400 !== 200/u);
  assert.match(judged.difference, /missing version/u);
  assert.match(judged.difference, /details\.assetVehicle\.plate/u);
  assert.match(judged.difference, /PlanoManutencao delta 1 !== 0/u);
});

test('the response in the report is cut at 2 KB and loses a database URL', () => {
  const long = 'x'.repeat(3000);
  const cut = truncateResponse({ note: long, url: 'postgresql://proof:secret@127.0.0.1:1/proof' });
  assert.equal(typeof cut, 'string');
  assert.ok(Buffer.byteLength(String(cut), 'utf8') <= 2048);
  assert.equal(String(cut).includes('postgresql://'), false);
  const small = truncateResponse({ url: 'postgresql://proof:secret@127.0.0.1:1/proof' });
  assert.equal(JSON.stringify(small).includes('postgresql://'), false);
  assert.equal(redactSecrets('Bearer abc.def token=zzz'), 'Bearer [redacted] [redacted]');
  const secrets = truncateResponse({
    password: 'fake-pass-xyz',
    nested: { token: 'json-token-xyz' },
    url: 'postgresql://proof:secret@127.0.0.1:1/proof',
  });
  const secretsText = JSON.stringify(secrets);
  assert.equal(secretsText.includes('fake-pass-xyz'), false);
  assert.equal(secretsText.includes('json-token-xyz'), false);
  assert.equal(secretsText.includes('postgresql://'), false);
  const judgedSecrets = judgeCase({
    statusCode: 200,
    payload: { password: 'fake-pass-xyz', nested: { token: 'json-token-xyz' } },
    expect: { status: 200, equals: { password: 'other', 'nested.token': 'nope' } },
    expectedDeltas: [],
    measuredDeltas: [],
  });
  assert.equal(judgedSecrets.verdict, 'diverge');
  assert.equal(judgedSecrets.difference.includes('fake-pass-xyz'), false);
  assert.equal(judgedSecrets.difference.includes('json-token-xyz'), false);
});

test('a parallel step cites cases and does not invent one', () => {
  const file = parseProofFile({
    module: 'manutencaoFrota',
    cases: [
      { id: '3a', routine: 'manutencaoFrota.ordem.abrir', input: {}, expect: { status: 200 } },
      { id: '3b', routine: 'manutencaoFrota.ordem.abrir', input: {}, expect: { status: 200 } },
      { id: 'p1', parallel: ['3a', '3b'] },
    ],
  }, 'manutencaoFrota');
  assert.equal(file.steps.length, 3);
  assert.equal(file.casesById.size, 2);
});

test('the case file refuses a cm operation that is not a call', () => {
  assert.throws(
    () => parseProofFile({
      module: 'manutencaoFrota',
      cm: { script: { describe: { ok: true, output: {} } } },
      cases: [{ id: '1', routine: 'manutencaoFrota.ordem.abrir', input: {}, expect: { status: 200 } }],
    }, 'manutencaoFrota'),
    /not a call in the contract/u,
  );
  assert.throws(
    () => parseProofFile({
      module: 'manutencaoFrota',
      cases: [{
        id: '1',
        routine: 'manutencaoFrota.ordem.abrir',
        input: {},
        expect: { status: 200 },
        expectCmCalls: [{ operation: 'listAgents' }],
      }],
    }, 'manutencaoFrota'),
    /has no cm block/u,
  );
});

test('expectCmCalls matches the recorded input and a call without a script is cm_sem_roteiro', async () => {
  const file = parseProofFile({
    module: 'manutencaoFrota',
    cm: {
      script: {
        listAgents: { ok: true, output: { agents: [] } },
        notifyPerson: { ok: false, code: 'refused', message: 'no channel' },
      },
      people: { Motorista: 'cm-user-1' },
    },
    cases: [{
      id: '1',
      routine: 'manutencaoFrota.ordem.abrir',
      input: {},
      expect: { status: 200 },
      expectCmCalls: [{ operation: 'listAgents', inputHas: { includeDrafts: true } }],
    }],
  }, 'manutencaoFrota');
  assert.equal(file.cm?.people.Motorista, 'cm-user-1');
  assert.equal(file.cm?.script.notifyPerson?.ok, false);
  const people = await resolveCmPeople(file.cm?.people ?? {}, async () => ({ mdmId: 'mdm-1' }));
  assert.deepEqual(people, { 'mdm-1': 'cm-user-1' });
  const wrongInput = judgeCmCalls({
    scripted: Object.keys(file.cm?.script ?? {}),
    calls: [{ operationId: 'listAgents', input: {} }],
    expectCmCalls: file.casesById.get('1')?.expectCmCalls ?? [],
  });
  assert.equal(wrongInput.difference, 'cm call listAgents input does not include the expected fields');
  const listAgents = file.cm?.script.listAgents;
  if (!listAgents) throw new Error('listAgents script missing');
  const bench = installCmBench('102034', cmScriptOf({ script: { listAgents }, people: {} }), { people });
  try {
    const ctx = createRequestContext();
    ctx.requestMeta = { requestId: 'req-1', userId: 'u', source: 'message' } as typeof ctx.requestMeta;
    const listed = await runAsCallerModule('mdm', () => cm(ctx).listAgents({ includeDrafts: true }));
    assert.deepEqual(listed, { ok: true, output: { agents: [] } });
    const missing = await runAsCallerModule('mdm', () => cm(ctx).notifyPerson({ contact: 'a@b.c', text: 'hi' }));
    assert.equal(missing.ok === false && missing.code, 'unavailable');
    const judged = judgeCmCalls({
      scripted: ['listAgents'],
      calls: bench.calls.map((call) => ({ operationId: call.operationId, input: call.input })),
      expectCmCalls: [{ operation: 'listAgents', inputHas: { includeDrafts: true } }],
    });
    assert.equal(judged.difference, 'cm_sem_roteiro: notifyPerson');
  } finally {
    bench.restore();
  }
});

test('seedPersonRef writes the mdm id over the literal and a missing name is a harness error', async () => {
  const raw = {
    id: '1',
    routine: 'manutencaoFrota.ordem.abrir',
    actor: { seedPerson: 'Motorista' },
    input: { details: { manutencaoFrota: { motoristaId: 'literal' } } },
    seedPersonRef: { 'details.manutencaoFrota.motoristaId': 'Motorista' },
    expect: { status: 200 },
  };
  const file = parseProofFile({ module: 'manutencaoFrota', cases: [raw] }, 'manutencaoFrota');
  const proofCase = file.casesById.get('1');
  if (!proofCase) throw new Error('case missing');
  const input = await applySeedPersonRefs(proofCase.input, proofCase.seedPersonRef, async () => ({ mdmId: 'mdm-9' }));
  assert.deepEqual(input, { details: { manutencaoFrota: { motoristaId: 'mdm-9' } } });
  assert.equal((proofCase.input as { details: { manutencaoFrota: { motoristaId: string } } }).details.manutencaoFrota.motoristaId, 'literal');
  await assert.rejects(
    () => applySeedPersonRefs(proofCase.input, proofCase.seedPersonRef, async (name) => {
      throw new ProofHarnessError(`No seeded person is named '${name}'.`);
    }),
    (error: unknown) => error instanceof ProofHarnessError && error.message === "No seeded person is named 'Motorista'.",
  );
  assert.throws(
    () => parseProofFile({
      module: 'manutencaoFrota',
      cases: [{ ...raw, seedPersonRef: ['Motorista'] }],
    }, 'manutencaoFrota'),
    /needs a routine/u,
  );
});

test('expect.errorCode matches the response and can stand without a status', () => {
  const file = parseProofFile({
    module: 'manutencaoFrota',
    cases: [{
      id: '5',
      routine: 'manutencaoFrota.plano.byKm',
      input: {},
      expect: { errorCode: 'MISSING_DATA' },
    }],
  }, 'manutencaoFrota');
  assert.equal(file.casesById.get('5')?.expect.errorCode, 'MISSING_DATA');
  assert.equal(file.casesById.get('5')?.expect.status, undefined);
  const matched = judgeCase({
    statusCode: 400,
    payload: { ok: false },
    errorCode: 'MISSING_DATA',
    expect: { errorCode: 'MISSING_DATA' },
    expectedDeltas: [{ table: 'PlanoManutencao', delta: 0 }],
    measuredDeltas: [{ table: 'PlanoManutencao', delta: 0 }],
  });
  assert.deepEqual(matched, { verdict: 'ok', difference: '' });
  const wrong = judgeCase({
    statusCode: 400,
    payload: {},
    errorCode: 'OTHER',
    expect: { status: 400, errorCode: 'MISSING_DATA' },
    expectedDeltas: [],
    measuredDeltas: [],
  });
  assert.equal(wrong.verdict, 'diverge');
  assert.equal(wrong.difference, 'errorCode OTHER !== MISSING_DATA');
});

test('cm script output replaces {{input.<path>}} and a missing path diverges', async () => {
  const file = parseProofFile({
    module: 'manutencaoFrota',
    cm: {
      script: {
        readAgent: { ok: true, output: { agentId: '{{input.agentId}}', version: '{{input.version}}' } },
      },
    },
    cases: [{ id: '1', routine: 'manutencaoFrota.ordem.abrir', input: {}, expect: { status: 200 } }],
  }, 'manutencaoFrota');
  const block = file.cm;
  if (!block) throw new Error('cm block missing');
  const misses: ProofCmInputMiss[] = [];
  const bench = installCmBench('102034', cmScriptOf(block, misses), { people: {} });
  try {
    const ctx = createRequestContext();
    ctx.requestMeta = { requestId: 'req-1', userId: 'u', source: 'message' } as typeof ctx.requestMeta;
    const read = await runAsCallerModule('mdm', () => cm(ctx).readAgent({ agentId: 'ag-1', version: 3 } as never));
    assert.deepEqual(read, { ok: true, output: { agentId: 'ag-1', version: 3 } });
    const missing = await runAsCallerModule('mdm', () => cm(ctx).readAgent({ agentId: 'ag-1' }));
    assert.deepEqual(missing, { ok: false, code: 'unavailable', message: 'cm bench: input.version missing' });
    const judged = judgeCmCalls({
      scripted: ['readAgent'],
      calls: bench.calls.map((call) => ({ operationId: call.operationId, input: call.input })),
      expectCmCalls: [],
      inputMisses: misses,
    });
    assert.equal(judged.difference, 'cm bench: input.version missing');
  } finally {
    bench.restore();
  }
});

test('cluster directory is removed when socket creation or loopback port reservation fails before initdb', async () => {
  let socketDir = '';
  await assert.rejects(
    () => startDisposableCluster(DEFAULT_PG_BIN, {
      onDir: (dir) => { socketDir = dir; },
      mkdirSocketDir: () => { throw new Error('socket dir'); },
    }),
    /socket dir/u,
  );
  assert.notEqual(socketDir, '');
  assert.equal(existsSync(socketDir), false);
  let portDir = '';
  await assert.rejects(
    () => startDisposableCluster(DEFAULT_PG_BIN, {
      onDir: (dir) => { portDir = dir; },
      reserveFreePort: async () => {
        throw new ProofHarnessError('The port was not confirmed free, so PostgreSQL was not started.');
      },
    }),
    /port was not confirmed/u,
  );
  assert.notEqual(portDir, '');
  assert.equal(existsSync(portDir), false);
});

test('overlapping cm interpolations keep calls and missing paths on their own case', async () => {
  const file = parseProofFile({
    module: 'manutencaoFrota',
    cm: {
      script: {
        readAgent: { ok: true, output: { agentId: '{{input.agentId}}', version: '{{input.version}}' } },
      },
    },
    cases: [{ id: '1', routine: 'manutencaoFrota.ordem.abrir', input: {}, expect: { status: 200 } }],
  }, 'manutencaoFrota');
  const block = file.cm;
  if (!block) throw new Error('cm block missing');
  const sharedMisses: ProofCmInputMiss[] = [];
  const bench = installCmBench('102034', cmScriptOf(block, sharedMisses), { people: {} });
  attachCmCaseContextToBench(bench);
  try {
    const ctx = createRequestContext();
    ctx.requestMeta = { requestId: 'req-1', userId: 'u', source: 'message' } as typeof ctx.requestMeta;
    const delayed = withCmCaseContext(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return runAsCallerModule('mdm', () => cm(ctx).readAgent({ agentId: 'ag-a' }));
    });
    const immediate = withCmCaseContext(async () => (
      runAsCallerModule('mdm', () => cm(ctx).readAgent({ agentId: 'ag-b', version: 2 } as never))
    ));
    const [missingCase, okCase] = await Promise.all([delayed, immediate]);
    assert.deepEqual(okCase.value, { ok: true, output: { agentId: 'ag-b', version: 2 } });
    assert.deepEqual(missingCase.value, { ok: false, code: 'unavailable', message: 'cm bench: input.version missing' });
    assert.deepEqual(missingCase.cmCalls.map((call) => call.input), [{ agentId: 'ag-a' }]);
    assert.deepEqual(okCase.cmCalls.map((call) => call.input), [{ agentId: 'ag-b', version: 2 }]);
    assert.deepEqual(missingCase.inputMisses, [{ operation: 'readAgent', path: 'version' }]);
    assert.deepEqual(okCase.inputMisses, []);
    assert.equal(
      judgeCmCalls({
        scripted: ['readAgent'],
        calls: missingCase.cmCalls,
        expectCmCalls: [],
        inputMisses: missingCase.inputMisses,
      }).difference,
      'cm bench: input.version missing',
    );
    assert.equal(okCase.cmCalls.some((call) => call.operationId === 'notifyPerson'), false);
  } finally {
    bench.restore();
  }
});

test('a minimal case against a disposable cluster leaves no data directory and no postgres', async (t) => {
  const bin = process.env.PG_BIN && process.env.PG_BIN.trim() !== '' ? process.env.PG_BIN : DEFAULT_PG_BIN;
  if (!existsSync(join(bin, 'initdb')) || !existsSync(join(bin, 'pg_ctl'))) {
    console.warn('PostgreSQL binaries were not found; skipping the disposable-cluster proof.');
    t.skip('PostgreSQL binaries were not found');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'collab-proof-case-'));
  const casesPath = join(dir, 'cases.json');
  const outPath = join(dir, 'report.json');
  writeFileSync(casesPath, JSON.stringify({
    module: 'mdm',
    cm: { script: { listAgents: { ok: true, output: { agents: [] } } }, people: {} },
    cases: [{ id: 'missing', routine: 'mdm.proof.missing', input: {}, expect: { status: 404 } }],
  }));
  try {
    const result = await runRealDbProof({
      client: '102034',
      module: 'mdm',
      casesPath,
      outPath,
      pgBin: bin,
    });
    assert.equal(existsSync(result.clusterDir), false);
    assert.equal(postgresCommandReferences(result.clusterDir), false);
    assert.equal(existsSync(outPath), true);
    const written = JSON.stringify(result.report);
    assert.equal(written.includes('postgresql://'), false);
    assert.equal(written.includes('postgres://'), false);
    assert.equal(result.exitCode, 0);
    assert.equal(result.report.cases[0]?.verdict, 'ok');
    assert.equal(result.report.cases[0]?.statusCode, 404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
