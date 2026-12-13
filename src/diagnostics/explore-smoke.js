import assert from 'node:assert/strict';
import { createCommandRegistry } from '../commands/registry.js';
import { normalizeWikiQuery, formatWikiResult } from '../commands/explore/wiki.js';
import { normalizeNpmPackage, formatNpmPackage } from '../commands/explore/npm.js';

assert.equal(normalizeWikiQuery('  SkyVerse   Bot '), 'SkyVerse Bot');
assert.throws(() => normalizeWikiQuery('x'), /2–120/);
assert.match(formatWikiResult({
  title: 'Contoh',
  extract: 'Ringkasan topik.',
  content_urls: { desktop: { page: 'https://id.wikipedia.org/wiki/Contoh' } },
}), /Sumber: Wikipedia/);
assert.throws(() => formatWikiResult({ title: 'X', extract: 'Y', content_urls: { desktop: { page: 'https://evil.example/x' } } }), /valid/);

assert.equal(normalizeNpmPackage('@scope/package'), '@scope/package');
assert.throws(() => normalizeNpmPackage('../package'), /tidak valid/);
assert.match(formatNpmPackage({
  name: 'example', description: 'Package contoh',
  'dist-tags': { latest: '1.2.3' }, maintainers: [{}], license: 'MIT',
}), /1\.2\.3/);
assert.throws(() => formatNpmPackage({ name: 'broken' }), /metadata package/);

const registry = await createCommandRegistry();
for (const name of ['wiki', 'npm']) assert.ok(registry.resolve(name), `Command .${name} harus terdaftar.`);
console.log('Explore smoke tests passed: input validation, source URL validation, package metadata formatting and command registration.');
