import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TPU_VERSAO_REFERENCIA,
  analisarProcessoDatajud,
  classificarMovimentacaoDatajud,
  normalizarCitacoesLegais,
} from '../src/datajud.mjs';

for (const [label, mov, esperadoCat, esperadoUrg] of [
  ['sentenca via TPU 219 (Procedencia)', { codigo: 219, nome: 'Procedencia' }, 'sentenca', 'alta'],
  ['sentenca via texto procedente', { nome: 'Julgado procedente o pedido inicial' }, 'sentenca', 'alta'],
  ['decisao interlocutoria via TPU 785 (Liminar)', { codigo: 785, nome: 'Concedida a liminar' }, 'decisao_interlocutoria', 'media'],
  ['decisao interlocutoria via texto tutela deferida', { nome: 'Tutela de urgencia deferida em parte' }, 'decisao_interlocutoria', 'media'],
  ['intimacao eletronica via TPU 12264', { codigo: 12264, nome: 'Intimacao eletronica prazo de 15 dias' }, 'intimacao_com_prazo', 'alta'],
  ['intimacao via texto intimem-se em 10 dias', { nome: 'Intimem-se as partes em 10 dias' }, 'intimacao_com_prazo', 'alta'],
  ['intimacao via texto manifeste-se', { nome: 'Manifeste-se o autor no prazo de 5 dias' }, 'intimacao_com_prazo', 'alta'],
  ['transito em julgado via TPU 848', { codigo: 848, nome: 'Transito em julgado' }, 'transito_em_julgado', 'media'],
  ['transito via texto transitado em julgado', { nome: 'Transitado em julgado em 01/04/2099' }, 'transito_em_julgado', 'media'],
  ['transito via texto transitou em julgado', { nome: 'Transitou em julgado a decisao' }, 'transito_em_julgado', 'media'],
  ['bloqueio SISBAJUD via TPU 11382', { codigo: 11382, nome: 'Bloqueio/Penhora on-line' }, 'bloqueio_sisbajud', 'alta'],
  ['bloqueio SISBAJUD via texto', { nome: 'Ordem de bloqueio de valores via SISBAJUD cumprida' }, 'bloqueio_sisbajud', 'alta'],
  ['alvara via TPU 60 + complemento explicito (A01)', { codigo: 60, nome: 'Expedicao de documento', complementosTabelados: [{ nome: 'tipo_de_documento', descricao: 'Alvara de levantamento' }] }, 'alvara', 'media'],
  ['alvara via texto expedidos alvaras', { nome: 'Expedidos alvaras eletronicos' }, 'alvara', 'media'],
  ['alvara via texto MLE', { nome: 'Expedido mandado de levantamento eletronico (MLE)' }, 'alvara', 'media'],
  ['audiencia via TPU 970', { codigo: 970, nome: 'Audiencia' }, 'audiencia', 'alta'],
  ['audiencia via texto sessao designada CEJUSC', { nome: 'Sessao designada no CEJUSC para conciliacao' }, 'audiencia', 'alta'],
  ['movimento generico outros', { codigo: 99999, nome: 'Juntada de peticao intermediaria' }, 'outros', 'baixa'],
]) {
  test(`classificarMovimentacaoDatajud identifica ${label}`, () => {
    const res = classificarMovimentacaoDatajud(mov);
    assert.equal(res.categoria, esperadoCat);
    assert.equal(res.urgencia, esperadoUrg);
  });
}

for (const [label, mov, estadoEsperado] of [
  ['Conclusos para sentenca nao e sentenca', { nome: 'Conclusos para sentenca' }, 'solicitado_ou_preparatorio'],
  ['Pedido de tutela de urgencia nao e decisao interlocutoria', { nome: 'Pedido de tutela de urgencia' }, 'solicitado_ou_preparatorio'],
  ['Intimacao sem prazo nao e intimacao com prazo', { codigo: 12264, nome: 'Intimacao sem prazo' }, 'negado_ou_cancelado'],
  ['Nao houve transito em julgado nao e transito', { nome: 'Nao houve transito em julgado' }, 'negado_ou_cancelado'],
  ['SISBAJUD negativo sem bloqueio nao e bloqueio', { codigo: 11382, nome: 'SISBAJUD negativo, sem bloqueio' }, 'negado_ou_cancelado'],
  ['Indeferido pedido de alvara nao e alvara', { nome: 'Indeferido pedido de alvara' }, 'negado_ou_cancelado'],
  ['Remessa ao CEJUSC nao e audiencia', { nome: 'Remessa ao CEJUSC' }, 'neutro'],
  ['TPU 237 provimento recursal nao e decisao interlocutoria (A01)', { codigo: 237, nome: 'Provimento de recurso' }, 'neutro'],
  ['TPU 12164 outras decisoes nao e bloqueio SISBAJUD (A01)', { codigo: 12164, nome: 'Outras decisoes' }, 'neutro'],
  ['TPU 12296 registro nao e bloqueio SISBAJUD (A01)', { codigo: 12296, nome: 'Registro' }, 'neutro'],
  ['TPU 193 hierarquia julgamento sem texto de sentenca (A01)', { codigo: 193, nome: 'Julgamento' }, 'neutro'],
  ['Codigo 848x malformado nao ativa TPU 848 (M08)', { codigo: '848x', nome: 'Ato administrativo' }, 'neutro'],
]) {
  test(`Anti-falso-positivo DataJud rejeita: ${label}`, () => {
    const res = classificarMovimentacaoDatajud(mov);
    assert.equal(res.categoria, 'outros');
    assert.equal(res.estadoConfirmacao, estadoEsperado);
  });
}

test('classificarMovimentacaoDatajud extrai prazoDiasDetectado de complementos e de intimem-se em 10 dias', () => {
  const res1 = classificarMovimentacaoDatajud({
    nome: 'Ato ordinatorio',
    complementosTabelados: [{ nome: 'prazo', descricao: 'prazo de 10 (dez) dias' }],
  });
  assert.equal(res1.categoria, 'intimacao_com_prazo');
  assert.equal(res1.prazoDiasDetectado, 10);

  const res2 = classificarMovimentacaoDatajud({ nome: 'Intimem-se as partes em 10 dias' });
  assert.equal(res2.categoria, 'intimacao_com_prazo');
  assert.equal(res2.prazoDiasDetectado, 10);
});

test('analisarProcessoDatajud ordena por instante UTC, preserva divergencia de tribunal e evita falso positivo booleano (M08)', () => {
  const res = analisarProcessoDatajud({
    _source: {
      numeroProcesso: '0000123-93.2099.8.26.9001',
      tribunal: 'TJSP',
      classe: { nome: 'Execucao de Titulo Extrajudicial' },
      movimentos: [
        { codigo: 11382, nome: 'SISBAJUD negativo, sem bloqueio', dataHora: '2099-03-01T12:00:00Z' },
        { codigo: 12264, nome: 'Intimacao eletronica prazo de 15 dias', dataHora: '2099-03-01T10:30:00-03:00' },
        { codigo: 219, nome: 'Julgado procedente o pedido', dataHora: '2099-03-10T16:00:00Z' },
        { codigo: 848, nome: 'Transito em julgado', dataHora: '2099-04-02T09:00:00Z' },
      ],
    },
  });
  assert.equal(res.versaoTpuReferencia, TPU_VERSAO_REFERENCIA);
  assert.equal(res.cnjValido, true);
  assert.equal(res.tribunal, 'TJSP');
  assert.equal(res.divergenciaTribunal, false);
  assert.equal(res.transitoEmJulgadoDetectado, true);
  assert.equal(res.bloqueioSisbajudDetectado, false);
  assert.equal(res.ultimoMovimento.categoria, 'transito_em_julgado');
  // 10:30-03:00 = 13:30Z vem ANTES (mais recente) do que 12:00Z na ordenacao decrescente
  assert.equal(res.movimentos[2].dataHora, '2099-03-01T10:30:00-03:00');
  assert.equal(res.movimentos[3].dataHora, '2099-03-01T12:00:00Z');

  // CNJ com DV invalido NAO sobrescreve tribunal informado pelo DataJud
  const resInvalidCnj = analisarProcessoDatajud({
    numeroProcesso: '0000123-94.2099.8.26.9001',
    tribunal: 'TRF3',
    movimentos: [],
  });
  assert.equal(resInvalidCnj.cnjValido, false);
  assert.equal(resInvalidCnj.tribunal, 'TRF3');
  assert.equal(resInvalidCnj.divergenciaTribunal, false);

  // CNJ valido divergente do campo tribunal sinaliza divergenciaTribunal
  const resDivergente = analisarProcessoDatajud({
    numeroProcesso: '0000123-93.2099.8.26.9001',
    tribunal: 'TJRJ',
    movimentos: [],
  });
  assert.equal(resDivergente.tribunal, 'TJSP');
  assert.equal(resDivergente.tribunalInformadoDatajud, 'TJRJ');
  assert.equal(resDivergente.divergenciaTribunal, true);
});

test('normalizarCitacoesLegais captura artigos com ponto de milhar, sufixo -A, incisos e Decreto-Lei (A05/M09)', () => {
  const texto = [
    'Aplicam-se o art. 219 do CPC, art. 1.022 do CPC, art. 1.027 do Codigo Civil, art. 121-A do CP,',
    'art. 5º, II, da CF, Decreto-Lei 2.848/1940, Lei 14.905/2024, LC 214/2025,',
    'Sumula 479/STJ, Sumula Vinculante 10, Tema 1.285/STJ, Resolucao CNJ 65/2008,',
    'Provimento CFOAB 205/2021 e processo 0000123-93.2099.8.26.9001.',
  ].join(' ');
  const res = normalizarCitacoesLegais(texto, { anoReferencia: 2026 });
  assert.equal(res.requerVerificacaoHumana, false);
  assert.equal(res.totalComAnomalia, 0);
  const norm = res.citacoes.map((c) => c.normalizada);
  assert.ok(norm.includes('art. 219 CPC'));
  assert.ok(norm.includes('art. 1022 CPC'));
  assert.ok(norm.includes('art. 1027 CC'));
  assert.ok(norm.includes('art. 121-A CP'));
  assert.ok(norm.includes('art. 5, II CF'));
  assert.ok(norm.includes('Decreto-Lei 2848/1940'));
  assert.ok(norm.includes('Lei 14905/2024'));
  assert.ok(norm.includes('LC 214/2025'));
  assert.ok(norm.includes('Sumula 479/STJ'));
  assert.ok(norm.includes('Sumula Vinculante 10/STF'));
  assert.ok(norm.includes('Tema 1285/STJ'));
  assert.ok(norm.includes('Resolucao CNJ 65/2008'));
  assert.ok(norm.includes('Provimento CFOAB 205/2021'));
  assert.ok(norm.includes('0000123-93.2099.8.26.9001'));

  const dl = res.citacoes.find((c) => c.normalizada === 'Decreto-Lei 2848/1940');
  assert.equal(dl.tipo, 'decreto_lei');
  const cp121a = res.citacoes.find((c) => c.normalizada === 'art. 121-A CP');
  assert.equal(cp121a.sufixo, 'A');
});

test('normalizarCitacoesLegais expande ano de 2 digitos sem bloquear como erro grave', () => {
  const res = normalizarCitacoesLegais('Lei 9.514/97 e art. 43 do CDC.');
  const lei = res.citacoes.find((c) => c.tipo === 'lei_federal');
  assert.equal(lei.normalizada, 'Lei 9514/1997');
  assert.deepEqual(lei.anomalias, ['ano_abreviado_expandido']);
  assert.equal(res.requerVerificacaoHumana, false);
});

for (const [label, texto, anomaliaEsperada] of [
  ['lei com ano futuro', 'Conforme Lei 12.345/2099.', 'ano_futuro_ou_impossivel'],
  ['artigo acima do teto do CPC sem ponto', 'Nos termos do art. 9999 do CPC.', 'artigo_acima_do_teto_do_codigo'],
  ['artigo acima do teto do CPC com ponto de milhar (A05)', 'Nos termos do art. 9.999 do CPC.', 'artigo_acima_do_teto_do_codigo'],
  ['artigo parcialmente interpretado/malformado (A05)', 'Nos termos do art. 1.02 do CPC.', 'citacao_artigo_parcial_ou_malformada'],
  ['artigo acima do teto do CDC', 'Aplica-se o art. 500 do CDC.', 'artigo_acima_do_teto_do_codigo'],
  ['Sumula Vinculante com tribunal errado (M09)', 'Conforme Sumula Vinculante 10/STJ.', 'sumula_vinculante_tribunal_incompativel'],
  ['Sumula Vinculante fora de faixa', 'Segundo a Sumula Vinculante 99.', 'sumula_acima_do_intervalo_conhecido'],
  ['Sumula STJ fora de faixa', 'Aplica-se a Sumula 950/STJ.', 'sumula_acima_do_intervalo_conhecido'],
  ['Sumula sem tribunal', 'Conforme Sumula 123.', 'sumula_sem_tribunal_identificado'],
  ['Tema sem tribunal', 'Conforme Tema 1.085.', 'tema_sem_tribunal_identificado'],
  ['CNJ mascarado com digito adulterado', 'Autos 0000123-94.2099.8.26.9001.', 'cnj_digito_verificador_invalido'],
  ['CNJ compacto de 20 digitos adulterado (M09)', 'Autos 00001239420998269001.', 'cnj_digito_verificador_invalido'],
  ['Resolucao CNJ ano futuro', 'Resolucao CNJ 999/2099.', 'ano_futuro_ou_impossivel'],
]) {
  test(`Detector anti-alucinacao sinaliza ${label} (${anomaliaEsperada})`, () => {
    const res = normalizarCitacoesLegais(texto, { anoReferencia: 2026 });
    assert.equal(res.requerVerificacaoHumana, true);
    assert.ok(res.citacoes.some((c) => c.anomalias.includes(anomaliaEsperada)));
  });
}

test('Sumula Vinculante 10/STJ preserva tribunal STJ declarado em vez de converter silenciosamente para STF (M09)', () => {
  const res = normalizarCitacoesLegais('Aplica-se a Sumula Vinculante 10/STJ.');
  assert.equal(res.citacoes[0].tribunal, 'STJ');
  assert.equal(res.citacoes[0].normalizada, 'Sumula Vinculante 10/STJ');
  assert.ok(res.citacoes[0].anomalias.includes('sumula_vinculante_tribunal_incompativel'));
});

test('Rejeita entradas invalidas em DataJud e normalizador de citacoes', () => {
  assert.throws(() => classificarMovimentacaoDatajud(null), RangeError);
  assert.throws(() => analisarProcessoDatajud(null), RangeError);
  assert.throws(() => normalizarCitacoesLegais(123), RangeError);
  assert.throws(() => normalizarCitacoesLegais('a'.repeat(64_001)), RangeError);
  assert.throws(() => normalizarCitacoesLegais('Lei 14.905/2024', { anoReferencia: 1999 }), RangeError);
});
