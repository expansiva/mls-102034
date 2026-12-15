/// <mls fileReference="_102034_/l1/server/layer_2_controllers/moduleRegistry.test.ts" enhancement="_blank" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resetProjectsConfigCache, resolveProjectDistPath } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { getModuleBffRegistrations, loadRouterFromControllers, selectControllerFiles } from '/_102034_/l1/server/layer_2_controllers/moduleRegistry.js';

const mlsBase = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../');
const projectId = '990634';
const sourceRoot = join(mlsBase, `mls-${projectId}`);

const valid = (key: string) => `export const routes = [{ key: '${key}', handler() { return undefined; } }];\n`;
const broken = 'export const routes = [{\n';

function writeControllers(rel: string, files: Record<string, string>): string {
  const dir = join(sourceRoot, rel);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body);
  }
  return `_${projectId}_/${rel}`;
}

test('loadRouterFromControllers lê .js e, sem dist, .ts', async () => {
  assert.equal(existsSync(join(mlsBase, 'config.json')), true, `config.json de projetos não está em ${mlsBase}`);
  const previous = process.cwd();
  process.chdir(mlsBase);
  try {
    const onlyJs = writeControllers('l1/onlyjs/layer_2_controllers', {
      'alpha.js': valid('js-alpha'),
      'alpha.defs.js': broken,
    });
    const onlyTs = writeControllers('l1/onlyts/layer_2_controllers', {
      'beta.ts': valid('ts-beta'),
      'beta.defs.ts': broken,
      'beta.test.ts': broken,
      'beta.d.ts': broken,
    });
    const jsRouter = await loadRouterFromControllers(onlyJs);
    assert.deepEqual([...jsRouter.keys()], ['js-alpha']);

    const tsRouter = await loadRouterFromControllers(onlyTs);
    assert.deepEqual([...tsRouter.keys()], ['ts-beta']);
  } finally {
    process.chdir(previous);
    rmSync(sourceRoot, { recursive: true, force: true });
  }
});

// "O .js ganha quando os dois existem" não se prova importando: sob o tsx um import de `x.js` com `x.ts` ao lado carrega o `.ts`,
// então a escolha só aparece na seleção.
test('selectControllerFiles: .js ganha do .ts de mesmo nome; .defs, .d.ts e .test não entram', () => {
  assert.deepEqual(
    selectControllerFiles(['gamma.js', 'gamma.ts', 'delta.ts', 'gamma.defs.js', 'delta.defs.ts', 'delta.d.ts', 'delta.test.ts', 'eps.test.js', 'notes.md']),
    ['gamma.js', 'delta.ts'],
  );
  assert.deepEqual(selectControllerFiles(['a.js', 'a.test.js', 'a.defs.js', 'b.ts', 'b.test.ts']), ['a.js', 'b.ts']);
  assert.deepEqual(selectControllerFiles(['alpha.ts']), ['alpha.ts']);
  assert.deepEqual(selectControllerFiles([]), []);
});

test('registerRepositories.js ausente: montagem não avisa; sem montagem, o aviso de hoje', async () => {
  const previous = process.cwd();
  const workspace = mkdtempSync(join(tmpdir(), 'rt379-s1-'));
  const projects = join(workspace, 'projects');
  const projectId = '990635';
  const withAssembly = `_${projectId}_/l1/modAsm/layer_2_application/endpoints`;
  const withoutAssembly = `_${projectId}_/l1/modBare/layer_2_application/endpoints`;
  const tables = (moduleId: string) => `_${projectId}_/l1/${moduleId}/tables`;
  mkdirSync(projects, { recursive: true });
  writeFileSync(join(projects, 'config.json'), JSON.stringify({
    defaultProjectId: projectId,
    projects: {
      [projectId]: {
        type: 'client',
        modules: [
          { moduleId: 'modAsm', backendControllers: withAssembly },
          { moduleId: 'modBare', backendControllers: withoutAssembly },
          { moduleId: 'modRouter', backendRouter: `_${projectId}_/l1/modRouter/router.js` },
        ],
        persistenceModules: [
          { moduleId: 'modAsm', tableDefsDir: tables('modAsm') },
          { moduleId: 'modBare', tableDefsDir: tables('modBare') },
          { moduleId: 'modRouter', tableDefsDir: tables('modRouter') },
        ],
      },
      '102029': { type: 'master frontend', modules: [] },
      '102034': { type: 'master backend', modules: [] },
    },
  }));
  process.chdir(workspace);
  resetProjectsConfigCache();
  const assemblyPath = resolveProjectDistPath(`${withAssembly}/../../layer_1_external/assembly.js`);
  mkdirSync(dirname(assemblyPath), { recursive: true });
  writeFileSync(assemblyPath, 'export const entries = [{ grantId: "a", actorRef: "ops", scope: "module" }];\n');
  mkdirSync(resolveProjectDistPath(withAssembly), { recursive: true });
  mkdirSync(resolveProjectDistPath(withoutAssembly), { recursive: true });
  const warns: string[] = [];
  const orig = console.warn;
  console.warn = (message?: unknown) => {
    warns.push(String(message));
  };
  const missingRoot = (moduleId: string) =>
    `[moduleRegistry] module "${moduleId}" has no composition root (_${projectId}_/l1/${moduleId}/tables/registerRepositories.js) — its repository ports will not resolve`;
  try {
    const registrations = getModuleBffRegistrations();
    const load = (moduleId: string) => {
      const registration = registrations.find((entry) => entry.moduleId === moduleId);
      if (!registration) throw new Error(`missing registration ${moduleId}`);
      return registration.loadRouter();
    };
    await load('modAsm');
    assert.deepEqual(warns, []);
    await load('modBare');
    assert.deepEqual(warns, [missingRoot('modBare')]);
    warns.length = 0;
    await assert.rejects(() => load('modRouter'));
    assert.deepEqual(warns, [missingRoot('modRouter')]);
  } finally {
    console.warn = orig;
    process.chdir(previous);
    resetProjectsConfigCache();
    rmSync(workspace, { recursive: true, force: true });
  }
});
