/// <mls fileReference="_102034_/l2/shared/contracts/connections/externalHandshake.test.ts" enhancement="_blank"/>
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateExternalSystemDeclaration } from '/_102034_/l2/shared/contracts/connections/externalSystem.js';

const slackHandshake = { when: { jsonPointer: '/type', equals: 'url_verification' }, reply: { jsonPointer: '/challenge' } };

function declarationWith(operation: Record<string, unknown>): unknown {
  return {
    schemaVersion: 'external-system-v1',
    systemId: 'slack',
    title: 'Slack',
    description: 'Handshake contract test.',
    hosts: [{ host: 'slack.com' }],
    settings: [{ id: 'signingSecret', secret: true }],
    operations: [{
      operationId: 'receiveEvent',
      direction: 'serve',
      kind: 'command',
      description: 'Accept an event.',
      inputType: 'In',
      outputType: 'Out',
      verify: { scheme: 'hmac', algorithm: 'sha256', secret: 'signingSecret', signature: { header: 'x-slack-signature', prefix: 'v0=', encoding: 'hex' }, signed: [{ literal: 'v0' }, 'body'], separator: ':' },
      noticeId: { jsonPointer: '/event_id' },
      ...operation,
    }],
  };
}

const problemsOf = (operation: Record<string, unknown>): string[] =>
  validateExternalSystemDeclaration(declarationWith(operation)).map((item) => item.message);

test('rt344: the handshake of the Slack is a valid declaration', () => {
  assert.deepEqual(problemsOf({ handshake: slackHandshake }), []);
});

test('rt344: an invalid handshake is a problem that names the wrong field', () => {
  const some = (operation: Record<string, unknown>, part: string): void => {
    assert.ok(problemsOf(operation).some((message) => message.includes(part)), `expected a problem with ${part}`);
  };
  some({ handshake: { ...slackHandshake, when: { jsonPointer: 'type', equals: 'x' } } }, 'handshake.when.jsonPointer');
  some({ handshake: { ...slackHandshake, reply: { jsonPointer: 'challenge' } } }, 'handshake.reply.jsonPointer');
  some({ handshake: { ...slackHandshake, when: { jsonPointer: '/type', equals: '' } } }, 'handshake.when.equals');
  some({ handshake: { ...slackHandshake, when: { jsonPointer: '/type', equals: 'x'.repeat(201) } } }, 'handshake.when.equals');
  some({ handshake: { ...slackHandshake, when: { jsonPointer: '/type', equals: 1 } } }, 'handshake.when.equals');
  some({ handshake: { ...slackHandshake, extra: true } }, 'handshake.extra');
  some({ handshake: { ...slackHandshake, reply: { jsonPointer: '/challenge', other: 1 } } }, 'handshake.reply.other');
  some({ handshake: { reply: slackHandshake.reply } }, 'handshake.when');
  some({ handshake: 'yes' }, 'handshake is not an object');
});

test('rt344: the handshake is only for serve operations', () => {
  const found = validateExternalSystemDeclaration({
    schemaVersion: 'external-system-v1',
    systemId: 'slack',
    title: 'Slack',
    description: 'x',
    hosts: [{ host: 'slack.com' }],
    settings: [],
    operations: [{
      operationId: 'lookup', direction: 'call', kind: 'query', description: 'x', inputType: 'In', outputType: 'Out',
      methods: ['GET'], uses: { settings: [], secrets: [] }, reply: 'now', handshake: slackHandshake,
    }],
  }).map((item) => item.message);
  assert.ok(found.some((message) => message.includes('handshake is only for serve operations')));
});
