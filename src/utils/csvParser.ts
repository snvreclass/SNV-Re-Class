import Papa from 'papaparse';
import ExcelJS from 'exceljs';
import type { GenomicInputFormat, InputMode, VariantInputRow } from '../types';
import type { Language } from '../i18n';
import { UI_TRANSLATIONS } from '../locales/ui';

export interface TabularRow {
  id: string;
  gene: string;
  hgvs: string;
  transcript: string;
  proteinChange: string;
  clinvarId: string;
  genomicCompact: string;
  chrom: string;
  pos: string;
  ref: string;
  alt: string;
  extra: Record<string, string>;
}

export interface TabularDataset {
  coreColumnNames: string[];
  extraColumnNames: string[];
  rows: TabularRow[];
  warnings: string[];
  detectedMode?: InputMode;
  detectedGenomicFormat?: GenomicInputFormat;
}

const SAMPLE_VERDICT_LABELS: Record<
  Language,
  {
    p: string;
    lp: string;
    vus: string;
    lb: string;
    b: string;
    otherRisk: string;
    otherDrug: string;
    unc: string;
  }
> = {
  en: {
    p: 'Pathogenic',
    lp: 'Likely pathogenic',
    vus: 'VUS',
    lb: 'Likely benign',
    b: 'Benign',
    otherRisk: 'Risk factor',
    otherDrug: 'Drug response',
    unc: 'Unclassified',
  },
  de: {
    p: 'Pathogen',
    lp: 'Wahrscheinlich pathogen',
    vus: 'VUS',
    lb: 'Wahrscheinlich benigne',
    b: 'Benigne',
    otherRisk: 'Risikofaktor',
    otherDrug: 'Drug response',
    unc: 'Nicht klassifiziert',
  },
  fr: {
    p: 'Pathogène',
    lp: 'Probablement pathogène',
    vus: 'VUS',
    lb: 'Probablement bénin',
    b: 'Bénin',
    otherRisk: 'Facteur de risque',
    otherDrug: 'Drug response',
    unc: 'Non classifié',
  },
  it: {
    p: 'Patogenica',
    lp: 'Probabilmente patogenica',
    vus: 'VUS',
    lb: 'Probabilmente benigna',
    b: 'Benigna',
    otherRisk: 'Fattore di rischio',
    otherDrug: 'Drug response',
    unc: 'Non classificata',
  },
  es: {
    p: 'Patogénica',
    lp: 'Probablemente patogénica',
    vus: 'VUS',
    lb: 'Probablemente benigna',
    b: 'Benigna',
    otherRisk: 'Factor de riesgo',
    otherDrug: 'Drug response',
    unc: 'Sin clasificar',
  },
  pt: {
    p: 'Patogénica',
    lp: 'Provavelmente patogénica',
    vus: 'VUS',
    lb: 'Provavelmente benigna',
    b: 'Benigna',
    otherRisk: 'Fator de risco',
    otherDrug: 'Drug response',
    unc: 'Não classificada',
  },
};

const DEFAULT_CORE_COLS: Record<
  Language,
  {
    transcript3: [string, string, string];
    protein3: [string, string, string];
    clinvar1: [string];
    genomic1: [string];
    genomic4: [string, string, string, string];
    mane2: [string, string];
  }
> = {
  en: {
    transcript3: ['Gene', 'Transcript', 'HGVSc_Change'],
    protein3: ['Gene_HGNC', 'HGVS_c', 'HGVS_p'],
    clinvar1: ['ClinVar_ID'],
    genomic1: ['Coordinate'],
    genomic4: ['Chromosome', 'Position', 'Ref', 'Alt'],
    mane2: ['Gene_HGNC', 'HGVS_c'],
  },
  de: {
    transcript3: ['Gen', 'Transkript', 'HGVSc_Aenderung'],
    protein3: ['Gen_HGNC', 'HGVS_c', 'HGVS_p'],
    clinvar1: ['ClinVar_ID'],
    genomic1: ['Koordinate'],
    genomic4: ['Chromosom', 'Position', 'Ref', 'Alt'],
    mane2: ['Gen_HGNC', 'HGVS_c'],
  },
  fr: {
    transcript3: ['Gene', 'Transcrit', 'HGVSc_Changement'],
    protein3: ['Gene_HGNC', 'HGVS_c', 'HGVS_p'],
    clinvar1: ['ClinVar_ID'],
    genomic1: ['Coordonnee'],
    genomic4: ['Chromosome', 'Position', 'Ref', 'Alt'],
    mane2: ['Gene_HGNC', 'HGVS_c'],
  },
  it: {
    transcript3: ['Gene', 'Trascritto', 'HGVSc_Cambio'],
    protein3: ['Gene_HGNC', 'HGVS_c', 'HGVS_p'],
    clinvar1: ['ClinVar_ID'],
    genomic1: ['Coordinata'],
    genomic4: ['Cromosoma', 'Posizione', 'Ref', 'Alt'],
    mane2: ['Gene_HGNC', 'HGVS_c'],
  },
  es: {
    transcript3: ['Gen', 'Tránscrito', 'Cambio_HGVSc'],
    protein3: ['Gen_HGNC', 'HGVS_c', 'HGVS_p'],
    clinvar1: ['ClinVar_ID'],
    genomic1: ['Coordenada'],
    genomic4: ['Cromosoma', 'Posicion', 'Ref', 'Alt'],
    mane2: ['Gen_HGNC', 'HGVS_c'],
  },
  pt: {
    transcript3: ['Gene', 'Transcrito', 'HGVSc_Alteracao'],
    protein3: ['Gene_HGNC', 'HGVS_c', 'HGVS_p'],
    clinvar1: ['ClinVar_ID'],
    genomic1: ['Coordenada'],
    genomic4: ['Cromossoma', 'Posicao', 'Ref', 'Alt'],
    mane2: ['Gene_HGNC', 'HGVS_c'],
  },
};

export function getDefaultPrevVerdictColumn(lang: Language = 'en'): string {
  return UI_TRANSLATIONS[lang].csv.defaultPrevVerdictCol;
}

export function getDefaultCoreColumns(
  mode: InputMode,
  genomicFormat: GenomicInputFormat = '4col_split',
  lang: Language = 'en'
): string[] {
  const cols = DEFAULT_CORE_COLS[lang] || DEFAULT_CORE_COLS.en;
  if (mode === '3col_transcript') return [...cols.transcript3];
  if (mode === '3col_protein') return [...cols.protein3];
  if (mode === '1col_clinvar') return [...cols.clinvar1];
  if (mode === '4col_genomic') {
    return genomicFormat === '1col_compact' ? [...cols.genomic1] : [...cols.genomic4];
  }
  return [...cols.mane2];
}

export function getSampleCsv(
  mode: InputMode,
  genomicFormat: GenomicInputFormat = '4col_split',
  lang: Language = 'en'
): string {
  const core = getDefaultCoreColumns(mode, genomicFormat, lang);
  const prevCol = getDefaultPrevVerdictColumn(lang);
  const v = SAMPLE_VERDICT_LABELS[lang] || SAMPLE_VERDICT_LABELS.en;
  const header = [...core, prevCol].join(',');

  if (mode === '3col_transcript') {
    return [
      header,
      `BRCA1,NM_007294.4,c.5277+1G>A,${v.p}`,
      `BRCA2,NM_000059.4,c.5946del,${v.vus}`,
      `TP53,NM_000546.6,c.743G>A,${v.unc}`,
      `PALB2,NM_024675.4,c.3113G>A,`,
      `MYBPC3,NM_000256.3,c.1504C>T,${v.lp}`,
      `CFTR,NM_000492.4,c.2562T>G,${v.vus}`,
      `BRCA2,NM_000059.4,c.865A>C,${v.b}`,
      `ATM,NM_000051.4,c.2572T>C,${v.lb}`,
      `CHEK2,NM_007194.4,c.470T>C,${v.lp}`,
      `APC,NM_000038.6,c.3920T>A,${v.otherRisk}`,
      `TTN,NM_001267550.2,c.1000A>T,${v.vus}`,
      `DPYD,NM_000110.4,c.1905+1G>A,${v.otherDrug}`,
      `APOE,NM_000041.4,c.388T>C,${v.unc}`,
      `TTN,NM_001267550.2,c.1000A>C,${v.unc}`,
      `BRCA1,NM_007294.4,c.5095A>T,${v.vus}`,
      `TP53,NM_000546.6,c.99999G>A,`,
      `FAKEGENE1,NM_000000.1,c.123A>G,${v.lb}`,
    ].join('\n');
  }
  if (mode === '3col_protein') {
    return [
      header,
      `BRCA1,c.5095C>T,p.Arg1699Trp,${v.p}`,
      `BRCA2,c.5946del,p.Ser1982ArgfsTer22,${v.vus}`,
      `TP53,c.743G>A,p.Arg248Gln,${v.unc}`,
      `PALB2,c.3113G>A,p.Trp1038Ter,`,
      `MYBPC3,c.1504C>T,p.Arg502Trp,${v.lp}`,
      `CFTR,c.2562T>G,p.Thr854=,${v.vus}`,
      `BRCA2,c.865A>C,p.Asn289His,${v.b}`,
      `ATM,c.2572T>C,p.Phe858Leu,${v.lb}`,
      `CHEK2,c.470T>C,p.Ile157Thr,${v.lp}`,
      `APC,c.3920T>A,p.Ile1307Lys,${v.otherRisk}`,
      `TTN,c.1000A>T,p.Lys334Ter,${v.vus}`,
      `MTHFR,c.665C>T,p.Ala222Val,${v.otherDrug}`,
      `APOE,c.388T>C,p.Cys130Arg,${v.unc}`,
      `TTN,c.1000A>C,p.Lys334Gln,${v.unc}`,
      `BRCA1,c.5095C>T,p.Ala100Val,${v.vus}`,
      `TP53,c.99999G>A,p.Gly9999Asp,`,
      `FAKEGENE1,c.123A>G,p.Met1Val,${v.lb}`,
    ].join('\n');
  }
  if (mode === '1col_clinvar') {
    return [
      header,
      `37654,${v.p}`,
      `VCV000009325,${v.vus}`,
      `12356,${v.unc}`,
      `126711,`,
      `42540,${v.lp}`,
      `43577,${v.vus}`,
      `41567,${v.b}`,
      `132736,${v.lb}`,
      `5591,${v.lp}`,
      `822,${v.otherRisk}`,
      `2438002,${v.vus}`,
      `432,${v.otherDrug}`,
      `441269,${v.unc}`,
      `17675,${v.p}`,
      `999999999,${v.vus}`,
      `VCV009999999,`,
      `888888888,${v.lb}`,
    ].join('\n');
  }
  if (mode === '4col_genomic') {
    if (genomicFormat === '1col_compact') {
      return [
        header,
        `chr17-41215948-G-A,${v.p}`,
        `13-32914437-GT-G,${v.vus}`,
        `chr17:g.7577538C>T,${v.unc}`,
        `16-23632683-C-T,`,
        `11:47364249:G:A,${v.lp}`,
        `13-32906480-A-C,${v.b}`,
        `11-108137973-T-C,${v.lb}`,
        `22:29121087 A>G,${v.lp}`,
        `5-112175211-T-A,${v.otherRisk}`,
        `2-179659915-T-A,${v.vus}`,
        `1-97915614-C-T,${v.otherDrug}`,
        `19-45411941-T-C,${v.unc}`,
        `2-179659915-T-G,${v.unc}`,
        `chr7:117242918:T:G,${v.vus}`,
        `17-999999999-A-T,${v.vus}`,
        `7-999999999-C-G,`,
        `22-999999999-G-T,${v.lb}`,
      ].join('\n');
    }
    return [
      header,
      `17,41215948,G,A,${v.p}`,
      `13,32914437,GT,G,${v.vus}`,
      `17,7577538,C,T,${v.unc}`,
      `16,23632683,C,T,`,
      `11,47364249,G,A,${v.lp}`,
      `13,32906480,A,C,${v.b}`,
      `11,108137973,T,C,${v.lb}`,
      `22,29121087,A,G,${v.lp}`,
      `5,112175211,T,A,${v.otherRisk}`,
      `2,179659915,T,A,${v.vus}`,
      `1,97915614,C,T,${v.otherDrug}`,
      `19,45411941,T,C,${v.unc}`,
      `2,179659915,T,G,${v.unc}`,
      `7,117242918,T,G,${v.vus}`,
      `17,999999999,A,T,${v.vus}`,
      `7,999999999,C,G,`,
      `22,999999999,G,T,${v.lb}`,
    ].join('\n');
  }
  return [
    header,
    `BRCA1,c.5277+1G>A,${v.p}`,
    `BRCA2,c.5946del,${v.vus}`,
    `TP53,c.743G>A,${v.unc}`,
    `PALB2,c.3113G>A,`,
    `MYBPC3,c.1504C>T,${v.lp}`,
    `CFTR,c.2562T>G,${v.vus}`,
    `BRCA2,c.865A>C,${v.b}`,
    `ATM,c.2572T>C,${v.lb}`,
    `CHEK2,c.470T>C,${v.lp}`,
    `APC,c.3920T>A,${v.otherRisk}`,
    `TTN,c.1000A>T,${v.vus}`,
    `DPYD,c.1905+1G>A,${v.otherDrug}`,
    `APOE,c.388T>C,${v.unc}`,
    `TTN,c.1000A>C,${v.unc}`,
    `BRCA1,c.5095A>T,${v.vus}`,
    `TP53,c.99999G>A,`,
    `FAKEGENE1,c.123A>G,${v.lb}`,
  ].join('\n');
}

let rowUidCounter = 1;
export function createRowId(): string {
  rowUidCounter += 1;
  return `trow_${Date.now()}_${rowUidCounter}`;
}

export function getCoreColumnCount(
  mode: InputMode,
  genomicFormat: GenomicInputFormat = '4col_split'
): number {
  if (mode === '1col_clinvar') return 1;
  if (mode === '2col_mane') return 2;
  if (mode === '4col_genomic') return genomicFormat === '1col_compact' ? 1 : 4;
  return 3;
}

export function createEmptyTabularRow(extraColumnNames: string[]): TabularRow {
  const extra: Record<string, string> = {};
  for (const col of extraColumnNames) {
    extra[col] = '';
  }
  return {
    id: createRowId(),
    gene: '',
    hgvs: '',
    transcript: '',
    proteinChange: '',
    clinvarId: '',
    genomicCompact: '',
    chrom: '',
    pos: '',
    ref: '',
    alt: '',
    extra,
  };
}

const INVALID_GENE_PLACEHOLDERS = new Set([
  'NA',
  'N/A',
  'NONE',
  'NULL',
  'NINGUNO',
  'NINGUNA',
  'VACIO',
  'VACÍO',
  'EMPTY',
  'GEN',
  'GENE',
  'HGNC',
  'UNKNOWN',
  'DESCONOCIDO',
  'ERROR',
  'TEST',
]);

export function isValidHgncSymbol(raw: string): boolean {
  const clean = raw.trim();
  if (!clean) return false;
  if (!/^[A-Za-z][A-Za-z0-9\-_@.]{1,31}$/.test(clean)) return false;
  if (INVALID_GENE_PLACEHOLDERS.has(clean.toUpperCase())) return false;
  return true;
}

export function isValidHgvsSyntax(raw: string): boolean {
  let clean = raw
    .trim()
    .replace(/[−–—]/g, '-')
    .replace(/\s*([+\->_*])\s*/g, '$1')
    .replace(/\s+/g, '');

  if (!clean) return false;

  // Strip optional transcript prefix (e.g. NM_007294.4:c.5277+1G>A)
  const colonIdx = clean.lastIndexOf(':');
  if (colonIdx > 0 && /^(NM_|NR_|ENST|LRG_|NC_)/i.test(clean)) {
    clean = clean.slice(colonIdx + 1);
  }

  // Strip optional trailing protein change in parentheses (e.g. c.5095C>T(p.Arg1699Trp), c.5095C>T(p.(R1699W)))
  clean = clean.replace(/(?:\(p\.\([^)]+\)\)|\(p\.[^)]+\))$/i, '');

  // Normalize optional colon between position and nucleotide change (e.g. c.3292-1:G>T -> c.3292-1G>T)
  clean = clean.replace(/^((?:[cnmgr]\.)?\*?-?\d+(?:[+~-]\d+)?):([ACGTU]+>[ACGTU]+|del|dup|ins|inv)/i, '$1$2');

  // Reject protein-only notations placed in HGVS.c column
  if (/^p\./i.test(clean)) return false;

  // Match standard c./n./g./m./r. (or shorthand numeric) coordinate + valid sequence change
  const pos = '(?:\\(?[*-]?\\d+(?:[+~-]\\d+)?\\)?)';
  const change =
    '(?:[ACGTU]>[ACGTU]|delins[ACGTUN]+|del[ACGTUN0-9]*|dup[ACGTUN0-9]*|ins[ACGTUN0-9]+|inv[ACGTUN0-9]*|con[ACGTUN0-9._+-]+|\\[[0-9_?]+\\]|=)';
  const hgvsRegex = new RegExp(`^(?:[cnmgr]\\.)?${pos}(?:_${pos})?${change}$`, 'i');
  return hgvsRegex.test(clean);
}

export function normalizeClinvarIdInput(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  const urlMatch = s.match(/clinvar\/variation\/(\d+)/i);
  if (urlMatch) return String(Number(urlMatch[1]));
  const vcvMatch = s.match(/^VCV0*(\d+)(?:\.\d+)?$/i);
  if (vcvMatch) return String(Number(vcvMatch[1]));
  const prefixed = s.match(/^(?:clinvar|var|id)\s*[:#_-]?\s*0*(\d+)$/i);
  if (prefixed) return String(Number(prefixed[1]));
  if (/^\d{1,12}$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? String(n) : '';
  }
  return '';
}

export function isValidClinvarId(raw: string): boolean {
  return normalizeClinvarIdInput(raw).length > 0;
}

export function isValidChrom(raw: string): boolean {
  const clean = raw.trim().replace(/^chr/i, '').toUpperCase();
  if (!clean) return false;
  return /^(?:[1-9]|1[0-9]|2[0-2]|X|Y|M|MT)$/.test(clean);
}

export function isValidGenomicPos(raw: string): boolean {
  const clean = raw.trim().replace(/[,\s]/g, '');
  if (!/^\d{1,10}$/.test(clean)) return false;
  const n = Number(clean);
  return Number.isSafeInteger(n) && n > 0;
}

export function isValidGenomicAllele(raw: string): boolean {
  const clean = raw.trim().toUpperCase();
  return /^[ACGTN]{1,5000}$/.test(clean);
}

export function parseCompactGenomicString(
  raw: string
): { chrom: string; pos: string; ref: string; alt: string } | null {
  const clean = raw.trim().replace(/[−–—]/g, '-');
  if (!clean) return null;
  // Accepts with or without chr, optional g., and standard separators (-, :, _, space, >, /):
  // e.g. chr17-41215948-G-A, 17-41215948-G-A, chr17:41215948:G:A, 17:41215948 G>A, chr17:g.41215948G>A, 13-32914437-GT-G
  const m = clean.match(
    /^(?:chr)?([1-9]|1[0-9]|2[0-2]|X|Y|M|MT)\s*[:\-_\s]\s*(?:g\.)?(\d[\d,]{0,12})\s*(?:[:\-_\s]\s*)?([ACGTN]{1,5000})\s*(?:>|\/|[:\-_\s])\s*([ACGTN]{1,5000})$/i
  );
  if (!m) return null;
  const chrom = m[1].toUpperCase();
  const pos = m[2].replace(/,/g, '');
  const ref = m[3].toUpperCase();
  const alt = m[4].toUpperCase();
  if (
    !isValidChrom(chrom) ||
    !isValidGenomicPos(pos) ||
    !isValidGenomicAllele(ref) ||
    !isValidGenomicAllele(alt)
  ) {
    return null;
  }
  return { chrom, pos, ref, alt };
}

export function formatCompactGenomicString(
  chrom: string,
  pos: string,
  ref: string,
  alt: string
): string {
  const c = chrom.trim().replace(/^chr/i, '').toUpperCase();
  const p = pos.trim().replace(/[,\s]/g, '');
  const r = ref.trim().toUpperCase();
  const a = alt.trim().toUpperCase();
  if (!c && !p && !r && !a) return '';
  return `chr${c}-${p}-${r}-${a}`;
}

function splitCompactGenomicRow(cells: string[]): string[] | null {
  if (cells.length === 0) return null;
  const parsed = parseCompactGenomicString(cells[0] || '');
  if (!parsed) return null;
  return [parsed.chrom, parsed.pos, parsed.ref, parsed.alt, ...cells.slice(1)];
}

function looksLikeHeaderRow(cells: string[]): boolean {
  if (cells.length === 0) return false;
  const c0 = (cells[0] || '').trim().toLowerCase();
  const c1 = (cells[1] || '').trim().toLowerCase();
  const c2 = (cells[2] || '').trim().toLowerCase();
  const c3 = (cells[3] || '').trim().toLowerCase();

  // Never treat actual ClinVar IDs or genomic coords (compact or 4-col) as a header
  if (isValidClinvarId(cells[0] || '')) return false;
  if (parseCompactGenomicString(cells[0] || '') !== null) return false;
  if (
    cells.length >= 4 &&
    isValidChrom(cells[0] || '') &&
    isValidGenomicPos(cells[1] || '') &&
    isValidGenomicAllele(cells[2] || '') &&
    isValidGenomicAllele(cells[3] || '')
  ) {
    return false;
  }

  // Single or 2+ column ClinVar header (e.g. ClinVar_ID [, Veredicto_Previo])
  const clinvarHeaderKeywords = ['clinvar', 'variation_id', 'variationid', 'vcv', 'clinvarid', 'clinvar_id'];
  if (clinvarHeaderKeywords.some((k) => c0.includes(k))) {
    return true;
  }

  // 4-column genomic header (Chr, Pos, Ref, Alt)
  const chromKeys = ['chr', 'chrom', 'cromosoma', 'cromossoma', 'crom', 'chromosom'];
  const posKeys = ['pos', 'posicion', 'posición', 'posizione', 'posicao', 'posição', 'coord', 'koord', 'start'];
  const refKeys = ['ref', 'referencia', 'wt'];
  const altKeys = ['alt', 'alternativo', 'mut'];
  if (
    cells.length >= 4 &&
    chromKeys.some((k) => c0.includes(k)) &&
    posKeys.some((k) => c1.includes(k)) &&
    (refKeys.some((k) => c2.includes(k)) || altKeys.some((k) => c3.includes(k)))
  ) {
    return true;
  }

  // 1-column compact genomic header (e.g. Coordinate, Koordinate, Coordonnee, Coordinata, Coordenada, Locus)
  const compactGenomicHeaderKeywords = [
    'coordenada',
    'coordenadas',
    'coordinata',
    'coordonnee',
    'coordonnée',
    'koordinate',
    'coord',
    'ubicacion',
    'ubicación',
    'genomic',
    'genomica',
    'genómica',
    'locus',
    'chr_pos',
    'chr-pos',
    'chr:pos',
    'cpra',
    'spdi',
  ];
  if (
    compactGenomicHeaderKeywords.some((k) => c0.includes(k)) &&
    !isValidHgvsSyntax(cells[1] || '') &&
    !looksLikeTranscriptAccession(cells[1] || '')
  ) {
    return true;
  }

  if (cells.length < 2) return false;

  // If second or third column looks like an actual HGVS string (c.123G>A) or transcript accession (NM_...), it's data
  if (
    /^[cnpgrm]\.\*?-?\d+/i.test((cells[1] || '').trim()) ||
    /^(NM_|NR_|XM_|XR_|ENST|LRG_)\d+/i.test((cells[1] || '').trim()) ||
    (cells[2] && /^[cnpgrm]\.\*?-?\d+/i.test(cells[2].trim()))
  ) {
    return false;
  }

  const headerKeywords0 = ['gen', 'gene', 'gène', 'hgnc', 'symbol', 'simbolo', 'símbolo'];
  const headerKeywords1 = [
    'hgvs',
    'cambio',
    'change',
    'changement',
    'aenderung',
    'änderung',
    'alteracao',
    'alteração',
    'variante',
    'variant',
    'cdna',
    'mutacion',
    'mutación',
    'tránscrito',
    'transcrito',
    'transcript',
    'transkript',
    'transcrit',
    'trascritto',
    'refseq',
    'nm',
    'isoform',
    'isoforma',
  ];
  const headerKeywords2 = [
    'hgvs',
    'hgvsc',
    'cambio',
    'change',
    'changement',
    'aenderung',
    'änderung',
    'alteracao',
    'alteração',
    'variante',
    'variant',
    'cdna',
    'tránscrito',
    'transcrito',
    'transcript',
    'transkript',
    'transcrit',
    'trascritto',
    'refseq',
    'nm',
    'isoform',
    'isoforma',
    'prote',
    'hgvs.p',
    'hgvs_p',
    'hgvsp',
    'amino',
    'veredicto',
    'verdict',
    'verdetto',
    'veredito',
    'bewertung',
    'previo',
    'previous',
    'vorherig',
    'precedent',
    'precedente',
    'anterior',
  ];

  const m0 = headerKeywords0.some((k) => c0.includes(k));
  const m1 = headerKeywords1.some((k) => c1.includes(k)) || c1 === 'c.' || c1 === 'c';
  const m2 = c2
    ? headerKeywords2.some((k) => c2.includes(k)) || c2 === 'p.' || c2 === 'p' || c2 === 'c.'
    : false;

  return (m0 && m1) || (m0 && m2) || (m1 && m2);
}

export function looksLikeTranscriptAccession(raw: string): boolean {
  return /^(NM_|NR_|XM_|XR_|ENST|LRG_)\d+/i.test(raw.trim());
}

export function looksLikeProteinChange(raw: string): boolean {
  let clean = raw
    .trim()
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, '');
  if (!clean) return false;
  while (
    (clean.startsWith('(') && clean.endsWith(')')) ||
    (clean.startsWith('[') && clean.endsWith(']'))
  ) {
    clean = clean.slice(1, -1);
  }
  const colonIdx = clean.lastIndexOf(':');
  if (colonIdx > 0 && /^(NP_|ENSP)/i.test(clean)) {
    clean = clean.slice(colonIdx + 1);
  }
  if (/^p\./i.test(clean)) return true;

  // Exclude c./g./n./m./r. HGVS, transcripts, genomic coords, and rsIDs
  if (/^(?:[cgnmr]\.|NM_|NR_|XM_|XR_|ENST|LRG_|NC_|chr|VCV|rs\d)/i.test(clean)) {
    return false;
  }

  // Match 1-letter or 3-letter amino acid protein notations without "p." prefix:
  // missense (R1699W, Arg1699Trp), nonsense (Q163*, Q163X, Gln163Ter, Gln163Stop),
  // frameshift (S1982fs, Ser1982fs, S1982Rfs*22, Ser1982ArgfsTer22, S1982_L1983delinsRfs*22),
  // stop/start ext (*123Qext*15, Ter123GlnextTer15, Met1ext-5), synonymous (T854=, Thr854=),
  // start-loss (M1?, Met1?), and inframe del/dup/ins/delins (F508del, Phe508del, D589_S696dup)
  const aa3 =
    '(?:Ala|Arg|Asn|Asp|Cys|Gln|Glu|Gly|His|Ile|Leu|Lys|Met|Phe|Pro|Ser|Thr|Trp|Tyr|Val|Sec|Pyl|Asx|Glx|Xle|Ter|Stop)';
  const aa1 = '[ARNDCEQGHILKMFPSTWYVUOBZX*]';
  const aaToken = `(?:${aa3}|${aa1})`;

  const patterns = [
    // Missense, nonsense, synonymous, start-loss (1-letter or 3-letter, optional '>')
    new RegExp(`^${aaToken}\\d+>?(${aaToken}|[=?])$`, 'i'),
    // Frameshift (single or range, short or long, 1-letter or 3-letter)
    new RegExp(
      `^${aaToken}\\d+(?:_${aaToken}\\d+)?(?:delins|del)?(?:${aaToken})?_?fs(?:(?:\\*|ter|stop|x)+(?:\\d+|\\?)?|\\d+|\\?)?$`,
      'i'
    ),
    // Legacy frameshift without 'fs' (e.g. S1982R*22, Ser1982ArgTer22)
    new RegExp(`^${aaToken}\\d+${aaToken}(?:\\*|ter|stop|x)+(?:\\d+|\\?)$`, 'i'),
    // Stop-loss / Start-loss extension
    new RegExp(`^${aaToken}\\d+(?:${aaToken})?ext(?:\\*|ter|stop|x)*(?:-?\\d+|\\?)?$`, 'i'),
    // In-frame del / dup / ins / delins (single or range, 1-letter or 3-letter)
    new RegExp(
      `^${aaToken}\\d+(?:_${aaToken}\\d+)?(?:delins[A-Za-z*]+|ins[A-Za-z*]+|del[A-Za-z*]*|dup[A-Za-z*]*)$`,
      'i'
    ),
  ];

  return patterns.some((re) => re.test(clean));
}

function detectInputModeFromMatrix(
  cleanedRows: string[][],
  hasHeader: boolean,
  fallbackMode: InputMode,
  fallbackGenomicFormat: GenomicInputFormat = '4col_split'
): { mode: InputMode; genomicFormat?: GenomicInputFormat } {
  const headerRow = hasHeader ? cleanedRows[0] : [];
  const h0 = (headerRow[0] || '').trim().toLowerCase();
  const h1 = (headerRow[1] || '').trim().toLowerCase();
  const h2 = (headerRow[2] || '').trim().toLowerCase();
  const h3 = (headerRow[3] || '').trim().toLowerCase();

  // Header cues for ClinVar ID or genomic (1-col compact vs 4-col split)
  const headerCol0IsClinvar =
    h0.includes('clinvar') || h0.includes('variation_id') || h0.includes('variationid') || h0 === 'vcv';
  const headerIsSplitGenomic =
    (h0.includes('chr') || h0.includes('crom')) &&
    (h1.includes('pos') || h1.includes('coord') || h1.includes('start')) &&
    (h2.includes('ref') || h3.includes('alt'));
  const headerIsCompactGenomic =
    !headerIsSplitGenomic &&
    (h0.includes('coordenada') ||
      h0.includes('coord') ||
      h0.includes('ubicacion') ||
      h0.includes('ubicación') ||
      h0.includes('genomic') ||
      h0.includes('genómic') ||
      h0.includes('locus') ||
      h0.includes('chr_pos') ||
      h0.includes('chr-pos') ||
      h0.includes('cpra'));

  const headerCol1IsC =
    h1 === 'c.' ||
    h1 === 'c' ||
    h1.includes('hgvs_c') ||
    h1.includes('hgvs.c') ||
    h1.includes('hgvsc') ||
    h1.includes('cdna');
  const headerCol1IsTx =
    h1.includes('transcrit') ||
    h1.includes('tránscrit') ||
    h1.includes('transcript') ||
    h1.includes('refseq') ||
    h1 === 'nm' ||
    h1.includes('isoform');
  const headerCol2IsP =
    h2 === 'p.' ||
    h2 === 'p' ||
    h2.includes('hgvs_p') ||
    h2.includes('hgvs.p') ||
    h2.includes('hgvsp') ||
    h2.includes('prote') ||
    h2.includes('amino');
  const headerCol2IsC =
    h2 === 'c.' ||
    h2 === 'c' ||
    h2.includes('hgvs_c') ||
    h2.includes('hgvs.c') ||
    h2.includes('hgvsc') ||
    h2.includes('cdna') ||
    h2.includes('cambio');

  const dataRows = (hasHeader ? cleanedRows.slice(1) : cleanedRows).slice(0, 80);
  let col1Transcripts = 0;
  let col1HgvsC = 0;
  let col2HgvsC = 0;
  let col2Protein = 0;
  let clinvarIdRows = 0;
  let splitGenomicRows = 0;
  let compactGenomicRows = 0;
  let maxCols = 0;

  for (const row of dataRows) {
    if (row.length > maxCols) maxCols = row.length;
    const c0 = (row[0] || '').trim();
    const c1 = (row[1] || '').trim();
    const c2 = (row[2] || '').trim();
    const c3 = (row[3] || '').trim();

    if (
      isValidChrom(c0) &&
      isValidGenomicPos(c1) &&
      isValidGenomicAllele(c2) &&
      isValidGenomicAllele(c3)
    ) {
      splitGenomicRows += 1;
    } else if (parseCompactGenomicString(c0) !== null) {
      compactGenomicRows += 1;
    } else if (isValidClinvarId(c0) && !isValidHgvsSyntax(c1) && !looksLikeTranscriptAccession(c1)) {
      clinvarIdRows += 1;
    }

    if (c1) {
      if (looksLikeTranscriptAccession(c1)) col1Transcripts += 1;
      else if (isValidHgvsSyntax(c1)) col1HgvsC += 1;
    }
    if (c2) {
      if (looksLikeProteinChange(c2)) col2Protein += 1;
      else if (isValidHgvsSyntax(c2)) col2HgvsC += 1;
    }
  }

  const totalGenomicRows = splitGenomicRows + compactGenomicRows;

  // 0. Unambiguous genomic coordinates (1-col compact or 4-col split)
  if (totalGenomicRows >= 1 && totalGenomicRows >= col1HgvsC && totalGenomicRows >= col1Transcripts) {
    const detectedFmt: GenomicInputFormat =
      compactGenomicRows > splitGenomicRows ? '1col_compact' : '4col_split';
    return { mode: '4col_genomic', genomicFormat: detectedFmt };
  }
  if (headerIsSplitGenomic && col1HgvsC === 0 && col1Transcripts === 0) {
    return { mode: '4col_genomic', genomicFormat: '4col_split' };
  }
  if (headerIsCompactGenomic && col1HgvsC === 0 && col1Transcripts === 0) {
    return { mode: '4col_genomic', genomicFormat: '1col_compact' };
  }

  // 0b. Unambiguous 1-col ClinVar ID
  if (clinvarIdRows >= 1 && col1HgvsC === 0 && col1Transcripts === 0 && totalGenomicRows === 0) {
    return { mode: '1col_clinvar' };
  }
  if (headerCol0IsClinvar && col1HgvsC === 0 && col1Transcripts === 0) {
    return { mode: '1col_clinvar' };
  }

  // 1. Unambiguous Gen | NM_... | c....
  if (col1Transcripts >= 1 && col1Transcripts >= col1HgvsC && (col2HgvsC >= 1 || headerCol2IsC)) {
    return { mode: '3col_transcript' };
  }

  // 2. Unambiguous Gen | c.... | p....
  if (col1HgvsC >= 1 && col1HgvsC > col1Transcripts && (col2Protein >= 1 || headerCol2IsP)) {
    return { mode: '3col_protein' };
  }

  // 3. Gen | c.... (no transcripts in col 2, no protein changes in col 3)
  if (col1HgvsC >= 1 && col1Transcripts === 0 && col2HgvsC === 0 && col2Protein === 0) {
    if (headerCol2IsP) return { mode: '3col_protein' };
    if (
      maxCols <= 2 ||
      fallbackMode === '3col_transcript' ||
      fallbackMode === '1col_clinvar' ||
      fallbackMode === '4col_genomic'
    ) {
      return { mode: '2col_mane' };
    }
  }

  // 4. Header-only fallback when sample rows are empty or sparse
  if (headerCol1IsC && headerCol2IsP && col1Transcripts === 0) {
    return { mode: '3col_protein' };
  }
  if (headerCol1IsTx && headerCol2IsC && col1HgvsC === 0) {
    return { mode: '3col_transcript' };
  }

  return {
    mode: fallbackMode,
    genomicFormat: fallbackMode === '4col_genomic' ? fallbackGenomicFormat : undefined,
  };
}

function buildDatasetFromMatrix(
  rawRows: string[][],
  mode: InputMode,
  autoDetectMode = true,
  genomicFormat: GenomicInputFormat = '4col_split',
  lang: Language = 'en'
): TabularDataset {
  const defaultCore = getDefaultCoreColumns(mode, genomicFormat, lang);
  const defaultPrevCol = getDefaultPrevVerdictColumn(lang);
  const csvCopy = UI_TRANSLATIONS[lang].csv;
  const normalizedRows = rawRows.map((r) => r.map((cell) => String(cell ?? '').trim()));

  // Trim only leading/trailing completely empty lines outside the pasted/imported block,
  // preserving every internal blank row to maintain 1-to-1 spreadsheet alignment
  const firstNonEmpty = normalizedRows.findIndex((r) => r.some((cell) => cell.length > 0));
  if (firstNonEmpty === -1) {
    return {
      coreColumnNames: defaultCore,
      extraColumnNames: [defaultPrevCol],
      rows: [],
      warnings: [csvCopy.emptyFileWarning],
      detectedMode: mode,
      detectedGenomicFormat: mode === '4col_genomic' ? genomicFormat : undefined,
    };
  }
  let lastNonEmpty = normalizedRows.length - 1;
  while (lastNonEmpty > firstNonEmpty && !normalizedRows[lastNonEmpty].some((cell) => cell.length > 0)) {
    lastNonEmpty -= 1;
  }
  const cleanedRows = normalizedRows.slice(firstNonEmpty, lastNonEmpty + 1);
  const hasHeader = looksLikeHeaderRow(cleanedRows[0]);
  const detected = autoDetectMode
    ? detectInputModeFromMatrix(cleanedRows, hasHeader, mode, genomicFormat)
    : { mode, genomicFormat: mode === '4col_genomic' ? genomicFormat : undefined };

  const effectiveMode = detected.mode;
  const effectiveGenomicFormat: GenomicInputFormat =
    effectiveMode === '4col_genomic' ? detected.genomicFormat ?? genomicFormat : genomicFormat;
  const effectiveDefaultCore = getDefaultCoreColumns(effectiveMode, effectiveGenomicFormat, lang);

  // If 4col_genomic + 4col_split and user pasted compact notation like "chr17-41215920-G-A" in column 0, expand rows
  const expandedRows =
    effectiveMode === '4col_genomic' && effectiveGenomicFormat === '4col_split'
      ? cleanedRows.map((r, idx) => {
          if (idx === 0 && hasHeader) return r;
          if (r.length < 4) {
            const split = splitCompactGenomicRow(r);
            if (split) return split;
          }
          return r;
        })
      : cleanedRows;

  const coreCount = getCoreColumnCount(effectiveMode, effectiveGenomicFormat);
  const maxCols = expandedRows.reduce((max, r) => Math.max(max, r.length), coreCount);

  const warnings: string[] = [];
  const headerRow = hasHeader ? expandedRows[0] : [];

  const coreNames: string[] = [];
  for (let i = 0; i < coreCount; i++) {
    coreNames.push(headerRow[i]?.trim() || effectiveDefaultCore[i]);
  }

  const extraColumnNames: string[] = [];
  const seenNames = new Set(coreNames.map((n) => n.toLowerCase()));
  for (let i = coreCount; i < maxCols; i++) {
    const defaultExtraName =
      i === coreCount ? defaultPrevCol : `${csvCopy.defaultExtraPrefix}_${i - coreCount + 1}`;
    let name = headerRow[i]?.trim() || defaultExtraName;
    // Avoid colliding column names
    let suffix = 2;
    const base = name;
    while (seenNames.has(name.toLowerCase())) {
      name = `${base}_${suffix}`;
      suffix += 1;
    }
    seenNames.add(name.toLowerCase());
    extraColumnNames.push(name);
  }

  const dataRows = hasHeader ? expandedRows.slice(1) : expandedRows;
  const rows: TabularRow[] = dataRows.map((cells) => {
    let gene = '';
    let hgvs = '';
    let transcript = '';
    let proteinChange = '';
    let clinvarId = '';
    let genomicCompact = '';
    let chrom = '';
    let pos = '';
    let ref = '';
    let alt = '';

    if (effectiveMode === '1col_clinvar') {
      clinvarId = (cells[0] || '').trim();
    } else if (effectiveMode === '4col_genomic' && effectiveGenomicFormat === '1col_compact') {
      genomicCompact = (cells[0] || '').trim();
      const parsed = parseCompactGenomicString(genomicCompact);
      if (parsed) {
        chrom = parsed.chrom;
        pos = parsed.pos;
        ref = parsed.ref;
        alt = parsed.alt;
      }
    } else if (effectiveMode === '4col_genomic') {
      chrom = (cells[0] || '').trim();
      pos = (cells[1] || '').trim();
      ref = (cells[2] || '').trim();
      alt = (cells[3] || '').trim();
      genomicCompact = formatCompactGenomicString(chrom, pos, ref, alt);
    } else {
      gene = (cells[0] || '').trim();
      hgvs = effectiveMode === '3col_transcript' ? (cells[2] || '').trim() : (cells[1] || '').trim();
      transcript = effectiveMode === '3col_transcript' ? (cells[1] || '').trim() : '';
      proteinChange = effectiveMode === '3col_protein' ? (cells[2] || '').trim() : '';
    }

    const extra: Record<string, string> = {};
    extraColumnNames.forEach((colName, idx) => {
      extra[colName] = (cells[coreCount + idx] || '').trim();
    });

    return {
      id: createRowId(),
      gene,
      hgvs,
      transcript,
      proteinChange,
      clinvarId,
      genomicCompact,
      chrom,
      pos,
      ref,
      alt,
      extra,
    };
  });

  return {
    coreColumnNames: coreNames,
    extraColumnNames,
    rows,
    warnings,
    detectedMode: effectiveMode,
    detectedGenomicFormat: effectiveMode === '4col_genomic' ? effectiveGenomicFormat : undefined,
  };
}

export function parseRawTextToTable(
  rawText: string,
  mode: InputMode,
  autoDetectMode = true,
  genomicFormat: GenomicInputFormat = '4col_split',
  lang: Language = 'en'
): TabularDataset {
  const defaultCore = getDefaultCoreColumns(mode, genomicFormat, lang);

  if (!rawText.trim()) {
    return {
      coreColumnNames: defaultCore,
      extraColumnNames: [getDefaultPrevVerdictColumn(lang)],
      rows: [],
      warnings: [],
      detectedMode: mode,
      detectedGenomicFormat: mode === '4col_genomic' ? genomicFormat : undefined,
    };
  }

  // Keep internal blank lines (skipEmptyLines: false) so spreadsheet row alignment is preserved
  const parsed = Papa.parse<string[]>(rawText, {
    delimiter: '', // auto-detect comma, semicolon, tab
    skipEmptyLines: false,
  });

  return buildDatasetFromMatrix(parsed.data || [], mode, autoDetectMode, genomicFormat, lang);
}

function extractExcelCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text || '').join('').trim();
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text.trim();
    }
    if ('result' in value && value.result !== undefined && value.result !== null) {
      return extractExcelCellText(value.result as ExcelJS.CellValue);
    }
  }
  return String(value).trim();
}

export async function parseExcelBufferToTable(
  buffer: ArrayBuffer,
  mode: InputMode,
  autoDetectMode = true,
  genomicFormat: GenomicInputFormat = '4col_split',
  lang: Language = 'en'
): Promise<TabularDataset> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets.find((ws) => ws.rowCount > 0) || workbook.worksheets[0];

  if (!sheet) {
    return {
      coreColumnNames: getDefaultCoreColumns(mode, genomicFormat, lang),
      extraColumnNames: [getDefaultPrevVerdictColumn(lang)],
      rows: [],
      warnings: [UI_TRANSLATIONS[lang].csv.emptyExcelWarning],
      detectedMode: mode,
      detectedGenomicFormat: mode === '4col_genomic' ? genomicFormat : undefined,
    };
  }

  let firstNonEmptyRow = Number.POSITIVE_INFINITY;
  let lastNonEmptyRow = 0;
  const rowCellsByNumber = new Map<number, string[]>();

  sheet.eachRow({ includeEmpty: false }, (row) => {
    const colCount = Math.max(row.cellCount, row.actualCellCount);
    const cells: string[] = [];
    for (let c = 1; c <= colCount; c++) {
      cells.push(extractExcelCellText(row.getCell(c).value));
    }
    while (cells.length > 0 && cells[cells.length - 1] === '') {
      cells.pop();
    }
    if (cells.length > 0) {
      rowCellsByNumber.set(row.number, cells);
      if (row.number < firstNonEmptyRow) firstNonEmptyRow = row.number;
      if (row.number > lastNonEmptyRow) lastNonEmptyRow = row.number;
    }
  });

  const matrix: string[][] = [];
  if (lastNonEmptyRow >= firstNonEmptyRow) {
    for (let r = firstNonEmptyRow; r <= lastNonEmptyRow; r++) {
      matrix.push(rowCellsByNumber.get(r) ?? []);
    }
  }

  return buildDatasetFromMatrix(matrix, mode, autoDetectMode, genomicFormat, lang);
}

export function buildVariantInputRows(
  dataset: TabularDataset,
  mode: InputMode,
  genomicFormat: GenomicInputFormat = '4col_split',
  lang: Language = 'en'
): {
  validRows: VariantInputRow[];
  allRows: VariantInputRow[];
  invalidRows: VariantInputRow[];
  warnings: string[];
  allColumnNames: string[];
} {
  const warnings: string[] = [...dataset.warnings];
  const validRows: VariantInputRow[] = [];
  const allRows: VariantInputRow[] = [];
  const invalidRows: VariantInputRow[] = [];

  const defaultCore = getDefaultCoreColumns(mode, genomicFormat, lang);
  const coreCount = getCoreColumnCount(mode, genomicFormat);
  const coreCols: string[] = [];
  for (let i = 0; i < coreCount; i++) {
    coreCols.push(dataset.coreColumnNames[i] || defaultCore[i]);
  }

  const allColumnNames = [...coreCols, ...dataset.extraColumnNames];

  dataset.rows.forEach((row, idx) => {
    const extraColumns: Record<string, string> = {};
    for (const extraCol of dataset.extraColumnNames) {
      extraColumns[extraCol] = (row.extra[extraCol] ?? '').trim();
    }

    if (mode === '1col_clinvar') {
      const clinvarId = (row.clinvarId || '').trim();
      const originalColumns: Record<string, string> = {
        [coreCols[0]]: clinvarId,
        ...extraColumns,
      };

      const buildClinvarRow = (isSkippedPlaceholder: boolean): VariantInputRow => ({
        id: row.id,
        rowIndex: idx + 1,
        gene: clinvarId ? `ClinVar:${normalizeClinvarIdInput(clinvarId) || clinvarId}` : '',
        hgvs: clinvarId,
        clinvarId,
        originalColumns,
        extraColumns,
        isSkippedPlaceholder,
      });

      if (!clinvarId) {
        allRows.push(buildClinvarRow(true));
        return;
      }
      if (!isValidClinvarId(clinvarId)) {
        const invalidRow = buildClinvarRow(true);
        invalidRows.push(invalidRow);
        allRows.push(invalidRow);
        return;
      }
      const validRow = buildClinvarRow(false);
      validRows.push(validRow);
      allRows.push(validRow);
      return;
    }

    if (mode === '4col_genomic' && genomicFormat === '1col_compact') {
      const rawCompact = (row.genomicCompact || '').trim();
      const originalColumns: Record<string, string> = {
        [coreCols[0]]: rawCompact,
        ...extraColumns,
      };
      const parsed = parseCompactGenomicString(rawCompact);

      const buildCompactGenomicRow = (isSkippedPlaceholder: boolean): VariantInputRow => ({
        id: row.id,
        rowIndex: idx + 1,
        gene: parsed ? `chr${parsed.chrom}` : '',
        hgvs: rawCompact,
        genomicCompact: rawCompact,
        chrom: parsed?.chrom ?? '',
        pos: parsed?.pos ?? '',
        ref: parsed?.ref ?? '',
        alt: parsed?.alt ?? '',
        originalColumns,
        extraColumns,
        isSkippedPlaceholder,
      });

      if (!rawCompact) {
        allRows.push(buildCompactGenomicRow(true));
        return;
      }
      if (!parsed || parsed.ref === parsed.alt) {
        const invalidRow = buildCompactGenomicRow(true);
        invalidRows.push(invalidRow);
        allRows.push(invalidRow);
        return;
      }
      const validRow = buildCompactGenomicRow(false);
      validRows.push(validRow);
      allRows.push(validRow);
      return;
    }

    if (mode === '4col_genomic') {
      const chrom = (row.chrom || '').trim();
      const pos = (row.pos || '').trim().replace(/[,\s]/g, '');
      const ref = (row.ref || '').trim().toUpperCase();
      const alt = (row.alt || '').trim().toUpperCase();
      const originalColumns: Record<string, string> = {
        [coreCols[0]]: chrom,
        [coreCols[1]]: row.pos.trim(),
        [coreCols[2]]: ref,
        [coreCols[3]]: alt,
        ...extraColumns,
      };
      const cleanChr = chrom.replace(/^chr/i, '').toUpperCase();
      const coordLabel = chrom || pos || ref || alt ? `chr${cleanChr || '?'}:${pos || '?'} ${ref || '?'}>${alt || '?'}` : '';

      const buildGenomicRow = (isSkippedPlaceholder: boolean): VariantInputRow => ({
        id: row.id,
        rowIndex: idx + 1,
        gene: cleanChr ? `chr${cleanChr}` : '',
        hgvs: coordLabel,
        genomicCompact: formatCompactGenomicString(cleanChr, pos, ref, alt),
        chrom: cleanChr,
        pos,
        ref,
        alt,
        originalColumns,
        extraColumns,
        isSkippedPlaceholder,
      });

      if (!chrom && !pos && !ref && !alt) {
        allRows.push(buildGenomicRow(true));
        return;
      }
      if (
        !chrom ||
        !pos ||
        !ref ||
        !alt ||
        !isValidChrom(chrom) ||
        !isValidGenomicPos(pos) ||
        !isValidGenomicAllele(ref) ||
        !isValidGenomicAllele(alt) ||
        ref === alt
      ) {
        const invalidRow = buildGenomicRow(true);
        invalidRows.push(invalidRow);
        allRows.push(invalidRow);
        return;
      }
      const validRow = buildGenomicRow(false);
      validRows.push(validRow);
      allRows.push(validRow);
      return;
    }

    // Standard HGVS.c modes: 3col_transcript, 3col_protein, 2col_mane
    const gene = row.gene.trim();
    const hgvs = row.hgvs.trim();
    const transcript = mode === '3col_transcript' ? row.transcript.trim() : '';
    const proteinChange = mode === '3col_protein' ? row.proteinChange.trim() : '';

    const originalColumns: Record<string, string> =
      mode === '3col_transcript'
        ? {
            [coreCols[0]]: gene,
            [coreCols[1]]: transcript,
            [coreCols[2]]: hgvs,
            ...extraColumns,
          }
        : {
            [coreCols[0]]: gene,
            [coreCols[1]]: hgvs,
            ...(mode === '3col_protein' ? { [coreCols[2]]: proteinChange } : {}),
            ...extraColumns,
          };

    const buildRowObj = (isSkippedPlaceholder: boolean): VariantInputRow => ({
      id: row.id,
      rowIndex: idx + 1,
      gene,
      hgvs,
      transcript: mode === '3col_transcript' ? transcript : undefined,
      proteinChange: mode === '3col_protein' ? proteinChange : undefined,
      originalColumns,
      extraColumns,
      isSkippedPlaceholder,
    });

    if (!gene && !hgvs && !transcript && !proteinChange) {
      // Completely blank row in spreadsheet — keep placeholder slot for 1-to-1 Excel alignment
      allRows.push(buildRowObj(true));
      return;
    }

    if (!gene || !hgvs || !isValidHgncSymbol(gene) || !isValidHgvsSyntax(hgvs)) {
      const invalidRow = buildRowObj(true);
      invalidRows.push(invalidRow);
      allRows.push(invalidRow);
      return;
    }

    const validRow = buildRowObj(false);
    validRows.push(validRow);
    allRows.push(validRow);
  });

  return { validRows, allRows, invalidRows, warnings, allColumnNames };
}
