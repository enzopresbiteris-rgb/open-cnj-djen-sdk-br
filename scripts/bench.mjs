#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import {
  TRIBUNAIS_BRASIL,
  analisarProcessoDatajud,
  calcularDigitoVerificadorCnj,
  construirUrlConsultaDjenOab,
  normalizarCitacoesLegais,
  parsearEDeduplicarComunicacoesDjen,
  rotearCnj,
  validarCnjRes65,
} from '../src/index.mjs';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function parseArgs(argv) {
  let iterations = 1000;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--iterations') {
      const raw = argv[i + 1];
      if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
        throw new RangeError('--iterations deve ser inteiro entre 5 e 100000.');
      }
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 5 || parsed > 100_000) {
        throw new RangeError('--iterations deve ser inteiro entre 5 e 100000.');
      }
      iterations = parsed;
      i += 1;
    } else {
      throw new RangeError('Argumento nao reconhecido para o benchmark.');
    }
  }
  return { iterations, json };
}

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function benchSync(name, fn, iterations, warmup = 25) {
  for (let i = 0; i < warmup; i += 1) fn();
  const samples = new Array(iterations);
  const t0 = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    fn();
    samples[i] = performance.now() - start;
  }
  const totalMs = performance.now() - t0;
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const opsPerSec = totalMs > 0 ? (sorted.length / totalMs) * 1000 : 0;
  return {
    name,
    iterations: sorted.length,
    totalMs: round(totalMs, 3),
    opsPerSec: Math.round(opsPerSec),
    meanMs: round(sum / sorted.length, 4),
    p50Ms: round(percentile(sorted, 50), 4),
    p95Ms: round(percentile(sorted, 95), 4),
    p99Ms: round(percentile(sorted, 99), 4),
  };
}

function main() {
  const { iterations, json } = parseArgs(process.argv.slice(2));
  const syntheticCnj = ['0000123', '93'].join('-') + '.' + ['2099', '8', '26', '9001'].join('.');
  const cnjsTodos92 = TRIBUNAIS_BRASIL.map((trib, idx) => {
    const seq = String(idx + 1).padStart(7, '0');
    const origem = trib.esfera === 'SUPERIOR' ? '0000' : '0001';
    const dv = calcularDigitoVerificadorCnj({
      sequencial: seq,
      ano: '2099',
      j: trib.j,
      tr: trib.tr,
      unidadeOrigem: origem,
    });
    return `${seq}-${dv}.2099.${trib.j}.${trib.tr}.${origem}`;
  });
  let cursor92 = 0;

  const djenBatch = {
    items: Array.from({ length: 20 }, (_, i) => ({
      id: 1000 + (i % 15),
      siglaTribunal: 'TJSP',
      numero_processo: syntheticCnj,
      data_disponibilizacao: '2099-03-05',
      tipoComunicacao: 'Intimacao',
      texto: `<p>Intimacao sintetica numero ${i % 15} com prazo de 15 dias para manifestacao.</p>`,
    })),
  };
  const datajudSample = {
    _source: {
      numeroProcesso: syntheticCnj,
      classe: { nome: 'Execucao de Titulo Extrajudicial' },
      movimentos: [
        { codigo: 11382, nome: 'Bloqueio SISBAJUD efetivado', dataHora: '2099-03-01T10:00:00Z' },
        { codigo: 12264, nome: 'Intimacao eletronica prazo de 15 dias', dataHora: '2099-03-02T11:00:00Z' },
        { codigo: 970, nome: 'Audiencia de conciliacao designada', dataHora: '2099-03-05T14:00:00Z' },
        { codigo: 785, nome: 'Concedida a liminar em tutela de urgencia', dataHora: '2099-03-07T09:00:00Z' },
        { codigo: 219, nome: 'Julgado procedente o pedido', dataHora: '2099-03-10T16:00:00Z' },
        { codigo: 60, nome: 'Expedicao de documento', complementosTabelados: [{ nome: 'tipo_de_documento', descricao: 'Alvara de levantamento' }], dataHora: '2099-03-20T15:00:00Z' },
        { codigo: 848, nome: 'Transito em julgado', dataHora: '2099-04-01T08:00:00Z' },
      ],
    },
  };
  const textoCitacoes = [
    'Nos termos do art. 219 do CPC, art. 1.022 do CPC, art. 121-A do CP, art. 5o, II, da CF,',
    'Decreto-Lei 2.848/1940, Lei 14.905/2024, LC 214/2025, Sumula 479/STJ, Sumula Vinculante 10,',
    `Tema 1.285/STJ, Resolucao CNJ 65/2008, Provimento CFOAB 205/2021, autos ${syntheticCnj} e alerta art. 9.999 do CPC.`,
  ].join(' ');

  const results = [
    benchSync('validar_cnj_res65', () => validarCnjRes65(syntheticCnj), iterations),
    benchSync('rotear_cnj_92_tribunais', () => {
      const numero = cnjsTodos92[cursor92 % cnjsTodos92.length];
      cursor92 += 1;
      return rotearCnj(numero);
    }, iterations),
    benchSync(
      'construir_url_djen_somente_leitura',
      () => construirUrlConsultaDjenOab({
        numeroOab: '000000',
        ufOab: 'SP',
        dataDisponibilizacaoInicio: '2099-03-01',
        dataDisponibilizacaoFim: '2099-03-07',
        siglaTribunal: 'TJSP',
      }),
      iterations,
    ),
    benchSync('parsear_deduplicar_djen_20_itens', () => parsearEDeduplicarComunicacoesDjen(djenBatch), iterations),
    benchSync('analisar_processo_datajud_7_movs', () => analisarProcessoDatajud(datajudSample), iterations),
    benchSync('normalizar_citacoes_anti_alucinacao', () => normalizarCitacoesLegais(textoCitacoes), iterations),
  ];

  const cpus = os.cpus();
  const report = {
    package: manifest.name,
    version: manifest.version,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuModel: cpus[0]?.model?.trim() || 'unknown',
      cpuCores: cpus.length,
      memoryGiB: Math.round(os.totalmem() / (1024 ** 3)),
    },
    results,
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`${report.package}@${report.version} | Node ${report.environment.node} | ${report.environment.platform}/${report.environment.arch}`);
  console.log('| Operacao | Iteracoes | Ops/s | Media (ms) | p50 (ms) | p95 (ms) | p99 (ms) |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const row of results) {
    console.log(
      `| ${row.name} | ${row.iterations} | ${row.opsPerSec} | ${row.meanMs} | ${row.p50Ms} | ${row.p95Ms} | ${row.p99Ms} |`,
    );
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof RangeError ? err.message : 'Falha ao executar benchmark.');
  process.exitCode = 2;
}
