import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../public/version.js';

test('a versão é uma só: version.js, package.json e topo do CHANGELOG', () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, APP_VERSION);
  const log = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const first = log.match(/^## (\d+\.\d+\.\d+)/m);
  assert.ok(first, 'CHANGELOG sem entradas');
  assert.equal(first[1], APP_VERSION);
});
