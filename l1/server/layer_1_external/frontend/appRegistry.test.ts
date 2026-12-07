/// <mls fileReference="_102034_/l1/server/layer_1_external/frontend/appRegistry.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRoutesFromModuleConfig, requireShellTemplate } from '/_102034_/l1/server/layer_1_external/frontend/appRegistry.js';

test('requireShellTemplate names the missing key instead of reading undefined.spa', () => {
  assert.throws(
    () => requireShellTemplate(undefined, 'spa'),
    /config\.shellTemplates\.spa is required \(missing from client config\.json\)/,
  );
  assert.throws(
    () => requireShellTemplate({}, 'spa'),
    /config\.shellTemplates\.spa is required/,
  );
  assert.throws(
    () => requireShellTemplate({ spa: './_102033_/l2/shared/spa/index.html' }, 'pwa'),
    /config\.shellTemplates\.pwa is required/,
  );
});

test('requireShellTemplate returns the path when the mode is declared', () => {
  assert.equal(
    requireShellTemplate(
      { spa: './_102033_/l2/shared/spa/index.html', pwa: './_102033_/l2/shared/pwa/index.html' },
      'spa',
    ),
    './_102033_/l2/shared/spa/index.html',
  );
});

const helpModule = {
  basePath: '/slack',
  frontend: {
    pages: [
      {
        pageId: 'bot',
        route: '/slack/bot',
        source: 'l2/slack/web/bot.ts',
        componentTag: 'slack-bot',
        titles: { en: 'Bot', 'pt-BR': 'Robô' },
        help: [{ stepId: 's1', title: { en: 'Connect' }, text: { en: 'Open the bot.' } }],
      },
      { pageId: 'audit', route: '/slack/audit', source: 'l2/slack/web/audit.ts', componentTag: 'slack-audit', help: [] },
      { pageId: 'plain', route: '/slack/plain', source: 'l2/slack/web/plain.ts', componentTag: 'slack-plain' },
    ],
  },
} as unknown as Parameters<typeof buildRoutesFromModuleConfig>[1];

test('buildRoutesFromModuleConfig copies page.help to the route', () => {
  const [bot] = buildRoutesFromModuleConfig('102047', helpModule);
  assert.deepEqual(bot.help, [{ stepId: 's1', title: { en: 'Connect' }, text: { en: 'Open the bot.' } }]);
});

test('buildRoutesFromModuleConfig leaves the help key out when the page has none', () => {
  const [, audit, plain] = buildRoutesFromModuleConfig('102047', helpModule);
  assert.equal('help' in audit, false);
  assert.equal('help' in plain, false);
});

test('buildRoutesFromModuleConfig copies page.titles to the route and leaves the key out when absent or empty', () => {
  const [bot, audit, plain] = buildRoutesFromModuleConfig('102047', helpModule);
  assert.deepEqual(bot.titles, { en: 'Bot', 'pt-BR': 'Robô' });
  assert.equal('titles' in audit, false);
  assert.equal('titles' in plain, false);
  const [empty] = buildRoutesFromModuleConfig('102047', {
    basePath: '/x',
    frontend: { pages: [{ pageId: 'p', route: '/x/p', source: 'l2/x/p.ts', componentTag: 'x-p', titles: {} }] },
  } as unknown as Parameters<typeof buildRoutesFromModuleConfig>[1]);
  assert.equal('titles' in empty, false);
});
