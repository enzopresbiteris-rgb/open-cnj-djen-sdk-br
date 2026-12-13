import { buscarTribunalPorSigla, validarCnjRes65 } from './cnj.mjs';

export const TPU_VERSAO_REFERENCIA = 'CNJ-SGT-TPU-verificado-2026-01';

const TRIM_SPACES_RE = /^[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$/g;
const COLLAPSE_SPACES_RE = /[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;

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

function buildCodePointIndexMap(texto) {
  const map = new Int32Array(texto.length + 1);
  let cp = 0;
  for (let i = 0; i < texto.length;) {
    map[i] = cp;
    const code = texto.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < texto.length) {
      const next = texto.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        map[i + 1] = cp;
        i += 2;
        cp += 1;
        continue;
      }
    }
    i += 1;
    cp += 1;
  }
  map[texto.length] = cp;
  return { map, length: cp };
}

function codePointLength(texto) {
  let cp = 0;
  for (let i = 0; i < texto.length;) {
    const code = texto.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < texto.length) {
      const next = texto.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        i += 2;
        cp += 1;
        continue;
      }
    }
    i += 1;
    cp += 1;
  }
  return cp;
}

export const CATEGORIAS_DATAJUD = Object.freeze([
  'sentenca',
  'decisao_interlocutoria',
  'intimacao_com_prazo',
  'transito_em_julgado',
  'bloqueio_sisbajud',
  'alvara',
  'audiencia',
  'outros',
]);

const PRIORIDADE_CATEGORIAS = Object.freeze([
  'transito_em_julgado',
  'bloqueio_sisbajud',
  'alvara',
  'sentenca',
  'audiencia',
  'intimacao_com_prazo',
  'decisao_interlocutoria',
]);

// Somente codigos SGT/TPU CNJ verificados de forma inequivoca.
// Codigos genericos ou dependentes de complemento (ex.: 60 Expedicao de documento,
// 193 Julgamento, 11382 Bloqueio/Penhora/Arresto conforme Boletim TPU 30/01/2026,
// 12264 Comunicacao eletronica conforme Boletim TPU 28/04/2025,
// 12164 Outras decisoes, 12165 Requisicao de pagamento, 12296 Registro,
// 11009 Despacho, 237/238/239 Provimento/Nao-provimento recursal) NAO forcam categoria sozinhos.
const TPU_POR_CATEGORIA = Object.freeze({
  transito_em_julgado: new Set([848]),
  bloqueio_sisbajud: new Set(),
  sentenca: new Set([219, 220, 221, 442, 443, 444, 455, 461, 466, 471]),
  audiencia: new Set([970]),
  intimacao_com_prazo: new Set(),
  decisao_interlocutoria: new Set([3, 785]),
});

const TPU_GENERICOS_DEPENDENTES = Object.freeze({
  60: 'expedicao_de_documento',
  193: 'hierarquia_julgamento',
  237: 'provimento_recurso',
  238: 'provimento_parcial_recurso',
  239: 'nao_provimento_recurso',
  11009: 'despacho',
  11382: 'determinacao_bloqueio_penhora_ou_arresto',
  12164: 'outras_decisoes',
  12165: 'requisicao_de_pagamento',
  12264: 'comunicacao_eletronica',
  12296: 'registro_conforme_motivo',
});

// Boletim TPU 19/09/2025: codigo 15547 indica erro ou falha na intimacao e impede confirmacao automatica de prazo.
const TPU_IMPEDITIVOS = Object.freeze({
  15547: Object.freeze({ categoria: 'intimacao_com_prazo', motivo: 'erro_ou_falha_na_intimacao' }),
});

const URGENCIA_POR_CATEGORIA = Object.freeze({
  bloqueio_sisbajud: 'alta',
  intimacao_com_prazo: 'alta',
  sentenca: 'alta',
  audiencia: 'alta',
  decisao_interlocutoria: 'media',
  alvara: 'media',
  transito_em_julgado: 'media',
  outros: 'baixa',
});

const URGENCIA_RANK = Object.freeze({
  baixa: 0,
  media: 1,
  alta: 2,
});

const REGRAS_TEXTO_DATAJUD = [
  [
    'transito_em_julgado',
    /\b(?:transit(?:o|ou|ad[oa])\s+em\s+julgado|certidao\s+de\s+transito(?:\s+em\s+julgado)?)\b/,
    /\b(?:nao\s+transit(?:ou|a|ado|ada)\s+em\s+julgado|nao\s+(?:houve|ocorreu|se\s+operou|ha|consta|certificad[oa]|foi\s+certificad[oa])\s+(?:o\s+)?transito|sem\s+transito(?:\s+em\s+julgado)?|ausencia\s+de\s+transito|transito(?:\s+em\s+julgado)?\s+(?:nao\s+(?:ocorrido|certificado|operado|verificado|confirmado)|cancelad[oa]|anulad[oa]|tornado\s+sem\s+efeito|sem\s+efeito|inexistente)|pendente\s+de\s+transito|aguardando\s+(?:o\s+)?transito)\b/,
    /\b(?:pedido\s+de\s+certidao\s+de\s+transito|requer(?:imento|ida|ido)?\s+de\s+certidao\s+de\s+transito|(?:apos|depois\s+d[eo]|mediante|quando\s+(?:houver|ocorrer)|ate|antes\s+d[eo]|independentemente\s+d[eo])\s+(?:o\s+)?transito(?:\s+em\s+julgado)?|transitado\s+em\s+julgado\s*,?\s*(?:arquive-se|arquivem-se|expeca-se|remetam-se|baixem-se|certifique-se))\b/,
  ],
  [
    'bloqueio_sisbajud',
    /\b(?:sisbajud|bacenjud|penhora\s+online|penhora\s+on-line|bloqueio\s+de\s+valores|indisponibilidade\s+de\s+ativos|bloqueio\s+judicial|bloqueio\s+de\s+ativos)\b/,
    /\b(?:sem\s+(?:bloqueio|valores|saldo|exito)|negativ[oa]|infrutifer[oa]|nao\s+(?:houve|ocorreu|foi\s+(?:realizado|efetivado|cumprido|deferido)|realizado|efetivado|localizad[oa]s?|encontrad[oa]s?)\s+(?:o\s+)?(?:bloqueio|valores|ativos|saldo|penhora)|(?:bloqueio|sisbajud|bacenjud|penhora(?:\s+on-?line)?|indisponibilidade)(?:\s+de\s+(?:valores|ativos))?\s+(?:nao\s+(?:realizado|efetivado|cumprido|deferido|concluido|encontrado|localizado)|indeferid[oa]|cancelad[oa]|negativ[oa]|infrutifer[oa]|sem\s+exito|frustrad[oa]|revogad[oa]|suspens[oa]|levantad[oa])|desbloqueio|levantamento\s+do\s+bloqueio|cancelad[oa]\s+o\s+bloqueio|indeferid[oa]\s+(?:o\s+)?(?:pedido\s+de\s+)?(?:bloqueio|sisbajud|penhora)|ordem\s+de\s+desbloqueio)\b/,
    /\b(?:pedido\s+de\s+(?:bloqueio|sisbajud|penhora\s+on-?line)|requer(?:imento|ida|ido)?\s+de\s+(?:bloqueio|sisbajud|penhora\s+on-?line))\b/,
  ],
  [
    'alvara',
    /\b(?:alvaras?(?:\s+de\s+levantamento|\s+judicial|\s+eletronico)?|mandados?\s+de\s+levantamento(?:\s+eletronico)?|\bmle\b)\b/,
    /\b(?:(?:indeferid[oa]|negad[oa]|cancelad[oa]|suspens[oa]|revogad[oa]|anulad[oa])\s+(?:o\s+|a\s+)?(?:pedido\s+de\s+|a\s+expedicao\s+de\s+|expedicao\s+de\s+)?(?:alvaras?|mle|mandados?\s+de\s+levantamento)|(?:alvaras?(?:\s+de\s+levantamento|\s+judicial|\s+eletronico)?|mandados?\s+de\s+levantamento(?:\s+eletronico)?|\bmle\b)\s+(?:indeferid[oa]s?|cancelad[oa]s?|suspens[oa]s?|revogad[oa]s?|anulad[oa]s?|nao\s+(?:expedido|deferido|autorizado|cumprido)s?|sem\s+efeito|negad[oa]s?)|nao\s+(?:expedido|deferido)\s+(?:o\s+)?alvara)\b/,
    /\b(?:pedido\s+de\s+(?:expedicao\s+de\s+)?(?:alvaras?|mle|mandados?\s+de\s+levantamento)|requer(?:imento|ida|ido)?\s+de\s+(?:expedicao\s+de\s+)?(?:alvaras?|mle)|peticao\s+(?:requerendo|pedindo)\s+alvara)\b/,
  ],
  [
    'sentenca',
    /\b(?:sentenca|julgad[oa]s?\s+(?:procedentes?|improcedentes?|parcialmente\s+procedentes?)|extincao\s+do\s+processo\s+(?:com|sem)\s+resolucao\s+de\s+merito|extint[oa]\s+o\s+processo|homologad[oa]\s+(?:o\s+acordo|a\s+transacao|a\s+renuncia)|homologacao\s+de\s+acordo)\b/,
    /\b(?:(?:anulad[oa]|cassad[oa]|desconstituid[oa]|tornada\s+sem\s+efeito)\s+(?:a\s+)?sentenca|sentenca\s+(?:anulad[oa]|cassad[oa]|desconstituid[oa]|tornada\s+sem\s+efeito|sem\s+efeito|nao\s+proferida|inexistente)|anulacao\s+(?:da|de)\s+sentenca|nao\s+(?:foi\s+)?proferida\s+(?:a\s+)?sentenca|sem\s+sentenca)\b/,
    /\b(?:conclusos?\s+para\s+sentenca|aguardando\s+sentenca|remessa\s+para\s+sentenca|cumprimento\s+de\s+sentenca|execucao\s+de\s+sentenca|liquidacao\s+de\s+sentenca|peticao\s+(?:de\s+)?cumprimento\s+de\s+sentenca|recurso\s+contra\s+sentenca|apelacao\s+contra\s+sentenca)\b/,
  ],
  [
    'audiencia',
    /\b(?:audiencia(?:\s+de\s+(?:conciliacao|instrucao|mediacao|justificacao|una))?|designad[oa]\s+audiencia|pauta\s+de\s+audiencia|sessao\s+(?:de\s+(?:conciliacao|mediacao)\s+)?designada(?:\s+no\s+cejusc)?)\b/,
    /\b(?:(?:cancelad[oa]|dispensad[oa]|adiad[oa]|suspens[oa]|nao\s+realizada|retirada\s+de\s+pauta|indeferid[oa])\s+(?:a\s+|o\s+pedido\s+de\s+)?audiencia|audiencia(?:\s+(?:de\s+(?:conciliacao|instrucao(?:\s+e\s+julgamento)?|mediacao|justificacao|una)|preliminar|inicial|designada|marcada|virtual|presencial))*\s+(?:cancelad[oa]|suspens[oa]|adiad[oa]|dispensad[oa]|nao\s+realizada|frustrada|prejudicada|sem\s+efeito|retirada\s+de\s+pauta|indeferid[oa])|sem\s+audiencia)\b/,
    /\b(?:pedido\s+de\s+(?:designacao\s+de\s+)?audiencia|requer(?:imento|ida|ido)?\s+de\s+audiencia)\b/,
  ],
  [
    'intimacao_com_prazo',
    /\b(?:intimem-se|intime-se|vista\s+as\s+partes|manifeste-se|manifestem-se|intimacao\s+(?:eletronica\s+)?com\s+prazo|prazo\s+(?:de\s+|legal\s+de\s+|comum\s+de\s+)?[0-9]{1,3}\s*(?:\([^)]{1,25}\)\s*)?dias?)\b/,
    /\b(?:sem\s+prazo|nao\s+ha\s+prazo|mera\s+ciencia|apenas\s+para\s+ciencia|erro\s*\/?\s*falha\s+(?:na|de)\s+intimacao|falha\s+(?:na|de)\s+intimacao|erro\s+(?:na|de)\s+intimacao|cancelad[oa]\s+(?:a\s+)?intimacao|intimacao\s+(?:cancelada|frustrada|negativa|nao\s+realizada|sem\s+efeito|anulada|tornada\s+sem\s+efeito)|sem\s+efeito\s+a\s+intimacao|(?:cancelad[oa]|suspens[oa]|revogad[oa]|interrompid[oa])\s+(?:o\s+)?prazo|prazo\s+(?:(?:de\s+|legal\s+de\s+|comum\s+de\s+)?[0-9]{1,3}\s*(?:\([^)]{1,25}\)\s*)?dias?\s+)?(?:cancelad[oa]|suspens[oa]|interrompid[oa]|sem\s+efeito|revogad[oa]|nao\s+iniciad[oa]|indeferid[oa]))\b/,
    /\b(?:pedido\s+de\s+intimacao|requer(?:imento|ida|ido)?\s+de\s+intimacao)\b/,
  ],
  [
    'decisao_interlocutoria',
    /\b(?:decisao\s+interlocutoria|(?:deferid[oa]|indeferid[oa]|concedid[oa]|revogad[oa]|cassad[oa])\s+(?:a\s+|o\s+|em\s+parte\s+(?:a\s+|o\s+)?)?(?:tutela\s+(?:de\s+urgencia|antecipada|provisoria|cautelar)|medida\s+liminar|liminar|efeito\s+suspensivo)|(?:tutela\s+(?:de\s+urgencia|antecipada|provisoria|cautelar)|liminar)\s+(?:deferid[oa]|indeferid[oa]|concedid[oa]|revogad[oa]|parcialmente\s+deferid[oa])|atribuid[oa]\s+(?:o\s+)?efeito\s+suspensivo|negad[oa]\s+(?:o\s+)?efeito\s+suspensivo)\b/,
    /\b(?:sem\s+decisao\s+interlocutoria|decisao\s+interlocutoria\s+(?:anulad[oa]|cancelad[oa]|sem\s+efeito|nao\s+proferida))\b/,
    /\b(?:pedido\s+de\s+(?:tutela(?:\s+(?:de\s+urgencia|antecipada|provisoria|cautelar))?|liminar|efeito\s+suspensivo)|requer(?:imento|ida|ido)?\s+de\s+(?:tutela|liminar|efeito\s+suspensivo)|conclusos?\s+para\s+decisao|aguardando\s+decisao|peticao\s+(?:com\s+)?pedido\s+de\s+(?:tutela|liminar))\b/,
  ],
];

const TETOS_ARTIGOS_CODIGOS = Object.freeze({
  CF: 250,
  CPC: 1072,
  CC: 2046,
  CLT: 922,
  CDC: 119,
  CP: 361,
  CPP: 811,
  CTN: 218,
});

const TETOS_SUMULAS = Object.freeze({
  SV: 70,
  STF: 736,
  STJ: 700,
  TST: 470,
});

const ALIASES_CODIGOS = Object.freeze({
  'constituicao federal': 'CF',
  'crfb': 'CF',
  'cf/88': 'CF',
  'cf/1988': 'CF',
  'cf': 'CF',
  'codigo de processo civil': 'CPC',
  'cpc/15': 'CPC',
  'cpc/2015': 'CPC',
  'cpc': 'CPC',
  'codigo civil': 'CC',
  'cc/02': 'CC',
  'cc/2002': 'CC',
  'cc': 'CC',
  'clt': 'CLT',
  'codigo de defesa do consumidor': 'CDC',
  'cdc': 'CDC',
  'codigo penal': 'CP',
  'cp': 'CP',
  'codigo de processo penal': 'CPP',
  'cpp': 'CPP',
  'codigo tributario nacional': 'CTN',
  'ctn': 'CTN',
});

const ISO_TIMESTAMP_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]{1,9}))?)?(Z|[+-][0-9]{2}:?[0-9]{2})?)?$/;

function foldAscii(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(COLLAPSE_SPACES_RE, ' ')
    .toLowerCase();
}

function parseCodigoTpuEstrito(raw) {
  if (raw === undefined || raw === null || typeof raw === 'boolean') return null;
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const limpo = stripEspacos(raw);
    if (/^[0-9]{1,9}$/.test(limpo)) {
      const n = Number(limpo);
      return n > 0 ? n : null;
    }
  }
  return null;
}

function parseDataHoraUtcNs(dataHora) {
  if (typeof dataHora !== 'string') return null;
  const limpo = stripEspacos(dataHora);
  const m = ISO_TIMESTAMP_RE.exec(limpo);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = m[4] ? Number(m[4]) : 0;
  const minute = m[5] ? Number(m[5]) : 0;
  const second = m[6] ? Number(m[6]) : 0;
  const fracNs = m[7] ? BigInt(m[7].padEnd(9, '0').slice(0, 9)) : 0n;
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  let offsetSeconds = 0;
  const tz = m[8];
  if (tz && tz !== 'Z') {
    const sign = tz[0] === '-' ? -1 : 1;
    const tzDigits = tz.slice(1).replace(':', '');
    const tzHours = Number(tzDigits.slice(0, 2));
    const tzMins = Number(tzDigits.slice(2, 4));
    if (tzHours > 23 || tzMins > 59) return null;
    offsetSeconds = sign * ((tzHours * 60) + tzMins) * 60;
  }
  const totalSeconds = (BigInt(daysFromCivil(year, month, day)) * 86_400n)
    + BigInt((hour * 3600) + (minute * 60) + second)
    - BigInt(offsetSeconds);
  return (totalSeconds * 1_000_000_000n) + fracNs;
}

function extrairPrazoDias(normTexto) {
  if (/\b(?:sem\s+prazo|nao\s+ha\s+prazo|erro\s*\/?\s*falha\s+(?:na|de)\s+intimacao|falha\s+(?:na|de)\s+intimacao|(?:cancelad[oa]|suspens[oa]|revogad[oa]|interrompid[oa])\s+(?:o\s+)?prazo|prazo\s+(?:(?:de\s+|legal\s+de\s+|comum\s+de\s+)?[0-9]{1,3}\s*(?:\([^)]{1,25}\)\s*)?dias?\s+)?(?:cancelad[oa]|suspens[oa]|interrompid[oa]|sem\s+efeito|revogad[oa]|nao\s+iniciad[oa]|indeferid[oa]))\b/.test(normTexto)) {
    return null;
  }
  const mDireto = /\bprazo\s+(?:de\s+|legal\s+de\s+|comum\s+de\s+)?([0-9]{1,3})\s*(?:\([^)]{1,25}\)\s*)?dias?\b/.exec(normTexto);
  if (mDireto) return Number.parseInt(mDireto[1], 10);
  if (/\b(?:intimem-se|intime-se|intimacao|intimad[oa]s?|manifeste-se|manifestem-se|vista\s+as\s+partes)\b/.test(normTexto)) {
    const mEm = /\bem\s+([0-9]{1,3})\s*(?:\([^)]{1,25}\)\s*)?dias?\b/.exec(normTexto);
    if (mEm) return Number.parseInt(mEm[1], 10);
  }
  return null;
}

function inferirNaturezaPronunciamento(codigo, norm, grauRaw) {
  const grau = typeof grauRaw === 'string' ? stripEspacos(grauRaw).toUpperCase() : '';
  if (codigo === 15547) return 'erro_ou_falha_na_intimacao';
  if (codigo === 12264) return 'comunicacao_eletronica';
  if (codigo === 11382) return 'determinacao_bloqueio_penhora_ou_arresto';
  if (codigo === 237 || codigo === 238 || codigo === 239 || /\bacordao\b/.test(norm)) {
    return 'julgamento_recursal_ou_acordao';
  }
  if ((grau === 'G2' || grau === 'SUP' || grau === 'TR') && (codigo !== null && TPU_POR_CATEGORIA.sentenca.has(codigo))) {
    return 'julgamento_colegiado_ou_recursal';
  }
  if (codigo === 11009 || /\bdespacho\b/.test(norm)) return 'despacho';
  if (codigo === 60) return 'expedicao_de_documento';
  if (codigo === 12165) return 'requisicao_de_pagamento';
  return null;
}

export function classificarMovimentacaoDatajud(movimento, { grau = null } = {}) {
  if (!movimento || typeof movimento !== 'object' || Array.isArray(movimento)) {
    throw new RangeError('movimento deve ser um objeto com codigo e/ou nome.');
  }
  const codigo = parseCodigoTpuEstrito(movimento.codigo);
  const nome = stripEspacos(String(movimento.nome ?? ''));
  const complementos = Array.isArray(movimento.complementosTabelados)
    ? movimento.complementosTabelados
      .filter((c) => c && typeof c === 'object' && !Array.isArray(c))
      .map((c) => `${c.nome ?? ''} ${c.descricao ?? ''} ${c.valor ?? ''}`)
      .join(' ')
    : '';
  const textoCombinado = stripEspacos(`${nome} ${complementos} ${String(movimento.descricao ?? '')}`);
  if (codePointLength(textoCombinado) > 32_000) {
    throw new RangeError('Texto da movimentacao excede 32.000 caracteres.');
  }
  const norm = foldAscii(textoCombinado);
  const regrasAcionadas = [];
  const confirmadas = new Set();
  const negadas = new Set();
  const preparatorias = new Set();

  if (codigo !== null && TPU_GENERICOS_DEPENDENTES[codigo]) {
    regrasAcionadas.push(`tpu_generico_${codigo}_${TPU_GENERICOS_DEPENDENTES[codigo]}`);
  }
  if (codigo !== null && TPU_IMPEDITIVOS[codigo]) {
    const imp = TPU_IMPEDITIVOS[codigo];
    negadas.add(imp.categoria);
    regrasAcionadas.push(`tpu_impeditivo_${codigo}_${imp.motivo}`);
  }

  for (const [cat, posRe, negRe, prepRe] of REGRAS_TEXTO_DATAJUD) {
    if (negRe.test(norm)) {
      negadas.add(cat);
      regrasAcionadas.push(`negado_${cat}`);
      continue;
    }
    if (negadas.has(cat)) {
      continue;
    }
    if (prepRe.test(norm)) {
      preparatorias.add(cat);
      regrasAcionadas.push(`preparatorio_${cat}`);
      continue;
    }
    if (posRe.test(norm)) {
      confirmadas.add(cat);
      regrasAcionadas.push(`texto_${cat}`);
    }
  }

  if (codigo !== null) {
    for (const [cat, codigos] of Object.entries(TPU_POR_CATEGORIA)) {
      if (codigos.has(codigo)) {
        if (negadas.has(cat)) {
          regrasAcionadas.push(`tpu_${codigo}_negado_por_texto`);
        } else if (preparatorias.has(cat)) {
          regrasAcionadas.push(`tpu_${codigo}_preparatorio`);
        } else {
          confirmadas.add(cat);
          regrasAcionadas.push(`tpu_${codigo}`);
        }
        break;
      }
    }
  }

  const prazoDiasDetectado = negadas.has('intimacao_com_prazo') ? null : extrairPrazoDias(norm);
  if (prazoDiasDetectado !== null && !negadas.has('intimacao_com_prazo') && !preparatorias.has('intimacao_com_prazo')) {
    if (!confirmadas.has('intimacao_com_prazo')) {
      confirmadas.add('intimacao_com_prazo');
      regrasAcionadas.push('texto_prazo_explicito');
    }
  }

  const categoriasDetectadas = PRIORIDADE_CATEGORIAS.filter((c) => confirmadas.has(c));
  let categoria;
  let estadoConfirmacao;

  if (categoriasDetectadas.length > 0) {
    categoria = categoriasDetectadas[0];
    estadoConfirmacao = 'confirmado';
  } else {
    categoria = 'outros';
    categoriasDetectadas.push('outros');
    if (negadas.size > 0) {
      estadoConfirmacao = 'negado_ou_cancelado';
    } else if (preparatorias.size > 0) {
      estadoConfirmacao = 'solicitado_ou_preparatorio';
    } else {
      estadoConfirmacao = 'neutro';
      if (regrasAcionadas.length === 0) {
        regrasAcionadas.push('sem_regra_especifica');
      }
    }
  }

  let urgencia = 'baixa';
  if (estadoConfirmacao === 'confirmado') {
    for (const cat of categoriasDetectadas) {
      const u = URGENCIA_POR_CATEGORIA[cat] ?? 'baixa';
      if (URGENCIA_RANK[u] > URGENCIA_RANK[urgencia]) {
        urgencia = u;
      }
    }
  }

  const dataHora = typeof movimento.dataHora === 'string' && stripEspacos(movimento.dataHora)
    ? stripEspacos(movimento.dataHora)
    : null;

  return {
    codigoTpu: codigo,
    nome: nome || null,
    dataHora,
    categoria,
    categoriasDetectadas,
    estadoConfirmacao,
    naturezaPronunciamento: inferirNaturezaPronunciamento(codigo, norm, grau ?? movimento.grau),
    urgencia,
    prazoDiasDetectado,
    regrasAcionadas,
  };
}

function analisarFonteProcessoDatajud(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    throw new RangeError('payload DataJud deve ser um objeto.');
  }
  const hasNumero = src.numeroProcesso !== undefined || src.numero_processo !== undefined;
  const hasMovimentos = Object.hasOwn(src, 'movimentos');
  if (hasMovimentos && !Array.isArray(src.movimentos)) {
    throw new RangeError('Campo movimentos DataJud deve ser uma lista.');
  }
  if (!hasNumero && !hasMovimentos) {
    throw new RangeError('payload DataJud invalido: informe numeroProcesso, movimentos, _source ou hits.hits.');
  }

  const numeroRaw = primeiroTextoValido(src.numeroProcesso, src.numero_processo);
  const cnj = numeroRaw ? validarCnjRes65(numeroRaw) : null;
  const movimentosRaw = Array.isArray(src.movimentos) ? src.movimentos : [];
  const grau = typeof src.grau === 'string' && stripEspacos(src.grau)
    ? stripEspacos(src.grau).toUpperCase()
    : null;

  const enriquecidos = movimentosRaw.map((m, idx) => {
    const classificado = classificarMovimentacaoDatajud(m, { grau });
    return {
      idx,
      epochNs: parseDataHoraUtcNs(classificado.dataHora),
      item: classificado,
    };
  });

  enriquecidos.sort((a, b) => {
    const aValid = a.epochNs !== null;
    const bValid = b.epochNs !== null;
    if (aValid && bValid && a.epochNs !== b.epochNs) {
      return b.epochNs > a.epochNs ? 1 : -1;
    }
    if (aValid !== bValid) {
      return aValid ? -1 : 1;
    }
    const da = a.item.dataHora ?? '';
    const db = b.item.dataHora ?? '';
    if (da !== db) return db < da ? -1 : 1;
    return a.idx - b.idx;
  });

  const classificados = enriquecidos.map((e) => e.item);
  const contagemPorCategoria = Object.fromEntries(CATEGORIAS_DATAJUD.map((c) => [c, 0]));
  for (const item of classificados) {
    contagemPorCategoria[item.categoria] += 1;
  }

  const tribunalCnj = cnj?.valido ? cnj.tribunal : null;
  const tribunalInformadoDatajud = typeof src.tribunal === 'string' && stripEspacos(src.tribunal)
    ? stripEspacos(src.tribunal).toUpperCase()
    : null;
  const tribunalResolvido = tribunalInformadoDatajud
    ? (buscarTribunalPorSigla(tribunalInformadoDatajud)?.sigla ?? tribunalInformadoDatajud)
    : null;
  const tribunal = tribunalCnj ?? tribunalResolvido;
  const divergenciaTribunal = Boolean(tribunalCnj && tribunalResolvido && tribunalCnj !== tribunalResolvido);

  const transitoEmJulgadoDetectado = classificados.some(
    (m) => m.estadoConfirmacao === 'confirmado' && m.categoriasDetectadas.includes('transito_em_julgado'),
  );
  const bloqueioSisbajudDetectado = classificados.some(
    (m) => m.estadoConfirmacao === 'confirmado' && m.categoriasDetectadas.includes('bloqueio_sisbajud'),
  );
  const alertasAltaPrioridade = classificados.filter((m) => m.urgencia === 'alta');

  return {
    versaoTpuReferencia: TPU_VERSAO_REFERENCIA,
    numeroProcessoCanonico: cnj?.valido ? cnj.numeroCanonico : null,
    cnjValido: Boolean(cnj?.valido),
    tribunal,
    tribunalInformadoDatajud,
    divergenciaTribunal,
    classe: src.classe?.nome ?? (typeof src.classe === 'string' ? src.classe : null),
    totalMovimentos: classificados.length,
    contagemPorCategoria,
    transitoEmJulgadoDetectado,
    bloqueioSisbajudDetectado,
    totalAlertasAltaPrioridade: alertasAltaPrioridade.length,
    ultimoMovimento: classificados[0] ?? null,
    movimentos: classificados,
  };
}

export function analisarProcessoDatajud(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new RangeError('payload DataJud deve ser um objeto.');
  }
  if (Object.hasOwn(payload, 'hits')) {
    const hitsObj = payload.hits;
    if (!hitsObj || typeof hitsObj !== 'object' || Array.isArray(hitsObj) || !Array.isArray(hitsObj.hits)) {
      throw new RangeError('Envelope hits.hits DataJud invalido.');
    }
    if (hitsObj.hits.length === 0) {
      throw new RangeError('Resposta DataJud sem resultados em hits.hits.');
    }
    const analises = hitsObj.hits.map((hit) => {
      if (!hit || typeof hit !== 'object' || Array.isArray(hit) || !hit._source || typeof hit._source !== 'object' || Array.isArray(hit._source)) {
        throw new RangeError('Item de hits.hits DataJud sem _source valido.');
      }
      return analisarFonteProcessoDatajud(hit._source);
    });
    const principal = {
      ...analises[0],
      totalHitsEncontrados: analises.length,
      multiplosHitsDetectados: analises.length > 1,
    };
    if (analises.length > 1) {
      principal.resultadosHits = analises;
    }
    return principal;
  }

  if (Object.hasOwn(payload, '_source')) {
    if (!payload._source || typeof payload._source !== 'object' || Array.isArray(payload._source)) {
      throw new RangeError('Campo _source DataJud invalido.');
    }
    return {
      ...analisarFonteProcessoDatajud(payload._source),
      totalHitsEncontrados: 1,
      multiplosHitsDetectados: false,
    };
  }

  return {
    ...analisarFonteProcessoDatajud(payload),
    totalHitsEncontrados: 1,
    multiplosHitsDetectados: false,
  };
}

function expandirAnoDoisDigitos(anoStr) {
  if (anoStr.length === 4) return { ano: Number(anoStr), expandido: false };
  const n = Number(anoStr);
  return { ano: n >= 30 ? 1900 + n : 2000 + n, expandido: true };
}

function normalizarQualificadoresArtigo(raw) {
  if (!raw) return null;
  const partes = raw
    .split(',')
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return partes.length > 0 ? partes.join(', ') : null;
}

export function normalizarCitacoesLegais(texto, { anoReferencia = 2026 } = {}) {
  if (typeof texto !== 'string') {
    throw new RangeError('texto deve ser uma string.');
  }
  const cpIndex = buildCodePointIndexMap(texto);
  if (cpIndex.length > 64_000) {
    throw new RangeError('texto excede o limite de 64.000 caracteres.');
  }
  if (!Number.isSafeInteger(anoReferencia) || anoReferencia < 2000 || anoReferencia > 2100) {
    throw new RangeError('anoReferencia deve ser inteiro entre 2000 e 2100.');
  }

  const citacoes = [];

  // 1. Atos normativos federais (Decreto-Lei, Medida Provisoria, LC, Lei)
  const atoNormativoRe = /\b(Decreto-Lei|Decreto\s+Lei|Medida\s+Provis[oó]ria|MP|Lei\s+Complementar|LC|Lei)\s*(?:n(?:\.\s*[º°o]|[º°o]\.?|\.)\s*)?([0-9]{1,3}(?:\.[0-9]{3})*|[0-9]+)\s*\/\s*([0-9]{2}|[0-9]{4})\b/gi;
  for (const m of texto.matchAll(atoNormativoRe)) {
    const tipoRaw = foldAscii(m[1]).replace(/\s+/g, ' ');
    let tipo;
    let prefixo;
    if (tipoRaw === 'decreto-lei' || tipoRaw === 'decreto lei') {
      tipo = 'decreto_lei';
      prefixo = 'Decreto-Lei';
    } else if (tipoRaw.includes('medida provisoria') || tipoRaw === 'mp') {
      tipo = 'medida_provisoria';
      prefixo = 'MP';
    } else if (tipoRaw.includes('complementar') || tipoRaw === 'lc') {
      tipo = 'lei_complementar';
      prefixo = 'LC';
    } else {
      tipo = 'lei_federal';
      prefixo = 'Lei';
    }
    const numeroLimpo = m[2].replace(/\./g, '');
    const { ano, expandido } = expandirAnoDoisDigitos(m[3]);
    const anomalias = [];
    if (ano < 1824 || ano > anoReferencia) anomalias.push('ano_futuro_ou_impossivel');
    if (expandido) anomalias.push('ano_abreviado_expandido');
    citacoes.push({
      tipo,
      trechoOriginal: m[0],
      normalizada: `${prefixo} ${numeroLimpo}/${ano}`,
      numero: numeroLimpo,
      ano,
      inicio: cpIndex.map[m.index],
      fim: cpIndex.map[m.index + m[0].length],
      anomalias,
    });
  }

  // 2. Artigos vinculados a codigos conhecidos (com ponto de milhar, sufixo -A/-B e paragrafos/incisos)
  const artCodigoRe = /\bart(?:igo)?\.?\s*([0-9]{1,3}(?:\.[0-9]{3})|[0-9]{1,5})(?:[º°o])?(-[A-Za-z]{1,2})?((?:\s*,\s*(?:§\s*[0-9]{1,3}[º°o]?|par[aá]grafo\s+[uú]nico|caput|(?:inciso\s+)?[IVXLCDM]{1,7}|al[ií]nea\s+["']?[a-z]["']?)){0,4})\s*,?\s+(?:do|da)\s+(Constitui[cç][aã]o\s+Federal|CRFB|CF\/(?:19)?88|CF|C[oó]digo\s+de\s+Processo\s+Civil|CPC\/(?:20)?15|CPC|C[oó]digo\s+Civil|CC\/(?:20)?02|CC|CLT|C[oó]digo\s+de\s+Defesa\s+do\s+Consumidor|CDC|C[oó]digo\s+Penal|CP|C[oó]digo\s+de\s+Processo\s+Penal|CPP|C[oó]digo\s+Tribut[aá]rio\s+Nacional|CTN)\b/gi;
  const spansArtigosReconhecidos = [];
  for (const m of texto.matchAll(artCodigoRe)) {
    const artigoNum = Number.parseInt(m[1].replace(/\./g, ''), 10);
    const sufixo = m[2] ? m[2].slice(1).toUpperCase() : null;
    const complemento = normalizarQualificadoresArtigo(m[3]);
    const codigoKey = foldAscii(m[4]).replace(/\s+/g, ' ');
    const codigoCanon = ALIASES_CODIGOS[codigoKey] ?? m[4].toUpperCase();
    const teto = TETOS_ARTIGOS_CODIGOS[codigoCanon] ?? null;
    const anomalias = [];
    if (teto !== null && (artigoNum < 1 || artigoNum > teto)) {
      anomalias.push('artigo_acima_do_teto_do_codigo');
    }
    const baseArt = sufixo ? `art. ${artigoNum}-${sufixo}` : `art. ${artigoNum}`;
    const normalizada = complemento ? `${baseArt}, ${complemento} ${codigoCanon}` : `${baseArt} ${codigoCanon}`;
    const inicio = cpIndex.map[m.index];
    const fim = cpIndex.map[m.index + m[0].length];
    spansArtigosReconhecidos.push([inicio, fim]);
    citacoes.push({
      tipo: 'artigo_codigo',
      trechoOriginal: m[0],
      normalizada,
      codigo: codigoCanon,
      artigo: artigoNum,
      sufixo,
      complementoDispositivo: complemento,
      inicio,
      fim,
      anomalias,
    });
  }

  // 2b. Sinalizacao de citacoes de artigos parcialmente interpretadas ou malformadas
  const artParcialRe = /\bart(?:igo)?\.?\s*([0-9][0-9.]*)(?:[º°o])?(-[A-Za-z]{1,2})?((?:(?!\bart(?:igo)?\.?\b)[^.;\n]){0,45})\b(?:do|da)\s+(Constitui[cç][aã]o\s+Federal|CRFB|CF\/(?:19)?88|CF|C[oó]digo\s+de\s+Processo\s+Civil|CPC\/(?:20)?15|CPC|C[oó]digo\s+Civil|CC\/(?:20)?02|CC|CLT|C[oó]digo\s+de\s+Defesa\s+do\s+Consumidor|CDC|C[oó]digo\s+Penal|CP|C[oó]digo\s+de\s+Processo\s+Penal|CPP|C[oó]digo\s+Tribut[aá]rio\s+Nacional|CTN)\b/gi;
  for (const m of texto.matchAll(artParcialRe)) {
    const inicio = cpIndex.map[m.index];
    const fim = cpIndex.map[m.index + m[0].length];
    const sobreposto = spansArtigosReconhecidos.some(([s, e]) => inicio < e && fim > s);
    if (sobreposto) continue;
    citacoes.push({
      tipo: 'artigo_parcial',
      trechoOriginal: m[0],
      normalizada: null,
      inicio,
      fim,
      anomalias: ['citacao_artigo_parcial_ou_malformada'],
    });
  }

  // 3. Sumulas (Vinculante, STF, STJ, TST) preservando tribunal declarado incompativel
  const sumulaRe = /\bS[uú]mula\s+(Vinculante\s+)?(?:n(?:\.\s*[º°o]|[º°o]\.?|\.)\s*)?([0-9]{1,4})(?:\s*(?:\/\s*|\bdo\s+|\bda\s+)(STF|STJ|TST))?\b/gi;
  for (const m of texto.matchAll(sumulaRe)) {
    const ehVinculante = Boolean(m[1]);
    const num = Number.parseInt(m[2], 10);
    const tribunalDeclarado = m[3] ? m[3].toUpperCase() : null;
    const anomalias = [];
    let tribunal;
    if (ehVinculante) {
      if (tribunalDeclarado && tribunalDeclarado !== 'STF') {
        tribunal = tribunalDeclarado;
        anomalias.push('sumula_vinculante_tribunal_incompativel');
      } else {
        tribunal = 'STF';
      }
      if (num < 1 || num > TETOS_SUMULAS.SV) {
        anomalias.push('sumula_acima_do_intervalo_conhecido');
      }
    } else {
      tribunal = tribunalDeclarado;
      if (tribunal && TETOS_SUMULAS[tribunal]) {
        if (num < 1 || num > TETOS_SUMULAS[tribunal]) {
          anomalias.push('sumula_acima_do_intervalo_conhecido');
        }
      } else {
        anomalias.push('sumula_sem_tribunal_identificado');
      }
    }
    const normalizada = ehVinculante
      ? `Sumula Vinculante ${num}/${tribunal}`
      : (tribunal ? `Sumula ${num}/${tribunal}` : `Sumula ${num}`);
    citacoes.push({
      tipo: ehVinculante ? 'sumula_vinculante' : 'sumula',
      trechoOriginal: m[0],
      normalizada,
      tribunal,
      numero: num,
      inicio: cpIndex.map[m.index],
      fim: cpIndex.map[m.index + m[0].length],
      anomalias,
    });
  }

  // 4. Temas (STF / STJ / TST)
  const temaRe = /\bTema\s+(?:Repetitivo\s+|de\s+Repercuss[aã]o\s+Geral\s+)?(?:n(?:\.\s*[º°o]|[º°o]\.?|\.)\s*)?([0-9]{1,4}(?:\.[0-9]{3})?)(?:\s*(?:\/\s*|\bdo\s+|\bda\s+)(STF|STJ|TST))?\b/gi;
  for (const m of texto.matchAll(temaRe)) {
    const num = Number.parseInt(m[1].replace(/\./g, ''), 10);
    const tribunal = m[2] ? m[2].toUpperCase() : null;
    const anomalias = [];
    if (!tribunal) anomalias.push('tema_sem_tribunal_identificado');
    if (num < 1 || num > 3000) anomalias.push('tema_fora_do_intervalo_conhecido');
    citacoes.push({
      tipo: 'tema_jurisprudencial',
      trechoOriginal: m[0],
      normalizada: tribunal ? `Tema ${num}/${tribunal}` : `Tema ${num}`,
      tribunal,
      numero: num,
      inicio: cpIndex.map[m.index],
      fim: cpIndex.map[m.index + m[0].length],
      anomalias,
    });
  }

  // 5. Resolucoes CNJ e Provimentos CFOAB/OAB
  const atoRe = /\b(Resolu[cç][aã]o\s+CNJ|Provimento\s+(?:CFOAB|OAB))\s*(?:n(?:\.\s*[º°o]|[º°o]\.?|\.)\s*)?([0-9]{1,4})\s*\/\s*([0-9]{4})\b/gi;
  for (const m of texto.matchAll(atoRe)) {
    const ehCnj = foldAscii(m[1]).includes('cnj');
    const num = Number.parseInt(m[2], 10);
    const ano = Number.parseInt(m[3], 10);
    const anomalias = [];
    if (ano < 1990 || ano > anoReferencia) anomalias.push('ano_futuro_ou_impossivel');
    citacoes.push({
      tipo: ehCnj ? 'resolucao_cnj' : 'provimento_oab',
      trechoOriginal: m[0],
      normalizada: `${ehCnj ? 'Resolucao CNJ' : 'Provimento CFOAB'} ${num}/${ano}`,
      numero: num,
      ano,
      inicio: cpIndex.map[m.index],
      fim: cpIndex.map[m.index + m[0].length],
      anomalias,
    });
  }

  // 6. Numeros CNJ em texto (forma mascarada e forma compacta de 20 digitos)
  const cnjRe = /(?<![0-9])(?:[0-9]{1,7}-[0-9]{2}\.[0-9]{4}\.[0-9]\.[0-9]{2}\.[0-9]{4}|[0-9]{20})(?![0-9])/g;
  for (const m of texto.matchAll(cnjRe)) {
    const res = validarCnjRes65(m[0]);
    const anomalias = [];
    if (!res.valido) {
      if (res.erros.includes('digito_verificador_invalido')) anomalias.push('cnj_digito_verificador_invalido');
      if (res.erros.includes('tribunal_invalido') || res.erros.includes('segmento_invalido')) anomalias.push('cnj_tribunal_invalido');
      if (res.erros.includes('ano_invalido')) anomalias.push('cnj_ano_invalido');
      if (res.erros.includes('unidade_origem_incompativel')) anomalias.push('cnj_unidade_origem_incompativel');
    }
    citacoes.push({
      tipo: 'processo_cnj',
      trechoOriginal: m[0],
      normalizada: res.numeroCanonico,
      tribunal: res.valido ? res.tribunal : null,
      valido: res.valido,
      inicio: cpIndex.map[m.index],
      fim: cpIndex.map[m.index + m[0].length],
      anomalias,
    });
  }

  citacoes.sort((a, b) => a.inicio - b.inicio || a.fim - b.fim);
  const bloqueantes = citacoes.filter((c) => c.anomalias.some((a) => a !== 'ano_abreviado_expandido'));

  return {
    totalCitacoes: citacoes.length,
    totalComAnomalia: bloqueantes.length,
    requerVerificacaoHumana: bloqueantes.length > 0,
    citacoes,
  };
}
