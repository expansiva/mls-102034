/// <mls fileReference="_102034_/l2/shared/platformCatalog.ts" enhancement="_blank"/>

/**
 * The platform catalogs (`l4/ontology/{mdm,tdm,ddm,platform}.defs.ts`), read as TEXT.
 *
 * Decision (Wagner, 22/12/2026): a `.defs.ts` is planning, an intermediate file read only by the agents and the Studio;
 * it is never compiled into the app and the server never opens it. So this reader is for agents and the Studio only,
 * and nothing under `l1/` imports it.
 */
import type { mdm } from '/_102034_/l4/ontology/mdm.defs.js';
import type { tdm } from '/_102034_/l4/ontology/tdm.defs.js';
import type { ddm } from '/_102034_/l4/ontology/ddm.defs.js';
import type { mdmPlatformCatalog } from '/_102034_/l4/ontology/platform.defs.js';

export interface PlatformCatalog {
  mdm: typeof mdm;
  tdm: typeof tdm;
  ddm: typeof ddm;
  mdmPlatformCatalog: typeof mdmPlatformCatalog;
}

/** The source text of each catalog file. */
export type PlatformCatalogTexts = Record<keyof PlatformCatalog, string>;

/** File name (under `l4/ontology/`) of each catalog; the key is also the name the file exports. */
export const PLATFORM_CATALOG_FILES: Record<keyof PlatformCatalog, string> = {
  mdm: 'mdm',
  tdm: 'tdm',
  ddm: 'ddm',
  mdmPlatformCatalog: 'platform',
};

const NAMES = Object.keys(PLATFORM_CATALOG_FILES) as Array<keyof PlatformCatalog>;

let loaded: PlatformCatalog | undefined;
let loading: Promise<PlatformCatalog> | undefined;

function pathOf(name: keyof PlatformCatalog): string {
  return `_102034_/l4/ontology/${PLATFORM_CATALOG_FILES[name]}.defs.ts`;
}

/** The object of `export const <name> = {...}`, which the catalog files keep in pure JSON. */
function parseCatalog(name: keyof PlatformCatalog, text: string): unknown {
  const line = new RegExp(`^export const ${name}\\s*=\\s*\\{`, 'mu').exec(text);
  if (!line) throw new Error(`${pathOf(name)}: no line starting with \`export const ${name} = {\``);
  const start = line.index + line[0].length - 1;
  let depth = 0;
  let quoted = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '\\') index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      quoted = true;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1)) as unknown;
        } catch (error) {
          throw new Error(`${pathOf(name)}: the object is not pure JSON: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }
  throw new Error(`${pathOf(name)}: the object is not closed`);
}

/** Parses the four texts and keeps the result. For tests and for whoever already has the text. */
export function primePlatformCatalog(texts: PlatformCatalogTexts): PlatformCatalog {
  const parsed = Object.fromEntries(NAMES.map((name) => [name, parseCatalog(name, texts[name])])) as unknown as PlatformCatalog;
  loaded = parsed;
  return parsed;
}

async function readText(name: keyof PlatformCatalog): Promise<string> {
  const key = mls.stor.getKeyToFile({ project: 102034, level: 4, folder: 'ontology', shortName: PLATFORM_CATALOG_FILES[name], extension: '.defs.ts' });
  const file = mls.stor.files[key];
  if (!file) throw new Error(`${pathOf(name)}: not in the project index`);
  let content: unknown;
  try {
    content = await file.getContent();
  } catch (error) {
    throw new Error(`${pathOf(name)}: cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof content !== 'string' || content === '') throw new Error(`${pathOf(name)}: has no text`);
  return content;
}

async function readAll(): Promise<PlatformCatalog> {
  const texts = await Promise.all(NAMES.map(async (name) => [name, await readText(name)] as const));
  return primePlatformCatalog(Object.fromEntries(texts) as PlatformCatalogTexts);
}

/** Reads the four files once; calls made together share the read. A failure is not kept: the next call reads again. */
export function loadPlatformCatalog(): Promise<PlatformCatalog> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= readAll().finally(() => {
    loading = undefined;
  });
  return loading;
}

/** What `loadPlatformCatalog` (or `primePlatformCatalog`) kept, without waiting. */
export function platformCatalog(): PlatformCatalog {
  if (!loaded) throw new Error('The platform catalog is not loaded: call `await loadPlatformCatalog()` first.');
  return loaded;
}

/** Tests only: back to not loaded. */
export function forgetPlatformCatalog(): void {
  loaded = undefined;
  loading = undefined;
}
