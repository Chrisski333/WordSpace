// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 PAD Office contributors
//
// Numbers as words and ordinals for the list formats of Word ("One", "First", "1st") in the seven
// languages of WordSpace. cardinal(n, lang), ordinalText(n, lang) and ordinal(n, lang) return
// null for numbers they cannot write (then the caller uses digits).

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// ---------------------------------------------------------------------------
// English
// ---------------------------------------------------------------------------

const EN_ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function enCardinal(n) {
  if (n === 0) return 'zero';
  const parts = [];
  if (n >= 1000) {
    parts.push(enCardinal(Math.floor(n / 1000)) + ' thousand');
    n %= 1000;
  }
  if (n >= 100) {
    parts.push(EN_ONES[Math.floor(n / 100)] + ' hundred');
    n %= 100;
  }
  if (n >= 20) parts.push(EN_TENS[Math.floor(n / 10)] + (n % 10 ? '-' + EN_ONES[n % 10] : ''));
  else if (n > 0) parts.push(EN_ONES[n]);
  return parts.join(' ');
}

const EN_ORD = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };

function enOrdinalText(n) {
  const words = enCardinal(n);
  return words.replace(/([a-z]+)$/, (w) => EN_ORD[w] || (w.endsWith('y') ? w.slice(0, -1) + 'ieth' : w + 'th'));
}

function enOrdinal(n) {
  const t = n % 100;
  const s = t >= 11 && t <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return `${n}${s}`;
}

// ---------------------------------------------------------------------------
// German
// ---------------------------------------------------------------------------

const DE_ONES = ['', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf',
  'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn'];
const DE_TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'];

function deBelow100(n, final) {
  if (n < 20) return n === 1 && !final ? 'ein' : DE_ONES[n];
  const one = n % 10;
  return (one ? (one === 1 ? 'ein' : DE_ONES[one]) + 'und' : '') + DE_TENS[Math.floor(n / 10)];
}

function deCardinal(n) {
  if (n === 0) return 'null';
  let s = '';
  if (n >= 1000) {
    const th = Math.floor(n / 1000);
    s += (th === 1 ? 'ein' : deCardinalPart(th)) + 'tausend';
    n %= 1000;
  }
  return s + deCardinalPart(n, true);
}

function deCardinalPart(n, final = false) {
  let s = '';
  if (n >= 100) {
    const h = Math.floor(n / 100);
    s += (h === 1 ? 'ein' : DE_ONES[h]) + 'hundert';
    n %= 100;
  }
  if (n) s += deBelow100(n, final);
  return s;
}

function deOrdinalText(n) {
  const words = deCardinal(n);
  if (n % 100 >= 20 || (n >= 100 && n % 100 === 0) || n >= 1000 && n % 1000 === 0) return words + 'ste';
  const irregular = { eins: 'erste', drei: 'dritte', sieben: 'siebte', acht: 'achte' };
  for (const [end, ord] of Object.entries(irregular)) {
    if (words.endsWith(end)) return words.slice(0, -end.length) + ord;
  }
  return words + 'te';
}

// ---------------------------------------------------------------------------
// French
// ---------------------------------------------------------------------------

const FR_ONES = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze',
  'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
const FR_TENS = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];

function frBelow100(n, final) {
  if (n < 20) return FR_ONES[n];
  const ten = Math.floor(n / 10);
  let rest = n % 10;
  if (ten === 7 || ten === 9) rest += 10;
  const base = FR_TENS[ten];
  if (!rest) return ten === 8 && final ? 'quatre-vingts' : base;
  if (rest === 1 && ten !== 8 && ten !== 9) return `${base} et un`;
  if (rest === 11 && ten === 7) return `${base} et onze`;
  return `${base}-${FR_ONES[rest]}`;
}

function frCardinal(n, final = true) {
  if (n === 0) return 'zéro';
  const parts = [];
  if (n >= 1000) {
    const th = Math.floor(n / 1000);
    parts.push(th === 1 ? 'mille' : `${frCardinal(th, false)} mille`);
    n %= 1000;
  }
  if (n >= 100) {
    const h = Math.floor(n / 100);
    const rest = n % 100;
    parts.push(h === 1 ? 'cent' : `${FR_ONES[h]} cent${!rest && final ? 's' : ''}`);
    n = rest;
  }
  if (n) parts.push(frBelow100(n, final));
  return parts.join(' ');
}

function frOrdinalText(n) {
  if (n === 1) return 'premier';
  let w = frCardinal(n);
  if (w.endsWith('cents') || w.endsWith('vingts')) w = w.slice(0, -1);
  if (w.endsWith('cinq')) return w + 'uième';
  if (w.endsWith('neuf')) return w.slice(0, -1) + 'vième';
  if (w.endsWith('e')) w = w.slice(0, -1);
  return w + 'ième';
}

// ---------------------------------------------------------------------------
// Italian
// ---------------------------------------------------------------------------

const IT_ONES = ['', 'uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci', 'undici', 'dodici',
  'tredici', 'quattordici', 'quindici', 'sedici', 'diciassette', 'diciotto', 'diciannove'];
const IT_TENS = ['', '', 'venti', 'trenta', 'quaranta', 'cinquanta', 'sessanta', 'settanta', 'ottanta', 'novanta'];

function itBelow100(n) {
  if (n < 20) return IT_ONES[n];
  const one = n % 10;
  let tens = IT_TENS[Math.floor(n / 10)];
  if (one === 1 || one === 8) tens = tens.slice(0, -1);
  return tens + (one === 3 ? 'tré' : IT_ONES[one]);
}

function itCardinal(n) {
  if (n === 0) return 'zero';
  let s = '';
  if (n >= 1000) {
    const th = Math.floor(n / 1000);
    s += th === 1 ? 'mille' : itCardinal(th) + 'mila';
    n %= 1000;
  }
  if (n >= 100) {
    const h = Math.floor(n / 100);
    s += (h === 1 ? '' : IT_ONES[h]) + 'cento';
    n %= 100;
    if (Math.floor(n / 10) === 8) s = s.slice(0, -1);
  }
  if (n) s += itBelow100(n);
  return s;
}

const IT_ORD = ['', 'primo', 'secondo', 'terzo', 'quarto', 'quinto', 'sesto', 'settimo', 'ottavo', 'nono', 'decimo'];

function itOrdinalText(n) {
  if (n <= 10) return IT_ORD[n];
  let w = itCardinal(n).replace(/tré$/, 'tre');
  if (w.endsWith('tre') || w.endsWith('sei')) return w + 'esimo';
  w = w.replace(/[aeiou]$/, '');
  return w + 'esimo';
}

// ---------------------------------------------------------------------------
// Dutch
// ---------------------------------------------------------------------------

const NL_ONES = ['', 'een', 'twee', 'drie', 'vier', 'vijf', 'zes', 'zeven', 'acht', 'negen', 'tien', 'elf', 'twaalf',
  'dertien', 'veertien', 'vijftien', 'zestien', 'zeventien', 'achttien', 'negentien'];
const NL_TENS = ['', '', 'twintig', 'dertig', 'veertig', 'vijftig', 'zestig', 'zeventig', 'tachtig', 'negentig'];

function nlBelow100(n) {
  if (n < 20) return NL_ONES[n];
  const one = n % 10;
  if (!one) return NL_TENS[Math.floor(n / 10)];
  const ones = NL_ONES[one];
  return ones + (/[e]$/.test(ones) ? 'ën' : 'en') + NL_TENS[Math.floor(n / 10)];
}

function nlCardinal(n) {
  if (n === 0) return 'nul';
  let s = '';
  if (n >= 1000) {
    const th = Math.floor(n / 1000);
    s += (th === 1 ? '' : nlCardinal(th)) + 'duizend';
    n %= 1000;
  }
  if (n >= 100) {
    const h = Math.floor(n / 100);
    s += (h === 1 ? '' : NL_ONES[h]) + 'honderd';
    n %= 100;
  }
  if (n) s += nlBelow100(n);
  return s;
}

function nlOrdinalText(n) {
  const w = nlCardinal(n);
  const last = n % 100;
  if (n >= 20 && (last === 0 || last >= 20)) return w + 'ste';
  if (last === 1 && n < 100) return w.replace(/een$/, 'eerste');
  if (w.endsWith('een')) return w.slice(0, -3) + 'eerste';
  if (w.endsWith('drie')) return w.slice(0, -4) + 'derde';
  if (w.endsWith('acht')) return w + 'ste';
  return w + 'de';
}

// ---------------------------------------------------------------------------
// Portuguese (Portugal) and Spanish
// ---------------------------------------------------------------------------

const PT_ONES = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze',
  'treze', 'catorze', 'quinze', 'dezasseis', 'dezassete', 'dezoito', 'dezanove'];
const PT_TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const PT_HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];

function ptCardinal(n) {
  if (n === 0) return 'zero';
  const parts = [];
  if (n >= 1000) {
    const th = Math.floor(n / 1000);
    parts.push(th === 1 ? 'mil' : `${ptCardinal(th)} mil`);
    n %= 1000;
    if (n && (n < 100 || n % 100 === 0)) parts.push('e');
  }
  if (n >= 100) {
    const h = Math.floor(n / 100);
    n %= 100;
    parts.push(h === 1 && !n ? 'cem' : PT_HUNDREDS[h]);
    if (n) parts.push('e');
  }
  if (n >= 20) parts.push(PT_TENS[Math.floor(n / 10)] + (n % 10 ? ` e ${PT_ONES[n % 10]}` : ''));
  else if (n) parts.push(PT_ONES[n]);
  return parts.join(' ');
}

const PT_ORD_ONES = ['', 'primeiro', 'segundo', 'terceiro', 'quarto', 'quinto', 'sexto', 'sétimo', 'oitavo', 'nono'];
const PT_ORD_TENS = ['', 'décimo', 'vigésimo', 'trigésimo', 'quadragésimo', 'quinquagésimo', 'sexagésimo', 'septuagésimo', 'octogésimo', 'nonagésimo'];
const PT_ORD_HUNDREDS = ['', 'centésimo', 'ducentésimo', 'trecentésimo', 'quadringentésimo', 'quingentésimo', 'sexcentésimo',
  'septingentésimo', 'octingentésimo', 'nongentésimo'];

function ptOrdinalText(n) {
  if (n >= 1000) return null;
  return [PT_ORD_HUNDREDS[Math.floor(n / 100)], PT_ORD_TENS[Math.floor(n / 10) % 10], PT_ORD_ONES[n % 10]].filter(Boolean).join(' ');
}

const ES_ONES = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce',
  'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós',
  'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const ES_TENS = ['', '', 'veinte', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const ES_HUNDREDS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

function esCardinal(n) {
  if (n === 0) return 'cero';
  const parts = [];
  if (n >= 1000) {
    const th = Math.floor(n / 1000);
    parts.push(th === 1 ? 'mil' : `${esCardinal(th).replace(/uno$/, 'ún')} mil`);
    n %= 1000;
  }
  if (n >= 100) {
    const h = Math.floor(n / 100);
    n %= 100;
    parts.push(h === 1 && !n ? 'cien' : ES_HUNDREDS[h]);
  }
  if (n >= 30) parts.push(ES_TENS[Math.floor(n / 10)] + (n % 10 ? ` y ${ES_ONES[n % 10]}` : ''));
  else if (n) parts.push(ES_ONES[n]);
  return parts.join(' ');
}

const ES_ORD_ONES = ['', 'primero', 'segundo', 'tercero', 'cuarto', 'quinto', 'sexto', 'séptimo', 'octavo', 'noveno'];
const ES_ORD_TENS = ['', 'décimo', 'vigésimo', 'trigésimo', 'cuadragésimo', 'quincuagésimo', 'sexagésimo', 'septuagésimo', 'octogésimo', 'nonagésimo'];
const ES_ORD_HUNDREDS = ['', 'centésimo', 'ducentésimo', 'tricentésimo', 'cuadringentésimo', 'quingentésimo', 'sexcentésimo',
  'septingentésimo', 'octingentésimo', 'noningentésimo'];

function esOrdinalText(n) {
  if (n >= 1000) return null;
  const below = n % 100;
  if (below === 11) return [ES_ORD_HUNDREDS[Math.floor(n / 100)], 'undécimo'].filter(Boolean).join(' ');
  if (below === 12) return [ES_ORD_HUNDREDS[Math.floor(n / 100)], 'duodécimo'].filter(Boolean).join(' ');
  const tens = ES_ORD_TENS[Math.floor(n / 10) % 10];
  const ones = ES_ORD_ONES[n % 10];
  const low = tens === 'décimo' && ones ? `decimo${ones}` : [tens, ones].filter(Boolean).join(' ');
  return [ES_ORD_HUNDREDS[Math.floor(n / 100)], low].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------

const LANGS = {
  en: { cardinal: enCardinal, ordinalText: enOrdinalText, ordinal: enOrdinal },
  de: { cardinal: deCardinal, ordinalText: deOrdinalText, ordinal: (n) => `${n}.` },
  fr: { cardinal: frCardinal, ordinalText: frOrdinalText, ordinal: (n) => (n === 1 ? '1er' : `${n}e`) },
  it: { cardinal: itCardinal, ordinalText: itOrdinalText, ordinal: (n) => `${n}º` },
  nl: { cardinal: nlCardinal, ordinalText: nlOrdinalText, ordinal: (n) => `${n}e` },
  pt: { cardinal: ptCardinal, ordinalText: ptOrdinalText, ordinal: (n) => `${n}º` },
  es: { cardinal: esCardinal, ordinalText: esOrdinalText, ordinal: (n) => `${n}º` },
};

function table(lang) {
  return LANGS[String(lang || 'en').slice(0, 2).toLowerCase()] || LANGS.en;
}

// Word writes numbers up to 19999 as words; beyond that (and below 0) it uses digits.
const inRange = (n) => Number.isInteger(n) && n >= 0 && n <= 19999;

export function cardinalText(n, lang) {
  return inRange(n) ? cap(table(lang).cardinal(n)) : null;
}

export function ordinalText(n, lang) {
  if (!inRange(n) || n === 0) return null;
  const s = table(lang).ordinalText(n);
  return s ? cap(s) : null;
}

export function ordinal(n, lang) {
  return Number.isInteger(n) && n >= 0 ? table(lang).ordinal(n) : null;
}
