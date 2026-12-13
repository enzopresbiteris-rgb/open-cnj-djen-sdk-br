import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  TPU_VERSAO_REFERENCIA,
  DjenPublicClient,
  DjenRetryBudgetExceededError,
  analisarProcessoDatajud,
  calcularDigitoVerificadorCnj,
  classificarMovimentacaoDatajud,
  construirUrlConsultaDjenOab,
  limparHtmlLinear,
  normalizarCitacoesLegais,
  parsearEDeduplicarComunicacoesDjen,
  validarCnjRes65,
  validarRequisicaoSomenteLeituraDjen,
} from '../src/index.mjs';

const cliPath = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
}

test('A01 e M09: limparHtmlLinear preserva comparacoes matematicas e decodifica entidades numericas', () => {
  assert.equal(limparHtmlLinear('Valor < 100. Prazo de 5 dias.'), 'Valor < 100. Prazo de 5 dias.');
  assert.equal(limparHtmlLinear('<p>Valor < 100 e > 10.</p>'), 'Valor < 100 e > 10.');
  assert.equal(limparHtmlLinear('<!-- comentario --><a title="1 > 0">Prazo de 5&#160;dias</a>'), 'Prazo de 5 dias');
  assert.equal(limparHtmlLinear('Prazo de 5&#xA0;dias'), 'Prazo de 5 dias');
  assert.equal(limparHtmlLinear('Prazo de 5&nbsp;dias'), limparHtmlLinear('Prazo de 5&#160;dias'));

  const res = parsearEDeduplicarComunicacoesDjen([
    { id: 1, texto: 'Valor < 100. Prazo de 5 dias.' },
    { id: 1, texto: 'Valor < 100. Prazo de 15 dias.' },
  ]);
  assert.equal(res.totalUnico, 2);
  assert.equal(res.duplicatasRemovidas, 0);
  assert.equal(res.conflitosIdDetectados, 1);
  assert.equal(res.comunicacoes[0].resumoTexto, 'Valor < 100. Prazo de 5 dias.');
  assert.equal(res.comunicacoes[1].resumoTexto, 'Valor < 100. Prazo de 15 dias.');
  assert.equal(res.comunicacoes[0].prazoDiasSinalizado, 5);
  assert.equal(res.comunicacoes[1].prazoDiasSinalizado, 15);
});

test('A02: campos principais vazios recorrem aos campos alternativos em DJEN e DataJud', () => {
  const res = parsearEDeduplicarComunicacoesDjen([
    {
      numero_processo: '',
      numeroprocessocommascara: '0000123-93.2099.8.26.9001',
      siglaTribunal: '   ',
      tribunal: 'TJSP',
      data_disponibilizacao: '',
      datadisponibilizacao: '2099-03-05T10:00:00Z',
      tipoComunicacao: '',
      tipo_comunicacao: 'Intimacao',
    },
  ]);
  assert.equal(res.comunicacoes[0].cnjValido, true);
  assert.equal(res.comunicacoes[0].siglaTribunal, 'TJSP');
  assert.equal(res.comunicacoes[0].dataDisponibilizacao, '2099-03-05');
  assert.equal(res.comunicacoes[0].tipoComunicacao, 'Intimacao');

  const dj = analisarProcessoDatajud({
    numeroProcesso: '',
    numero_processo: '0000123-93.2099.8.26.9001',
    movimentos: [],
  });
  assert.equal(dj.cnjValido, true);
  assert.equal(dj.tribunal, 'TJSP');
});

test('A03: payload DJEN integralmente invalido rejeita e nao fecha circuit breaker', async () => {
  assert.throws(() => parsearEDeduplicarComunicacoesDjen({ items: [null] }), RangeError);
  const parcial = parsearEDeduplicarComunicacoesDjen({ items: [null, { id: '1', siglaTribunal: 'TJSP', texto: 'Ok' }] });
  assert.equal(parcial.totalBruto, 2);
  assert.equal(parcial.totalUnico, 1);
  assert.equal(parcial.itensRejeitados, 1);

  let now = 1000;
  let calls = 0;
  const client = new DjenPublicClient({
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return { status: 503, ok: false, headers: new Headers(), text: async () => '' };
      return { status: 200, ok: true, headers: new Headers(), text: async () => '{"items":[null]}' };
    },
    sleepImpl: async () => {},
    clockImpl: () => now,
    maxRetries: 0,
    failureThreshold: 1,
    cooldownMs: 100,
  });
  await assert.rejects(() => client.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }));
  assert.equal(client.circuitState, 'open');
  now += 100;
  assert.equal(client.circuitState, 'half_open');
  await assert.rejects(() => client.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), RangeError);
  assert.equal(client.circuitState, 'open');
});

test('A05 e A06: TPU 11382 e 12264 nao confirmam sozinhos e TPU 15547 impede intimacao com prazo', () => {
  assert.equal(TPU_VERSAO_REFERENCIA, 'CNJ-SGT-TPU-verificado-2026-01');

  const sisb = analisarProcessoDatajud({
    movimentos: [{ codigo: 11382, nome: 'Bloqueio, Penhora ou Arresto' }],
  });
  assert.equal(sisb.bloqueioSisbajudDetectado, false);
  assert.equal(sisb.totalAlertasAltaPrioridade, 0);
  assert.equal(sisb.movimentos[0].categoria, 'outros');
  assert.equal(sisb.movimentos[0].estadoConfirmacao, 'neutro');
  assert.equal(sisb.movimentos[0].naturezaPronunciamento, 'determinacao_bloqueio_penhora_ou_arresto');

  const elet = classificarMovimentacaoDatajud({ codigo: 12264, nome: 'Eletrônica' });
  assert.equal(elet.categoria, 'outros');
  assert.equal(elet.estadoConfirmacao, 'neutro');
  assert.equal(elet.urgencia, 'baixa');
  assert.equal(elet.naturezaPronunciamento, 'comunicacao_eletronica');

  const falha = classificarMovimentacaoDatajud({ codigo: 15547, nome: 'Erro/Falha na Intimação' });
  assert.equal(falha.categoria, 'outros');
  assert.equal(falha.estadoConfirmacao, 'negado_ou_cancelado');
  assert.equal(falha.urgencia, 'baixa');
  assert.equal(falha.prazoDiasDetectado, null);
  assert.equal(falha.naturezaPronunciamento, 'erro_ou_falha_na_intimacao');
});

test('A07: vetores de negacao contextual e clausula condicional nao geram confirmacao falsa', () => {
  const casos = [
    ['Não transitou em julgado', 'negado_ou_cancelado'],
    ['Após o trânsito em julgado, arquive-se.', 'solicitado_ou_preparatorio'],
    ['SISBAJUD: bloqueio não realizado', 'negado_ou_cancelado'],
    ['Alvará indeferido', 'negado_ou_cancelado'],
    ['Sentença anulada', 'negado_ou_cancelado'],
    ['Audiência de conciliação cancelada', 'negado_ou_cancelado'],
    ['Prazo de 5 dias cancelado', 'negado_ou_cancelado'],
  ];
  for (const [nome, estadoEsperado] of casos) {
    const res = classificarMovimentacaoDatajud({ nome });
    assert.equal(res.categoria, 'outros', `Categoria indevida para: ${nome}`);
    assert.equal(res.estadoConfirmacao, estadoEsperado, `Estado inesperado para: ${nome}`);
    assert.equal(res.urgencia, 'baixa', `Urgencia indevida para: ${nome}`);
    assert.equal(res.prazoDiasDetectado, null, `Prazo indevido para: ${nome}`);
  }
});

test('A08: urgencia considera a maior urgencia entre todas as categorias confirmadas', () => {
  const res = analisarProcessoDatajud({
    movimentos: [{ nome: 'Expedido alvará. Intime-se no prazo de 5 dias.' }],
  });
  assert.deepEqual(res.movimentos[0].categoriasDetectadas, ['alvara', 'intimacao_com_prazo']);
  assert.equal(res.movimentos[0].categoria, 'alvara');
  assert.equal(res.movimentos[0].urgencia, 'alta');
  assert.equal(res.movimentos[0].prazoDiasDetectado, 5);
  assert.equal(res.totalAlertasAltaPrioridade, 1);
});

test('A09: analisarProcessoDatajud aceita envelope hits.hits (unico e multiplo) e rejeita objetos incompativeis', (t) => {
  const envelopeUnico = {
    hits: {
      hits: [
        {
          _source: {
            numeroProcesso: '0000123-93.2099.8.26.9001',
            movimentos: [{ codigo: 848 }],
          },
        },
      ],
    },
  };
  const r1 = analisarProcessoDatajud(envelopeUnico);
  assert.equal(r1.cnjValido, true);
  assert.equal(r1.transitoEmJulgadoDetectado, true);
  assert.equal(r1.totalHitsEncontrados, 1);
  assert.equal(r1.multiplosHitsDetectados, false);

  const envelopeMultiplo = {
    hits: {
      hits: [
        { _source: { numeroProcesso: '0000123-93.2099.8.26.9001', movimentos: [{ codigo: 848 }] } },
        { _source: { numeroProcesso: '0000123-93.2099.8.26.9001', movimentos: [{ codigo: 219 }] } },
      ],
    },
  };
  const r2 = analisarProcessoDatajud(envelopeMultiplo);
  assert.equal(r2.totalHitsEncontrados, 2);
  assert.equal(r2.multiplosHitsDetectados, true);
  assert.equal(r2.resultadosHits.length, 2);
  assert.equal(r2.resultadosHits[1].contagemPorCategoria.sentenca, 1);

  assert.throws(() => analisarProcessoDatajud({ name: 'open-cnj-djen-sdk-br', version: '1.0.0' }), RangeError);
  assert.throws(() => analisarProcessoDatajud({ hits: { hits: [] } }), RangeError);

  const dir = mkdtempSync(join(tmpdir(), 'cnj-sdk-a09-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkgLike = join(dir, 'invalido.json');
  writeFileSync(pkgLike, JSON.stringify({ name: 'pkg', version: '1.0.0' }));
  const cliRes = runCli(['datajud', '--input', pkgLike]);
  assert.equal(cliRes.status, 2);
});

test('M01, M03, M05 e M06: janela compartilhada 429, erro em sleep, cancelamento limitado, BOM e UTF-8 invalido', async () => {
  let now = 10_000;
  let transportCalls = 0;
  const clientRate = new DjenPublicClient({
    fetchImpl: async () => {
      transportCalls += 1;
      return { status: 429, ok: false, headers: new Headers({ 'Retry-After': '120' }), text: async () => '' };
    },
    sleepImpl: async () => { throw new Error('Nao deveria aguardar'); },
    clockImpl: () => now,
    maxRetries: 1,
    maxDelayMs: 5000,
    failureThreshold: 5,
  });
  await assert.rejects(() => clientRate.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), DjenRetryBudgetExceededError);
  await assert.rejects(() => clientRate.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), DjenRetryBudgetExceededError);
  assert.equal(transportCalls, 1);

  // M03: falha em sleepImpl propaga imediatamente sem novo retry
  let sleepCalls = 0;
  let fetchCalls = 0;
  const clientSleepErr = new DjenPublicClient({
    fetchImpl: async () => {
      fetchCalls += 1;
      return { status: 429, ok: false, headers: new Headers({ 'Retry-After': '3' }), text: async () => '' };
    },
    sleepImpl: async () => {
      sleepCalls += 1;
      throw new Error('cancelado_pelo_chamador');
    },
    maxRetries: 3,
    maxDelayMs: 5000,
  });
  await assert.rejects(() => clientSleepErr.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), /cancelado_pelo_chamador/);
  assert.equal(sleepCalls, 1);
  assert.equal(fetchCalls, 1);

  // M05: cancelamento lento nao extrapola timeoutMs
  let cancelCalled = false;
  const slowCancelStream = new ReadableStream({
    pull() { return new Promise(() => {}); },
    cancel() {
      cancelCalled = true;
      return new Promise((resolve) => setTimeout(resolve, 250));
    },
  });
  const clientTimeout = new DjenPublicClient({
    fetchImpl: async () => ({ status: 200, ok: true, headers: new Headers(), body: slowCancelStream }),
    sleepImpl: async () => {},
    maxRetries: 0,
    timeoutMs: 50,
  });
  const t0 = performance.now();
  await assert.rejects(() => clientTimeout.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), /Tempo limite/);
  const elapsed = performance.now() - t0;
  assert.equal(cancelCalled, true);
  assert.ok(elapsed < 180, `Cancelamento bloqueou timeout: ${elapsed.toFixed(1)} ms`);

  // M06: BOM aceito e UTF-8 invalido falha em 1 tentativa sem retry
  const clientBom = new DjenPublicClient({
    fetchImpl: async () => ({ status: 200, ok: true, headers: new Headers(), text: async () => '\uFEFF{"items":[]}' }),
    sleepImpl: async () => {},
    maxRetries: 2,
  });
  const bomOut = await clientBom.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' });
  assert.equal(bomOut.totalUnico, 0);

  let badUtf8Calls = 0;
  const clientBadUtf8 = new DjenPublicClient({
    fetchImpl: async () => {
      badUtf8Calls += 1;
      return {
        status: 200,
        ok: true,
        headers: new Headers(),
        body: new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array([0xFF, 0xFE, 0xFD]));
            c.close();
          },
        }),
      };
    },
    sleepImpl: async () => {},
    maxRetries: 3,
  });
  await assert.rejects(() => clientBadUtf8.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), SyntaxError);
  assert.equal(badUtf8Calls, 1);
});

test('M07 e M08: diferencas de ativo preservadas e chaves de revisao independentes de ordem', () => {
  const resAtivo = parsearEDeduplicarComunicacoesDjen([
    { id: '2', siglaTribunal: 'TJSP', texto: 'Intimacao', ativo: true },
    { id: '2', siglaTribunal: 'TJSP', texto: 'Intimacao', ativo: false },
  ]);
  assert.equal(resAtivo.totalUnico, 2);
  assert.equal(resAtivo.conflitosIdDetectados, 1);
  assert.equal(resAtivo.comunicacoes[0].ativo, true);
  assert.equal(resAtivo.comunicacoes[1].ativo, false);

  const a = { id: '2', siglaTribunal: 'TJSP', texto: 'Prazo de 5 dias.' };
  const b = { id: '2', siglaTribunal: 'TJSP', texto: 'Prazo de 15 dias.' };
  const ab = parsearEDeduplicarComunicacoesDjen([a, b]);
  const ba = parsearEDeduplicarComunicacoesDjen([b, a]);
  const mapAb = new Map(ab.comunicacoes.map((c) => [c.prazoDiasSinalizado, c.chaveDeduplicacao]));
  const mapBa = new Map(ba.comunicacoes.map((c) => [c.prazoDiasSinalizado, c.chaveDeduplicacao]));
  assert.equal(mapAb.get(5), mapBa.get(5));
  assert.equal(mapAb.get(15), mapBa.get(15));
  assert.equal(ab.comunicacoes[0].chaveDocumento, 'djen:TJSP:id:2');
  assert.equal(ab.comunicacoes[0].chaveDeduplicacao, ab.comunicacoes[0].chaveVersao);
});

test('M10, M12, M14, M15, M16, M17 e B01..B09: CNJ, DataJud, citacoes e CLI', () => {
  // M10: rejeita J.TR inexistente por padrao, aceita opt-in explicito
  assert.throws(
    () => calcularDigitoVerificadorCnj({ sequencial: 1, ano: 2099, j: 4, tr: '07', unidadeOrigem: '0001' }),
    RangeError,
  );
  assert.equal(
    calcularDigitoVerificadorCnj({
      sequencial: 1, ano: 2099, j: 4, tr: '07', unidadeOrigem: '0001', permitirOrgaoNaoCatalogado: true,
    }),
    '78',
  );

  // B02: politica Unicode explicita (rejeita BOM e U+0085 consistentemente)
  assert.equal(validarCnjRes65('\uFEFF0000123-93.2099.8.26.9001').valido, false);
  assert.equal(validarCnjRes65('\u00850000123-93.2099.8.26.9001').valido, false);

  // M12: espaco NBSP normalizado antes das regras de prazo
  const nbsp = classificarMovimentacaoDatajud({ nome: 'Prazo de 10\u00A0dias' });
  assert.equal(nbsp.prazoDiasDetectado, 10);
  assert.equal(nbsp.categoria, 'intimacao_com_prazo');

  // M14 e B03: precisao sub-milissegundo e anos < 100 sem Overflow/1900-mapping
  const subMs = analisarProcessoDatajud({
    movimentos: [
      { nome: 'Antigo', dataHora: '2099-03-05T12:00:00.123Z' },
      { nome: 'Mais recente', dataHora: '2099-03-05T12:00:00.123999Z' },
      { nome: 'Ano 1', dataHora: '0001-01-01T00:00:00+03:00' },
    ],
  });
  assert.equal(subMs.movimentos[0].nome, 'Mais recente');
  assert.equal(subMs.movimentos[1].nome, 'Antigo');
  assert.equal(subMs.movimentos[2].nome, 'Ano 1');
  assert.ok(construirUrlConsultaDjenOab({
    numeroOab: '1', ufOab: 'SP', dataDisponibilizacaoInicio: '0001-01-01', dataDisponibilizacaoFim: '0001-01-10',
  }).includes('0001-01-01'));

  // M15: posicoes em code points com emoji e limite de 64.000 code points
  const citEmoji = normalizarCitacoesLegais('📄 Art. 219 do CPC');
  assert.equal(citEmoji.citacoes[0].inicio, 2);
  assert.equal(citEmoji.citacoes[0].fim, 17);
  assert.equal(normalizarCitacoesLegais('📄'.repeat(32_001)).totalCitacoes, 0);

  // M16: artigos consecutivos sem falso artigo_parcial
  const doisArts = normalizarCitacoesLegais('art. 1 do CPC e artigo 2 do CPC');
  assert.equal(doisArts.totalCitacoes, 2);
  assert.equal(doisArts.totalComAnomalia, 0);

  // M17: alias TJ-SP equivale a TJSP sem divergencia
  const aliasTrib = analisarProcessoDatajud({
    numeroProcesso: '0000123-93.2099.8.26.9001',
    tribunal: 'TJ-SP',
    movimentos: [],
  });
  assert.equal(aliasTrib.tribunal, 'TJSP');
  assert.equal(aliasTrib.tribunalInformadoDatajud, 'TJ-SP');
  assert.equal(aliasTrib.divergenciaTribunal, false);

  // B01: URL canonica com host maiusculo e porta :443
  assert.equal(
    validarRequisicaoSomenteLeituraDjen({ url: 'https://COMUNICAAPI.PJE.JUS.BR:443/api/v1/comunicacao?numeroOab=1&ufOab=SP' }),
    'https://comunicaapi.pje.jus.br/api/v1/comunicacao?numeroOab=1&ufOab=SP',
  );

  // B04 e B05: CLI tribunais imprime todos e citacoes --texto "-h" nao dispara ajuda
  const cliTrib = runCli(['tribunais', '--esfera', 'ESTADUAL']);
  assert.equal(cliTrib.status, 0);
  const linhasTrib = cliTrib.stdout.trim().split(/\r?\n/);
  assert.equal(linhasTrib.length, 28);

  const cliDashH = runCli(['citacoes', '--texto', '-h', '--json']);
  assert.equal(cliDashH.status, 0);
  assert.equal(JSON.parse(cliDashH.stdout).totalCitacoes, 0);

  const cliHelp = runCli(['--help']);
  assert.ok(cliHelp.stdout.includes('--input arquivo.txt'));

  // B09: variantes tipograficas Lei n.º, Sumula 10 / STJ, Tema 123 / STF
  const vars = normalizarCitacoesLegais('Lei n.º 9.514/97, Súmula 10 / STJ e Tema 123 / STF.');
  assert.equal(vars.totalCitacoes, 3);
  assert.equal(vars.totalComAnomalia, 0);
  assert.deepEqual(vars.citacoes.map((c) => c.normalizada), ['Lei 9514/1997', 'Sumula 10/STJ', 'Tema 123/STF']);
});
