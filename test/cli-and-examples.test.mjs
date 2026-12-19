import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const cliPath = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
}

function resolvePythonCommand() {
  const candidates = [];
  if (process.env.PYTHON && process.env.PYTHON.trim()) {
    candidates.push([process.env.PYTHON.trim(), []]);
  }
  if (process.platform === 'win32') {
    candidates.push(['py', ['-3']], ['python', []], ['python3', []]);
  } else {
    candidates.push(['python3', []], ['python', []]);
  }
  for (const [cmd, prefix] of candidates) {
    const probe = spawnSync(cmd, [...prefix, '--version'], {
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true,
    });
    if (probe.status === 0 && /Python 3\./i.test(`${probe.stdout}${probe.stderr}`)) {
      return [cmd, prefix];
    }
  }
  return null;
}

test('CLI exibe ajuda com codigo 0 e rejeita comando desconhecido com codigo 2', () => {
  assert.equal(runCli(['--help']).status, 0);
  assert.equal(runCli(['invalido']).status, 2);
});

test('CLI rejeita opcoes desconhecidas, ano com sufixo invalido e nao vaza conteudo JSON ou caminhos em stderr (M10/B05)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cnj-sdk-cli-sec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const rUnknown = runCli(['cnj', '--numero', '0000123-93.2099.8.26.9001', '--opcao-secreta-xyz', '1']);
  assert.equal(rUnknown.status, 2);
  assert.equal(rUnknown.stderr.includes('--opcao-secreta-xyz'), false);

  const rAno = runCli(['citacoes', '--texto', 'Lei 14.905/2024', '--ano-referencia', '2026abc']);
  assert.equal(rAno.status, 2);

  const badJsonPath = join(dir, 'sigilo-sintetico.json');
  writeFileSync(badJsonPath, '{"segredo_nao_vazar": [invalido');
  const rBadJson = runCli(['datajud', '--input', badJsonPath]);
  assert.equal(rBadJson.status, 2);
  assert.equal(rBadJson.stderr.includes('segredo_nao_vazar'), false);
  assert.equal(rBadJson.stderr.includes('sigilo-sintetico.json'), false);

  const missingPath = join(dir, 'arquivo-inexistente-xyz.json');
  const rMissing = runCli(['djen-parse', '--input', missingPath]);
  assert.equal(rMissing.status, 2);
  assert.equal(rMissing.stderr.includes('arquivo-inexistente-xyz.json'), false);

  const badUtf8Path = join(dir, 'utf8-invalido.txt');
  writeFileSync(badUtf8Path, Buffer.from([0xff, 0xfe, 0xfa]));
  const rBadUtf8 = runCli(['citacoes', '--input', badUtf8Path]);
  assert.equal(rBadUtf8.status, 2);

  const bigPath = join(dir, 'grande.json');
  writeFileSync(bigPath, Buffer.alloc(8 * 1024 * 1024 + 64, 0x20));
  const rBig = runCli(['djen-parse', '--input', bigPath]);
  assert.equal(rBig.status, 2);
  assert.match(rBig.stderr, /8 MiB/);
});

test('CLI cnj, tribunais, djen-url e citacoes retornam JSON valido', () => {
  const rCnj = runCli(['cnj', '--numero', '0000123-93.2099.8.26.9001', '--rotear', '--json']);
  assert.equal(rCnj.status, 0, rCnj.stderr);
  assert.equal(JSON.parse(rCnj.stdout).rota.sigla, 'TJSP');

  const rTrib = runCli(['tribunais', '--apenas-cnj', '--json']);
  assert.equal(rTrib.status, 0, rTrib.stderr);
  assert.equal(JSON.parse(rTrib.stdout).length, 91);

  const rDjen = runCli(['djen-url', '--oab', '000000', '--uf', 'SP', '--tribunal', 'TJSP', '--json']);
  assert.equal(rDjen.status, 0, rDjen.stderr);
  assert.equal(JSON.parse(rDjen.stdout).somenteLeitura, true);

  const rCit = runCli(['citacoes', '--texto', 'Art. 219 do CPC, art. 1.022 do CPC e art. 9.999 do CPC.', '--json']);
  assert.equal(rCit.status, 0, rCit.stderr);
  assert.equal(JSON.parse(rCit.stdout).totalComAnomalia, 1);
});

test('CLI djen-parse e datajud processam arquivos JSON temporarios', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cnj-sdk-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const fDjen = join(dir, 'djen.json');
  writeFileSync(fDjen, JSON.stringify({
    items: [
      { id: '1', siglaTribunal: 'TJSP', numero_processo: '0000123-93.2099.8.26.9001', texto: 'Prazo de 15 dias' },
      { id: '1', siglaTribunal: 'TJSP', numero_processo: '0000123-93.2099.8.26.9001', texto: 'Prazo de 15 dias' },
    ],
  }));
  const r1 = runCli(['djen-parse', '--input', fDjen, '--json']);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(JSON.parse(r1.stdout).duplicatasRemovidas, 1);

  const fDatajud = join(dir, 'datajud.json');
  writeFileSync(fDatajud, JSON.stringify({
    numeroProcesso: '0000123-93.2099.8.26.9001',
    movimentos: [{ codigo: 219, nome: 'Julgado procedente o pedido', dataHora: '2099-03-10T10:00:00Z' }],
  }));
  const r2 = runCli(['datajud', '--input', fDatajud, '--json']);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(JSON.parse(r2.stdout).contagemPorCategoria.sentenca, 1);
});

test('Exemplos Node executam com sucesso', () => {
  for (const [name, fn] of [
    ['rotear-cnj.mjs', (d) => assert.equal(d.totalTribunaisSupervisaoCnj, 91)],
    ['djen-deduplicacao.mjs', (d) => assert.equal(d.resultadoParse.duplicatasRemovidas, 1)],
    ['datajud-e-citacoes.mjs', (d) => assert.equal(d.analiseDatajud.bloqueioSisbajudDetectado, true)],
  ]) {
    const file = fileURLToPath(new URL(`../examples/${name}`, import.meta.url));
    const parsed = JSON.parse(execFileSync(process.execPath, [file], { encoding: 'utf8', timeout: 15_000, windowsHide: true }));
    fn(parsed);
  }
});

test('Exemplo Python de paridade executa quando Python 3 esta disponivel (M19)', (t) => {
  const pyCmd = resolvePythonCommand();
  if (!pyCmd) {
    if (process.env.REQUIRE_PYTHON === '1') {
      assert.fail('REQUIRE_PYTHON=1 definido, mas nenhum interpretador Python 3 valido foi encontrado.');
    }
    t.skip('Interpretador Python 3 opcional indisponivel neste ambiente.');
    return;
  }
  const [cmd, prefix] = pyCmd;
  const pyFile = fileURLToPath(new URL('../examples/paridade_python.py', import.meta.url));
  const pyOut = execFileSync(cmd, [...prefix, pyFile], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
  const parsedPy = JSON.parse(pyOut);
  assert.equal(parsedPy.paridade_node_cnj, true);
  assert.equal(parsedPy.total_tribunais_cnj, 91);
});

test('Benchmark scripts/bench.mjs mede os 6 cenarios e rejeita argumentos invalidos sem stack trace (B05)', () => {
  const file = fileURLToPath(new URL('../scripts/bench.mjs', import.meta.url));
  const out = JSON.parse(execFileSync(process.execPath, [file, '--iterations', '20', '--json'], {
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
  }));
  assert.equal(out.package, manifest.name);
  assert.equal(out.results.length, 6);
  for (const row of out.results) {
    assert.ok(row.opsPerSec > 0);
    assert.ok(row.p95Ms >= row.p50Ms);
  }

  const badBench = spawnSync(process.execPath, [file, '--iterations', '20abc'], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  assert.equal(badBench.status, 2);
  assert.equal(badBench.stderr.includes('at parseArgs'), false);
  assert.equal(badBench.stderr.includes('bench.mjs'), false);
});

test('Artefatos de lancamento v1.0.0 existem e estao sincronizados', () => {
  for (const rel of [
    '.github/workflows/ci.yml', 'README.md', 'README.en.md', 'CHANGELOG.md',
    'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'CITATION.cff',
    'LICENSE', 'docs/BENCHMARKS.md', 'scripts/bench.mjs', 'scripts/hygiene.mjs', 'scripts/check-package.mjs',
  ]) {
    assert.equal(existsSync(new URL(rel, root)), true, `Ausente: ${rel}`);
  }
});
