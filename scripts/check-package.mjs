import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const expectedFiles = [
  'CHANGELOG.md',
  'CITATION.cff',
  'CODE_OF_CONDUCT.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'README.en.md',
  'README.md',
  'SECURITY.md',
  'bin/cli.mjs',
  'docs/BENCHMARKS.md',
  'package.json',
  'src/cnj.mjs',
  'src/datajud.mjs',
  'src/djen.mjs',
  'src/index.mjs',
];
const manifest = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
const metadata = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
assert.equal(manifest.length, 1, 'Expected exactly one package');
const [pack] = manifest;
assert.equal(pack.name, metadata.name);
assert.equal(pack.version, metadata.version);
assert.equal(metadata.license, 'MIT');
assert.deepEqual(pack.files.map(({ path }) => path).sort(), expectedFiles.sort());
console.log(`${pack.name}@${pack.version}: ${pack.files.length} files, ${pack.size} bytes packed, ${pack.unpackedSize} bytes unpacked`);
