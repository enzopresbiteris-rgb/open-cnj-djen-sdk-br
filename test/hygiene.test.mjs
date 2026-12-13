import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPrivateTermsPolicies, scanPublicationText } from '../scripts/hygiene.mjs';

const root = new URL('../', import.meta.url);

test('CLI scripts/hygiene.mjs aprova toda a arvore com zero ocorrencias', () => {
  const script = fileURLToPath(new URL('scripts/hygiene.mjs', root));
  const res = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /0 politica\(s\) privada\(s\), 0 ocorrencias/);
});

test('hygiene.mjs opera fail-closed quando politica privada falha ou --require-private-terms falta (M18)', (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'djen-hygiene-failclosed-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('scripts/hygiene.mjs', root));

  const missingPath = join(tmpDir, 'nao-existe.txt');
  assert.throws(() => loadPrivateTermsPolicies(missingPath), /Falha ao carregar/);

  const emptyPath = join(tmpDir, 'vazio.txt');
  writeFileSync(emptyPath, '# somente comentario\n\n', 'utf8');
  assert.throws(() => loadPrivateTermsPolicies(emptyPath), /nenhuma regra ativa/);

  const badRegexPath = join(tmpDir, 'regex-invalida.txt');
  writeFileSync(badRegexPath, '/[invalido/i\n', 'utf8');
  assert.throws(() => loadPrivateTermsPolicies(badRegexPath), /Expressao regular invalida/);

  const rMissingEnv = spawnSync(process.execPath, [script, '--require-private-terms'], {
    cwd: root,
    env: { ...process.env, PUBLICATION_PRIVATE_TERMS_FILE: '' },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(rMissingEnv.status, 1);

  const rMissingFile = spawnSync(process.execPath, [script], {
    cwd: root,
    env: { ...process.env, PUBLICATION_PRIVATE_TERMS_FILE: missingPath },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(rMissingFile.status, 1);

  const validTermsPath = join(tmpDir, 'ok.txt');
  const syntheticTerm = ['termo', 'privado', 'sintetico', 'ausente'].join('-');
  writeFileSync(validTermsPath, `${syntheticTerm}\n`, 'utf8');
  const rOk = spawnSync(process.execPath, [script, '--require-private-terms'], {
    cwd: root,
    env: { ...process.env, PUBLICATION_PRIVATE_TERMS_FILE: validTermsPath },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(rOk.status, 0, rOk.stderr || rOk.stdout);
  assert.match(rOk.stdout, /1 politica\(s\) privada\(s\), 0 ocorrencias/);
});

test('scanPublicationText bloqueia travessoes, aspas curvas, PII, CNJ curto, CPF sem mascara, e-mail no nome e segredos (B04)', () => {
  assert.ok(scanPublicationText(`A ${String.fromCodePoint(0x2014)} B`, 'README.md').includes('travessao Unicode literal'));
  assert.ok(scanPublicationText(`${String.fromCodePoint(0x201c)}x`, 'README.md').includes('aspas curvas tipograficas'));
  assert.ok(scanPublicationText(['111', '222', '333'].join('.') + '-44', 'README.md').includes('CPF ou CNPJ formatado'));
  // CPF sintetico matematicamente valido pelo MOD-11 construido em partes para nao acionar higiene no teste
  const cpfSemMascara = ['529', '982', '247', '25'].join('');
  assert.ok(scanPublicationText(`doc ${cpfSemMascara}`, 'README.md').includes('CPF nao formatado valido'));
  // CNJ mascarado sem zeros a esquerda fora das amostras sinteticas
  assert.ok(scanPublicationText(['123', '-56', '.2025', '.8', '.26', '.0100'].join(''), 'README.md').includes('numeracao processual fora das amostras sinteticas'));
  // E-mail nao aprovado no proprio nome do arquivo
  const pathComEmail = ['docs/', 'contato', '@', 'empresa', '.com.md'].join('');
  assert.ok(scanPublicationText('texto limpo', pathComEmail).includes('endereco de e-mail fora dos contatos aprovados'));
  assert.ok(scanPublicationText(['C:', '\\', 'Users', '\\', 'demo'].join(''), 'docs/a.md').includes('caminho absoluto local'));
  assert.ok(scanPublicationText('ghp_' + 'a'.repeat(30), 'docs/a.md').includes('token de provedor'));
  assert.deepEqual(scanPublicationText('Contato: enzopresbiteris@adv.oabsp.org.br', 'README.md'), []);
});

test('scanPublicationText carrega termos privados opcionais via PUBLICATION_PRIVATE_TERMS_FILE', (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'djen-private-terms-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const termsPath = join(tmpDir, 'private-terms.txt');
  writeFileSync(termsPath, '# comentario\ntermo-sigiloso-sintetico\n/projeto-alfa-(?:interno|privado)/i\n', 'utf8');
  assert.deepEqual(scanPublicationText('texto com termo-sigiloso-sintetico', 'docs/a.md'), []);
  assert.ok(
    scanPublicationText('texto com termo-sigiloso-sintetico', 'docs/a.md', { privateTermsFile: termsPath })
      .includes('termo privado configurado'),
  );
  assert.ok(
    scanPublicationText('nota sobre Projeto-Alfa-Interno', 'docs/a.md', { privateTermsFile: termsPath })
      .includes('termo privado configurado'),
  );
});

test('scanPublicationText executa varredura de e-mail em tempo estritamente linear sem ReDoS (M11)', () => {
  const payloadAdversarial = 'a'.repeat(32_000);
  const t0 = performance.now();
  const findings = scanPublicationText(payloadAdversarial, 'README.md');
  const elapsedMs = performance.now() - t0;
  assert.deepEqual(findings, []);
  assert.ok(elapsedMs < 100, `Esperava varredura linear < 100 ms, levou ${elapsedMs.toFixed(2)} ms`);
});
