/// <mls fileReference="_102034_/l1/server/layer_1_external/connections/moduleSystemsIndex.test.ts" enhancement="_blank"/>
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { moduleSystemsIndex } from '/_102034_/l1/server/layer_1_external/connections/moduleSystemsIndex.js';
import { resetProjectsConfigCache } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';

const root = mkdtempSync(path.join(tmpdir(), 'module-systems-'));
const platform = {
  '102033': { root: '.', type: 'master frontend' },
  '102034': { root: '.', type: 'master backend' },
};
let previousCwd = '';

function write(file: string, body: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
}

/** Registers a project with these modules; each one says the systems it lists. `base` is `dist/local/_<id>_` or the source. */
function setup(projectId: string, modules: Record<string, readonly string[] | null>, base = path.join('dist', 'local', `_${projectId}_`)): void {
  // A workspace has exactly one client.
  const client = {
    root: '.',
    type: 'client',
    modules: Object.keys(modules).map((moduleId) => ({ moduleId, backendControllers: `_${projectId}_/l1/${moduleId}/layer_2_application/endpoints` })),
  };
  writeFileSync(path.join(root, 'config.json'), JSON.stringify({ defaultProjectId: projectId, projects: { ...platform, [projectId]: client } }));
  resetProjectsConfigCache();
  for (const [moduleId, systems] of Object.entries(modules)) {
    const folder = path.join(root, base, 'l1', moduleId);
    write(path.join(folder, 'layer_2_application', 'endpoints', 'none.js'), 'export const routes = [];\n');
    if (systems === null) continue;
    write(path.join(folder, 'layer_1_external', 'moduleDescription.js'), `export const moduleDescription = ${JSON.stringify({ title: moduleId, systems })};\n`);
    for (const systemId of systems) {
      write(path.join(folder, 'layer_1_external', 'connections', `${systemId}.js`), `export default ${JSON.stringify({ systemId })};\n`);
    }
  }
}

async function captureWarn(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    await run();
  } finally {
    console.warn = warn;
  }
  return lines;
}

before(() => {
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  previousCwd = process.cwd();
  process.chdir(root);
});

after(() => {
  process.chdir(previousCwd);
  resetProjectsConfigCache();
  rmSync(root, { recursive: true, force: true });
});

describe('moduleSystemsIndex', () => {
  it('maps a system declared by one module and ignores a sibling without a description', async () => {
    setup('900261', { ownerModule: ['publicLookup'], quietModule: null });
    const lines = await captureWarn(async () => {
      const index = await moduleSystemsIndex('900261');
      assert.equal(index.get('publicLookup'), 'ownerModule');
      assert.equal(index.size, 1);
    });
    assert.deepEqual(lines, []);
  });

  it('refuses a system id declared by two modules and logs it', async () => {
    setup('900262', { ownerModule: ['publicLookup'], otherModule: ['publicLookup'] });
    const lines = await captureWarn(async () => {
      const index = await moduleSystemsIndex('900262');
      assert.equal(index.has('publicLookup'), false);
    });
    assert.equal(lines.some((line) => line.includes('two modules') && line.includes('publicLookup')), true);
  });

  it('refuses a system id reserved by a platform catalog', async () => {
    setup('900263', { ownerModule: ['cm'] });
    const lines = await captureWarn(async () => {
      const index = await moduleSystemsIndex('900263');
      assert.equal(index.has('cm'), false);
    });
    assert.equal(lines.some((line) => line.includes('reserved') && line.includes('cm')), true);
  });

  it('leaves out a system whose declaration file is missing, and says it', async () => {
    setup('900264', { ownerModule: ['publicLookup'] });
    rmSync(path.join(root, 'dist', 'local', '_900264_', 'l1', 'ownerModule', 'layer_1_external', 'connections'), { recursive: true });
    const lines = await captureWarn(async () => {
      const index = await moduleSystemsIndex('900264');
      assert.equal(index.size, 0);
    });
    assert.deepEqual(lines, ['[external] declaration missing publicLookup']);
  });

  it('a second caller that arrives while the index is being built gets the whole index', async () => {
    setup('900265', { ordersModule: ['racing'] });
    const [first, second] = await Promise.all([moduleSystemsIndex('900265'), moduleSystemsIndex('900265')]);
    assert.equal(first, second);
    assert.equal(second.get('racing'), 'ordersModule');
  });

  it('reads from the source of the project when there is no dist, and warns a project with no module', async () => {
    setup('900266', { ownerModule: ['draftLookup'] }, 'mls-900266');
    const fromSource = await captureWarn(async () => {
      const index = await moduleSystemsIndex('900266');
      assert.equal(index.get('draftLookup'), 'ownerModule');
    });
    assert.deepEqual(fromSource, []);
    setup('900267', {});
    const lines = await captureWarn(async () => {
      const index = await moduleSystemsIndex('900267');
      assert.equal(index.size, 0);
    });
    assert.deepEqual(lines, ['[external] no modules for project 900267']);
  });
});
