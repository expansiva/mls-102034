/// <mls fileReference="_102034_/l2/monitor/web/routes/s3SelftestState.ts" enhancement="_blank" />
// rt366 s2: the state of the "Testar S3" button on the messages card. Pure, so the three outcomes and the
// disabled button are testable. The result lives on the screen only, until the next click or a reload.
import type { MonitorS3SelftestResponse } from '/_102034_/l2/monitor/shared/contracts/messages.js';

export type S3SelftestState =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'done'; result: MonitorS3SelftestResponse }
  | { phase: 'error'; message: string };

/** What the card shows for a finished test: ok, failed, or "not applicable" (local driver, `ok: null`). */
export type S3SelftestOutcome = 'ok' | 'failed' | 'notApplicable';

export function createS3SelftestState(): S3SelftestState {
  return { phase: 'idle' };
}

/** A click while one is running changes nothing: no automatic repeat, no second call. */
export function beginS3Selftest(state: S3SelftestState): S3SelftestState {
  return state.phase === 'running' ? state : { phase: 'running' };
}

export function finishS3Selftest(result: MonitorS3SelftestResponse): S3SelftestState {
  return { phase: 'done', result };
}

export function failS3Selftest(message: string): S3SelftestState {
  return { phase: 'error', message };
}

export function s3SelftestButtonDisabled(state: S3SelftestState): boolean {
  return state.phase === 'running';
}

export function s3SelftestOutcome(result: MonitorS3SelftestResponse): S3SelftestOutcome {
  if (result.ok === null) return 'notApplicable';
  return result.ok ? 'ok' : 'failed';
}

/** `skipped` is shown as "did not run", not as a failure of its own. */
export function s3StepIsSkipped(step: { ok: boolean; reason?: string }): boolean {
  return !step.ok && step.reason === 'skipped';
}
