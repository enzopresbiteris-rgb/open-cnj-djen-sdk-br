#!/usr/bin/env node
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import {
  analisarProcessoDatajud,
  construirUrlConsultaDjenOab,
  listarTribunaisBrasil,
  normalizarCitacoesLegais,
  parsearEDeduplicarComunicacoesDjen,
  rotearCnj,
  validarCnjRes65,
} from '../src/index.mjs';

const USAGE = [
  'Uso:',
  '  open-cnj-djen-sdk-br cnj --numero NNNNNNN-DD.AAAA.J.TR.OOOO [--rotear] [--json]',
  '  open-cnj-djen-sdk-br tribunais [--esfera ESTADUAL|FEDERAL|TRABALHISTA|ELEITORAL|SUPERIOR|MILITAR_ESTADUAL] [--apenas-cnj] [--json]',
  '  open-cnj-djen-sdk-br djen-url --oab NUMERO --uf UF [--inicio YYYY-MM-DD --fim YYYY-MM-DD] [--tribunal SIGLA] [--json]',
  '  open-cnj-djen-sdk-br djen-parse --input payload.json [--json]',
  '  open-cnj-djen-sdk-br datajud --input processo.json [--json]',
  '  open-cnj-djen-sdk-br citacoes (--texto "Art. 219 do CPC..." | --input arquivo.txt) [--ano-referencia 2026] [--json]',
].join('\n');

const VALID_ESFERAS = new Set([
  'SUPERIOR',
  'FEDERAL',
  'ESTADUAL',
  'TRABALHISTA',
  'ELEITORAL',
  'MILITAR_ESTADUAL',
]);

const BOOLEAN_FLAGS = new Set(['--json', '--rotear', '--apenas-cnj']);

const ALLOWED_FLAGS_BY_COMMAND = Object.freeze({
  cnj: new Set(['--numero', '--rotear', '--json']),
  tribunais: new Set(['--esfera', '--apenas-cnj', '--json']),
  'djen-url': new Set(['--oab', '--uf', '--inicio', '--fim', '--tribunal', '--json']),
  'djen-parse': new Set(['--input', '--json']),
  datajud: new Set(['--input', '--json']),
  citacoes: new Set(['--texto', '--input', '--ano-referencia', '--json']),
});

class CliValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliValidationError';
  }
}

function parseFlags(command, args) {
  const allowed = ALLOWED_FLAGS_BY_COMMAND[command];
  const flags = new Map();
  let helpRequested = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--help' || token === '-h') {
      helpRequested = true;
      continue;
    }
    if (!token.startsWith('--')) {
      throw new CliValidationError('Argumento posicional inesperado.');
    }
    if (!allowed.has(token)) {
      throw new CliValidationError('Opcao nao reconhecida para este comando.');
    }
    if (flags.has(token)) {
      throw new CliValidationError('Opcao duplicada nao e permitida.');
    }
    if (BOOLEAN_FLAGS.has(token)) {
      flags.set(token, true);
      continue;
    }
    const val = args[i + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new CliValidationError('Valor ausente para uma opcao obrigatoria.');
    }
    i += 1;
    flags.set(token, val);
  }
  return { flags, helpRequested };
}

const MAX_CLI_INPUT_BYTES = 8 * 1024 * 1024;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function readUtf8Safe(inputPath) {
  let fd = null;
  try {
    fd = openSync(inputPath, 'r');
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new CliValidationError('Entrada informada nao e um arquivo regular.');
    }
    if (st.size > MAX_CLI_INPUT_BYTES) {
      throw new CliValidationError('Arquivo de entrada excede o limite maximo de 8 MiB.');
    }
    const chunks = [];
    let total = 0;
    const chunkBuf = Buffer.allocUnsafe(65536);
    while (true) {
      const n = readSync(fd, chunkBuf, 0, chunkBuf.length, null);
      if (n === 0) break;
      total += n;
      if (total > MAX_CLI_INPUT_BYTES) {
        throw new CliValidationError('Arquivo de entrada excede o limite maximo de 8 MiB.');
      }
      chunks.push(Buffer.from(chunkBuf.subarray(0, n)));
    }
    return UTF8_DECODER.decode(Buffer.concat(chunks, total)).replace(/^\uFEFF/, '');
  } catch (err) {
    if (err instanceof CliValidationError) throw err;
    throw new CliValidationError('Falha ao ler arquivo de entrada.');
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* noop */ }
    }
  }
}

function readJsonSafe(inputPath) {
  const raw = readUtf8Safe(inputPath);
  try {
    return JSON.parse(raw);
  } catch {
    throw new CliValidationError('Arquivo JSON de entrada invalido.');
  }
}

function parseAnoReferenciaEstrito(raw) {
  if (typeof raw !== 'string' || !/^[0-9]{4}$/.test(raw.trim())) {
    throw new CliValidationError('Opcao --ano-referencia deve conter exatamente 4 digitos ASCII.');
  }
  return Number(raw.trim());
}

function run(argv) {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    console.log(USAGE);
    return 0;
  }
  const [command, ...rest] = argv;
  if (!Object.hasOwn(ALLOWED_FLAGS_BY_COMMAND, command)) {
    console.error(`Comando desconhecido.\n${USAGE}`);
    return 2;
  }

  try {
    const { flags, helpRequested } = parseFlags(command, rest);
    if (helpRequested) {
      console.log(USAGE);
      return 0;
    }
    const asJson = Boolean(flags.get('--json'));
    let data;

    if (command === 'cnj') {
      const num = flags.get('--numero');
      if (!num) throw new CliValidationError('Informe --numero.');
      data = flags.has('--rotear') ? rotearCnj(num) : validarCnjRes65(num);
    } else if (command === 'tribunais') {
      const esfera = flags.get('--esfera') ?? null;
      if (esfera !== null && !VALID_ESFERAS.has(esfera)) {
        throw new CliValidationError('Valor invalido para --esfera.');
      }
      data = listarTribunaisBrasil({
        apenasSupervisaoCnj: flags.has('--apenas-cnj'),
        esfera,
      });
    } else if (command === 'djen-url') {
      const url = construirUrlConsultaDjenOab({
        numeroOab: flags.get('--oab'),
        ufOab: flags.get('--uf'),
        dataDisponibilizacaoInicio: flags.get('--inicio') ?? undefined,
        dataDisponibilizacaoFim: flags.get('--fim') ?? undefined,
        siglaTribunal: flags.get('--tribunal') ?? null,
      });
      data = { url, somenteLeitura: true };
    } else if (command === 'djen-parse') {
      const inputPath = flags.get('--input');
      if (!inputPath) throw new CliValidationError('Informe --input.');
      data = parsearEDeduplicarComunicacoesDjen(readJsonSafe(inputPath));
    } else if (command === 'datajud') {
      const inputPath = flags.get('--input');
      if (!inputPath) throw new CliValidationError('Informe --input.');
      data = analisarProcessoDatajud(readJsonSafe(inputPath));
    } else if (command === 'citacoes') {
      if (flags.has('--input') && flags.has('--texto')) {
        throw new CliValidationError('Informe apenas --texto ou --input.');
      }
      const texto = flags.has('--input')
        ? readUtf8Safe(flags.get('--input'))
        : flags.get('--texto');
      if (texto === undefined) throw new CliValidationError('Informe --texto ou --input.');
      const anoRef = flags.has('--ano-referencia')
        ? parseAnoReferenciaEstrito(flags.get('--ano-referencia'))
        : 2026;
      data = normalizarCitacoesLegais(texto, { anoReferencia: anoRef });
    }

    if (asJson) {
      console.log(JSON.stringify(data, null, 2));
    } else if (command === 'tribunais') {
      console.log(`Total de tribunais: ${data.length}`);
      for (const t of data) console.log(`  ${t.jtr}  ${t.sigla}  ${t.nome}`);
    } else {
      console.log(JSON.stringify(data, null, 2));
    }
    return 0;
  } catch (err) {
    let msg = 'Falha ao processar os parametros informados.';
    if (err instanceof CliValidationError || err instanceof RangeError || err?.code === 'DJEN_READONLY_VIOLATION') {
      msg = err.message;
    }
    console.error(msg);
    return 2;
  }
}

process.exitCode = run(process.argv.slice(2));
