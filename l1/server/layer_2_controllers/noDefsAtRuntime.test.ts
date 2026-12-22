/// <mls fileReference="_102034_/l1/server/layer_2_controllers/noDefsAtRuntime.test.ts" enhancement="_blank" />
/**
 * The guard of the decision of `moduleFacts.ts`: the server reads no def. It looks at the code (no text naming a def, no
 * value imported from a def or from the reader of the agents) and it runs the three readers on a release without any def.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { resetProjectsConfigCache } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import { moduleSystemsIndex } from '/_102034_/l1/server/layer_1_external/connections/moduleSystemsIndex.js';
import { moduleEventsIndex } from '/_102034_/l1/server/layer_1_external/events/moduleEventsIndex.js';
import { factsCatalogImporter } from '/_102034_/l1/workflow/assistantCatalogFacts.js';

const DECISION = 'DECISION (Wagner, 22/12/2026): a `.defs.ts` is a planning file, and only the agents read it. The server uses '
  + 'what the generated code exports. Do not go back to reading a def, not even as text. If one more fact is needed, add a '
  + 'field to the route description (`contracts.ts`) and have the generator write it.';

const L1 = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
/**
 * Closed list: the router skips defs by name; the candidate store only keeps the names of the files of the New Release;
 * the server refuses a request for a `.defs.js` with its reason (it reads no def).
 */
const EXCEPTIONS = new Set([
  'server/layer_2_controllers/moduleRegistry.ts',
  'server/layer_1_external/candidate/candidateStore.ts',
  'server/layer_1_external/transport/http/startServer.ts',
]);
const READER_OF_THE_AGENTS = '/l2/shared/platformCatalog';

function sourcesOf(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourcesOf(full);
    return /\.ts$/u.test(entry.name) && !/\.(test|d)\.ts$/u.test(entry.name) ? [full] : [];
  });
}

/** A declaration that only brings types: `import type x`, `import { type a, type b }`, and the same for `export from`. */
function onlyTypes(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
    return !!node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.every((item) => item.isTypeOnly);
  }
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  return !clause.name && !!clause.namedBindings && ts.isNamedImports(clause.namedBindings)
    && clause.namedBindings.elements.every((item) => item.isTypeOnly);
}

export function findingsOf(file: string, source: string): string[] {
  const found: string[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const at = (node: ts.Node, what: string): void => {
    found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${what}`);
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const from = node.moduleSpecifier.text;
      if (!onlyTypes(node) && (from.includes('.defs') || from.includes(READER_OF_THE_AGENTS))) at(node, `value imported from ${from}`);
      return;
    }
    // A type position (`import('x').Y`) brings no code.
    if (ts.isImportTypeNode(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      if (node.text.includes('.defs') || node.text.includes(READER_OF_THE_AGENTS)) at(node, `names a def: ${JSON.stringify(node.text.slice(0, 80))}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

test('no code under l1 names a def or imports a value from one', () => {
  const found = sourcesOf(L1).flatMap((file) => {
    const relative = path.relative(L1, file).split(path.sep).join('/');
    return EXCEPTIONS.has(relative) ? [] : findingsOf(relative, readFileSync(file, 'utf8'));
  });
  assert.deepEqual(found, [], DECISION);
});

test('the guard sees a read, a value import and a path built from text, and lets a type through', () => {
  const read = "import { readFileSync } from 'node:fs';\nreadFileSync('l4/x/module.defs.ts');\n";
  const value = "import { mdm } from '/_102034_/l4/ontology/mdm.defs.js';\n";
  const reader = "const x = await import('/_102034_/l2/shared/platformCatalog.js');\n";
  const built = "const file = (name: string) => `l1/${name}.defs.js`;\n";
  for (const source of [read, value, reader, built]) assert.equal(findingsOf('planted.ts', source).length, 1, source);
  const types = "import type { mdm } from '/_102034_/l4/ontology/mdm.defs.js';\nimport { type tdm } from '/_102034_/l4/ontology/tdm.defs.js';\ntype A = import('/_102034_/l4/ontology/ddm.defs.js').B;\n// reads nothing from x.defs.ts\n";
  assert.deepEqual(findingsOf('planted.ts', types), []);
});

test('catalog, events and systems come out of a release that has no def at all', async () => {
  const projectId = '990637';
  const previous = process.cwd();
  const root = mkdtempSync(path.join(tmpdir(), 'rt399-s6-'));
  const put = (rel: string, body: string): void => {
    const file = path.join(root, 'dist', 'local', `_${projectId}_`, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
  };
  try {
    writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(path.join(root, 'config.json'), JSON.stringify({
      defaultProjectId: projectId,
      projects: {
        [projectId]: { type: 'client', modules: [{ moduleId: 'sales', backendControllers: `_${projectId}_/l1/sales/layer_2_application/endpoints` }] },
        '102029': { type: 'master frontend', modules: [] },
        '102034': { type: 'master backend', modules: [] },
      },
    }));
    put('l1/sales/layer_2_application/endpoints/a.js', `export const routes = [{ key: 'sales.orders.list', handler() {}, describe: { kind: 'qry', title: 'Orders', actors: ['ops'], inputs: [] } }];\n`);
    put('l1/sales/layer_1_external/assembly.js', `export const moduleDescription = { title: 'Sales', publishes: [{ eventId: 'orderClosed' }], systems: ['crm'] };\n`);
    put('l1/sales/layer_1_external/connections/crm.js', `export default { systemId: 'crm', title: 'CRM', operations: [] };\n`);
    process.chdir(root);
    resetProjectsConfigCache();
    const catalog = await factsCatalogImporter(projectId)('sales') as { queries: Array<{ actionId: string }>; title: string };
    assert.equal(catalog.title, 'Sales');
    assert.deepEqual(catalog.queries.map((query) => query.actionId), ['sales.orders.list']);
    assert.deepEqual([...(await moduleEventsIndex(projectId)).publishes.keys()], ['sales.orderClosed']);
    assert.deepEqual([...(await moduleSystemsIndex(projectId))], [['crm', 'sales']]);
  } finally {
    process.chdir(previous);
    resetProjectsConfigCache();
    rmSync(root, { recursive: true, force: true });
  }
});
