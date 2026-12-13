#!/usr/bin/env node
import {
  analisarProcessoDatajud,
  normalizarCitacoesLegais,
} from '../src/datajud.mjs';

const processoSintetico = {
  _source: {
    numeroProcesso: '0000123-93.2099.8.26.9001',
    classe: { nome: 'Execucao de Titulo Extrajudicial' },
    movimentos: [
      { codigo: 11382, nome: 'Bloqueio de valores via SISBAJUD', dataHora: '2099-03-02T14:00:00Z' },
      { codigo: 12264, nome: 'Intimacao eletronica com prazo de 15 dias', dataHora: '2099-03-04T09:30:00Z' },
      { codigo: 219, nome: 'Julgado procedente o pedido', dataHora: '2099-03-10T16:15:00Z' },
      { codigo: 60, nome: 'Expedicao de documento', complementosTabelados: [{ nome: 'tipo_de_documento', descricao: 'Alvara de levantamento' }], dataHora: '2099-03-20T15:00:00Z' },
      { codigo: 848, nome: 'Transito em julgado certificado', dataHora: '2099-04-05T11:00:00Z' },
    ],
  },
};

const textoSintetico = [
  'Conforme art. 219 do CPC, art. 1.022 do CPC, art. 121-A do CP, art. 5o, II, da CF,',
  'Decreto-Lei 2.848/1940, Lei 9.514/97, Sumula 479/STJ e Tema 1.285/STJ.',
  'Verificar tambem referencia suspeita: art. 9.999 do CPC, Sumula Vinculante 10/STJ e Lei 12.345/2099.',
].join(' ');

console.log(JSON.stringify({
  analiseDatajud: analisarProcessoDatajud(processoSintetico),
  citacoesAntiAlucinacao: normalizarCitacoesLegais(textoSintetico, { anoReferencia: 2026 }),
}, null, 2));
