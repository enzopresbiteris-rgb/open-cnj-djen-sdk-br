import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DJEN_PUBLIC_ENDPOINT,
  DjenCircuitOpenError,
  DjenPublicClient,
  DjenReadOnlyViolationError,
  DjenRetryBudgetExceededError,
  construirUrlConsultaDjenOab,
  limparHtmlLinear,
  parsearEDeduplicarComunicacoesDjen,
  validarRequisicaoSomenteLeituraDjen,
} from '../src/djen.mjs';

test('construirUrlConsultaDjenOab monta URL publica HTTPS somente leitura com filtros validados', () => {
  const url = construirUrlConsultaDjenOab({
    numeroOab: '000.000',
    ufOab: 'sp',
    dataDisponibilizacaoInicio: '2099-03-01',
    dataDisponibilizacaoFim: '2099-03-10',
    siglaTribunal: 'tj-sp',
    pagina: 2,
    itensPorPagina: 50,
  });
  assert.ok(url.startsWith(`${DJEN_PUBLIC_ENDPOINT}?`));
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('numeroOab'), '000000');
  assert.equal(parsed.searchParams.get('ufOab'), 'SP');
  assert.equal(parsed.searchParams.get('siglaTribunal'), 'TJSP');
  assert.equal(parsed.searchParams.get('pagina'), '2');
  assert.equal(parsed.searchParams.get('itensPorPagina'), '50');
});

for (const [label, opts] of [
  ['metodo POST', { url: DJEN_PUBLIC_ENDPOINT, method: 'POST' }],
  ['metodo PUT', { url: DJEN_PUBLIC_ENDPOINT, method: 'PUT' }],
  ['metodo DELETE', { url: DJEN_PUBLIC_ENDPOINT, method: 'DELETE' }],
  ['protocolo HTTP inseguro', { url: 'http://comunicaapi.pje.jus.br/api/v1/comunicacao', method: 'GET' }],
  ['host fora da allowlist', { url: 'https://pje.tjsp.jus.br/api/v1/comunicacao', method: 'GET' }],
  ['porta nao padrao', { url: 'https://comunicaapi.pje.jus.br:8443/api/v1/comunicacao', method: 'GET' }],
  ['credencial na URL', { url: ['https://', 'demo', ':', 'token', '@comunicaapi.pje.jus.br/api/v1/comunicacao'].join(''), method: 'GET' }],
  ['path ciencia indevida', { url: 'https://comunicaapi.pje.jus.br/api/v1/comunicacao/ciencia', method: 'GET' }],
  ['query confirmar leitura', { url: 'https://comunicaapi.pje.jus.br/api/v1/comunicacao?confirmarLeitura=true', method: 'GET' }],
  ['query proibida percent-encoded', { url: 'https://comunicaapi.pje.jus.br/api/v1/comunicacao?registrar%5Fciencia=1', method: 'GET' }],
  ['parametro desconhecido', { url: 'https://comunicaapi.pje.jus.br/api/v1/comunicacao?numeroOab=1&debug=1', method: 'GET' }],
  ['parametro duplicado', { url: 'https://comunicaapi.pje.jus.br/api/v1/comunicacao?numeroOab=1&numeroOab=2', method: 'GET' }],
  ['fragmento URL', { url: 'https://comunicaapi.pje.jus.br/api/v1/comunicacao?numeroOab=1#ciencia', method: 'GET' }],
  ['path traversal codificado', { url: 'https://comunicaapi.pje.jus.br/api/v1/%2e%2e/comunicacao', method: 'GET' }],
  ['header Authorization objeto', { url: DJEN_PUBLIC_ENDPOINT, method: 'GET', headers: { Authorization: 'Bearer token' } }],
  ['header Authorization em Headers', { url: DJEN_PUBLIC_ENDPOINT, method: 'GET', headers: new Headers({ Authorization: 'Bearer token' }) }],
  ['header Cookie em lista de pares', { url: DJEN_PUBLIC_ENDPOINT, method: 'GET', headers: [['Cookie', 'JSESSIONID=abc']] }],
  ['header fora da allowlist', { url: DJEN_PUBLIC_ENDPOINT, method: 'GET', headers: { 'X-Custom-Session': '1' } }],
  ['CRLF injection', { url: `${DJEN_PUBLIC_ENDPOINT}\r\nX-Test: 1`, method: 'GET' }],
]) {
  test(`Guarda contra ciencia indevida bloqueia ${label}`, () => {
    assert.throws(() => validarRequisicaoSomenteLeituraDjen(opts), DjenReadOnlyViolationError);
  });
}

for (const [label, opts] of [
  ['numeroOab vazio', { numeroOab: '', ufOab: 'SP' }],
  ['numeroOab com letras', { numeroOab: '12a45', ufOab: 'SP' }],
  ['ufOab invalida', { numeroOab: '12345', ufOab: 'XX' }],
  ['apenas data inicio', { numeroOab: '12345', ufOab: 'SP', dataDisponibilizacaoInicio: '2099-03-01' }],
  ['data fim anterior', { numeroOab: '12345', ufOab: 'SP', dataDisponibilizacaoInicio: '2099-03-10', dataDisponibilizacaoFim: '2099-03-01' }],
  ['intervalo acima de 90 dias', { numeroOab: '12345', ufOab: 'SP', dataDisponibilizacaoInicio: '2099-01-01', dataDisponibilizacaoFim: '2099-06-01' }],
  ['tribunal desconhecido', { numeroOab: '12345', ufOab: 'SP', siglaTribunal: 'TRF9' }],
  ['pagina zero', { numeroOab: '12345', ufOab: 'SP', pagina: 0 }],
  ['itensPorPagina > 100', { numeroOab: '12345', ufOab: 'SP', itensPorPagina: 101 }],
]) {
  test(`construirUrlConsultaDjenOab rejeita ${label}`, () => {
    assert.throws(() => construirUrlConsultaDjenOab(opts), RangeError);
  });
}

test('limparHtmlLinear remove tags e decodifica entidades em tempo linear', () => {
  const limpo = limparHtmlLinear('<div><p>Intimacao&nbsp;&amp;&nbsp;<b>prazo de 15 dias</b></p></div>');
  assert.equal(limpo, 'Intimacao & prazo de 15 dias');
  const t0 = performance.now();
  const adversarial = '<'.repeat(50_000) + 'ok';
  const out = limparHtmlLinear(adversarial);
  assert.ok(performance.now() - t0 < 200);
  assert.equal(out, adversarial);
});

test('parsearEDeduplicarComunicacoesDjen deduplica exatos e preserva conflitos de ID ou divergencia apos 500 chars (A04)', () => {
  const prefixoLongo = 'Cabecalho padrao de publicacao judicial '.repeat(16);
  const semIdA = {
    siglaTribunal: 'TRF3',
    numero_processo: '0000123-93.2099.8.26.9001',
    data_disponibilizacao: '2099-03-06',
    tipoComunicacao: 'Intimacao',
    nomeOrgao: '1a Vara Federal',
    texto: `${prefixoLongo} Manifeste-se no prazo de 5 dias.`,
  };
  const semIdB = {
    ...semIdA,
    texto: `${prefixoLongo} Manifeste-se no prazo de 15 dias.`,
  };

  const resOrdemAB = parsearEDeduplicarComunicacoesDjen({ items: [semIdA, semIdB] });
  const resOrdemBA = parsearEDeduplicarComunicacoesDjen({ items: [semIdB, semIdA] });
  assert.equal(resOrdemAB.totalUnico, 2);
  assert.equal(resOrdemBA.totalUnico, 2);
  assert.equal(resOrdemAB.duplicatasRemovidas, 0);

  const payloadId = {
    items: [
      { id: '101', siglaTribunal: 'TJ-SP', numero_processo: '0000123-93.2099.8.26.9001', texto: '<p>Prazo de 15 dias.</p>' },
      { id: '101', siglaTribunal: 'TJSP', numero_processo: '0000123-93.2099.8.26.9001', texto: '<p>Prazo de 15 dias.</p>' },
      { id: '101', siglaTribunal: 'TJSP', numero_processo: '0000123-93.2099.8.26.9001', texto: '<p>Versao retificada prazo de 5 dias.</p>' },
    ],
  };
  const resId = parsearEDeduplicarComunicacoesDjen(payloadId);
  assert.equal(resId.totalBruto, 3);
  assert.equal(resId.duplicatasRemovidas, 1);
  assert.equal(resId.totalUnico, 2);
  assert.equal(resId.conflitosIdDetectados, 1);
  assert.equal(resId.comunicacoes[0].conflitoIdDetectado, true);
  assert.equal(resId.comunicacoes[1].conflitoIdDetectado, true);
  assert.ok(resId.comunicacoes[1].chaveDeduplicacao.includes(':rev:'));
});

test('parsearEDeduplicarComunicacoesDjen preserva paridade de emojis e rejeita IDs numericos inseguros (B03)', () => {
  const textoEmoji = `${'\u{1F4C4}'.repeat(405)} fim`;
  const res = parsearEDeduplicarComunicacoesDjen([{ id: '9007199254740993', siglaTribunal: 'TJSP', texto: textoEmoji }]);
  assert.equal([...res.comunicacoes[0].resumoTexto].length, 400);
  assert.equal(res.comunicacoes[0].idPublico, '9007199254740993');

  assert.throws(
    () => parsearEDeduplicarComunicacoesDjen([{ id: 9007199254740992, siglaTribunal: 'TJSP', texto: 'x' }]),
    RangeError,
  );
});

test('DjenPublicClient rejeita parametros numericos NaN/Infinity/invalidos (A03)', () => {
  for (const bad of [
    { maxResponseBytes: Number.NaN },
    { maxResponseBytes: Number.POSITIVE_INFINITY },
    { timeoutMs: Number.NaN },
    { maxRetries: -1 },
    { failureThreshold: 0 },
  ]) {
    assert.throws(() => new DjenPublicClient(bad), RangeError);
  }
});

test('DjenPublicClient interrompe streaming acima de maxResponseBytes sem materializar o restante e aplica timeout no corpo (A03)', async () => {
  let chunksProduzidos = 0;
  let cancelado = false;
  const streamGrande = new ReadableStream({
    pull(controller) {
      chunksProduzidos += 1;
      controller.enqueue(new Uint8Array(512).fill(65));
      if (chunksProduzidos >= 100) controller.close();
    },
    cancel() {
      cancelado = true;
    },
  });

  const clientStream = new DjenPublicClient({
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: streamGrande,
    }),
    sleepImpl: async () => {},
    maxRetries: 0,
    maxResponseBytes: 1024,
  });

  await assert.rejects(() => clientStream.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), RangeError);
  assert.equal(cancelado, true);
  assert.ok(chunksProduzidos <= 5, `Esperava corte imediato, produziu ${chunksProduzidos} chunks`);

  // Timeout ativo durante leitura lenta do corpo (nao somente nos cabecalhos)
  let bodySlowCanceled = false;
  const slowStream = new ReadableStream({
    pull() {
      return new Promise(() => {});
    },
    cancel() {
      bodySlowCanceled = true;
    },
  });
  const clientSlow = new DjenPublicClient({
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: slowStream,
    }),
    sleepImpl: async () => {},
    maxRetries: 0,
    timeoutMs: 60,
  });
  const t0 = Date.now();
  await assert.rejects(() => clientSlow.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), /Tempo limite/);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(bodySlowCanceled, true);

  // Resposta rejeitada antecipadamente (404) cancela corpo explicitamente
  let body404Canceled = false;
  const client404Body = new DjenPublicClient({
    fetchImpl: async () => ({
      status: 404,
      ok: false,
      headers: new Headers(),
      body: new ReadableStream({
        start(c) { c.enqueue(new Uint8Array([123, 125])); },
        cancel() { body404Canceled = true; },
      }),
    }),
    sleepImpl: async () => {},
    maxRetries: 0,
  });
  await assert.rejects(() => client404Body.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }), /HTTP 404/);
  assert.equal(body404Canceled, true);
});

test('DjenPublicClient aplica Retry-After RFC 9110 (segundos e HTTP-date) e aborta se exceder orcamento (M07)', async () => {
  const now = Date.UTC(2099, 2, 1, 12, 0, 0);
  const sleeps = [];
  let calls = 0;
  const fakeFetch = async () => {
    calls += 1;
    if (calls === 1) {
      // HTTP-date 3 segundos no futuro
      return { status: 429, ok: false, headers: new Headers({ 'retry-after': 'Sun, 01 Mar 2099 12:00:03 GMT' }), text: async () => '' };
    }
    if (calls === 2) {
      // Prefixo invalido ignorado -> backoff progressivo (attempt=1 -> 200ms)
      return { status: 503, ok: false, headers: new Headers({ 'retry-after': '120abc' }), text: async () => '' };
    }
    return {
      status: 200,
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({ items: [{ id: '1', siglaTribunal: 'TJSP', texto: 'Ok' }] }),
    };
  };

  const client = new DjenPublicClient({
    fetchImpl: fakeFetch,
    sleepImpl: async (ms) => { sleeps.push(ms); },
    clockImpl: () => now,
    maxRetries: 3,
    baseDelayMs: 100,
    maxDelayMs: 5000,
  });

  const out = await client.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' });
  assert.equal(out.tentativas, 3);
  assert.deepEqual(sleeps, [3000, 200]);

  // Retry-After de 120s com maxDelayMs=5000 aborta sem truncar para 5s
  const clientBudget = new DjenPublicClient({
    fetchImpl: async () => ({ status: 429, ok: false, headers: new Headers({ 'retry-after': '120' }), text: async () => '' }),
    sleepImpl: async () => { throw new Error('Nao deveria aguardar acima do orcamento'); },
    clockImpl: () => now,
    maxRetries: 2,
    maxDelayMs: 5000,
  });
  await assert.rejects(
    () => clientBudget.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }),
    DjenRetryBudgetExceededError,
  );
});

test('Circuit breaker trata sondas half_open invalidas ({}, JSON malformado, 404, 503) reabrindo o circuito (A06)', async () => {
  for (const [label, probeResp] of [
    ['HTTP 200 payload {} invalido', { status: 200, ok: true, headers: new Headers(), text: async () => '{}' }],
    ['HTTP 200 JSON malformado', { status: 200, ok: true, headers: new Headers(), text: async () => '{broken' }],
    ['HTTP 404 na sonda', { status: 404, ok: false, headers: new Headers(), text: async () => '' }],
    ['HTTP 503 na sonda', { status: 503, ok: false, headers: new Headers(), text: async () => '' }],
  ]) {
    let now = 1000;
    let mode = 'fail';
    const client = new DjenPublicClient({
      fetchImpl: async () => (mode === 'fail'
        ? { status: 503, ok: false, headers: new Headers(), text: async () => '' }
        : probeResp),
      sleepImpl: async () => {},
      clockImpl: () => now,
      maxRetries: 0,
      failureThreshold: 1,
      cooldownMs: 5000,
    });

    await assert.rejects(() => client.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }));
    assert.equal(client.circuitState, 'open', label);

    now += 5000;
    assert.equal(client.circuitState, 'half_open', label);
    mode = 'probe';
    await assert.rejects(() => client.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }));
    assert.equal(client.circuitState, 'open', `Sonda deveria reabrir circuito em: ${label}`);
    await assert.rejects(
      () => client.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }),
      DjenCircuitOpenError,
      `Segunda sonda imediata deveria ser bloqueada em: ${label}`,
    );
  }
});

test('Circuit breaker bloqueia sonda concorrente e aborta retry de geracao obsoleta (M06)', async () => {
  let now = 1000;
  let releaseSleep;
  const sleepStarted = new Promise((resolve) => {
    releaseSleep = resolve;
  });
  let resumeSleep;
  const waitSleep = new Promise((resolve) => {
    resumeSleep = resolve;
  });

  let fetchCalls = 0;
  const client = new DjenPublicClient({
    fetchImpl: async () => {
      fetchCalls += 1;
      return { status: 503, ok: false, headers: new Headers(), text: async () => '' };
    },
    sleepImpl: async () => {
      releaseSleep();
      await waitSleep;
    },
    clockImpl: () => now,
    maxRetries: 2,
    failureThreshold: 1,
    cooldownMs: 5000,
  });

  // Chamada 1 entra em backoff apos 503
  const p1 = client.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' });
  await sleepStarted;
  // Forca abertura do circuito numa nova geracao enquanto p1 aguarda backoff
  client._recordFailure(client._generation);
  assert.equal(client.circuitState, 'open');

  resumeSleep();
  await assert.rejects(() => p1, DjenCircuitOpenError);
  assert.equal(fetchCalls, 1, 'Geracao obsoleta nao deveria executar novo fetch');

  // Concorrencia em half_open: segunda sonda simultanea bloqueada
  now += 5000;
  let releaseProbe;
  const probeClient = new DjenPublicClient({
    fetchImpl: async () => new Promise((resolve) => {
      releaseProbe = () => resolve({ status: 200, ok: true, headers: new Headers(), text: async () => '{"items":[]}' });
    }),
    sleepImpl: async () => {},
    clockImpl: () => now,
    maxRetries: 0,
    failureThreshold: 1,
    cooldownMs: 5000,
  });
  probeClient._recordFailure(probeClient._generation);
  now += 5000;

  const sonda1 = probeClient.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' });
  await assert.rejects(
    () => probeClient.consultarPorOab({ numeroOab: '000000', ufOab: 'SP' }),
    DjenCircuitOpenError,
  );
  releaseProbe();
  const ok = await sonda1;
  assert.equal(ok.circuitState, 'closed');
});
