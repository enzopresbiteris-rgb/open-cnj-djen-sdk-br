import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ORGAOS_AUXILIARES_CNJ,
  TRIBUNAIS_BRASIL,
  buscarTribunalPorSigla,
  calcularDigitoVerificadorCnj,
  listarTribunaisBrasil,
  rotearCnj,
  validarCnjRes65,
} from '../src/cnj.mjs';

function expectedDatajudAlias(trib) {
  if (trib.sigla === 'STF') return null;
  if (trib.sigla === 'TJDFT') return 'api_publica_tjdft';
  if (trib.sigla === 'TRE-DF') return 'api_publica_tre-dft';
  if (trib.esfera === 'SUPERIOR') return `api_publica_${trib.sigla.toLowerCase()}`;
  if (trib.esfera === 'FEDERAL') return `api_publica_${trib.sigla.toLowerCase()}`;
  if (trib.esfera === 'TRABALHISTA') return `api_publica_${trib.sigla.toLowerCase()}`;
  if (trib.esfera === 'ESTADUAL') return `api_publica_${trib.sigla.toLowerCase()}`;
  if (trib.esfera === 'ELEITORAL') return `api_publica_${trib.sigla.toLowerCase()}`;
  if (trib.esfera === 'MILITAR_ESTADUAL') return `api_publica_${trib.sigla.toLowerCase()}`;
  throw new Error(`Esfera inesperada: ${trib.esfera}`);
}

test('Catalogo cobre exatamente 91 tribunais sob supervisao CNJ e 92 tribunais totais com STF', () => {
  const todos = listarTribunaisBrasil();
  const cnj91 = listarTribunaisBrasil({ apenasSupervisaoCnj: true });
  assert.equal(todos.length, 92);
  assert.equal(cnj91.length, 91);
  assert.equal(listarTribunaisBrasil({ esfera: 'SUPERIOR' }).length, 5);
  assert.equal(listarTribunaisBrasil({ esfera: 'FEDERAL' }).length, 6);
  assert.equal(listarTribunaisBrasil({ esfera: 'ESTADUAL' }).length, 27);
  assert.equal(listarTribunaisBrasil({ esfera: 'TRABALHISTA' }).length, 24);
  assert.equal(listarTribunaisBrasil({ esfera: 'ELEITORAL' }).length, 27);
  assert.equal(listarTribunaisBrasil({ esfera: 'MILITAR_ESTADUAL' }).length, 3);
  assert.equal(ORGAOS_AUXILIARES_CNJ.length, 15);
});

test('Vetores independentes MOD 97-10 (Anexo VIII Res. CNJ 65) validam o algoritmo sem autovalidacao', () => {
  // Vetores sinteticos precalculados independentemente via algoritmo em 3 etapas do Anexo VIII da Res. CNJ 65/2008
  const vetores = [
    ['0000123-93.2099.8.26.9001', '93', 'TJSP', 'turma_recursal'],
    ['0000001-28.2099.1.00.0000', '28', 'STF', 'competencia_originaria_do_tribunal'],
    ['0000001-13.2099.6.07.0001', '13', 'TRE-DF', 'unidade_judiciaria_primeiro_grau'],
    ['9999999-50.2099.8.26.9999', '50', 'TJSP', 'recurso_competencia_delegada_ou_residual'],
  ];
  for (const [numero, dvEsperado, sigla, tipoOrigem] of vetores) {
    const res = validarCnjRes65(numero);
    assert.equal(res.valido, true, `Falha no vetor ${numero}: ${res.erros.join(',')}`);
    assert.equal(res.verificacao.digitoEsperado, dvEsperado);
    assert.equal(res.verificacao.resto, 1);
    assert.equal(res.tribunal, sigla);
    assert.equal(res.tipoUnidadeOrigem, tipoOrigem);
  }
});

test('Todos os 92 tribunais do catalogo geram CNJ valido e alias DataJud exato (incluindo api_publica_tre-dft)', () => {
  let aliasesNaoNulos = 0;
  for (const trib of TRIBUNAIS_BRASIL) {
    const origem = trib.esfera === 'SUPERIOR' ? '0000' : '0001';
    const dv = calcularDigitoVerificadorCnj({
      sequencial: '0000123',
      ano: '2099',
      j: trib.j,
      tr: trib.tr,
      unidadeOrigem: origem,
    });
    const numero = `0000123-${dv}.2099.${trib.j}.${trib.tr}.${origem}`;
    const res = validarCnjRes65(numero);
    assert.equal(res.valido, true, `Falha para ${trib.sigla}: ${res.erros.join(',')}`);
    assert.equal(res.tribunal, trib.sigla);
    assert.equal(res.verificacao.resto, 1);

    const rota = rotearCnj(numero);
    assert.equal(rota.roteavel, true);
    assert.equal(rota.rota.sigla, trib.sigla);
    assert.equal(rota.rota.somenteLeitura, true);
    const aliasEsperado = expectedDatajudAlias(trib);
    assert.equal(rota.rota.datajudAlias, aliasEsperado, `Alias incorreto para ${trib.sigla}`);
    if (aliasEsperado === null) {
      assert.equal(rota.rota.datajudEndpoint, null);
    } else {
      aliasesNaoNulos += 1;
      assert.equal(rota.rota.datajudEndpoint, `https://api-publica.datajud.cnj.jus.br/${aliasEsperado}/_search`);
    }
  }
  assert.equal(aliasesNaoNulos, 91);
});

test('Todos os 15 orgaos auxiliares (CNJ, CJF, CSJT e 12 CJMs) sao validados e localizados por sigla', () => {
  for (const aux of ORGAOS_AUXILIARES_CNJ) {
    const dv = calcularDigitoVerificadorCnj({
      sequencial: '0000010',
      ano: '2099',
      j: aux.j,
      tr: aux.tr,
      unidadeOrigem: '0000',
    });
    const res = validarCnjRes65(`0000010-${dv}.2099.${aux.j}.${aux.tr}.0000`);
    assert.equal(res.valido, true, `Falha em ${aux.sigla}`);
    assert.equal(res.tribunal, aux.sigla);
    assert.equal(res.tipoUnidadeOrigem, 'competencia_originaria_do_tribunal');

    const localizado = buscarTribunalPorSigla(aux.sigla);
    assert.ok(localizado, `Falha ao localizar sigla catalogada ${aux.sigla}`);
    assert.equal(localizado.jtr, aux.jtr);
  }
  assert.equal(buscarTribunalPorSigla('1ª CJM')?.jtr, '7.01');
  assert.equal(buscarTribunalPorSigla('12CJM')?.jtr, '7.12');
});

test('Aceita forma compacta de 20 digitos e sequencial sem zeros a esquerda na mascara', () => {
  const compacto = validarCnjRes65('00001239320998269001');
  const curto = validarCnjRes65('123-93.2099.8.26.9001');
  assert.equal(compacto.valido, true);
  assert.equal(compacto.numeroCanonico, '0000123-93.2099.8.26.9001');
  assert.equal(compacto.tipoUnidadeOrigem, 'turma_recursal');
  assert.equal(curto.valido, true);
  assert.equal(curto.numeroCanonico, '0000123-93.2099.8.26.9001');
});

test('Rejeita tribunais superiores e conselhos com unidadeOrigem diferente de 0000 (Res. CNJ 65)', () => {
  // DV 25 e matematicamente valido pelo MOD 97-10, mas STF exige OOOO=0000
  const stfInvalido = validarCnjRes65('0000001-25.2099.1.00.0001');
  assert.equal(stfInvalido.valido, false);
  assert.deepEqual(stfInvalido.erros, ['unidade_origem_incompativel']);
  assert.equal(rotearCnj('0000001-25.2099.1.00.0001').roteavel, false);

  assert.throws(
    () => calcularDigitoVerificadorCnj({ sequencial: '1', ano: '2099', j: '1', tr: '00', unidadeOrigem: '0001' }),
    RangeError,
  );
  assert.throws(
    () => calcularDigitoVerificadorCnj({ sequencial: '1', ano: '2099', j: '3', tr: '00', unidadeOrigem: '0001' }),
    RangeError,
  );
});

for (const [alias, esperado] of [
  ['TJSP', 'TJSP'],
  ['tj-sp', 'TJSP'],
  ['TJDF', 'TJDFT'],
  ['TJDFT', 'TJDFT'],
  ['TRE-DF', 'TRE-DF'],
  ['TREDFT', 'TRE-DF'],
  ['TRF06', 'TRF6'],
  ['TRF-3', 'TRF3'],
  ['TRT02', 'TRT2'],
  ['TRT24', 'TRT24'],
  ['TRE-SP', 'TRE-SP'],
  ['TRESP', 'TRE-SP'],
  ['TJM-MG', 'TJMMG'],
  ['TJM-RS', 'TJMRS'],
  ['TJM-SP', 'TJMSP'],
  ['1a CJM', '1a CJM'],
  ['12a CJM', '12a CJM'],
  ['STF', 'STF'],
  ['STJ', 'STJ'],
  ['TST', 'TST'],
  ['TSE', 'TSE'],
  ['STM', 'STM'],
]) {
  test(`buscarTribunalPorSigla resolve alias ${alias} para ${esperado}`, () => {
    const trib = buscarTribunalPorSigla(alias);
    assert.ok(trib);
    assert.equal(trib.sigla, esperado);
  });
}

test('buscarTribunalPorSigla devolve null para entradas desconhecidas', () => {
  assert.equal(buscarTribunalPorSigla('TRF7'), null);
  assert.equal(buscarTribunalPorSigla('TRT25'), null);
  assert.equal(buscarTribunalPorSigla('13a CJM'), null);
  assert.equal(buscarTribunalPorSigla(''), null);
  assert.equal(buscarTribunalPorSigla(null), null);
});

for (const [label, numero, erroEsperado] of [
  ['digito adulterado', '0000123-94.2099.8.26.9001', 'digito_verificador_invalido'],
  ['TRF7 inexistente', '0000011-25.2099.4.07.0001', 'tribunal_invalido'],
  ['TJM estadual inexistente', '0000011-73.2099.9.01.0001', 'tribunal_invalido'],
  ['segmento 0 invalido', '0000011-56.2099.0.00.0000', 'segmento_invalido'],
  ['ano 0000 invalido', '0000011-35.0000.8.26.0001', 'ano_invalido'],
  ['STF com origem 0001', '0000001-25.2099.1.00.0001', 'unidade_origem_incompativel'],
  ['digito Unicode nao ASCII', '٠٠٠٠١٢٣-93.2099.8.26.9001', 'formato_invalido'],
  ['formato truncado', '0000123-93.2099.8.26', 'formato_invalido'],
  ['entrada nao string', null, 'formato_invalido'],
  ['string longa demais', '0'.repeat(80), 'formato_invalido'],
]) {
  test(`validarCnjRes65 rejeita ${label} com ${erroEsperado}`, () => {
    const res = validarCnjRes65(numero);
    assert.equal(res.valido, false);
    assert.ok(res.erros.includes(erroEsperado));
    assert.equal(rotearCnj(numero).roteavel, false);
  });
}

test('calcularDigitoVerificadorCnj rejeita campos nao ASCII, negativos, vazios ou com letras (M02)', () => {
  for (const bad of [
    { sequencial: '12z3', ano: '2099', j: '8', tr: '26', unidadeOrigem: '0001' },
    { sequencial: '-123', ano: '2099', j: '8', tr: '26', unidadeOrigem: '0001' },
    { sequencial: '', ano: '2099', j: '8', tr: '26', unidadeOrigem: '0001' },
    { sequencial: '123', ano: '0000', j: '8', tr: '26', unidadeOrigem: '0001' },
    { sequencial: '123', ano: '20', j: '8', tr: '26', unidadeOrigem: '0001' },
    { sequencial: '123', ano: '2099', j: '0', tr: '00', unidadeOrigem: '0000' },
    { sequencial: '123', ano: '2099', j: '88', tr: '26', unidadeOrigem: '0001' },
    { sequencial: '123', ano: '2099', j: '8', tr: '26', unidadeOrigem: '' },
    { sequencial: '١٢٣', ano: '2099', j: '8', tr: '26', unidadeOrigem: '0001' },
  ]) {
    assert.throws(() => calcularDigitoVerificadorCnj(bad), RangeError);
  }
});
