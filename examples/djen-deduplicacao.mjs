#!/usr/bin/env node
import {
  construirUrlConsultaDjenOab,
  parsearEDeduplicarComunicacoesDjen,
} from '../src/djen.mjs';

const url = construirUrlConsultaDjenOab({
  numeroOab: '000000',
  ufOab: 'SP',
  dataDisponibilizacaoInicio: '2099-03-01',
  dataDisponibilizacaoFim: '2099-03-07',
  siglaTribunal: 'TJSP',
});

const amostraSintetica = {
  items: [
    {
      id: '9001',
      siglaTribunal: 'TJSP',
      numero_processo: '0000123-93.2099.8.26.9001',
      data_disponibilizacao: '2099-03-05',
      tipoComunicacao: 'Intimacao',
      nomeClasse: 'Procedimento Comum Civel',
      nomeOrgao: '1a Vara Civel Sintetica',
      texto: '<p>Fica intimada a parte para manifestacao no <b>prazo de 15 dias</b> uteis.</p>',
    },
    {
      id: '9001',
      siglaTribunal: 'TJSP',
      numero_processo: '0000123-93.2099.8.26.9001',
      data_disponibilizacao: '2099-03-05',
      tipoComunicacao: 'Intimacao',
      nomeClasse: 'Procedimento Comum Civel',
      nomeOrgao: '1a Vara Civel Sintetica',
      texto: '<p>Fica intimada a parte para manifestacao no <b>prazo de 15 dias</b> uteis.</p>',
    },
  ],
};

console.log(JSON.stringify({
  urlSomenteLeitura: url,
  resultadoParse: parsearEDeduplicarComunicacoesDjen(amostraSintetica),
}, null, 2));
