/// <mls fileReference="_102034_/l1/monitor/layer_3_usecases/s3SelftestUsecases.ts" enhancement="_blank" />
// rt366: the monitor's button "Testar S3". The cm does the test (`POST /api/v1/storage/selftest`, loopback only,
// contract in todo/collabMessages/tasks/backlog/anx_03); this only calls it and passes the steps on as they came.
import { AppError } from '/_102034_/l1/server/layer_2_controllers/contracts.js';
import { isLocalMsgTarget, resolveMsgProxyTarget } from '/_102034_/l1/monitor/layer_3_usecases/messagesStatusUsecases.js';
import type {
  MonitorS3SelftestResponse,
  MonitorS3SelftestStep,
  MonitorS3SelftestStepName,
} from '/_102034_/l2/monitor/shared/contracts/messages.js';

/** The cm waits up to about 50 s in the worst case. */
export const S3_SELFTEST_TIMEOUT_MS = 60_000;
const STEP_NAMES: readonly MonitorS3SelftestStepName[] = ['sign', 'preflight', 'put', 'get', 'delete'];

export interface S3SelftestDeps {
  fetchFn?: typeof fetch;
  getTarget?: () => string;
  /** The public origin of the app (`https://<domain>`), empty when the app has no public domain. */
  origin: () => string;
}

function cmReason(body: unknown): string {
  if (body && typeof body === 'object') {
    const rec = body as { msg?: unknown; message?: unknown; error?: unknown };
    for (const value of [rec.msg, rec.message, rec.error]) {
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
  }
  return '';
}

function pickStep(raw: unknown): MonitorS3SelftestStep | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (!STEP_NAMES.includes(rec.step as MonitorS3SelftestStepName)) return null;
  if (typeof rec.ok !== 'boolean') return null;
  const step: MonitorS3SelftestStep = {
    step: rec.step as MonitorS3SelftestStepName,
    ok: rec.ok,
    ms: typeof rec.ms === 'number' && Number.isFinite(rec.ms) ? rec.ms : 0,
  };
  if (typeof rec.status === 'number') step.status = rec.status;
  if (typeof rec.reason === 'string') step.reason = rec.reason;
  return step;
}

function pickResponse(body: unknown): MonitorS3SelftestResponse | null {
  if (!body || typeof body !== 'object') return null;
  const rec = body as Record<string, unknown>;
  if (rec.driver !== 's3' && rec.driver !== 'local') return null;
  if (rec.ok !== null && typeof rec.ok !== 'boolean') return null;
  const steps = Array.isArray(rec.steps) ? rec.steps.map(pickStep) : [];
  if (steps.some((step) => step === null)) return null;
  const out: MonitorS3SelftestResponse = { ok: rec.ok, driver: rec.driver, steps: steps as MonitorS3SelftestStep[] };
  if (typeof rec.bucket === 'string') out.bucket = rec.bucket;
  if (typeof rec.region === 'string') out.region = rec.region;
  if (typeof rec.origin === 'string') out.origin = rec.origin;
  if (typeof rec.key === 'string') out.key = rec.key;
  if (typeof rec.skipped === 'string') out.skipped = rec.skipped;
  return out;
}

export async function runS3Selftest(deps: S3SelftestDeps): Promise<MonitorS3SelftestResponse> {
  const origin = deps.origin();
  if (origin === '') {
    throw new AppError('NO_PUBLIC_DOMAIN', 'App without a public domain: there is no origin to test the bucket CORS with.', 400);
  }
  const target = (deps.getTarget ?? resolveMsgProxyTarget)();
  if (!isLocalMsgTarget(target)) {
    throw new AppError('CM_NOT_LOCAL', 'The S3 selftest runs only on the host of the collab-messages process (loopback).', 400);
  }
  const fetchFn = deps.fetchFn ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(`${target}/api/v1/storage/selftest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ origin }),
      signal: AbortSignal.timeout(S3_SELFTEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new AppError('CM_UNREACHABLE', `collab-messages did not answer: ${error instanceof Error ? error.message : String(error)}`, 502);
  }
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) as unknown : null;
  } catch {
    body = null;
  }
  if (response.status === 409) {
    throw new AppError('SELFTEST_IN_PROGRESS', 'Another S3 selftest is already running.', 409);
  }
  if (response.status !== 200) {
    const reason = cmReason(body);
    throw new AppError('SELFTEST_REFUSED', `collab-messages answered ${response.status}${reason ? `: ${reason}` : ''}`, response.status === 400 ? 400 : 502);
  }
  const picked = pickResponse(body);
  if (!picked) {
    throw new AppError('SELFTEST_BAD_ANSWER', 'collab-messages answered 200 with a body that is not a selftest result.', 502);
  }
  return picked;
}
