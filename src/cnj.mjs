const UFS_ORDENADAS_CNJ = Object.freeze([
  ['01', 'AC', 'Acre'],
  ['02', 'AL', 'Alagoas'],
  ['03', 'AP', 'Amapa'],
  ['04', 'AM', 'Amazonas'],
  ['05', 'BA', 'Bahia'],
  ['06', 'CE', 'Ceara'],
  ['07', 'DF', 'Distrito Federal e Territorios'],
  ['08', 'ES', 'Espirito Santo'],
  ['09', 'GO', 'Goias'],
  ['10', 'MA', 'Maranhao'],
  ['11', 'MT', 'Mato Grosso'],
  ['12', 'MS', 'Mato Grosso do Sul'],
  ['13', 'MG', 'Minas Gerais'],
  ['14', 'PA', 'Para'],
  ['15', 'PB', 'Paraiba'],
  ['16', 'PR', 'Parana'],
  ['17', 'PE', 'Pernambuco'],
  ['18', 'PI', 'Piaui'],
  ['19', 'RJ', 'Rio de Janeiro'],
  ['20', 'RN', 'Rio Grande do Norte'],
  ['21', 'RS', 'Rio Grande do Sul'],
  ['22', 'RO', 'Rondonia'],
  ['23', 'RR', 'Roraima'],
  ['24', 'SC', 'Santa Catarina'],
  ['25', 'SE', 'Sergipe'],
  ['26', 'SP', 'Sao Paulo'],
  ['27', 'TO', 'Tocantins'],
]);

const TRIM_SPACES_RE = /^[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$/g;
const SPACE_OR_HYPHEN_RE = /[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000-]+/g;

function stripEspacos(texto) {
  return texto.replace(TRIM_SPACES_RE, '');
}

const pad2 = (n) => String(n).padStart(2, '0');

function normalizarChaveSigla(texto) {
  return stripEspacos(texto)
    .toUpperCase()
    .replace(/ª/g, 'A')
    .replace(/º/g, 'O')
    .replace(SPACE_OR_HYPHEN_RE, '');
}

export const SEGMENTOS_CNJ = Object.freeze({
  1: 'Supremo Tribunal Federal',
  2: 'Conselho Nacional de Justica',
  3: 'Superior Tribunal de Justica',
  4: 'Justica Federal',
  5: 'Justica do Trabalho',
  6: 'Justica Eleitoral',
  7: 'Justica Militar da Uniao',
  8: 'Justica dos Estados e do Distrito Federal e Territorios',
  9: 'Justica Militar Estadual',
});

function montarCatalogoTribunais() {
  const lista = [];

  // Tribunais Superiores (STF + 4 tribunais superiores sob supervisao estatistica CNJ)
  lista.push({
    jtr: '1.00', j: '1', tr: '00', sigla: 'STF', nome: 'Supremo Tribunal Federal',
    esfera: 'SUPERIOR', segmento: SEGMENTOS_CNJ[1], uf: 'DF',
    tipo: 'tribunal', supervisaoCnj: false, datajudAlias: null, djenSigla: 'STF',
  });
  lista.push({
    jtr: '3.00', j: '3', tr: '00', sigla: 'STJ', nome: 'Superior Tribunal de Justica',
    esfera: 'SUPERIOR', segmento: SEGMENTOS_CNJ[3], uf: 'DF',
    tipo: 'tribunal', supervisaoCnj: true, datajudAlias: 'api_publica_stj', djenSigla: 'STJ',
  });
  lista.push({
    jtr: '5.00', j: '5', tr: '00', sigla: 'TST', nome: 'Tribunal Superior do Trabalho',
    esfera: 'SUPERIOR', segmento: SEGMENTOS_CNJ[5], uf: 'DF',
    tipo: 'tribunal', supervisaoCnj: true, datajudAlias: 'api_publica_tst', djenSigla: 'TST',
  });
  lista.push({
    jtr: '6.00', j: '6', tr: '00', sigla: 'TSE', nome: 'Tribunal Superior Eleitoral',
    esfera: 'SUPERIOR', segmento: SEGMENTOS_CNJ[6], uf: 'DF',
    tipo: 'tribunal', supervisaoCnj: true, datajudAlias: 'api_publica_tse', djenSigla: 'TSE',
  });
  lista.push({
    jtr: '7.00', j: '7', tr: '00', sigla: 'STM', nome: 'Superior Tribunal Militar',
    esfera: 'SUPERIOR', segmento: SEGMENTOS_CNJ[7], uf: 'DF',
    tipo: 'tribunal', supervisaoCnj: true, datajudAlias: 'api_publica_stm', djenSigla: 'STM',
  });

  // Justica Federal: TRF1 a TRF6 (Res. CNJ 477/2022 incluiu TRF6)
  for (let i = 1; i <= 6; i += 1) {
    const tr = pad2(i);
    lista.push({
      jtr: `4.${tr}`, j: '4', tr, sigla: `TRF${i}`, nome: `Tribunal Regional Federal da ${i}a Regiao`,
      esfera: 'FEDERAL', segmento: SEGMENTOS_CNJ[4], uf: null,
      tipo: 'tribunal', supervisaoCnj: true, datajudAlias: `api_publica_trf${i}`, djenSigla: `TRF${i}`,
    });
  }

  // Justica Estadual: 27 TJs
  for (const [tr, uf, nomeEstado] of UFS_ORDENADAS_CNJ) {
    const sigla = uf === 'DF' ? 'TJDFT' : `TJ${uf}`;
    const alias = uf === 'DF' ? 'api_publica_tjdft' : `api_publica_tj${uf.toLowerCase()}`;
    lista.push({
      jtr: `8.${tr}`, j: '8', tr, sigla, nome: `Tribunal de Justica de ${nomeEstado}`,
      esfera: 'ESTADUAL', segmento: SEGMENTOS_CNJ[8], uf,
      tipo: 'tribunal', supervisaoCnj: true, datajudAlias: alias, djenSigla: sigla,
    });
  }

  // Justica do Trabalho: TRT1 a TRT24
  for (let i = 1; i <= 24; i += 1) {
    const tr = pad2(i);
    lista.push({
      jtr: `5.${tr}`, j: '5', tr, sigla: `TRT${i}`, nome: `Tribunal Regional do Trabalho da ${i}a Regiao`,
      esfera: 'TRABALHISTA', segmento: SEGMENTOS_CNJ[5], uf: null,
      tipo: 'tribunal', supervisaoCnj: true, datajudAlias: `api_publica_trt${i}`, djenSigla: `TRT${i}`,
    });
  }

  // Justica Eleitoral: 27 TREs (tabela oficial DataJud usa api_publica_tre-dft para 6.07)
  for (const [tr, uf, nomeEstado] of UFS_ORDENADAS_CNJ) {
    const sigla = `TRE-${uf}`;
    const alias = uf === 'DF' ? 'api_publica_tre-dft' : `api_publica_tre-${uf.toLowerCase()}`;
    lista.push({
      jtr: `6.${tr}`, j: '6', tr, sigla, nome: `Tribunal Regional Eleitoral de ${nomeEstado}`,
      esfera: 'ELEITORAL', segmento: SEGMENTOS_CNJ[6], uf,
      tipo: 'tribunal', supervisaoCnj: true, datajudAlias: alias, djenSigla: sigla,
    });
  }

  // Justica Militar Estadual: 3 TJMs (MG, RS, SP)
  for (const [tr, uf, nomeEstado] of [
    ['13', 'MG', 'Minas Gerais'],
    ['21', 'RS', 'Rio Grande do Sul'],
    ['26', 'SP', 'Sao Paulo'],
  ]) {
    const sigla = `TJM${uf}`;
    lista.push({
      jtr: `9.${tr}`, j: '9', tr, sigla, nome: `Tribunal de Justica Militar de ${nomeEstado}`,
      esfera: 'MILITAR_ESTADUAL', segmento: SEGMENTOS_CNJ[9], uf,
      tipo: 'tribunal', supervisaoCnj: true, datajudAlias: `api_publica_tjm${uf.toLowerCase()}`, djenSigla: sigla,
    });
  }

  return Object.freeze(lista.map((item) => Object.freeze(item)));
}

function montarOrgaosAuxiliares() {
  const auxiliares = [
    {
      jtr: '2.00', j: '2', tr: '00', sigla: 'CNJ', nome: 'Conselho Nacional de Justica',
      esfera: 'CONSELHO', segmento: SEGMENTOS_CNJ[2], uf: 'DF',
      tipo: 'conselho', supervisaoCnj: false, datajudAlias: null, djenSigla: 'CNJ',
    },
    {
      jtr: '4.90', j: '4', tr: '90', sigla: 'CJF', nome: 'Conselho da Justica Federal',
      esfera: 'CONSELHO', segmento: SEGMENTOS_CNJ[4], uf: 'DF',
      tipo: 'conselho', supervisaoCnj: false, datajudAlias: null, djenSigla: 'CJF',
    },
    {
      jtr: '5.90', j: '5', tr: '90', sigla: 'CSJT', nome: 'Conselho Superior da Justica do Trabalho',
      esfera: 'CONSELHO', segmento: SEGMENTOS_CNJ[5], uf: 'DF',
      tipo: 'conselho', supervisaoCnj: false, datajudAlias: null, djenSigla: 'CSJT',
    },
  ];
  for (let i = 1; i <= 12; i += 1) {
    const tr = pad2(i);
    auxiliares.push({
      jtr: `7.${tr}`, j: '7', tr, sigla: `${i}a CJM`, nome: `${i}a Circunscricao Judiciaria Militar`,
      esfera: 'MILITAR_UNIAO', segmento: SEGMENTOS_CNJ[7], uf: null,
      tipo: 'circunscricao_militar', supervisaoCnj: true, datajudAlias: 'api_publica_stm', djenSigla: 'STM',
    });
  }
  return Object.freeze(auxiliares.map((item) => Object.freeze(item)));
}

export const TRIBUNAIS_BRASIL = montarCatalogoTribunais();
export const ORGAOS_AUXILIARES_CNJ = montarOrgaosAuxiliares();

const POR_JTR = new Map([
  ...TRIBUNAIS_BRASIL.map((t) => [t.jtr, t]),
  ...ORGAOS_AUXILIARES_CNJ.map((t) => [t.jtr, t]),
]);

const POR_SIGLA = new Map();
for (const item of [...TRIBUNAIS_BRASIL, ...ORGAOS_AUXILIARES_CNJ]) {
  POR_SIGLA.set(normalizarChaveSigla(item.sigla), item);
}
POR_SIGLA.set('TJDF', POR_JTR.get('8.07'));
POR_SIGLA.set('TREDFT', POR_JTR.get('6.07'));

const MASCARADO_RE = /^([0-9]{1,7})-([0-9]{2})\.([0-9]{4})\.([0-9])\.([0-9]{2})\.([0-9]{4})$/;
const COMPACTO_RE = /^([0-9]{7})([0-9]{2})([0-9]{4})([0-9])([0-9]{2})([0-9]{4})$/;

function normalizarCampoNumericoAscii(valor, { minLen, maxLen, padTo }) {
  if (typeof valor === 'boolean' || valor === null || valor === undefined) {
    throw new RangeError('Campos CNJ invalidos para calculo do digito verificador.');
  }
  let bruto;
  if (typeof valor === 'number') {
    if (!Number.isFinite(valor) || !Number.isSafeInteger(valor) || valor < 0) {
      throw new RangeError('Campos CNJ invalidos para calculo do digito verificador.');
    }
    bruto = String(valor);
  } else if (typeof valor === 'string') {
    bruto = stripEspacos(valor);
  } else {
    throw new RangeError('Campos CNJ invalidos para calculo do digito verificador.');
  }
  if (bruto.length < minLen || bruto.length > maxLen || !/^[0-9]+$/.test(bruto)) {
    throw new RangeError('Campos CNJ invalidos para calculo do digito verificador.');
  }
  return bruto.padStart(padTo, '0');
}

export function listarTribunaisBrasil({ apenasSupervisaoCnj = false, esfera = null } = {}) {
  return TRIBUNAIS_BRASIL
    .filter((t) => {
      if (apenasSupervisaoCnj && !t.supervisaoCnj) return false;
      if (esfera && t.esfera !== esfera) return false;
      return true;
    })
    .map((t) => ({ ...t }));
}

export function buscarTribunalPorSigla(sigla) {
  if (typeof sigla !== 'string') return null;
  const norm = normalizarChaveSigla(sigla);
  if (!norm) return null;
  const direto = POR_SIGLA.get(norm);
  if (direto) return { ...direto };
  const trf = /^TRF0?([1-6])$/.exec(norm);
  if (trf) {
    const item = POR_JTR.get(`4.${pad2(Number(trf[1]))}`);
    return item ? { ...item } : null;
  }
  const trt = /^TRT0?([1-9]|1[0-9]|2[0-4])$/.exec(norm);
  if (trt) {
    const item = POR_JTR.get(`5.${pad2(Number(trt[1]))}`);
    return item ? { ...item } : null;
  }
  const cjm = /^0?([1-9]|1[0-2])A?CJM$/.exec(norm);
  if (cjm) {
    const item = POR_JTR.get(`7.${pad2(Number(cjm[1]))}`);
    return item ? { ...item } : null;
  }
  return null;
}

export function calcularDigitoVerificadorCnj({
  sequencial,
  ano,
  j,
  tr,
  unidadeOrigem,
  permitirOrgaoNaoCatalogado = false,
} = {}) {
  if (typeof permitirOrgaoNaoCatalogado !== 'boolean') {
    throw new RangeError('permitirOrgaoNaoCatalogado deve ser booleano.');
  }
  const seq = normalizarCampoNumericoAscii(sequencial, { minLen: 1, maxLen: 7, padTo: 7 });
  const anoStr = normalizarCampoNumericoAscii(ano, { minLen: 4, maxLen: 4, padTo: 4 });
  const jStr = normalizarCampoNumericoAscii(j, { minLen: 1, maxLen: 1, padTo: 1 });
  const trStr = normalizarCampoNumericoAscii(tr, { minLen: 1, maxLen: 2, padTo: 2 });
  const origStr = normalizarCampoNumericoAscii(unidadeOrigem, { minLen: 1, maxLen: 4, padTo: 4 });

  if (anoStr === '0000' || jStr === '0') {
    throw new RangeError('Campos CNJ invalidos para calculo do digito verificador.');
  }
  const orgao = POR_JTR.get(`${jStr}.${trStr}`);
  if (!orgao && !permitirOrgaoNaoCatalogado) {
    throw new RangeError('Tribunal ou orgao CNJ nao catalogado para a combinacao J.TR informada.');
  }
  if (orgao && (orgao.esfera === 'SUPERIOR' || orgao.esfera === 'CONSELHO') && origStr !== '0000') {
    throw new RangeError('Tribunais superiores e conselhos exigem unidadeOrigem 0000 conforme Res. CNJ 65/2008.');
  }

  const base = `${seq}${anoStr}${jStr}${trStr}${origStr}`;
  const dv = 98n - (BigInt(`${base}00`) % 97n);
  return pad2(Number(dv));
}

export function validarCnjRes65(numero) {
  if (typeof numero !== 'string' || numero.length > 64) {
    return { valido: false, numeroCanonico: null, tribunal: null, erros: ['formato_invalido'] };
  }
  const texto = stripEspacos(numero);
  const partes = MASCARADO_RE.exec(texto) ?? COMPACTO_RE.exec(texto);
  if (!partes) {
    return { valido: false, numeroCanonico: null, tribunal: null, erros: ['formato_invalido'] };
  }

  const [, sequencialOriginal, dv, ano, j, tr, origem] = partes;
  const sequencial = sequencialOriginal.padStart(7, '0');
  const segmento = SEGMENTOS_CNJ[Number(j)] ?? null;
  const jtr = `${j}.${tr}`;
  const orgao = POR_JTR.get(jtr) ?? null;

  const base = `${sequencial}${ano}${j}${tr}${origem}`;
  const dvEsperado = pad2(Number(98n - (BigInt(`${base}00`) % 97n)));
  const resto = Number(BigInt(`${base}${dv}`) % 97n);

  const erros = [];
  if (!segmento) erros.push('segmento_invalido');
  else if (!orgao) erros.push('tribunal_invalido');
  if (ano === '0000') erros.push('ano_invalido');
  if (orgao && (orgao.esfera === 'SUPERIOR' || orgao.esfera === 'CONSELHO') && origem !== '0000') {
    erros.push('unidade_origem_incompativel');
  }
  if (dv !== dvEsperado) erros.push('digito_verificador_invalido');

  let tipoUnidadeOrigem = 'unidade_judiciaria_primeiro_grau';
  if (origem === '0000') tipoUnidadeOrigem = 'competencia_originaria_do_tribunal';
  else if (origem === '9999') tipoUnidadeOrigem = 'recurso_competencia_delegada_ou_residual';
  else if (origem.startsWith('9')) tipoUnidadeOrigem = 'turma_recursal';

  return {
    valido: erros.length === 0,
    numeroCanonico: `${sequencial}-${dv}.${ano}.${j}.${tr}.${origem}`,
    numeroCompacto: `${sequencial}${dv}${ano}${j}${tr}${origem}`,
    campos: { sequencial, digitoVerificador: dv, ano, j, tr, jtr, unidadeOrigem: origem },
    segmento,
    tribunal: orgao ? orgao.sigla : null,
    orgao: orgao ? { ...orgao } : null,
    tipoUnidadeOrigem,
    verificacao: { algoritmo: 'ISO 7064 MOD 97-10', digitoEsperado: dvEsperado, resto },
    erros,
  };
}

export function rotearCnj(numero) {
  const validacao = validarCnjRes65(numero);
  if (!validacao.valido || !validacao.orgao) {
    return {
      roteavel: false,
      valido: validacao.valido,
      numeroCanonico: validacao.numeroCanonico,
      erros: validacao.erros,
      rota: null,
    };
  }
  const { orgao } = validacao;
  return {
    roteavel: true,
    valido: true,
    numeroCanonico: validacao.numeroCanonico,
    erros: [],
    rota: {
      sigla: orgao.sigla,
      nome: orgao.nome,
      esfera: orgao.esfera,
      uf: orgao.uf,
      jtr: orgao.jtr,
      djenSigla: orgao.djenSigla,
      djenUrlPublica: 'https://comunicaapi.pje.jus.br/api/v1/comunicacao',
      datajudAlias: orgao.datajudAlias,
      datajudEndpoint: orgao.datajudAlias
        ? `https://api-publica.datajud.cnj.jus.br/${orgao.datajudAlias}/_search`
        : null,
      somenteLeitura: true,
    },
  };
}
