import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const longDashes = [0x2013, 0x2014].map((code) => String.fromCodePoint(code));
const contact = 'enzopresbiteris@adv.oabsp.org.br';
const decoder = new TextDecoder('utf-8', { fatal: true });
const MAX_PRIVATE_TERMS_BYTES = 256 * 1024;
const policies = [
  ['caminho absoluto local', /(?:^|[^\w])(?:[a-z]:(?:\\+|\/+)|\\\\[a-z])(?=[a-z.$~])|(?:^|[\s"'(])(?:\/home\/|\/Users\/|\/mnt\/[a-z]\/)/im],
  ['mencao editorial vedada', /\bselo[ ][o]ab\b/i],
  ['arquivo local sensivel', /(?:^|\/)(?:[.]env(?:[.][^/]*)?|[^/]+[.](?:db|sqlite3?|pem|pfx|kdbx))$/i],
  ['CPF ou CNPJ formatado', /(?<![0-9])(?:[0-9]{3}[.][0-9]{3}[.][0-9]{3}-[0-9]{2}|[0-9]{2}[.][0-9]{3}[.][0-9]{3}\/[0-9]{4}-[0-9]{2})(?![0-9])/],
  ['telefone brasileiro formatado', /(?:\+55[ .-]?)?\([0-9]{2}\)[ .-]*[0-9]{4,5}[ .-][0-9]{4}\b/],
  ['indicador de chave privada', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ['token de provedor', /\b(?:github_pat_[\w]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{16,}|npm_[\w]{25,})\b/],
  ['credencial em URL', /\b[a-z][\w+.-]*:\/\/[^/@\s]+:[^/@\s]+@/i],
];

const lawsuitPattern = /(?<![0-9])(?:[0-9]{1,7}-[0-9]{2}[.][0-9]{4}[.][0-9][.][0-9]{2}[.][0-9]{4}|[0-9]{20})(?![0-9])/g;
const unformattedCpfPattern = /(?<![A-Za-z0-9_])([0-9]{11})(?![A-Za-z0-9_])/g;

function escapeRegExpLiteral(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function loadPrivateTermsPolicies(
  filePath = process.env.PUBLICATION_PRIVATE_TERMS_FILE,
  { requireConfigured = false } = {},
) {
  const configured = typeof filePath === 'string' ? filePath.trim() : '';
  if (!configured) {
    if (requireConfigured) {
      throw new Error('Politica privada obrigatoria ausente: defina PUBLICATION_PRIVATE_TERMS_FILE.');
    }
    return [];
  }
  const abs = resolve(configured);
  let raw;
  try {
    const st = lstatSync(abs);
    if (!st.isFile() || st.size > MAX_PRIVATE_TERMS_BYTES) {
      throw new Error('Arquivo de termos privados invalido ou acima do limite permitido.');
    }
    raw = decoder.decode(readFileSync(abs));
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.startsWith('Arquivo de termos privados')
        ? err.message
        : 'Falha ao carregar arquivo de termos privados configurado.',
    );
  }
  const extra = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    let pattern;
    if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
      const lastSlash = trimmed.lastIndexOf('/');
      const body = trimmed.slice(1, lastSlash);
      const flags = trimmed.slice(lastSlash + 1);
      if (!body || !/^[iu]*$/.test(flags)) {
        throw new Error('Expressao regular invalida no arquivo de termos privados.');
      }
      try {
        pattern = new RegExp(body, flags || 'i');
      } catch {
        throw new Error('Expressao regular invalida no arquivo de termos privados.');
      }
    } else {
      pattern = new RegExp(escapeRegExpLiteral(trimmed), 'i');
    }
    extra.push(['termo privado configurado', pattern]);
  }
  if (extra.length === 0) {
    throw new Error('Arquivo de termos privados nao contem nenhuma regra ativa.');
  }
  return extra;
}

function isAsciiAlnum(code) {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isLocalEmailChar(code) {
  return isAsciiAlnum(code) || code === 46 || code === 95 || code === 37 || code === 43 || code === 45;
}

function isDomainEmailChar(code) {
  return isAsciiAlnum(code) || code === 46 || code === 45;
}

function hasUnapprovedEmailLinear(text) {
  let idx = text.indexOf('@');
  while (idx !== -1) {
    let start = idx - 1;
    const minStart = Math.max(0, idx - 64);
    while (start >= minStart && isLocalEmailChar(text.charCodeAt(start))) {
      start -= 1;
    }
    start += 1;

    let end = idx + 1;
    const maxEnd = Math.min(text.length, idx + 1 + 253);
    while (end < maxEnd && isDomainEmailChar(text.charCodeAt(end))) {
      end += 1;
    }

    const local = text.slice(start, idx);
    let domain = text.slice(idx + 1, end);
    while (domain.endsWith('.') || domain.endsWith('-')) {
      domain = domain.slice(0, -1);
    }

    if (
      local.length >= 1
      && local.length <= 64
      && isAsciiAlnum(local.charCodeAt(0))
      && domain.length >= 3
      && domain.includes('.')
      && !domain.includes('..')
      && !domain.startsWith('.')
      && !domain.startsWith('-')
    ) {
      const labels = domain.split('.');
      const tld = labels[labels.length - 1];
      if (/^[A-Za-z]{2,63}$/.test(tld) && labels.every((l) => l.length > 0 && !l.startsWith('-') && !l.endsWith('-'))) {
        const email = `${local}@${domain}`.toLowerCase();
        if (email !== contact && !email.endsWith('.example') && !email.endsWith('.invalid')) {
          return true;
        }
      }
    }
    idx = text.indexOf('@', idx + 1);
  }
  return false;
}

function isValidCpfMod11(digits) {
  if (digits.length !== 11 || /^([0-9])\1{10}$/.test(digits)) return false;
  let sum1 = 0;
  for (let i = 0; i < 9; i += 1) {
    sum1 += (digits.charCodeAt(i) - 48) * (10 - i);
  }
  const d1 = (sum1 * 10) % 11 === 10 ? 0 : (sum1 * 10) % 11;
  if (d1 !== digits.charCodeAt(9) - 48) return false;

  let sum2 = 0;
  for (let i = 0; i < 10; i += 1) {
    sum2 += (digits.charCodeAt(i) - 48) * (11 - i);
  }
  const d2 = (sum2 * 10) % 11 === 10 ? 0 : (sum2 * 10) % 11;
  return d2 === digits.charCodeAt(10) - 48;
}

export function scanPublicationText(source, path, options = {}) {
  const findings = new Set();
  const isTest = path.startsWith('test/');
  const isExample = path.startsWith('examples/');
  if (longDashes.some((character) => source.includes(character))) {
    findings.add('travessao Unicode literal');
  }
  if (/[\u201C\u201D\u2018\u2019]/u.test(source)) {
    findings.add('aspas curvas tipograficas');
  }
  if (!isTest && (/\\u(?:201[34]|\{0*201[34]\})/i.test(source) || /&(?:mdash|ndash);/i.test(source))) {
    findings.add('travessao Unicode representado fora de teste');
  }
  const activePolicies = [
    ...policies,
    ...(options.privatePolicies ?? loadPrivateTermsPolicies(options.privateTermsFile)),
  ];
  for (const [label, pattern] of activePolicies) {
    if (pattern.test(path) || pattern.test(source)) findings.add(label);
  }
  if (hasUnapprovedEmailLinear(path) || hasUnapprovedEmailLinear(source)) {
    findings.add('endereco de e-mail fora dos contatos aprovados');
  }
  for (const match of source.matchAll(unformattedCpfPattern)) {
    if (isValidCpfMod11(match[1])) {
      findings.add('CPF nao formatado valido');
      break;
    }
  }
  for (const match of source.matchAll(lawsuitPattern)) {
    const raw = match[0];
    const year = raw.includes('-')
      ? Number(raw.split('.')[1])
      : Number(raw.slice(9, 13));
    const allowedSynthetic = (isTest || isExample) && (year >= 2090 || year === 0);
    if (!allowedSynthetic) findings.add('numeracao processual fora das amostras sinteticas');
  }
  return [...findings];
}

function auditTree(argv = process.argv.slice(2)) {
  let requirePrivateTerms = false;
  for (const arg of argv) {
    if (arg === '--require-private-terms') {
      requirePrivateTerms = true;
    } else {
      console.error('Opcao invalida para scripts/hygiene.mjs.');
      process.exitCode = 2;
      return;
    }
  }

  let privatePolicies;
  try {
    privatePolicies = loadPrivateTermsPolicies(process.env.PUBLICATION_PRIVATE_TERMS_FILE, {
      requireConfigured: requirePrivateTerms,
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Falha ao carregar politica de termos privados.');
    process.exitCode = 1;
    return;
  }

  const output = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  });
  const paths = new Set(output.split('\0').filter(Boolean));
  let errors = 0;
  for (const path of paths) {
    const absolute = resolve(root, path);
    let findings;
    try {
      if (!lstatSync(absolute).isFile()) throw new Error();
      findings = scanPublicationText(decoder.decode(readFileSync(absolute)), path, { privatePolicies });
    } catch {
      findings = ['arquivo ilegivel, nao regular ou fora de UTF-8'];
    }
    for (const finding of findings) {
      console.error('%s: %s', path, finding);
      errors += 1;
    }
  }
  console.log(
    `Higiene da publicacao: ${paths.size} arquivos, ${privatePolicies.length} politica(s) privada(s), ${errors} ocorrencias.`,
  );
  process.exitCode = errors > 0 ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) auditTree();
