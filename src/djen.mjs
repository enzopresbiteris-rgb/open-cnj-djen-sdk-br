import { createHash } from 'node:crypto';
import https from 'node:https';
import { buscarTribunalPorSigla, validarCnjRes65 } from './cnj.mjs';

export const DJEN_PUBLIC_ORIGIN = 'https://comunicaapi.pje.jus.br';
export const DJEN_COMUNICACAO_PATH = '/api/v1/comunicacao';
export const DJEN_PUBLIC_ENDPOINT = `${DJEN_PUBLIC_ORIGIN}${DJEN_COMUNICACAO_PATH}`;
export const MAX_DJEN_RESPONSE_BYTES = 5 * 1024 * 1024;

const UFS_VALIDAS = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SE', 'SP', 'TO',
]);
const ISO_DATE_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const FORBIDDEN_CIENCIA_RE = /(?:\/ciencia\b|\/confirmar\b|\/intimac(?:ao|oes)\/abrir|registrar[_-]?ciencia|confirmar[_-]?leitura|tomar[_-]?ciencia)/i;
const FORBIDDEN_HEADERS = new Set(['authorization', 'cookie', 'x-pje-session', 'x-auth-token', 'proxy-authorization']);
const ALLOWED_HEADERS = new Set(['accept', 'user-agent', 'accept-language']);
const ALLOWED_QUERY_PARAMS = new Set([
  'numeroOab',
  'ufOab',
  'dataDisponibilizacaoInicio',
  'dataDisponibilizacaoFim',
  'siglaTribunal',
  'pagina',
  'itensPorPagina',
]);
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const IMF_FIXDATE_RE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/;
const RFC850_DATE_RE = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [0-9]{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/;
const ASCTIME_DATE_RE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ 0-9][0-9] [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}$/;
const TRIM_SPACES_RE = /^[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$/g;
const COLLAPSE_SPACES_RE = /[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;
const HTML_ENTITY_RE = /&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|(nbsp|amp|lt|gt|quot|apos));/gi;
const NAMED_HTML_ENTITIES = Object.freeze({
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});

function stripEspacos(texto) {
  return texto.replace(TRIM_SPACES_RE, '');
}

function primeiroTextoValido(...valores) {
  for (const valor of valores) {
    if (valor === undefined || valor === null || typeof valor === 'boolean') continue;
    if (typeof valor !== 'string' && typeof valor !== 'number') continue;
    if (typeof valor === 'number' && !Number.isFinite(valor)) continue;
    const limpo = stripEspacos(String(valor));
    if (limpo.length > 0) return limpo;
  }
  return '';
}

function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || (y % 400 === 0);
}

function daysInMonth(y, mo) {
  if (mo === 2) return isLeapYear(y) ? 29 : 28;
  return (mo === 4 || mo === 6 || mo === 9 || mo === 11) ? 30 : 31;
}

function daysFromCivil(y, mo, d) {
  const yr = mo <= 2 ? y - 1 : y;
  const era = Math.floor(yr / 400);
  const yoe = yr - (era * 400);
  const doy = Math.floor((153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = (yoe * 365) + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return (era * 146097) + doe - 719468;
}

export class DjenReadOnlyViolationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DjenReadOnlyViolationError';
    this.code = 'DJEN_READONLY_VIOLATION';
  }
}

export class DjenCircuitOpenError extends Error {
  constructor(retryAfterMs) {
    super('Circuit breaker DJEN aberto apos falhas consecutivas.');
    this.name = 'DjenCircuitOpenError';
    this.code = 'DJEN_CIRCUIT_OPEN';
    this.retryAfterMs = retryAfterMs;
  }
}

export class DjenRetryBudgetExceededError extends Error {
  constructor(retryAfterMs, maxDelayMs) {
    super('Cabecalho Retry-After excede o orcamento maximo de espera configurado.');
    this.name = 'DjenRetryBudgetExceededError';
    this.code = 'DJEN_RETRY_BUDGET_EXCEEDED';
    this.retryAfterMs = retryAfterMs;
    this.maxDelayMs = maxDelayMs;
  }
}

function assertFiniteInt(value, campo, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value)) {
    throw new RangeError(`${campo} deve ser um numero inteiro finito.`);
  }
  if (value < min || value > max) {
    throw new RangeError(`${campo} deve estar entre ${min} e ${max}.`);
  }
  return value;
}

function assertValidIsoDateDays(value, campo) {
  if (typeof value !== 'string') throw new RangeError(`${campo} deve ser YYYY-MM-DD.`);
  const m = ISO_DATE_RE.exec(value);
  if (!m) throw new RangeError(`${campo} deve seguir o formato YYYY-MM-DD.`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) {
    throw new RangeError(`${campo} representa data inexistente.`);
  }
  return daysFromCivil(y, mo, d);
}

function decodeStrictComponent(value) {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    throw new DjenReadOnlyViolationError('Parametro ou caminho URL com codificacao invalida.');
  }
}

function iterarCabecalhos(headers) {
  if (headers === null || headers === undefined) return [];
  if (typeof Headers === 'function' && headers instanceof Headers) {
    return [...headers.entries()];
  }
  if (Array.isArray(headers)) {
    const out = [];
    for (const pair of headers) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        throw new DjenReadOnlyViolationError('Formato de cabecalhos invalido.');
      }
      out.push([pair[0], pair[1]]);
    }
    return out;
  }
  if (typeof headers === 'object' && typeof headers[Symbol.iterator] === 'function') {
    const out = [];
    for (const pair of headers) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        throw new DjenReadOnlyViolationError('Formato de cabecalhos invalido.');
      }
      out.push([pair[0], pair[1]]);
    }
    return out;
  }
  if (typeof headers === 'object') {
    return Object.entries(headers);
  }
  throw new DjenReadOnlyViolationError('Formato de cabecalhos invalido.');
}

function sliceCodePoints(texto, limite) {
  if (limite <= 0 || !texto) return '';
  let out = '';
  let count = 0;
  for (const cp of texto) {
    if (count >= limite) break;
    out += cp;
    count += 1;
  }
  return out;
}

export function validarRequisicaoSomenteLeituraDjen({ url, method = 'GET', headers = {} } = {}) {
  const normalizedMethod = String(method).trim().toUpperCase();
  if (normalizedMethod !== 'GET') {
    throw new DjenReadOnlyViolationError('Cliente DJEN publico aceita estritamente metodo GET somente leitura.');
  }
  if (typeof url !== 'string' || url.length === 0 || url.length > 2048 || /[\r\n\0]/.test(url)) {
    throw new DjenReadOnlyViolationError('URL DJEN invalida.');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new DjenReadOnlyViolationError('URL DJEN malformada.');
  }
  if (parsed.protocol !== 'https:') {
    throw new DjenReadOnlyViolationError('Endpoint DJEN exige HTTPS.');
  }
  if (parsed.hostname.toLowerCase() !== 'comunicaapi.pje.jus.br') {
    throw new DjenReadOnlyViolationError('Host fora da allowlist publica comunicaapi.pje.jus.br.');
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    throw new DjenReadOnlyViolationError('Porta nao permitida para o endpoint publico DJEN.');
  }
  if (parsed.username || parsed.password) {
    throw new DjenReadOnlyViolationError('Credenciais em URL sao proibidas no cliente publico DJEN.');
  }
  if (parsed.hash !== '') {
    throw new DjenReadOnlyViolationError('Fragmentos de URL nao sao permitidos na consulta DJEN.');
  }
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    throw new DjenReadOnlyViolationError('Caminho URL com codificacao invalida.');
  }
  if (decodedPath !== DJEN_COMUNICACAO_PATH || parsed.pathname !== DJEN_COMUNICACAO_PATH || decodedPath.includes('..')) {
    throw new DjenReadOnlyViolationError('Somente o caminho publico /api/v1/comunicacao e permitido.');
  }
  if (FORBIDDEN_CIENCIA_RE.test(url)) {
    throw new DjenReadOnlyViolationError('Operacao bloqueada pela trava contra ciencia processual indevida.');
  }

  const rawQuery = parsed.search ? parsed.search.slice(1) : '';
  if (rawQuery.length > 0) {
    const vistosParams = new Set();
    for (const token of rawQuery.split('&')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx <= 0) {
        throw new DjenReadOnlyViolationError('Parametro de consulta DJEN malformado.');
      }
      const rawKey = token.slice(0, eqIdx);
      const rawVal = token.slice(eqIdx + 1);
      const key = decodeStrictComponent(rawKey);
      const val = decodeStrictComponent(rawVal);
      if (FORBIDDEN_CIENCIA_RE.test(key) || FORBIDDEN_CIENCIA_RE.test(val)) {
        throw new DjenReadOnlyViolationError('Operacao bloqueada pela trava contra ciencia processual indevida.');
      }
      if (!ALLOWED_QUERY_PARAMS.has(key)) {
        throw new DjenReadOnlyViolationError('Parametro fora da allowlist publica somente leitura DJEN.');
      }
      if (vistosParams.has(key)) {
        throw new DjenReadOnlyViolationError('Parametros duplicados nao sao permitidos na consulta DJEN.');
      }
      if (val.length === 0) {
        throw new DjenReadOnlyViolationError('Parametro de consulta DJEN vazio nao e permitido.');
      }
      vistosParams.add(key);
    }
  }

  for (const [rawKey, rawVal] of iterarCabecalhos(headers)) {
    if (typeof rawKey !== 'string' || typeof rawVal !== 'string' || /[\r\n\0]/.test(rawKey) || /[\r\n\0]/.test(rawVal)) {
      throw new DjenReadOnlyViolationError('Cabecalho HTTP invalido.');
    }
    const key = rawKey.trim().toLowerCase();
    if (FORBIDDEN_HEADERS.has(key)) {
      throw new DjenReadOnlyViolationError('Cabecalhos de autenticacao ou sessao sao proibidos para impedir ciencia indevida.');
    }
    if (!ALLOWED_HEADERS.has(key)) {
      throw new DjenReadOnlyViolationError('Cabecalho fora da allowlist publica somente leitura DJEN.');
    }
  }

  return parsed.toString();
}

export function construirUrlConsultaDjenOab({
  numeroOab,
  ufOab,
  dataDisponibilizacaoInicio,
  dataDisponibilizacaoFim,
  siglaTribunal = null,
  pagina = 1,
  itensPorPagina = 100,
} = {}) {
  const numBruto = typeof numeroOab === 'number'
    ? (Number.isSafeInteger(numeroOab) && numeroOab >= 0 ? String(numeroOab) : '')
    : (typeof numeroOab === 'string' ? stripEspacos(numeroOab) : '');
  if (!/^[0-9][0-9.]*$/.test(numBruto)) {
    throw new RangeError('numeroOab deve conter de 1 a 7 digitos.');
  }
  const numStr = numBruto.replace(/\./g, '');
  if (!/^[0-9]{1,7}$/.test(numStr)) {
    throw new RangeError('numeroOab deve conter de 1 a 7 digitos.');
  }
  const uf = stripEspacos(String(ufOab ?? '')).toUpperCase();
  if (!UFS_VALIDAS.has(uf)) {
    throw new RangeError('ufOab deve ser uma sigla de UF brasileira valida.');
  }
  const params = new URLSearchParams();
  params.set('numeroOab', numStr);
  params.set('ufOab', uf);

  if (dataDisponibilizacaoInicio || dataDisponibilizacaoFim) {
    if (!dataDisponibilizacaoInicio || !dataDisponibilizacaoFim) {
      throw new RangeError('Informe dataDisponibilizacaoInicio e dataDisponibilizacaoFim em conjunto.');
    }
    const iniDays = assertValidIsoDateDays(dataDisponibilizacaoInicio, 'dataDisponibilizacaoInicio');
    const fimDays = assertValidIsoDateDays(dataDisponibilizacaoFim, 'dataDisponibilizacaoFim');
    const spanDays = fimDays - iniDays;
    if (spanDays < 0) throw new RangeError('dataDisponibilizacaoFim anterior ao inicio.');
    if (spanDays > 90) throw new RangeError('Intervalo maximo de consulta DJEN e de 90 dias.');
    params.set('dataDisponibilizacaoInicio', dataDisponibilizacaoInicio);
    params.set('dataDisponibilizacaoFim', dataDisponibilizacaoFim);
  }

  if (siglaTribunal !== null && siglaTribunal !== undefined && siglaTribunal !== '') {
    const trib = buscarTribunalPorSigla(String(siglaTribunal));
    if (!trib) throw new RangeError('siglaTribunal nao reconhecida no catalogo CNJ.');
    params.set('siglaTribunal', trib.djenSigla);
  }
  if (typeof pagina !== 'number' || !Number.isSafeInteger(pagina) || pagina < 1 || pagina > 1000) {
    throw new RangeError('pagina deve ser inteiro entre 1 e 1000.');
  }
  if (typeof itensPorPagina !== 'number' || !Number.isSafeInteger(itensPorPagina) || itensPorPagina < 1 || itensPorPagina > 100) {
    throw new RangeError('itensPorPagina deve ser inteiro entre 1 e 100.');
  }
  params.set('pagina', String(pagina));
  params.set('itensPorPagina', String(itensPorPagina));

  const url = `${DJEN_PUBLIC_ENDPOINT}?${params.toString()}`;
  return validarRequisicaoSomenteLeituraDjen({ url, method: 'GET' });
}

function isAsciiAlpha(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code) {
  return isAsciiAlpha(code) || (code >= 48 && code <= 57) || code === 45 || code === 58;
}

function isAsciiSpace(code) {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function decodeHtmlEntitiesLinear(texto) {
  return texto.replace(HTML_ENTITY_RE, (full, dec, hex, named) => {
    if (named) {
      return NAMED_HTML_ENTITIES[named.toLowerCase()] ?? full;
    }
    const cp = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
    if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
      return full;
    }
    return String.fromCodePoint(cp);
  });
}

export function limparHtmlLinear(texto) {
  if (typeof texto !== 'string' || texto.length === 0) return '';
  const n = texto.length;
  const parts = [];
  let noMoreCommentClose = false;
  let i = 0;

  while (i < n) {
    const ch = texto[i];
    if (ch !== '<') {
      let j = i + 1;
      while (j < n && texto[j] !== '<') j += 1;
      parts.push(texto.slice(i, j));
      i = j;
      continue;
    }

    if (texto.startsWith('<!--', i)) {
      if (!noMoreCommentClose) {
        const end = texto.indexOf('-->', i + 4);
        if (end !== -1) {
          parts.push(' ');
          i = end + 3;
          continue;
        }
        noMoreCommentClose = true;
      }
      parts.push('<');
      i += 1;
      continue;
    }

    if (i + 1 >= n) {
      parts.push('<');
      i += 1;
      continue;
    }

    const c1 = texto.charCodeAt(i + 1);
    if (isAsciiAlpha(c1)) {
      let p = i + 2;
      while (p < n && isTagNameChar(texto.charCodeAt(p))) p += 1;
      if (p < n) {
        const delim = texto.charCodeAt(p);
        if (delim === 62 || delim === 47 || isAsciiSpace(delim)) {
          let j = p;
          let quote = 0;
          let closedAt = -1;
          while (j < n) {
            const cj = texto.charCodeAt(j);
            if (cj === 60) break;
            if (quote !== 0) {
              if (cj === quote) quote = 0;
            } else if (cj === 34 || cj === 39) {
              quote = cj;
            } else if (cj === 62) {
              closedAt = j;
              break;
            }
            j += 1;
          }
          if (closedAt !== -1) {
            parts.push(' ');
            i = closedAt + 1;
            continue;
          }
          parts.push(texto.slice(i, j));
          i = j;
          continue;
        }
      }
      parts.push('<');
      i += 1;
      continue;
    }

    if (c1 === 47 && i + 2 < n && isAsciiAlpha(texto.charCodeAt(i + 2))) {
      let p = i + 3;
      while (p < n && isTagNameChar(texto.charCodeAt(p))) p += 1;
      while (p < n && isAsciiSpace(texto.charCodeAt(p))) p += 1;
      if (p < n && texto.charCodeAt(p) === 62) {
        parts.push(' ');
        i = p + 1;
        continue;
      }
      parts.push('<');
      i += 1;
      continue;
    }

    if ((c1 === 33 || c1 === 63) && i + 2 < n) {
      let j = i + 2;
      let closedAt = -1;
      while (j < n) {
        const cj = texto.charCodeAt(j);
        if (cj === 60) break;
        if (cj === 62) {
          closedAt = j;
          break;
        }
        j += 1;
      }
      if (closedAt !== -1) {
        parts.push(' ');
        i = closedAt + 1;
        continue;
      }
      parts.push(texto.slice(i, j));
      i = j;
      continue;
    }

    parts.push('<');
    i += 1;
  }

  return stripEspacos(decodeHtmlEntitiesLinear(parts.join('')).replace(COLLAPSE_SPACES_RE, ' '));
}

function extrairPrazoTexto(texto) {
  const m = /\bprazo\s+(?:de\s+|legal\s+de\s+|comum\s+de\s+)?([0-9]{1,3})\s*(?:\([^)]{1,25}\)\s*)?dias?\b/i.exec(texto);
  return m ? Number.parseInt(m[1], 10) : null;
}

function normalizarIdPublico(rawId) {
  if (rawId === undefined || rawId === null) return null;
  if (typeof rawId === 'boolean') {
    throw new RangeError('id publico DJEN invalido.');
  }
  if (typeof rawId === 'number') {
    if (!Number.isInteger(rawId) || !Number.isSafeInteger(rawId)) {
      throw new RangeError('id numerico excede limite seguro; informe o id como string.');
    }
    return String(rawId);
  }
  if (typeof rawId === 'string') {
    const limpo = stripEspacos(rawId);
    return limpo.length > 0 ? limpo : null;
  }
  throw new RangeError('id publico DJEN invalido.');
}

export function parsearEDeduplicarComunicacoesDjen(payload) {
  const items = Array.isArray(payload)
    ? payload
    : (payload && typeof payload === 'object' && Array.isArray(payload.items) ? payload.items : null);
  if (!items) {
    throw new RangeError('Payload DJEN deve ser uma lista ou objeto com array items.');
  }

  const vistosSemId = new Set();
  const vistosPorId = new Map();
  const primeiroIndicePorId = new Map();
  const comunicacoes = [];
  let duplicatasRemovidas = 0;
  let conflitosIdDetectados = 0;
  let itensRejeitados = 0;

  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      itensRejeitados += 1;
      continue;
    }
    const siglaRaw = primeiroTextoValido(item.siglaTribunal, item.tribunal).toUpperCase();
    const tribunalObj = buscarTribunalPorSigla(siglaRaw);
    const siglaTribunal = tribunalObj ? tribunalObj.djenSigla : (siglaRaw || 'DESCONHECIDO');

    const numRaw = primeiroTextoValido(item.numero_processo, item.numeroprocessocommascara);
    const cnj = numRaw ? validarCnjRes65(numRaw) : null;
    const textoLimpo = limparHtmlLinear(typeof item.texto === 'string' ? item.texto : (item.texto == null ? '' : String(item.texto)));
    const dataDispRaw = primeiroTextoValido(item.data_disponibilizacao, item.datadisponibilizacao);
    const dataDisp = dataDispRaw ? sliceCodePoints(dataDispRaw, 10) : null;
    const tipoCom = primeiroTextoValido(item.tipoComunicacao, item.tipo_comunicacao) || null;
    const classe = primeiroTextoValido(item.nomeClasse, item.classe) || null;
    const orgaoNome = primeiroTextoValido(item.nomeOrgao, item.nome_orgao) || null;
    const idPublico = normalizarIdPublico(item.id);
    const ativo = typeof item.ativo === 'boolean' ? item.ativo : null;
    const meio = primeiroTextoValido(item.meio, item.meiocompleto) || null;
    const numeroComunicacao = primeiroTextoValido(item.numeroComunicacao, item.numero_comunicacao) || null;
    const statusComunicacao = primeiroTextoValido(item.status) || null;
    const hashOrigem = primeiroTextoValido(item.hash) || null;

    const hashConteudo = createHash('sha256')
      .update(
        [
          siglaTribunal,
          cnj?.numeroCanonico ?? numRaw,
          dataDisp ?? '',
          tipoCom ?? '',
          classe ?? '',
          orgaoNome ?? '',
          textoLimpo,
          ativo === null ? '' : (ativo ? 'true' : 'false'),
          meio ?? '',
          numeroComunicacao ?? '',
          statusComunicacao ?? '',
          hashOrigem ?? '',
        ].join('\x1f'),
        'utf8',
      )
      .digest('hex');

    let chaveDeduplicacao;
    let chaveDocumento;
    let chaveVersao;
    let conflitoIdDetectado = false;

    if (idPublico) {
      const idKey = `djen:${siglaTribunal}:id:${idPublico}`;
      chaveDocumento = idKey;
      chaveVersao = `${idKey}:rev:${hashConteudo.slice(0, 12)}`;
      const hashesExistentes = vistosPorId.get(idKey);
      if (!hashesExistentes) {
        vistosPorId.set(idKey, new Set([hashConteudo]));
        primeiroIndicePorId.set(idKey, comunicacoes.length);
        chaveDeduplicacao = idKey;
      } else if (hashesExistentes.has(hashConteudo)) {
        duplicatasRemovidas += 1;
        continue;
      } else {
        hashesExistentes.add(hashConteudo);
        conflitoIdDetectado = true;
        conflitosIdDetectados += 1;
        chaveDeduplicacao = chaveVersao;
        const primeiroIdx = primeiroIndicePorId.get(idKey);
        if (primeiroIdx !== undefined) {
          comunicacoes[primeiroIdx].conflitoIdDetectado = true;
          comunicacoes[primeiroIdx].chaveDeduplicacao = comunicacoes[primeiroIdx].chaveVersao;
        }
      }
    } else {
      const chaveSemId = `${siglaTribunal}\x1f${hashConteudo}`;
      if (vistosSemId.has(chaveSemId)) {
        duplicatasRemovidas += 1;
        continue;
      }
      vistosSemId.add(chaveSemId);
      chaveDocumento = `djen:${siglaTribunal}:sha:${hashConteudo.slice(0, 24)}`;
      chaveVersao = chaveDocumento;
      chaveDeduplicacao = chaveDocumento;
    }

    comunicacoes.push({
      chaveDeduplicacao,
      chaveDocumento,
      chaveVersao,
      hashConteudo,
      conflitoIdDetectado,
      idPublico,
      ativo,
      siglaTribunal,
      numeroProcessoCanonico: cnj?.valido ? cnj.numeroCanonico : null,
      cnjValido: Boolean(cnj?.valido),
      dataDisponibilizacao: dataDisp,
      tipoComunicacao: tipoCom,
      classe,
      nomeOrgao: orgaoNome,
      prazoDiasSinalizado: extrairPrazoTexto(textoLimpo),
      resumoTexto: sliceCodePoints(textoLimpo, 400),
      somenteLeituraSemCiencia: true,
    });
  }

  if (items.length > 0 && itensRejeitados === items.length) {
    throw new RangeError('Payload DJEN contem apenas itens invalidos.');
  }

  return {
    totalBruto: items.length,
    totalUnico: comunicacoes.length,
    duplicatasRemovidas,
    conflitosIdDetectados,
    itensRejeitados,
    guardaCienciaIndevida: 'ativa_somente_leitura_djen_publico',
    comunicacoes,
  };
}

function getHeaderCaseInsensitive(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v.join(', ') : String(v);
    }
  }
  return null;
}

async function cancelBodySafe(response, { bounded = false } = {}) {
  try {
    if (response?.body && typeof response.body.cancel === 'function' && !response.body.locked) {
      const p = Promise.resolve(response.body.cancel()).catch(() => {});
      if (bounded) {
        await Promise.race([p, Promise.resolve()]);
      } else {
        await p;
      }
    }
  } catch {
    // Ignorar falha secundaria ao cancelar corpo descartado.
  }
}

function createAbortPromise(signal) {
  if (signal.aborted) {
    return {
      promise: Promise.reject(new Error('Tempo limite da consulta DJEN excedido.')),
      cleanup: () => {},
    };
  }
  let onAbort;
  const promise = new Promise((_, reject) => {
    onAbort = () => reject(new Error('Tempo limite da consulta DJEN excedido.'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return {
    promise,
    cleanup: () => signal.removeEventListener('abort', onAbort),
  };
}

async function readResponseTextBounded(response, maxBytes, signal) {
  const clRaw = getHeaderCaseInsensitive(response.headers, 'content-length');
  if (clRaw !== null && clRaw !== undefined && String(clRaw).trim() !== '') {
    const trimmed = String(clRaw).trim();
    if (/^[0-9]+$/.test(trimmed)) {
      const contentLength = Number(trimmed);
      if (contentLength > maxBytes) {
        await cancelBodySafe(response);
        throw new RangeError('Resposta DJEN excedeu o limite maximo permitido.');
      }
    }
  }

  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const parts = [];
    let totalBytes = 0;
    const abortWait = createAbortPromise(signal);
    try {
      while (true) {
        const step = await Promise.race([reader.read(), abortWait.promise]);
        if (step.done) break;
        const chunk = step.value instanceof Uint8Array
          ? step.value
          : new Uint8Array(step.value);
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          const cancelP = Promise.resolve(reader.cancel()).catch(() => {});
          await Promise.race([cancelP, Promise.resolve()]);
          throw new RangeError('Corpo DJEN excedeu o limite maximo permitido.');
        }
        try {
          parts.push(decoder.decode(chunk, { stream: true }));
        } catch {
          throw new SyntaxError('Resposta DJEN contem UTF-8 invalido.');
        }
      }
      try {
        parts.push(decoder.decode());
      } catch {
        throw new SyntaxError('Resposta DJEN contem UTF-8 invalido.');
      }
      return parts.join('').replace(/^\uFEFF/, '');
    } catch (err) {
      const cancelP = Promise.resolve(reader.cancel()).catch(() => {});
      await Promise.race([cancelP, Promise.resolve()]);
      throw err;
    } finally {
      abortWait.cleanup();
      try {
        reader.releaseLock();
      } catch {
        // Leitor ja liberado ou cancelado.
      }
    }
  }

  if (typeof response?.text === 'function') {
    const abortWait = createAbortPromise(signal);
    try {
      const rawText = await Promise.race([response.text(), abortWait.promise]);
      if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
        throw new RangeError('Corpo DJEN excedeu o limite maximo permitido.');
      }
      return rawText.replace(/^\uFEFF/, '');
    } finally {
      abortWait.cleanup();
    }
  }

  throw new Error('Resposta DJEN sem corpo legivel.');
}

function defaultNoProxyHttpsFetch(url, { headers, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Tempo limite da consulta DJEN excedido.'));
      return;
    }
    const req = https.request(
      url,
      {
        method: 'GET',
        headers,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const resHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          resHeaders.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        }
        const body = new ReadableStream({
          start(controller) {
            res.on('data', (chunk) => {
              controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
            });
            res.on('end', () => controller.close());
            res.on('error', (err) => controller.error(err));
          },
          cancel() {
            res.destroy();
          },
        });
        if (signal) {
          signal.addEventListener('abort', () => res.destroy(), { once: true });
        }
        resolve({
          status,
          ok: status >= 200 && status < 300,
          headers: resHeaders,
          body,
        });
      },
    );
    const onAbort = () => {
      req.destroy(new Error('Tempo limite da consulta DJEN excedido.'));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    });
    req.end();
  });
}

function parseRetryAfterHeaderMs(retryAfterHeader, nowMs) {
  if (retryAfterHeader === null || retryAfterHeader === undefined) return null;
  const trimmed = String(retryAfterHeader).trim();
  if (!trimmed) return null;
  if (/^[0-9]+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return Number.MAX_SAFE_INTEGER;
    return seconds * 1000;
  }
  if (IMF_FIXDATE_RE.test(trimmed) || RFC850_DATE_RE.test(trimmed) || ASCTIME_DATE_RE.test(trimmed)) {
    const normalizedDate = ASCTIME_DATE_RE.test(trimmed) ? `${trimmed} GMT` : trimmed;
    const parsedMs = Date.parse(normalizedDate);
    if (Number.isFinite(parsedMs)) {
      return Math.max(0, parsedMs - nowMs);
    }
  }
  return null;
}

export class DjenPublicClient {
  constructor({
    fetchImpl = undefined,
    allowEnvProxy = false,
    sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    clockImpl = undefined,
    wallClockImpl = undefined,
    maxRetries = 3,
    baseDelayMs = 250,
    maxDelayMs = 5000,
    timeoutMs = 10_000,
    failureThreshold = 5,
    cooldownMs = 30_000,
    maxResponseBytes = MAX_DJEN_RESPONSE_BYTES,
    userAgent = 'open-cnj-djen-sdk-br/1.0.0 (read-only)',
  } = {}) {
    if (fetchImpl !== undefined && typeof fetchImpl !== 'function') {
      throw new TypeError('fetchImpl deve ser uma funcao.');
    }
    if (typeof sleepImpl !== 'function') {
      throw new TypeError('sleepImpl deve ser uma funcao.');
    }
    if (clockImpl !== undefined && typeof clockImpl !== 'function') {
      throw new TypeError('clockImpl deve ser uma funcao.');
    }
    if (wallClockImpl !== undefined && typeof wallClockImpl !== 'function') {
      throw new TypeError('wallClockImpl deve ser uma funcao.');
    }
    if (typeof userAgent !== 'string' || !userAgent.trim() || /[\r\n\0]/.test(userAgent)) {
      throw new RangeError('userAgent invalido.');
    }
    this._allowEnvProxy = Boolean(allowEnvProxy);
    this._fetch = fetchImpl ?? (this._allowEnvProxy ? globalThis.fetch : defaultNoProxyHttpsFetch);
    if (typeof this._fetch !== 'function') {
      throw new TypeError('Transporte HTTP indisponivel.');
    }
    this._sleep = sleepImpl;
    this._clock = clockImpl ?? (() => Math.trunc(globalThis.performance.now()));
    this._wallClock = wallClockImpl ?? clockImpl ?? (() => Date.now());
    this._maxRetries = assertFiniteInt(maxRetries, 'maxRetries', 0, 10);
    this._baseDelayMs = assertFiniteInt(baseDelayMs, 'baseDelayMs', 1, 300_000);
    this._maxDelayMs = assertFiniteInt(maxDelayMs, 'maxDelayMs', this._baseDelayMs, 300_000);
    this._timeoutMs = assertFiniteInt(timeoutMs, 'timeoutMs', 50, 120_000);
    this._failureThreshold = assertFiniteInt(failureThreshold, 'failureThreshold', 1, 100);
    this._cooldownMs = assertFiniteInt(cooldownMs, 'cooldownMs', 100, 600_000);
    this._maxResponseBytes = assertFiniteInt(maxResponseBytes, 'maxResponseBytes', 1024, MAX_DJEN_RESPONSE_BYTES);
    this._userAgent = userAgent.trim();

    this._state = 'closed';
    this._consecutiveFailures = 0;
    this._openedAtMs = 0;
    this._halfOpenProbeInFlight = false;
    this._generation = 0;
    this._rateLimitUntilMs = 0;
  }

  get circuitState() {
    if (this._state === 'open' && (this._clock() - this._openedAtMs) >= this._cooldownMs) {
      return 'half_open';
    }
    return this._state;
  }

  _acquireSlot() {
    const now = this._clock();
    if (this._state === 'open') {
      const elapsed = now - this._openedAtMs;
      if (elapsed < this._cooldownMs) {
        throw new DjenCircuitOpenError(this._cooldownMs - elapsed);
      }
      if (this._halfOpenProbeInFlight) {
        throw new DjenCircuitOpenError(this._baseDelayMs);
      }
      this._state = 'half_open';
      this._halfOpenProbeInFlight = true;
      return { generation: this._generation, isHalfOpenProbe: true };
    }
    if (this._state === 'half_open') {
      if (this._halfOpenProbeInFlight) {
        throw new DjenCircuitOpenError(this._baseDelayMs);
      }
      this._halfOpenProbeInFlight = true;
      return { generation: this._generation, isHalfOpenProbe: true };
    }
    return { generation: this._generation, isHalfOpenProbe: false };
  }

  _ensureGenerationActive(slot) {
    if (slot.generation !== this._generation || this._state === 'open') {
      const elapsed = this._clock() - this._openedAtMs;
      const remaining = Math.max(0, this._cooldownMs - elapsed);
      throw new DjenCircuitOpenError(remaining);
    }
  }

  _recordSuccess(generation) {
    if (generation !== this._generation) return;
    this._consecutiveFailures = 0;
    this._state = 'closed';
    this._openedAtMs = 0;
  }

  _recordFailure(generation) {
    if (generation !== this._generation) return;
    this._consecutiveFailures += 1;
    if (this._state === 'half_open' || this._consecutiveFailures >= this._failureThreshold) {
      this._state = 'open';
      this._openedAtMs = this._clock();
      this._generation += 1;
    }
  }

  _registerRateLimit(parsedRetryAfterMs) {
    if (parsedRetryAfterMs !== null && parsedRetryAfterMs > 0) {
      const until = this._clock() + parsedRetryAfterMs;
      if (until > this._rateLimitUntilMs) {
        this._rateLimitUntilMs = until;
      }
    }
  }

  _computeDelayMs(attempt, retryAfterHeader) {
    const parsedRetryAfter = parseRetryAfterHeaderMs(retryAfterHeader, this._wallClock());
    this._registerRateLimit(parsedRetryAfter);
    if (parsedRetryAfter !== null) {
      if (parsedRetryAfter > this._maxDelayMs) {
        throw new DjenRetryBudgetExceededError(parsedRetryAfter, this._maxDelayMs);
      }
      return parsedRetryAfter;
    }
    return Math.min(this._maxDelayMs, this._baseDelayMs * (2 ** attempt));
  }

  async consultarPorOab(opcoes) {
    const url = construirUrlConsultaDjenOab(opcoes);
    const headers = {
      Accept: 'application/json',
      'User-Agent': this._userAgent,
    };
    validarRequisicaoSomenteLeituraDjen({ url, method: 'GET', headers });

    const slot = this._acquireSlot();
    let lastError = null;
    let settled = false;
    const recordFailureOnce = () => {
      if (!settled) {
        settled = true;
        this._recordFailure(slot.generation);
      }
    };

    try {
      const pendingRateLimitMs = this._rateLimitUntilMs - this._clock();
      if (pendingRateLimitMs > 0) {
        if (pendingRateLimitMs > this._maxDelayMs) {
          if (slot.isHalfOpenProbe) {
            recordFailureOnce();
          }
          throw new DjenRetryBudgetExceededError(pendingRateLimitMs, this._maxDelayMs);
        }
        await this._sleep(pendingRateLimitMs);
        this._ensureGenerationActive(slot);
      }

      const tentativasMax = slot.isHalfOpenProbe ? 1 : (this._maxRetries + 1);
      for (let attempt = 0; attempt < tentativasMax; attempt += 1) {
        this._ensureGenerationActive(slot);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this._timeoutMs);
        const abortWait = createAbortPromise(controller.signal);
        let response = null;
        let nextDelayMs = null;
        try {
          response = await Promise.race([
            this._fetch(url, {
              method: 'GET',
              headers,
              redirect: 'error',
              signal: controller.signal,
            }),
            abortWait.promise,
          ]);

          if (response.status >= 300 && response.status < 400) {
            await cancelBodySafe(response, { bounded: true });
            throw new DjenReadOnlyViolationError('Redirects HTTP sao bloqueados no cliente publico DJEN.');
          }

          if (RETRYABLE_STATUS.has(response.status)) {
            const retryAfter = getHeaderCaseInsensitive(response.headers, 'retry-after');
            await cancelBodySafe(response, { bounded: true });
            lastError = new Error(`DJEN respondeu HTTP ${response.status}.`);
            if (attempt + 1 < tentativasMax) {
              nextDelayMs = this._computeDelayMs(attempt, retryAfter);
            } else {
              const parsedRetryAfter = parseRetryAfterHeaderMs(retryAfter, this._wallClock());
              this._registerRateLimit(parsedRetryAfter);
              if (response.status === 429 && parsedRetryAfter !== null && parsedRetryAfter > this._maxDelayMs) {
                throw new DjenRetryBudgetExceededError(parsedRetryAfter, this._maxDelayMs);
              }
            }
          } else if (!response.ok) {
            await cancelBodySafe(response, { bounded: true });
            const httpErr = new Error(`DJEN rejeitou requisicao com HTTP ${response.status}.`);
            if (slot.isHalfOpenProbe) {
              recordFailureOnce();
            }
            throw httpErr;
          } else {
            const rawText = await readResponseTextBounded(response, this._maxResponseBytes, controller.signal);
            const payload = JSON.parse(rawText);
            const resultado = parsearEDeduplicarComunicacoesDjen(payload);

            this._recordSuccess(slot.generation);
            settled = true;
            return {
              url,
              tentativas: attempt + 1,
              circuitState: this.circuitState,
              ...resultado,
            };
          }
        } catch (err) {
          if (response) {
            await cancelBodySafe(response, { bounded: true });
          }
          if (err instanceof DjenCircuitOpenError) {
            throw err;
          }
          if (err instanceof DjenRetryBudgetExceededError) {
            recordFailureOnce();
            throw err;
          }
          if (err instanceof DjenReadOnlyViolationError) {
            if (slot.isHalfOpenProbe) {
              recordFailureOnce();
            }
            throw err;
          }
          if (err instanceof RangeError || err instanceof SyntaxError) {
            recordFailureOnce();
            throw err;
          }
          if (err instanceof Error && err.message.startsWith('DJEN rejeitou requisicao com HTTP')) {
            throw err;
          }
          lastError = err;
          if (attempt + 1 < tentativasMax) {
            nextDelayMs = this._computeDelayMs(attempt, null);
          }
        } finally {
          clearTimeout(timer);
          abortWait.cleanup();
        }

        if (nextDelayMs !== null) {
          await this._sleep(nextDelayMs);
          this._ensureGenerationActive(slot);
          continue;
        }
        break;
      }

      recordFailureOnce();
      throw lastError ?? new Error('Falha ao consultar DJEN.');
    } finally {
      if (slot.isHalfOpenProbe) {
        this._halfOpenProbeInFlight = false;
      }
    }
  }
}
