/// <mls fileReference="_102034_/l2/monitor/web/routes/s3SelftestState.test.ts" enhancement="_blank" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  beginS3Selftest,
  createS3SelftestState,
  failS3Selftest,
  finishS3Selftest,
  s3SelftestButtonDisabled,
  s3SelftestOutcome,
  s3StepIsSkipped,
} from '/_102034_/l2/monitor/web/routes/s3SelftestState.js';

const steps = [{ step: 'sign' as const, ok: true, ms: 1 }];

test('rt366 s2: the button is disabled while the call runs and a second click changes nothing', () => {
  const idle = createS3SelftestState();
  assert.equal(s3SelftestButtonDisabled(idle), false);
  const running = beginS3Selftest(idle);
  assert.equal(s3SelftestButtonDisabled(running), true);
  assert.equal(beginS3Selftest(running), running);
});

test('rt366 s2: the three outcomes: ok, failed with the reason, not applicable', () => {
  assert.equal(s3SelftestOutcome({ ok: true, driver: 's3', steps }), 'ok');
  const failed = { ok: false, driver: 's3' as const, steps: [{ step: 'preflight' as const, ok: false, ms: 9, status: 403, reason: 'no allow-origin' }] };
  assert.equal(s3SelftestOutcome(failed), 'failed');
  assert.equal(s3SelftestOutcome({ ok: null, driver: 'local', steps: [], skipped: 'x' }), 'notApplicable');
});

test('rt366 s2: finish and fail leave the button enabled and keep the data for the card', () => {
  const done = finishS3Selftest({ ok: true, driver: 's3', steps });
  assert.equal(s3SelftestButtonDisabled(done), false);
  assert.equal(done.phase === 'done' && done.result.ok, true);
  const error = failS3Selftest('cm down');
  assert.equal(s3SelftestButtonDisabled(error), false);
  assert.equal(error.phase === 'error' && error.message, 'cm down');
  // A new click replaces the old result.
  assert.equal(beginS3Selftest(done).phase, 'running');
});

test('rt366 s2: "skipped" is a step that did not run, not its own failure', () => {
  assert.equal(s3StepIsSkipped({ ok: false, reason: 'skipped' }), true);
  assert.equal(s3StepIsSkipped({ ok: false, reason: 'HTTP 403' }), false);
  assert.equal(s3StepIsSkipped({ ok: true }), false);
});

test('rt366 s2: the texts exist in en (default) and pt, with the same s3 keys', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'messagesText.ts'), 'utf8');
  const en = source.slice(source.indexOf('const en:'), source.indexOf('const ptBR:'));
  const pt = source.slice(source.indexOf('const ptBR:'), source.indexOf('const catalog'));
  const keys = (block: string) => [...block.matchAll(/^\s+(s3\w+):/gmu)].map((match) => match[1]).sort();
  assert.ok(keys(en).length >= 10);
  assert.deepEqual(keys(pt), keys(en));
  assert.match(en, /s3Button: 'Test S3'/u);
  assert.match(pt, /s3Button: 'Testar S3'/u);
});

test('rt366 s2: the page only draws the button when the status says the caller is admin, and calls the BFF only from the click', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'messages.ts'), 'utf8');
  assert.match(source, /if \(!this\.payload\?\.canS3Selftest\) return null;/u);
  const calls = source.match(/monitor\.messages\.s3Selftest/gu) ?? [];
  assert.equal(calls.length, 1);
  const connected = source.slice(source.indexOf('connectedCallback()'), source.indexOf('disconnectedCallback()'));
  assert.equal(connected.includes('runS3Selftest'), false);
  assert.equal(/setInterval|setTimeout/u.test(source.slice(source.indexOf('runS3Selftest'))), false);
});
