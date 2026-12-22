/// <mls fileReference="_102034_/l2/shared/platformCatalog.test.ts" enhancement="_blank"/>
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test, { beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installMlsStub } from '../../../test/mlsStub.js';
import { forgetPlatformCatalog, loadPlatformCatalog, PLATFORM_CATALOG_FILES, platformCatalog, primePlatformCatalog } from '/_102034_/l2/shared/platformCatalog.js';
import { ddm } from '/_102034_/l4/ontology/ddm.defs.js';
import { mdm } from '/_102034_/l4/ontology/mdm.defs.js';
import { mdmPlatformCatalog } from '/_102034_/l4/ontology/platform.defs.js';
import { tdm } from '/_102034_/l4/ontology/tdm.defs.js';

const ONTOLOGY = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../l4/ontology');
const reads: string[] = [];

/** The index of the Studio with the four files; `missing` leaves one out. */
function index(missing?: string): void {
  const files = Object.fromEntries(Object.values(PLATFORM_CATALOG_FILES).filter((name) => name !== missing).map((name) => [
    `102034_4_ontology/${name}.defs.ts`,
    { getContent: async () => { reads.push(name); return readFileSync(path.join(ONTOLOGY, `${name}.defs.ts`), 'utf8'); } },
  ]));
  installMlsStub({ files });
  (globalThis as unknown as { mls: { stor: Record<string, unknown> } }).mls.stor.getKeyToFile = (info: { project: number; level: number; folder: string; shortName: string; extension: string }) =>
    `${info.project}_${info.level}_${info.folder}/${info.shortName}${info.extension}`;
}

beforeEach(() => {
  forgetPlatformCatalog();
  reads.length = 0;
});

test('the four objects read as text are the imported ones', async () => {
  index();
  const catalog = await loadPlatformCatalog();
  assert.deepEqual(catalog.mdm, mdm);
  assert.deepEqual(catalog.tdm, tdm);
  assert.deepEqual(catalog.ddm, ddm);
  assert.deepEqual(catalog.mdmPlatformCatalog, mdmPlatformCatalog);
  assert.equal(platformCatalog(), catalog);
});

test('calls made together share one read', async () => {
  index();
  const [first, second] = await Promise.all([loadPlatformCatalog(), loadPlatformCatalog()]);
  assert.equal(first, second);
  await loadPlatformCatalog();
  assert.equal(reads.length, 4);
});

test('a missing file fails with its name, and the next call works', async () => {
  index('tdm');
  await assert.rejects(loadPlatformCatalog(), /_102034_\/l4\/ontology\/tdm\.defs\.ts: not in the project index/u);
  assert.throws(() => platformCatalog(), /loadPlatformCatalog/u);
  index();
  assert.deepEqual((await loadPlatformCatalog()).tdm, tdm);
});

test('before loading, platformCatalog() says what to call; a broken text names the file', () => {
  assert.throws(() => platformCatalog(), /loadPlatformCatalog/u);
  assert.throws(() => primePlatformCatalog({ mdm: 'export const mdm = { a: 1 };', tdm: '', ddm: '', mdmPlatformCatalog: '' }), /mdm\.defs\.ts: the object is not pure JSON/u);
});
