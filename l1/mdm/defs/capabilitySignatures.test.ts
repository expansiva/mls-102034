/// <mls fileReference="_102034_/l1/mdm/defs/capabilitySignatures.test.ts" enhancement="_blank" />
/**
 * Proof that `tdm` and `ddm` signatures cover exactly the table capabilities plus `read.mdmRecord`,
 * that `mdm` signatures cover exactly `mdm.capabilities`, and that every word in a type is a marker,
 * a quoted literal, an object key, or a small allowed set.
 * The page envelope of `locate.byColumn` is checked against the engine file, not against a second copy.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import type { DataFamilyOntology, PortParam } from '/_102034_/l1/mdm/defs/ontologyTypes.js';
import { SIGNATURE_MARKERS } from '/_102034_/l1/mdm/defs/ontologyTypes.js';
import { ddm } from '/_102034_/l4/ontology/ddm.defs.js';
import { mdm } from '/_102034_/l4/ontology/mdm.defs.js';
import { tdm } from '/_102034_/l4/ontology/tdm.defs.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = path.join(HERE, '../../../l1/server/layer_1_external/data/moduleDataRuntime.ts');
const CONTRACTS = path.join(HERE, '../layer_3_usecases');

/** Spans the catalog cites for the page of `locate.byColumn`. */
const PAGE_SPANS: ReadonlyArray<readonly [number, number]> = [[33, 35], [48, 52]];

/**
 * Platform capabilities that stay without a signature. A new one, or a signature on one of these,
 * changes the list and this test fails.
 */
const UNSIGNED_PLATFORM = [
  'attach.document',
  'audit',
  'comment',
  'statusHistory.read',
  'tag',
];

const TYPE_WORDS = new Set<string>([
  ...SIGNATURE_MARKERS,
  'string',
  'number',
  'boolean',
  'void',
  'null',
  'undefined',
  'Partial',
  'readonly',
]);

const CATALOGS: ReadonlyArray<readonly [string, DataFamilyOntology]> = [
  ['tdm', tdm],
  ['ddm', ddm],
];

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

/** The platform capabilities that carry a signature besides the table ones (a module usecase reaches them on the facade). */
const SIGNED_PLATFORM = ['read.mdmRecord', 'sequence.next'];

function signatureIds(catalog: DataFamilyOntology): string[] {
  return sorted(Object.entries(catalog.capabilities)
    .filter(([id, capability]) => capability.source === 'table' || SIGNED_PLATFORM.includes(id))
    .map(([id]) => id));
}

function unsignedPlatform(catalog: DataFamilyOntology): string[] {
  return sorted(Object.entries(catalog.capabilities)
    .filter(([id, capability]) => capability.source === 'platform' && !(id in catalog.signatures))
    .map(([id]) => id));
}

function spanText(source: string, spans: ReadonlyArray<readonly [number, number]>): string {
  const lines = source.split('\n');
  return spans.map(([from, to]) => lines.slice(from - 1, to).join('\n')).join('\n');
}

/** Property names inside `{ ... }` of a type or of the cited engine lines. */
function braceFields(source: string): string[] {
  const names: string[] = [];
  for (const block of source.matchAll(/\{([^{}]*)\}/g)) {
    for (const prop of block[1].matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\??\s*:/g)) {
      names.push(prop[1]);
    }
  }
  return names;
}

function typeBody(source: string, name: string): string {
  const match = source.match(new RegExp(`export type ${name} = ([^;]+);`));
  assert.ok(match, name);
  return match[1];
}

/** Literals of a union, following one alias (`MdmUserStatus | 'all'`). */
function literals(source: string, name: string): string[] {
  const body = typeBody(source, name);
  const parts = body.split('|').map(part => part.trim());
  const out: string[] = [];
  for (const part of parts) {
    const quotedLiteral = part.match(/^'([^']*)'$/u);
    if (quotedLiteral) {
      out.push(quotedLiteral[1]);
      continue;
    }
    assert.match(part, /^[A-Za-z0-9_]+$/u, part);
    out.push(...literals(source, part));
  }
  return out;
}

function quoted(values: readonly string[]): string {
  return values.map(value => JSON.stringify(value)).join(' | ');
}

function paramOf(id: string, name: string): PortParam {
  const signature = Object.entries(mdm.signatures).find(([key]) => key === id)?.[1];
  const param = signature?.params.find(item => item.name === name);
  if (!param) assert.fail(`${id}.${name}`);
  return param;
}

function unionLiterals(type: string): string[] {
  return type.split('|').map(part => {
    const match = part.trim().match(/^"([^"]*)"$/u);
    assert.ok(match, part);
    return match[1];
  });
}

function assertTypeExpression(type: string, where: string): void {
  assert.ok(type.trim().length > 0, `${where}: empty type`);
  let index = 0;
  let depth = 0;
  while (index < type.length) {
    const char = type[index];
    if (char === ' ' || char === '\n' || char === '\t') {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      index += 1;
      let closed = false;
      while (index < type.length) {
        if (type[index] === '\\') {
          index += 2;
          continue;
        }
        if (type[index] === quote) {
          closed = true;
          index += 1;
          break;
        }
        index += 1;
      }
      assert.ok(closed, `${where}: unclosed literal`);
      continue;
    }
    if (/[A-Za-z_]/u.test(char)) {
      const start = index;
      index += 1;
      while (index < type.length && /[A-Za-z0-9_]/u.test(type[index])) index += 1;
      const word = type.slice(start, index);
      let look = index;
      while (look < type.length && type[look] === ' ') look += 1;
      if (type[look] === '?') {
        look += 1;
        while (look < type.length && type[look] === ' ') look += 1;
      }
      if (depth > 0 && type[look] === ':') continue;
      assert.ok(TYPE_WORDS.has(word), `${where}: '${word}' is not allowed in a signature type`);
      continue;
    }
    if ('{}()[]<>|?:;,='.includes(char)) {
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        assert.ok(depth >= 0, `${where}: extra '}'`);
      }
      index += 1;
      continue;
    }
    assert.fail(`${where}: unexpected '${char}'`);
  }
  assert.equal(depth, 0, `${where}: unclosed '{'`);
}

test('signature ids are the table capabilities plus the signed platform ones', () => {
  for (const [name, catalog] of CATALOGS) {
    assert.deepEqual(sorted(Object.keys(catalog.signatures)), signatureIds(catalog), name);
  }
});

test('platform capabilities without a signature are exactly the named list', () => {
  assert.deepEqual(unsignedPlatform(tdm), UNSIGNED_PLATFORM);
  assert.deepEqual(unsignedPlatform(ddm), []);
});

test('read.mdmRecord is the same signature in both catalogs', () => {
  assert.deepEqual(tdm.signatures['read.mdmRecord'], ddm.signatures['read.mdmRecord']);
});

test('every name in a type or a return is a marker, a literal, an object key or an allowed word', () => {
  for (const [name, catalog] of CATALOGS) {
    for (const [id, signature] of Object.entries(catalog.signatures)) {
      signature.params.forEach((param, index) => {
        assertTypeExpression(param.type, `${name}.${id}.params[${index}].type`);
      });
      assertTypeExpression(signature.returns, `${name}.${id}.returns`);
    }
  }
  for (const [id, signature] of Object.entries(mdm.signatures)) {
    signature.params.forEach((param, index) => {
      assertTypeExpression(param.type, `mdm.${id}.params[${index}].type`);
    });
    assertTypeExpression(signature.returns, `mdm.${id}.returns`);
  }
});

test('locate.byColumn returns the page envelope the engine declares', () => {
  const cited = spanText(readFileSync(ENGINE, 'utf8'), PAGE_SPANS);
  const engineFields = braceFields(cited);
  const signatureFields = braceFields(tdm.signatures['locate.byColumn'].returns);
  assert.deepEqual(signatureFields, ['items', 'pageSize']);
  assert.ok(engineFields.includes('pageSize'), `engine spans declare: ${engineFields.join(', ')}`);
  for (const name of signatureFields) {
    if (name === 'items') continue;
    assert.ok(engineFields.includes(name), `${name} is not a field of the engine page spans`);
  }
});

test('mdm signature ids are exactly the capabilities', () => {
  assert.deepEqual(sorted(Object.keys(mdm.signatures)), sorted(Object.keys(mdm.capabilities)));
});

test('closed sets match the identity contracts', () => {
  const identity = readFileSync(path.join(CONTRACTS, 'identityUsersContracts.ts'), 'utf8');
  const user = quoted(literals(identity, 'MdmUserStatus'));
  const list = quoted(literals(identity, 'MdmListUsersStatusFilter'));
  const role = quoted(literals(identity, 'MdmRoleTagMode'));
  assert.equal(list, `${user} | "all"`);
  assert.equal(paramOf('locate.users', 'status').type, list);
  assert.equal(paramOf('locate.users', 'roleTagMode').type, role);

  const named: string[] = [];
  for (const file of readdirSync(CONTRACTS).filter(name => name.endsWith('Contracts.ts'))) {
    const source = readFileSync(path.join(CONTRACTS, file), 'utf8');
    for (const match of source.matchAll(/export type ([A-Za-z0-9_]+) = ([^;]+);/gu)) {
      if (match[2].includes("'")) named.push(`${file}:${match[1]}`);
    }
  }
  assert.deepEqual(named.sort(), [
    'identityUsersContracts.ts:MdmListUsersStatusFilter',
    'identityUsersContracts.ts:MdmRoleTagMode',
    'identityUsersContracts.ts:MdmUserStatus',
    'registrationContracts.ts:AccessRequestDecision',
    'registrationContracts.ts:AccessRequestStatus',
    'registrationContracts.ts:SelfRegistrationStatus',
  ]);
});

test('docType is free text, with no platform list', () => {
  for (const id of ['locate.byDocument', 'register.createOrAttach']) {
    assert.equal(paramOf(id, 'docType').type, 'string', id);
  }
  assert.equal('docTypes' in mdm, false);
});

test('locate.users returns the page envelope the engine declares', () => {
  const source = readFileSync(path.join(CONTRACTS, 'identityUsersContracts.ts'), 'utf8');
  const match = source.match(/export interface MdmListUsersResult \{([^}]*)\}/);
  assert.ok(match, 'MdmListUsersResult');
  const engineFields = braceFields(match[0]);
  const signatureFields = braceFields(mdm.signatures['locate.users'].returns);
  assert.deepEqual(signatureFields, ['items', 'nextCursor']);
  for (const name of signatureFields) {
    assert.ok(engineFields.includes(name), `${name} is not a field of MdmListUsersResult`);
  }
});

test('locate.byTag.tag is bound by role', () => {
  assert.equal(paramOf('locate.byTag', 'tag').boundBy, 'role');
});

test('tdm update takes the version that was read, and version-never-bumped is gone', () => {
  assert.deepEqual(tdm.signatures.update, {
    params: [
      { name: 'id', type: 'string' },
      { name: 'expectedVersion', type: 'number' },
      { name: 'patch', type: 'Partial<Row>' },
    ],
    returns: 'Row',
  });
  assert.equal('version-never-bumped' in tdm.knownDivergences, false);
});

test('tdm transition takes the version that was read and the fields the flow writes', () => {
  assert.deepEqual(tdm.signatures.transition, {
    params: [
      { name: 'id', type: 'string' },
      { name: 'expectedVersion', type: 'number' },
      { name: 'status', type: 'Status' },
      { name: 'patch', type: 'Partial<Row>', optional: true },
    ],
    returns: 'Row',
  });
});

test('the three catalogs hold 13, 9 and 32 signatures and 50 distinct ids', () => {
  assert.equal(Object.keys(tdm.signatures).length, 13);
  assert.equal(Object.keys(ddm.signatures).length, 9);
  assert.equal(Object.keys(mdm.signatures).length, 32);
  const ids = new Set([
    ...Object.keys(tdm.signatures),
    ...Object.keys(ddm.signatures),
    ...Object.keys(mdm.signatures),
  ]);
  assert.equal(ids.size, 50);
});
