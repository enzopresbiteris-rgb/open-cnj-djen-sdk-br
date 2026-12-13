#!/usr/bin/env node
import {
  calcularDigitoVerificadorCnj,
  listarTribunaisBrasil,
  rotearCnj,
} from '../src/cnj.mjs';

const dvTrf6 = calcularDigitoVerificadorCnj({ sequencial: '0000042', ano: '2099', j: '4', tr: '06', unidadeOrigem: '3800' });
const cnjTjsp = '0000123-93.2099.8.26.9001';
const cnjTrf6 = `0000042-${dvTrf6}.2099.4.06.3800`;

console.log(JSON.stringify({
  totalTribunaisCatalogados: listarTribunaisBrasil().length,
  totalTribunaisSupervisaoCnj: listarTribunaisBrasil({ apenasSupervisaoCnj: true }).length,
  rotaTjsp: rotearCnj(cnjTjsp),
  rotaTrf6: rotearCnj(cnjTrf6),
}, null, 2));
