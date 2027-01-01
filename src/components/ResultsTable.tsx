import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Search,
  Download,
  Trash2,
  Filter,
  X,
  AlertTriangle,
  SlidersHorizontal,
  Plus,
} from 'lucide-react';
import type { QueryStage, VariantAnnotationResult, VariantInputRow } from '../types';
import { VerdictText, isSafeHttpsUrl } from './VerdictDisplay';
import { evaluateConflictingWeight } from '../utils/conflictWeight';
import {
  useLanguage,
  localizeAcmgDirection,
  localizeAcmgStrength,
  localizeBackendNote,
  localizeReviewStrength,
  localizeSingleTermVerdict,
  localizeSourceLabel,
  localizeTranscriptSource,
  localizeVerdictLabel,
} from '../i18n';

export interface AnnotatedRow {
  input: VariantInputRow;
  status: 'pending' | 'loading' | 'done' | 'error';
  activeStage?: QueryStage;
  result?: VariantAnnotationResult;
  error?: string;
}

type ResultFilterType =
  | 'none'
  | 'prev_verdict_mapped'
  | 'reclassified'
  | 'not_reclassified'
  | 'current_classification'
  | 'gene'
  | 'transcript'
  | 'chromosome'
  | 'mapped'
  | 'in_progress'
  | 'clinvar_source'
  | 'franklin_source'
  | 'mapping_errors';

type FilterCombinator = 'AND' | 'OR';

interface FilterRule {
  id: string;
  combinator: FilterCombinator;
  type: ResultFilterType;
  prevVerdictTier: PrevVerdictMappedTier;
  currentTier: CurrentClassificationTier;
  geneQuery: string;
  transcriptQuery: string;
  chromosomeValue: string;
}

let filterRuleSeq = 1;
function createEmptyFilterRule(combinator: FilterCombinator = 'AND'): FilterRule {
  filterRuleSeq += 1;
  return {
    id: `flt_${filterRuleSeq}_${Date.now()}`,
    combinator,
    type: 'none',
    prevVerdictTier: '',
    currentTier: '',
    geneQuery: '',
    transcriptQuery: '',
    chromosomeValue: '',
  };
}

type PrevVerdictMappedTier =
  | ''
  | 'pathogenic'
  | 'likely_pathogenic'
  | 'vus'
  | 'likely_benign'
  | 'benign'
  | 'other'
  | 'unclassified';

interface PrevVerdictClassMap {
  pathogenic: string;
  likely_pathogenic: string;
  vus: string;
  likely_benign: string;
  benign: string;
  other: string;
}

const PREV_VERDICT_MAP_STORAGE_KEY = 'snv_reclass_prev_verdict_map_v1';

const DEFAULT_PREV_VERDICT_MAP: PrevVerdictClassMap = {
  pathogenic: '',
  likely_pathogenic: '',
  vus: '',
  likely_benign: '',
  benign: '',
  other: '',
};

const PREV_VERDICT_FIELD_KEYS: Array<keyof PrevVerdictClassMap> = [
  'pathogenic',
  'likely_pathogenic',
  'vus',
  'likely_benign',
  'benign',
  'other',
];

const PREV_VERDICT_FILTER_KEYS: Array<Exclude<PrevVerdictMappedTier, ''>> = [
  'pathogenic',
  'likely_pathogenic',
  'vus',
  'likely_benign',
  'benign',
  'other',
  'unclassified',
];

function loadSavedPrevVerdictMap(): PrevVerdictClassMap {
  try {
    const raw = localStorage.getItem(PREV_VERDICT_MAP_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREV_VERDICT_MAP };
    const parsed = JSON.parse(raw) as Partial<PrevVerdictClassMap>;
    return {
      pathogenic: typeof parsed.pathogenic === 'string' ? parsed.pathogenic : '',
      likely_pathogenic: typeof parsed.likely_pathogenic === 'string' ? parsed.likely_pathogenic : '',
      vus: typeof parsed.vus === 'string' ? parsed.vus : '',
      likely_benign: typeof parsed.likely_benign === 'string' ? parsed.likely_benign : '',
      benign: typeof parsed.benign === 'string' ? parsed.benign : '',
      other: typeof parsed.other === 'string' ? parsed.other : '',
    };
  } catch {
    return { ...DEFAULT_PREV_VERDICT_MAP };
  }
}

function getRawPrevVerdictValue(row: AnnotatedRow, extraColumnNames: string[]): string {
  const extras = row.input.extraColumns || {};
  // 1. Exact localized Previous_Verdict column (case-insensitive)
  const exactCol = extraColumnNames.find((col) => {
    const low = col.trim().toLowerCase();
    return (
      low === 'veredicto_previo' ||
      low === 'previous_verdict' ||
      low === 'vorherige_bewertung' ||
      low === 'verdict_precedent' ||
      low === 'verdict_précédent' ||
      low === 'verdetto_precedente' ||
      low === 'veredito_anterior'
    );
  });
  if (exactCol) return (extras[exactCol] || '').trim();

  // 2. Any column whose header indicates previous classification/verdict
  const prevKeywords = [
    'veredicto',
    'verdict',
    'verdetto',
    'veredito',
    'bewertung',
    'clasific',
    'classif',
    'klassif',
    'prev',
    'vorher',
    'preced',
    'précéd',
    'anter',
  ];
  const namedCol = extraColumnNames.find((col) => {
    const low = col.toLowerCase();
    return prevKeywords.some((kw) => low.includes(kw));
  });
  if (namedCol) return (extras[namedCol] || '').trim();

  // 3. Default first extra column
  if (extraColumnNames.length > 0) {
    return (extras[extraColumnNames[0]] || '').trim();
  }
  return '';
}

function classifyPreviousVerdict(
  rawValue: string,
  classMap: PrevVerdictClassMap
): Exclude<PrevVerdictMappedTier, ''> | 'unmapped' {
  const norm = rawValue.trim().toLowerCase();
  if (!norm) return 'unclassified';

  const order: Array<keyof PrevVerdictClassMap> = [
    'pathogenic',
    'likely_pathogenic',
    'vus',
    'likely_benign',
    'benign',
    'other',
  ];

  for (const key of order) {
    const tokens = classMap[key]
      .split(/[,;|]/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (tokens.includes(norm)) {
      return key;
    }
  }
  return 'unmapped';
}

type CurrentClassificationTier =
  | ''
  | 'benign'
  | 'likely_benign'
  | 'vus'
  | 'likely_pathogenic'
  | 'pathogenic'
  | 'conflicting'
  | 'other';

const CURRENT_CLASS_KEYS: Array<Exclude<CurrentClassificationTier, ''>> = [
  'benign',
  'likely_benign',
  'vus',
  'likely_pathogenic',
  'pathogenic',
  'conflicting',
  'other',
];

function getExactCurrentTier(
  result?: VariantAnnotationResult
): Exclude<CurrentClassificationTier, ''> | null {
  if (!result) return null;
  if ((result.verdictRawEn || '').toLowerCase().includes('conflicting')) {
    return 'conflicting';
  }
  switch (result.category) {
    case 'benign':
    case 'likely_benign':
    case 'likely_pathogenic':
    case 'pathogenic':
    case 'conflicting':
    case 'other':
      return result.category;
    case 'vus': {
      // Backwards compatibility for cached entries where non-standard ClinVar classifications
      // (e.g. drug response, risk factor, protective, association, affects, other) were stored as 'vus'.
      const raw = (result.verdictRawEn || result.verdictLabelEs || '').toLowerCase().trim();
      if (
        raw &&
        !raw.includes('uncertain significance') &&
        !raw.includes('significado incierto') &&
        !/\bvus\b/.test(raw)
      ) {
        return 'other';
      }
      return 'vus';
    }
    case 'franklin': {
      if (result.franklinResult && result.franklinResult.available === false) {
        return null;
      }
      const cls = (result.franklinResult?.classificationEn || result.verdictLabelEs || '').toLowerCase();
      if (cls.includes('unavailable') || cls.includes('sin respuesta') || cls.includes('sin clasificación')) {
        return null;
      }
      // Check VUS / Uncertain BEFORE pathogenic/benign so "VUS — Leaning Pathogenic/Benign" stays VUS
      if (cls.includes('vus') || cls.includes('uncertain') || cls.includes('incierto')) {
        return 'vus';
      }
      if (cls.includes('likely pathogenic') || cls.includes('probablemente patogénica')) {
        return 'likely_pathogenic';
      }
      if (cls.includes('pathogenic') || cls.includes('patogénica')) {
        return 'pathogenic';
      }
      if (cls.includes('likely benign') || cls.includes('probablemente benigna')) {
        return 'likely_benign';
      }
      if (cls.includes('benign') || cls.includes('benigna')) {
        return 'benign';
      }
      return 'vus';
    }
    default:
      return null;
  }
}

function isMappingErrorRow(row: AnnotatedRow): boolean {
  if (row.status === 'error') return true;
  if (!row.result) return false;
  return (
    row.result.category === 'error' ||
    row.result.category === 'not_found' ||
    row.result.proteinCheckStatus === 'not_matched'
  );
}

function isReclassifiedRow(
  row: AnnotatedRow,
  extraColumnNames: string[],
  classMap: PrevVerdictClassMap
): boolean {
  if (!isMappedRow(row) || !row.result) return false;
  const currTier = getExactCurrentTier(row.result);
  if (!currTier) return false;
  const prevTier = classifyPreviousVerdict(getRawPrevVerdictValue(row, extraColumnNames), classMap);
  // Non-empty unrecognized strings in Previous_Verdict must NEVER be falsely flagged as reclassified
  if (prevTier === 'unmapped') return false;
  // Any mapped variant with a truly blank previous classification now having a classification counts as reclassified
  if (prevTier === 'unclassified') return true;
  return prevTier !== currTier;
}

function isUnreclassifiedRow(
  row: AnnotatedRow,
  extraColumnNames: string[],
  classMap: PrevVerdictClassMap
): boolean {
  if (!isMappedRow(row) || !row.result) return false;
  const currTier = getExactCurrentTier(row.result);
  if (!currTier) return false;
  const prevTier = classifyPreviousVerdict(getRawPrevVerdictValue(row, extraColumnNames), classMap);
  if (prevTier === 'unclassified' || prevTier === 'unmapped') return false;
  return prevTier === currTier;
}

function isMappedRow(row: AnnotatedRow): boolean {
  return row.status === 'done' && Boolean(row.result) && !isMappingErrorRow(row);
}

function isInProgressRow(row: AnnotatedRow): boolean {
  return row.status === 'loading';
}

function isClinvarSourceRow(row: AnnotatedRow): boolean {
  return row.status === 'done' && row.result?.foundInClinVar === true;
}

function isFranklinSourceRow(row: AnnotatedRow): boolean {
  return row.status === 'done' && row.result?.category === 'franklin';
}

const CANONICAL_CHROMOSOMES: readonly string[] = [
  '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12',
  '13', '14', '15', '16', '17', '18', '19', '20', '21', '22',
  'X', 'Y', 'MT',
];

function normalizeChromosomeValue(raw?: string | null): string {
  if (!raw) return '';
  const clean = raw.trim().replace(/^chr/i, '').toUpperCase();
  const normalized = clean === 'M' ? 'MT' : clean;
  return /^(?:[1-9]|1[0-9]|2[0-2]|X|Y|MT)$/.test(normalized) ? normalized : '';
}

function getRowChromosome(row: AnnotatedRow): string {
  const direct = normalizeChromosomeValue(row.result?.chromosome || row.input.chrom);
  if (direct) return direct;

  const genomicKey = row.result?.franklinResult?.genomicKey || '';
  const keyMatch = genomicKey.match(/^(?:chr)?([1-9]|1[0-9]|2[0-2]|X|Y|M|MT)(?:[-:_]|$)/i);
  if (keyMatch) {
    return normalizeChromosomeValue(keyMatch[1]);
  }

  const compact = row.input.genomicCompact || '';
  const compactMatch = compact.match(/^(?:chr)?([1-9]|1[0-9]|2[0-2]|X|Y|M|MT)\s*[:\-_\s]/i);
  if (compactMatch) {
    return normalizeChromosomeValue(compactMatch[1]);
  }

  const allCols = { ...(row.input.originalColumns || {}), ...(row.input.extraColumns || {}) };
  for (const [colName, colVal] of Object.entries(allCols)) {
    if (/^(?:chr|chrom|chromosome|cromosoma|chromosom|cromossoma)$/i.test(colName.trim())) {
      const fromCol = normalizeChromosomeValue(colVal);
      if (fromCol) return fromCol;
    }
  }
  return '';
}

function getRowGeneCandidates(row: AnnotatedRow): string[] {
  const vals = [row.result?.gene, row.input.gene]
    .map((v) => (v || '').trim().toUpperCase())
    .filter((v) => v && !/^CHR(?:[1-9]|1[0-9]|2[0-2]|X|Y|M|MT)$/i.test(v) && !/^CLINVAR:/i.test(v));
  return Array.from(new Set(vals));
}

function getRowTranscriptCandidates(row: AnnotatedRow): string[] {
  const vals = [
    row.result?.resolvedTranscript,
    row.result?.inputTranscript,
    row.result?.franklinResult?.franklinTranscript,
    row.input.transcript,
  ]
    .map((v) => (v || '').trim().toUpperCase())
    .filter((v) => v && v !== '—' && v !== 'SIN COINCIDENCIA');
  return Array.from(new Set(vals));
}

function splitFilterTokens(raw: string): string[] {
  return raw
    .split(/[,;|\s]+/)
    .map((t) => t.trim().toUpperCase())
    .filter(Boolean);
}

function isRuleActive(rule: FilterRule, hasConfiguredPrevVerdict: boolean): boolean {
  switch (rule.type) {
    case 'prev_verdict_mapped':
      return hasConfiguredPrevVerdict && rule.prevVerdictTier !== '';
    case 'reclassified':
    case 'not_reclassified':
      return hasConfiguredPrevVerdict;
    case 'mapped':
    case 'in_progress':
    case 'clinvar_source':
    case 'franklin_source':
    case 'mapping_errors':
      return true;
    case 'current_classification':
      return rule.currentTier !== '';
    case 'gene':
      return rule.geneQuery.trim().length > 0;
    case 'transcript':
      return rule.transcriptQuery.trim().length > 0;
    case 'chromosome':
      return rule.chromosomeValue !== '';
    default:
      return false;
  }
}

function evaluateSingleRule(
  row: AnnotatedRow,
  rule: FilterRule,
  extraColumnNames: string[],
  prevVerdictMap: PrevVerdictClassMap
): boolean {
  switch (rule.type) {
    case 'prev_verdict_mapped': {
      const mappedPrev = classifyPreviousVerdict(
        getRawPrevVerdictValue(row, extraColumnNames),
        prevVerdictMap
      );
      return mappedPrev === rule.prevVerdictTier;
    }
    case 'reclassified':
      return isReclassifiedRow(row, extraColumnNames, prevVerdictMap);
    case 'not_reclassified':
      return isUnreclassifiedRow(row, extraColumnNames, prevVerdictMap);
    case 'current_classification':
      return getExactCurrentTier(row.result) === rule.currentTier;
    case 'gene': {
      const tokens = splitFilterTokens(rule.geneQuery);
      if (tokens.length === 0) return true;
      const rowGenes = getRowGeneCandidates(row);
      if (rowGenes.length === 0) return false;
      return tokens.some((tok) => rowGenes.some((g) => g === tok || g.includes(tok)));
    }
    case 'transcript': {
      const tokens = splitFilterTokens(rule.transcriptQuery);
      if (tokens.length === 0) return true;
      const rowTxs = getRowTranscriptCandidates(row);
      if (rowTxs.length === 0) return false;
      return tokens.some((tok) => {
        const tokBase = tok.split('.')[0];
        return rowTxs.some((tx) => {
          const txBase = tx.split('.')[0];
          return tx === tok || tx.includes(tok) || (tok.indexOf('.') === -1 && txBase === tokBase);
        });
      });
    }
    case 'chromosome': {
      const rowChr = getRowChromosome(row);
      return rowChr !== '' && rowChr === normalizeChromosomeValue(rule.chromosomeValue);
    }
    case 'mapped':
      return isMappedRow(row);
    case 'in_progress':
      return isInProgressRow(row);
    case 'clinvar_source':
      return isClinvarSourceRow(row);
    case 'franklin_source':
      return isFranklinSourceRow(row);
    case 'mapping_errors':
      return isMappingErrorRow(row);
    default:
      return true;
  }
}

function evaluateFilterRules(
  row: AnnotatedRow,
  rules: FilterRule[],
  extraColumnNames: string[],
  prevVerdictMap: PrevVerdictClassMap,
  hasConfiguredPrevVerdict: boolean
): boolean {
  const activeRules = rules.filter((r) => isRuleActive(r, hasConfiguredPrevVerdict));
  if (activeRules.length === 0) return true;

  // Standard boolean precedence: AND binds tighter than OR
  const orGroups: FilterRule[][] = [];
  let currentGroup: FilterRule[] = [];

  for (let i = 0; i < activeRules.length; i++) {
    const rule = activeRules[i];
    if (i > 0 && rule.combinator === 'OR') {
      if (currentGroup.length > 0) orGroups.push(currentGroup);
      currentGroup = [rule];
    } else {
      currentGroup.push(rule);
    }
  }
  if (currentGroup.length > 0) orGroups.push(currentGroup);

  return orGroups.some((group) =>
    group.every((rule) => evaluateSingleRule(row, rule, extraColumnNames, prevVerdictMap))
  );
}

interface ResultsTableProps {
  rows: AnnotatedRow[];
  extraColumnNames: string[];
  isRunning: boolean;
  onExportExcel: () => void;
  onExportFilteredExcel?: () => void;
  onFilteredRowIdsChange?: (ids: string[]) => void;
  onDeleteRow?: (rowId: string) => void;
  onRetryRow?: (rowId: string) => void;
}

export const ResultsTable: React.FC<ResultsTableProps> = ({
  rows,
  extraColumnNames,
  isRunning,
  onExportExcel,
  onExportFilteredExcel,
  onFilteredRowIdsChange,
  onDeleteRow,
  onRetryRow,
}) => {
  const { lang, t } = useLanguage();
  const rT = t.results;
  const prevVerdictFields = useMemo(
    () =>
      PREV_VERDICT_FIELD_KEYS.map((key) => ({
        key,
        label: rT.prevFields[key].label,
        placeholder: rT.prevFields[key].placeholder,
      })),
    [rT]
  );
  const prevVerdictFilterOptions = useMemo(
    () =>
      PREV_VERDICT_FILTER_KEYS.map((value) => ({
        value,
        label: rT.prevFilterLabels[value],
      })),
    [rT]
  );
  const currentClassificationOptions = useMemo(
    () =>
      CURRENT_CLASS_KEYS.map((value) => ({
        value,
        label: rT.currentClassLabels[value],
      })),
    [rT]
  );
  const prevColDisplay = t.csv.defaultPrevVerdictCol;

  const [filterRules, setFilterRules] = useState<FilterRule[]>(() => [createEmptyFilterRule('AND')]);
  const [prevVerdictMap, setPrevVerdictMap] = useState<PrevVerdictClassMap>(() =>
    loadSavedPrevVerdictMap()
  );
  const [draftPrevVerdictMap, setDraftPrevVerdictMap] = useState<PrevVerdictClassMap>(() =>
    loadSavedPrevVerdictMap()
  );
  const [hasConfiguredPrevVerdictInSession, setHasConfiguredPrevVerdictInSession] = useState(false);
  const [showPrevVerdictModal, setShowPrevVerdictModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    try {
      localStorage.setItem(PREV_VERDICT_MAP_STORAGE_KEY, JSON.stringify(prevVerdictMap));
    } catch {
      // Ignore storage errors
    }
  }, [prevVerdictMap]);

  const stats = useMemo(() => {
    let completed = 0;
    let processed = 0;
    let errored = 0;
    let cacheHits = 0;
    let pathogenic = 0;
    let conflicting = 0;
    let franklin = 0;
    let mapped = 0;
    let clinvarSource = 0;
    let mappingErrors = 0;
    let reclassified = 0;
    let unreclassified = 0;
    let inProgress = 0;
    const tierCounts: Record<Exclude<CurrentClassificationTier, ''>, number> = {
      benign: 0,
      likely_benign: 0,
      vus: 0,
      likely_pathogenic: 0,
      pathogenic: 0,
      conflicting: 0,
      other: 0,
    };
    const prevTierCounts: Record<Exclude<PrevVerdictMappedTier, ''>, number> = {
      pathogenic: 0,
      likely_pathogenic: 0,
      vus: 0,
      likely_benign: 0,
      benign: 0,
      other: 0,
      unclassified: 0,
    };

    const geneCounts: Record<string, number> = {};
    const transcriptCounts: Record<string, number> = {};
    const chromosomeCounts: Record<string, number> = {};

    for (const r of rows) {
      const rowGenes = getRowGeneCandidates(r);
      if (rowGenes[0]) {
        geneCounts[rowGenes[0]] = (geneCounts[rowGenes[0]] || 0) + 1;
      }
      const rowTxs = getRowTranscriptCandidates(r);
      if (rowTxs[0]) {
        transcriptCounts[rowTxs[0]] = (transcriptCounts[rowTxs[0]] || 0) + 1;
      }
      const rowChr = getRowChromosome(r);
      if (rowChr) {
        chromosomeCounts[rowChr] = (chromosomeCounts[rowChr] || 0) + 1;
      }

      const mappedPrev = classifyPreviousVerdict(
        getRawPrevVerdictValue(r, extraColumnNames),
        prevVerdictMap
      );
      if (mappedPrev !== 'unmapped') {
        prevTierCounts[mappedPrev] += 1;
      }

      if (isReclassifiedRow(r, extraColumnNames, prevVerdictMap)) {
        reclassified += 1;
      } else if (isUnreclassifiedRow(r, extraColumnNames, prevVerdictMap)) {
        unreclassified += 1;
      }

      if (isInProgressRow(r)) {
        inProgress += 1;
      }

      if (isMappingErrorRow(r)) {
        mappingErrors += 1;
      } else if (isMappedRow(r)) {
        mapped += 1;
      }
      if (isClinvarSourceRow(r)) {
        clinvarSource += 1;
      }
      if (r.status === 'done' || r.status === 'error') {
        processed += 1;
      }
      if (r.status === 'error') {
        errored += 1;
      }
      if (r.status === 'done' && r.result) {
        completed += 1;
        if (r.result.fromCache) cacheHits += 1;
        if (r.result.category === 'pathogenic' || r.result.category === 'likely_pathogenic') {
          pathogenic += 1;
        }
        if (r.result.category === 'conflicting') conflicting += 1;
        if (r.result.category === 'franklin') franklin += 1;

        const tier = getExactCurrentTier(r.result);
        if (tier) tierCounts[tier] += 1;
      }
    }

    const availableGenes = Object.keys(geneCounts).sort((a, b) => a.localeCompare(b));
    const availableTranscripts = Object.keys(transcriptCounts).sort((a, b) => a.localeCompare(b));
    const detectedChromosomes = CANONICAL_CHROMOSOMES.filter((c) => (chromosomeCounts[c] || 0) > 0);
    const availableChromosomes =
      detectedChromosomes.length > 0 ? detectedChromosomes : [...CANONICAL_CHROMOSOMES];

    return {
      total: rows.length,
      completed,
      processed,
      errored,
      cacheHits,
      pathogenic,
      conflicting,
      franklin,
      mapped,
      inProgress,
      clinvarSource,
      mappingErrors,
      reclassified,
      unreclassified,
      tierCounts,
      prevTierCounts,
      geneCounts,
      transcriptCounts,
      chromosomeCounts,
      availableGenes,
      availableTranscripts,
      availableChromosomes,
    };
  }, [rows, extraColumnNames, prevVerdictMap]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return rows.filter((row) => {
      if (
        !evaluateFilterRules(
          row,
          filterRules,
          extraColumnNames,
          prevVerdictMap,
          hasConfiguredPrevVerdictInSession
        )
      ) {
        return false;
      }

      if (q) {
        const extraValues = Object.values(row.input.extraColumns || {}).join(' ');
        const haystack = [
          row.input.gene,
          row.input.hgvs,
          row.input.transcript || '',
          row.input.clinvarId || '',
          row.input.chrom ? `chr${row.input.chrom}:${row.input.pos || ''} ${row.input.ref || ''}>${row.input.alt || ''}` : '',
          row.result?.gene || '',
          row.result?.normalizedHgvs || '',
          row.result?.clinvarVariationId || '',
          row.result?.clinvarAccession || '',
          row.result?.coordsHg19 || '',
          row.result?.coordsHg38 || '',
          extraValues,
          row.result?.resolvedTranscript || '',
          row.result?.verdictLabelEs || '',
          row.result
            ? localizeVerdictLabel(row.result.category, row.result.verdictLabelEs, lang, row.result)
            : '',
          row.result?.sourceLabel || '',
          row.result?.sourceLabel ? localizeSourceLabel(row.result.sourceLabel, lang) : '',
          row.result?.conflictSummaryText || '',
          row.result?.vusSummary || '',
          row.result?.franklinResult?.summaryText || '',
          row.result?.validationState || '',
          row.result?.discardedTranscripts?.join(' ') || '',
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      }

      return true;
    });
  }, [
    rows,
    filterRules,
    prevVerdictMap,
    hasConfiguredPrevVerdictInSession,
    searchQuery,
    extraColumnNames,
    lang,
  ]);

  const prevFilteredIdsKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const ids = filteredRows.map((r) => r.input.id);
    const nextKey = ids.join('\u0001');
    if (prevFilteredIdsKeyRef.current === nextKey) return;
    prevFilteredIdsKeyRef.current = nextKey;
    onFilteredRowIdsChange?.(ids);
  }, [filteredRows, onFilteredRowIdsChange]);

  const hasActiveFilter =
    filterRules.some((r) => isRuleActive(r, hasConfiguredPrevVerdictInSession)) ||
    filterRules.length > 1 ||
    searchQuery.trim().length > 0;

  const usesCenterClassMapping = filterRules.some(
    (r) =>
      r.type === 'prev_verdict_mapped' ||
      r.type === 'reclassified' ||
      r.type === 'not_reclassified'
  );

  const handleUpdateFilterRule = (ruleId: string, patch: Partial<FilterRule>) => {
    setFilterRules((prev) =>
      prev.map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule))
    );
  };

  const handleFilterTypeChange = (ruleId: string, nextType: ResultFilterType) => {
    setFilterRules((prev) =>
      prev.map((rule) => {
        if (rule.id !== ruleId) return rule;
        return {
          ...rule,
          type: nextType,
          prevVerdictTier: nextType === 'prev_verdict_mapped' ? rule.prevVerdictTier : '',
          currentTier: nextType === 'current_classification' ? rule.currentTier : '',
          geneQuery: nextType === 'gene' ? rule.geneQuery : '',
          transcriptQuery: nextType === 'transcript' ? rule.transcriptQuery : '',
          chromosomeValue: nextType === 'chromosome' ? rule.chromosomeValue : '',
        };
      })
    );
    if (
      (nextType === 'prev_verdict_mapped' ||
        nextType === 'reclassified' ||
        nextType === 'not_reclassified') &&
      !hasConfiguredPrevVerdictInSession
    ) {
      setDraftPrevVerdictMap({ ...prevVerdictMap });
      setShowPrevVerdictModal(true);
    }
  };

  const handleAddFilterRule = () => {
    setFilterRules((prev) => [...prev, createEmptyFilterRule('AND')]);
  };

  const handleRemoveFilterRule = (ruleId: string) => {
    setFilterRules((prev) => {
      const remaining = prev.filter((r) => r.id !== ruleId);
      return remaining.length > 0 ? remaining : [createEmptyFilterRule('AND')];
    });
  };

  const handleResetFilters = () => {
    setFilterRules([createEmptyFilterRule('AND')]);
    setSearchQuery('');
  };

  const handleOpenPrevVerdictModal = () => {
    setDraftPrevVerdictMap({ ...prevVerdictMap });
    setShowPrevVerdictModal(true);
  };

  const handleSavePrevVerdictMap = (e: React.FormEvent) => {
    e.preventDefault();
    setPrevVerdictMap({ ...draftPrevVerdictMap });
    setHasConfiguredPrevVerdictInSession(true);
    setShowPrevVerdictModal(false);
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const hasFranklinRows = stats.franklin > 0;
  const totalColSpan = 9 + (hasFranklinRows ? 1 : 0) + extraColumnNames.length + (onDeleteRow ? 1 : 0);

  if (rows.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-10 flex flex-col items-center justify-center text-center">
        <h3 className="text-base font-semibold text-slate-900">{rT.emptyTitle}</h3>
        <p className="text-xs text-slate-500 max-w-lg mt-1.5 leading-relaxed">{rT.emptyBody}</p>
      </div>
    );
  }

  return (
    <div className="min-w-0 flex flex-col gap-4">
      {/* Summary KPI strip (flat hairline dividers, tabular numbers) */}
      <div className="bg-white border border-slate-200 rounded-lg grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
        <div className="p-4">
          <div className="text-xs text-slate-500">{rT.kpiBatch}</div>
          <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900">
            {stats.processed}
            <span className="text-sm font-normal text-slate-400">/{stats.total}</span>
            {stats.errored > 0 && (
              <span className="text-xs font-normal text-red-600 ml-1.5">
                ({stats.errored} err)
              </span>
            )}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">{rT.kpiPathogenic}</div>
          <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-red-700">
            {stats.pathogenic}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">{rT.kpiConflictingFranklin}</div>
          <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-amber-700">
            {stats.conflicting + stats.franklin}
            <span className="text-xs font-normal text-slate-400 ml-1.5">
              ({stats.conflicting} conf · {stats.franklin} Frk)
            </span>
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">{rT.kpiCache}</div>
          <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900">
            {stats.cacheHits}
          </div>
        </div>
      </div>

      {/* Boolean Filter Builder Bar (AND / OR) + Search + Inline Excel button */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-3.5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-start justify-between gap-3">
          <div className="flex flex-col gap-2 flex-1 min-w-0">
            {filterRules.map((rule, idx) => (
              <div key={rule.id} className="flex flex-wrap items-center gap-2">
                {idx === 0 ? (
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 min-w-[78px]">
                    <Filter className="w-3.5 h-3.5 text-slate-500" />
                    <label htmlFor={`result-filter-type-${rule.id}`} className="whitespace-nowrap">
                      {rT.filterBy}
                    </label>
                  </div>
                ) : (
                  <select
                    aria-label={rT.logicOpAria(idx + 1)}
                    value={rule.combinator}
                    onChange={(e) =>
                      handleUpdateFilterRule(rule.id, {
                        combinator: e.target.value as FilterCombinator,
                      })
                    }
                    className="w-[78px] px-2 py-1.5 text-xs font-semibold font-mono bg-sky-100 border border-sky-300 rounded-md text-slate-900 focus:outline-none focus:bg-sky-50 focus:ring-2 focus:ring-[#007A33]/20 focus:border-[#007A33]"
                  >
                    <option value="AND">AND</option>
                    <option value="OR">OR</option>
                  </select>
                )}

                <select
                  id={`result-filter-type-${rule.id}`}
                  aria-label={rT.selectFilterAria(idx + 1)}
                  value={rule.type}
                  onChange={(e) => handleFilterTypeChange(rule.id, e.target.value as ResultFilterType)}
                  className="px-2.5 py-1.5 text-xs font-medium bg-sky-100 border border-sky-300 rounded-md text-slate-900 focus:outline-none focus:bg-sky-50 focus:ring-2 focus:ring-[#007A33]/20 focus:border-[#007A33]"
                >
                  <option value="none">
                    {idx === 0 ? rT.filterNoneAll(stats.total) : rT.filterSelectCondition}
                  </option>
                  <option value="mapped">{rT.filterMapped(stats.mapped)}</option>
                  <option value="in_progress">{rT.filterInProgress(stats.inProgress)}</option>
                  <option value="clinvar_source">{rT.filterClinvar(stats.clinvarSource)}</option>
                  <option value="franklin_source">{rT.filterFranklin(stats.franklin)}</option>
                  <option value="reclassified">{rT.filterReclassified(stats.reclassified)}</option>
                  <option value="not_reclassified">{rT.filterNotReclassified(stats.unreclassified)}</option>
                  <option value="prev_verdict_mapped">{rT.filterPrevClass}</option>
                  <option value="current_classification">{rT.filterCurrentClass}</option>
                  <option value="gene">{rT.filterGene}</option>
                  <option value="transcript">{rT.filterTranscript}</option>
                  <option value="chromosome">{rT.filterChromosome}</option>
                  <option value="mapping_errors">{rT.filterMappingErrors(stats.mappingErrors)}</option>
                </select>

                {rule.type === 'prev_verdict_mapped' &&
                  (hasConfiguredPrevVerdictInSession ? (
                    <select
                      aria-label={rT.selectPrevClassAria}
                      value={rule.prevVerdictTier}
                      onChange={(e) =>
                        handleUpdateFilterRule(rule.id, {
                          prevVerdictTier: e.target.value as PrevVerdictMappedTier,
                        })
                      }
                      className="px-2.5 py-1.5 text-xs font-medium bg-sky-100 border border-sky-300 rounded-md text-slate-900 focus:outline-none focus:bg-sky-50 focus:ring-2 focus:ring-[#007A33]/20 focus:border-[#007A33]"
                    >
                      <option value="">{rT.selectPrevClassPlaceholder}</option>
                      {prevVerdictFilterOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label} ({stats.prevTierCounts[opt.value]})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <button
                      type="button"
                      onClick={handleOpenPrevVerdictModal}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-amber-950 bg-[#FEF9C3] border border-amber-300 hover:bg-amber-100 rounded-md whitespace-nowrap"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      {rT.assignPrevClassesRequired(prevColDisplay)}
                    </button>
                  ))}

                {(rule.type === 'reclassified' || rule.type === 'not_reclassified') &&
                  !hasConfiguredPrevVerdictInSession && (
                    <button
                      type="button"
                      onClick={handleOpenPrevVerdictModal}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-amber-950 bg-[#FEF9C3] border border-amber-300 hover:bg-amber-100 rounded-md whitespace-nowrap"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      {rT.assignPrevClassesRequired(prevColDisplay)}
                    </button>
                  )}

                {rule.type === 'current_classification' && (
                  <select
                    aria-label={rT.selectCurrentClassAria}
                    value={rule.currentTier}
                    onChange={(e) =>
                      handleUpdateFilterRule(rule.id, {
                        currentTier: e.target.value as CurrentClassificationTier,
                      })
                    }
                    className="px-2.5 py-1.5 text-xs font-medium bg-sky-100 border border-sky-300 rounded-md text-slate-900 focus:outline-none focus:bg-sky-50 focus:ring-2 focus:ring-[#007A33]/20 focus:border-[#007A33]"
                  >
                    <option value="">{rT.selectCurrentClassPlaceholder}</option>
                    {currentClassificationOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label} ({stats.tierCounts[opt.value]})
                      </option>
                    ))}
                  </select>
                )}

                {rule.type === 'gene' && (
                  <input
                    type="text"
                    list="results-filter-genes-datalist"
                    aria-label={rT.filterGeneAria}
                    value={rule.geneQuery}
                    onChange={(e) =>
                      handleUpdateFilterRule(rule.id, { geneQuery: e.target.value })
                    }
                    placeholder={rT.filterGenePlaceholder}
                    className="w-48 px-2.5 py-1.5 text-xs font-mono font-medium bg-sky-100 border border-sky-300 rounded-md text-slate-900 placeholder:text-slate-500 placeholder:font-sans focus:outline-none focus:bg-sky-50 focus:ring-2 focus:ring-[#007A33]/20 focus:border-[#007A33]"
                  />
                )}

                {rule.type === 'transcript' && (
                  <input
                    type="text"
                    list="results-filter-transcripts-datalist"
                    aria-label={rT.filterTranscriptAria}
                    value={rule.transcriptQuery}
                    onChange={(e) =>
                      handleUpdateFilterRule(rule.id, { transcriptQuery: e.target.value })
                    }
                    placeholder={rT.filterTranscriptPlaceholder}
                    className="w-52 px-2.5 py-1.5 text-xs font-mono font-medium bg-sky-100 border border-sky-300 rounded-md text-slate-900 placeholder:text-slate-500 placeholder:font-sans focus:outline-none focus:bg-sky-50 focus:ring-2 focus:ring-[#007A33]/20 focus:border-[#007A33]"
                  />
                )}

                {rule.type === 'chromosome' && (
                  <select
                    aria-label={rT.selectChromosomeAria}
                    value={rule.chromosomeValue}
                    onChange={(e) =>
                      handleUpdateFilterRule(rule.id, { chromosomeValue: e.target.value })
                    }
                    className="px-2.5 py-1.5 text-xs font-mono font-medium bg-sky-100 border border-sky-300 rounded-md text-slate-900 focus:outline-none focus:bg-sky-50 focus:ring-2 focus:ring-[#007A33]/20 focus:border-[#007A33]"
                  >
                    <option value="">{rT.selectChromosomePlaceholder}</option>
                    {stats.availableChromosomes.map((chr) => (
                      <option key={chr} value={chr}>
                        chr{chr} ({stats.chromosomeCounts[chr] || 0})
                      </option>
                    ))}
                  </select>
                )}

                {filterRules.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleRemoveFilterRule(rule.id)}
                    aria-label={rT.removeConditionAria(idx + 1)}
                    title={rT.removeConditionTitle}
                    className="p-1 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}

            <datalist id="results-filter-genes-datalist">
              {stats.availableGenes.map((g) => (
                <option key={g} value={g}>
                  {g} ({stats.geneCounts[g]})
                </option>
              ))}
            </datalist>
            <datalist id="results-filter-transcripts-datalist">
              {stats.availableTranscripts.map((tx) => (
                <option key={tx} value={tx}>
                  {tx} ({stats.transcriptCounts[tx]})
                </option>
              ))}
            </datalist>

            {/* Filter builder controls: Add AND/OR condition, Center nomenclature button, Count & Reset */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={handleAddFilterRule}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
              >
                <Plus className="w-3 h-3" />
                {rT.addFilterBtn}
              </button>

              {usesCenterClassMapping && hasConfiguredPrevVerdictInSession && (
                <button
                  type="button"
                  onClick={handleOpenPrevVerdictModal}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-sky-950 bg-sky-100 border border-sky-300 hover:bg-sky-200/70 rounded-md whitespace-nowrap"
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  {rT.editPrevClassesBtn(prevColDisplay)}
                </button>
              )}

              {hasActiveFilter && (
                <div className="inline-flex items-center gap-2 text-xs text-slate-600 pl-1">
                  <span className="font-mono tabular-nums text-slate-700">
                    {filteredRows.length}/{stats.total}
                  </span>
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900 hover:underline whitespace-nowrap"
                  >
                    <X className="w-3 h-3" />
                    {rT.clearFiltersBtn}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0 justify-end">
            <div className="relative flex-1 sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={rT.searchPlaceholder}
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#007A33]"
              />
            </div>

            {stats.processed > 0 && (
              <div className="inline-flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={onExportExcel}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {rT.downloadXlsx}
                </button>
                {onExportFilteredExcel && hasActiveFilter && (
                  <button
                    type="button"
                    onClick={onExportFilteredExcel}
                    disabled={isRunning || filteredRows.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#007A33] bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {rT.filteredXlsx}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* High-density clinical data table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 pl-4 pr-2 w-8"></th>
                <th className="py-2.5 px-3">{rT.colVariant}</th>
                <th className="py-2.5 px-3">{rT.colTranscript}</th>
                {extraColumnNames.map((col) => (
                  <th key={col} className="py-2.5 px-3 whitespace-nowrap bg-slate-100/60 text-slate-700">
                    {col}
                  </th>
                ))}
                <th className="py-2.5 px-3">{rT.colCurrentVerdict}</th>
                {hasFranklinRows && (
                  <th className="py-2.5 px-3">{rT.colFranklinCriteria}</th>
                )}
                <th className="py-2.5 px-3 whitespace-nowrap">{rT.colDate}</th>
                <th className="py-2.5 px-3">{rT.colStrength}</th>
                <th className="py-2.5 px-3 whitespace-nowrap">{rT.colCoordsHg19}</th>
                <th className="py-2.5 px-3 whitespace-nowrap">{rT.colCoordsHg38}</th>
                <th className="py-2.5 pl-3 pr-4">{rT.colSource}</th>
                {onDeleteRow && <th className="py-2.5 px-2 w-10 text-center"></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredRows.map((row) => {
                const res = row.result;
                const isExpanded = !!expandedIds[row.input.id];
                const hasDetails = Boolean(
                  res &&
                    (res.vusSummary ||
                      (res.conflictingSubmissions && res.conflictingSubmissions.length > 0) ||
                      res.franklinResult ||
                      res.maneWarning ||
                      res.proteinCheckNote ||
                      (res.discardedTranscripts && res.discardedTranscripts.length > 0))
                );

                return (
                  <React.Fragment key={row.input.id}>
                    <tr
                      onClick={() => hasDetails && toggleExpand(row.input.id)}
                      className={`transition-colors ${
                        hasDetails ? 'cursor-pointer hover:bg-slate-50/90' : 'hover:bg-slate-50/40'
                      } ${isExpanded ? 'bg-slate-50/80' : ''}`}
                    >
                      <td className="py-3 pl-4 pr-2 text-slate-400 align-top">
                        {hasDetails && (
                          <button
                            type="button"
                            aria-label={isExpanded ? rT.collapseDetails : rT.expandDetails}
                            className="p-0.5 text-slate-500 hover:text-slate-900"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </button>
                        )}
                      </td>

                      <td className="py-3 px-3 align-top">
                        <div className="font-mono font-semibold text-slate-900">
                          {res?.gene || row.input.gene}{' '}
                          <span className="font-normal text-slate-700">
                            {res?.normalizedHgvs || row.input.hgvs}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono tabular-nums">{rT.rowNum(row.input.rowIndex)}</span>
                          {row.input.clinvarId && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-sky-800">ID {row.input.clinvarId}</span>
                            </>
                          )}
                          {row.input.chrom && row.input.pos && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-indigo-800">
                                chr{row.input.chrom}:{row.input.pos} {row.input.ref}&gt;{row.input.alt}
                              </span>
                            </>
                          )}
                          {res?.isNearIntronic && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-700 font-medium">{rT.intronicPos}</span>
                            </>
                          )}
                          {res?.validationState === '3_PRIME_UTR' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border bg-sky-50 text-sky-800 border-sky-200">
                                {res.validationState}
                              </span>
                            </>
                          )}
                          {res?.fromCache && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{rT.localCache}</span>
                            </>
                          )}
                          {res && typeof res.latencyMs === 'number' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{res.latencyMs} ms</span>
                            </>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3 align-top">
                        {res?.proteinCheckStatus === 'not_matched' ? (
                          <div>
                            <div className="font-mono text-slate-400">—</div>
                            {res.failFastCode && (
                              <div className="font-mono text-[10px] font-semibold text-amber-900 mt-0.5">
                                {res.failFastCode}
                              </div>
                            )}
                            <div className="text-[11px] text-amber-800 font-medium mt-0.5">
                              {res.isNearIntronic
                                ? rT.noIntronicMatch(res.normalizedHgvs || row.input.hgvs)
                                : res.inputProteinChange || row.input.proteinChange
                                  ? rT.noProteinMatchShort(res.inputProteinChange || row.input.proteinChange || '')
                                  : rT.noRefMatch(res.normalizedHgvs || row.input.hgvs)}
                            </div>
                            {res.discardedTranscripts && res.discardedTranscripts.length > 0 ? (
                              <div className="text-[11px] text-slate-600 mt-0.5 max-w-[260px] leading-snug">
                                {rT.nonMatchingTranscripts}
                                <span className="font-mono text-slate-700">
                                  {res.discardedTranscripts.join(', ')}
                                </span>
                              </div>
                            ) : res.proteinCheckNote ? (
                              <div className="text-[11px] text-slate-600 mt-0.5 max-w-[280px] leading-snug">
                                {localizeBackendNote(res.proteinCheckNote, lang)}
                              </div>
                            ) : null}
                          </div>
                        ) : res?.category === 'not_found' && !res.resolvedTranscript ? (
                          <span className="text-slate-300">—</span>
                        ) : (
                          <>
                            <div className="font-mono font-medium text-slate-900">
                              {res?.resolvedTranscript ||
                                (row.status !== 'done'
                                  ? row.input.transcript
                                  : /^NM_/i.test(row.input.transcript || '')
                                    ? row.input.transcript
                                    : '') ||
                                '—'}
                            </div>
                            {res && res.resolvedTranscript && (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {localizeTranscriptSource(res.transcriptSource, lang)}
                              </div>
                            )}
                            {res?.proteinCheckStatus === 'matched' && (
                              <div className="text-[11px] text-[#007A33] font-medium mt-0.5">
                                {res.matchedProteinChange || res.inputProteinChange
                                  ? rT.matchesProtein(res.matchedProteinChange || res.inputProteinChange || '')
                                  : rT.refVerified}
                              </div>
                            )}
                          </>
                        )}
                      </td>

                      {extraColumnNames.map((col) => (
                        <td
                          key={col}
                          className="py-3 px-3 align-top text-slate-700 bg-slate-50/40 whitespace-nowrap"
                        >
                          {row.input.extraColumns?.[col] || <span className="text-slate-300">—</span>}
                        </td>
                      ))}

                      <td className="py-3 px-3 align-top">
                        {row.status === 'pending' && (
                          <span className="text-slate-400">{rT.queued}</span>
                        )}
                        {row.status === 'loading' && (
                          <span className="text-[#007A33] font-medium">
                            {row.activeStage ? rT.queryStages[row.activeStage] : rT.queryingNcbi}
                          </span>
                        )}
                        {row.status === 'error' && (
                          <div className="flex flex-col items-start gap-1">
                            <VerdictText
                              category="error"
                              label={row.error || rT.queryError}
                            />
                            {onRetryRow && !isRunning && (
                              <button
                                type="button"
                                onClick={() => onRetryRow(row.input.id)}
                                className="text-[11px] font-medium text-[#007A33] hover:underline"
                              >
                                {rT.retry}
                              </button>
                            )}
                          </div>
                        )}
                        {row.status === 'done' && res && (
                          (() => {
                            const conflictWeight =
                              res.category === 'conflicting'
                                ? evaluateConflictingWeight(
                                    res.conflictingSubmissions,
                                    res.conflictSummaryText
                                  )
                                : null;
                            const conflictSubTextClass =
                              conflictWeight?.tendency === 'pathogenic'
                                ? 'text-red-700/90'
                                : conflictWeight?.tendency === 'benign'
                                  ? 'text-emerald-700/90'
                                  : 'text-slate-500';
                            return (
                              <div>
                                <VerdictText
                                  category={res.category}
                                  label={localizeVerdictLabel(res.category, res.verdictLabelEs, lang, res)}
                                  conflictTendency={conflictWeight?.tendency}
                                />
                                {res.failFastCode === 'UNRESOLVED_TIMEOUT' && onRetryRow && !isRunning && (
                                  <button
                                    type="button"
                                    onClick={() => onRetryRow(row.input.id)}
                                    className="block mt-1 text-[11px] font-medium text-[#007A33] hover:underline"
                                  >
                                    {rT.retry}
                                  </button>
                                )}
                                {res.category === 'vus' && res.vusSummary && (
                                  <p className="text-[11px] text-slate-600 mt-1 line-clamp-2 max-w-xs leading-snug">
                                    {res.vusSummary}
                                  </p>
                                )}
                                {res.category === 'conflicting' && conflictWeight && (
                                  <p className={`text-[11px] ${conflictSubTextClass} mt-1 leading-snug max-w-sm`}>
                                    {rT.weightingShort(
                                      conflictWeight.tendencyLabelEs,
                                      conflictWeight.counts.b,
                                      conflictWeight.counts.lb,
                                      conflictWeight.counts.vus,
                                      conflictWeight.counts.lp,
                                      conflictWeight.counts.p
                                    )}
                                  </p>
                                )}
                                {res.category === 'franklin' && res.franklinResult && (
                                  <p className="text-[11px] text-teal-800 mt-1">
                                    {res.franklinResult.available &&
                                    res.franklinResult.franklinScore !== null &&
                                    res.franklinResult.franklinScore !== undefined
                                      ? `Franklin score: ${res.franklinResult.franklinScore}`
                                      : rT.clickFranklinDetails}
                                  </p>
                                )}
                              </div>
                            );
                          })()
                        )}
                      </td>

                      {hasFranklinRows && (
                        <td className="py-3 px-3 align-top max-w-[240px]">
                          {row.status === 'done' &&
                          res?.category === 'franklin' &&
                          res.franklinResult &&
                          res.franklinResult.criteria.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {res.franklinResult.criteria.map((c, idx) => (
                                <span
                                  key={`${c.code}_${idx}`}
                                  className={`font-mono text-[11px] font-medium px-1.5 py-0.5 rounded border ${
                                    c.direction === 'Patogénico'
                                      ? 'bg-red-50 text-red-800 border-red-200'
                                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  }`}
                                >
                                  {c.code}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                      )}

                      <td className="py-3 px-3 align-top font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {res?.verdictDate ? res.verdictDate : <span className="text-slate-300">—</span>}
                      </td>

                      <td className="py-3 px-3 align-top text-slate-700 max-w-[210px]">
                        {res?.reviewStrengthLabel ? (
                          <span className="leading-snug block">{localizeReviewStrength(res, lang)}</span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>

                      <td className="py-3 px-3 align-top font-mono text-[11px] text-slate-700 whitespace-nowrap">
                        {res?.coordsHg19 ? (
                          res.coordsHg19
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>

                      <td className="py-3 px-3 align-top font-mono text-[11px] text-slate-700 whitespace-nowrap">
                        {res?.coordsHg38 ? (
                          res.coordsHg38
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>

                      <td className="py-3 pl-3 pr-4 align-top whitespace-nowrap">
                        {res?.sourceLabel ? (
                          isSafeHttpsUrl(res.sourceUrl) ? (
                            <a
                              href={res.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-[#007A33] hover:text-[#006128] hover:underline font-medium"
                            >
                              <span>{localizeSourceLabel(res.sourceLabel, lang)}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          ) : (
                            <span className="text-slate-700">{localizeSourceLabel(res.sourceLabel, lang)}</span>
                          )
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>

                      {onDeleteRow && (
                        <td className="py-3 px-2 align-top text-center">
                          {!isRunning && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteRow(row.input.id);
                              }}
                              title={rT.deleteRowTitle(row.input.rowIndex)}
                              aria-label={rT.deleteRowTitle(row.input.rowIndex)}
                              className="p-1 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      )}
                    </tr>

                    {/* Expanded Detail Panel: VUS Summary / Conflicting Submissions / Franklin ACMG */}
                    {isExpanded && res && (
                      <tr className="bg-slate-50/70">
                        <td colSpan={totalColSpan} className="px-6 py-4 border-t border-slate-200/80">
                          <div className="space-y-4 max-w-4xl">
                            {res.proteinCheckNote && res.proteinCheckStatus === 'matched' && (
                              <div className="p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-950">
                                <span className="font-semibold">{rT.proteinVerificationLabel}</span>
                                {localizeBackendNote(res.proteinCheckNote, lang)}
                              </div>
                            )}
                            {res.proteinCheckStatus === 'not_matched' && (
                              <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                                <div>
                                  <span className="font-semibold">
                                    {res.inputProteinChange
                                      ? rT.noProteinMatchLabel(res.inputProteinChange)
                                      : rT.noTranscriptMatchLabel}
                                  </span>
                                  {rT.noTranscriptSelectedMsg}
                                </div>
                                {res.proteinCheckNote && (
                                  <div>{localizeBackendNote(res.proteinCheckNote, lang)}</div>
                                )}
                                {res.discardedTranscripts && res.discardedTranscripts.length > 0 && (
                                  <div>
                                    <span className="font-semibold">{rT.nonMatchingTranscripts}</span>
                                    <span className="font-mono">{res.discardedTranscripts.join(', ')}</span>
                                  </div>
                                )}
                              </div>
                            )}
                            {res.maneWarning && res.proteinCheckStatus !== 'not_matched' && (
                              <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
                                <span className="font-semibold">{rT.maneNoteLabel}</span>
                                {localizeBackendNote(res.maneWarning, lang)}
                              </div>
                            )}

                            {/* Requirement 5: VUS Summary */}
                            {res.category === 'vus' && (
                              <div className="space-y-1.5">
                                <h4 className="text-xs font-semibold text-slate-900">
                                  {rT.vusSummaryTitle} ({res.verdictDate} ·{' '}
                                  {localizeSourceLabel(res.sourceLabel, lang)})
                                </h4>
                                <p className="text-xs text-slate-700 leading-relaxed bg-white p-3 rounded-md border border-slate-200">
                                  {res.vusSummary}
                                </p>
                              </div>
                            )}

                            {/* Requirement 6: Conflicting Submissions Table */}
                            {res.category === 'conflicting' &&
                              res.conflictingSubmissions &&
                              res.conflictingSubmissions.length > 0 && (() => {
                                const cw = evaluateConflictingWeight(
                                  res.conflictingSubmissions,
                                  res.conflictSummaryText
                                );
                                const cwColor =
                                  cw?.tendency === 'pathogenic'
                                    ? 'text-red-700'
                                    : cw?.tendency === 'benign'
                                      ? 'text-emerald-700'
                                      : 'text-slate-600';
                                return (
                                <div className="space-y-2">
                                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                                    <h4 className="text-xs font-semibold text-slate-900">
                                      {rT.conflictingTitle(res.conflictingSubmissions.length)}
                                    </h4>
                                    {cw && (
                                      <span className={`text-[11px] font-medium ${cwColor}`}>
                                        {rT.weightingLabel}
                                        {cw.tendencyLabelEs} ({rT.meanLabel}
                                        {cw.weightedMean >= 0 ? '+' : ''}
                                        {cw.weightedMean.toFixed(2)} · P=+2, LP=+1, VUS=0, LB=-1, B=-2)
                                      </span>
                                    )}
                                  </div>
                                  <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
                                    <table className="w-full text-left border-collapse text-xs">
                                      <thead>
                                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                                          <th className="py-2 px-3 font-medium">{rT.subColDate}</th>
                                          <th className="py-2 px-3 font-medium">{rT.subColVerdict}</th>
                                          <th className="py-2 px-3 font-medium">{rT.subColSubmitter}</th>
                                          <th className="py-2 px-3 font-medium">{rT.subColCriteria}</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-200">
                                        {res.conflictingSubmissions.map((sub, idx) => (
                                          <tr key={`${sub.accession || idx}`}>
                                            <td className="py-2 px-3 font-mono tabular-nums text-slate-700 whitespace-nowrap align-top">
                                              {sub.dateLastEvaluated}
                                            </td>
                                            <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap align-top">
                                              {localizeSingleTermVerdict(sub.verdict || sub.verdictEs, lang)}
                                            </td>
                                            <td className="py-2 px-3 text-slate-800 align-top">
                                              <div>
                                                {sub.submitter}
                                                {sub.accession && (
                                                  <span className="text-slate-400 font-mono ml-1.5">
                                                    {sub.accession}
                                                  </span>
                                                )}
                                              </div>
                                              {sub.condition && (
                                                <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                                                  {sub.condition}
                                                </div>
                                              )}
                                            </td>
                                            <td className="py-2 px-3 text-slate-600 align-top">
                                              {sub.reviewCriteria ? (
                                                <div className="font-medium text-slate-700">
                                                  {sub.reviewCriteria}
                                                </div>
                                              ) : sub.hasAssertionCriteria === false ? (
                                                <div className="text-[11px] text-amber-700 italic">
                                                  {lang === 'es' ? 'Sin criterios de aserción (0★)' : 'No assertion criteria (0★)'}
                                                </div>
                                              ) : null}
                                              {sub.comment && (
                                                <div className="mt-0.5 leading-snug">{sub.comment}</div>
                                              )}
                                              {!sub.reviewCriteria && sub.hasAssertionCriteria !== false && !sub.comment && '—'}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                                );
                              })()}

                            {/* Requirement 7: Franklin / ACMG Evaluation */}
                            {res.category === 'franklin' && res.franklinResult && (
                              <div className="space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <h4 className="text-xs font-semibold text-slate-900">
                                      {rT.franklinTitle}
                                    </h4>
                                    <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-2 font-mono">
                                      {res.franklinResult.genomicKey && (
                                        <span>{res.franklinResult.genomicKey}</span>
                                      )}
                                      {res.franklinResult.franklinScore !== undefined &&
                                        res.franklinResult.franklinScore !== null && (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span>Franklin score: {res.franklinResult.franklinScore}</span>
                                          </>
                                        )}
                                      {res.franklinResult.consequence && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span>{res.franklinResult.consequence}</span>
                                        </>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-3 flex-wrap">
                                    {res.foundInClinVar && res.clinvarVariationId && (
                                      <a
                                        href={`https://www.ncbi.nlm.nih.gov/clinvar/variation/${encodeURIComponent(res.clinvarVariationId)}/`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline whitespace-nowrap"
                                      >
                                        ClinVar ({res.clinvarAccession || res.clinvarVariationId})
                                        <ExternalLink className="w-3 h-3" />
                                      </a>
                                    )}
                                    {isSafeHttpsUrl(res.franklinResult.franklinUrl) && (
                                      <a
                                        href={res.franklinResult.franklinUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 hover:text-teal-900 hover:underline whitespace-nowrap"
                                      >
                                        {rT.openInFranklin}
                                        <ExternalLink className="w-3.5 h-3.5" />
                                      </a>
                                    )}
                                  </div>
                                </div>

                                <p className="text-xs text-slate-700 bg-white p-3 rounded-md border border-slate-200 leading-relaxed">
                                  {res.franklinResult.summaryText}
                                </p>

                                {res.franklinResult.criteria.length > 0 && (
                                  <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
                                    <table className="w-full text-left border-collapse text-xs">
                                      <thead>
                                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                                          <th className="py-2 px-3 font-medium">{rT.acmgColCriterion}</th>
                                          <th className="py-2 px-3 font-medium">{rT.acmgColDirection}</th>
                                          <th className="py-2 px-3 font-medium">{rT.acmgColStrength}</th>
                                          <th className="py-2 px-3 font-medium">{rT.acmgColEvidence}</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-200">
                                        {res.franklinResult.criteria.map((c, idx) => (
                                          <tr key={`${c.code}_${idx}`}>
                                            <td className="py-2 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                                              {c.code}
                                            </td>
                                            <td
                                              className={`py-2 px-3 font-medium whitespace-nowrap ${
                                                c.direction === 'Patogénico'
                                                  ? 'text-red-700'
                                                  : 'text-emerald-700'
                                              }`}
                                            >
                                              {localizeAcmgDirection(c.direction, lang)}
                                            </td>
                                            <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                                              {localizeAcmgStrength(c.strength, lang)}
                                            </td>
                                            <td className="py-2 px-3 text-slate-600">{c.evidence}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}

              {filteredRows.length === 0 && (
                <tr>
                  <td colSpan={totalColSpan} className="py-10 text-center text-slate-500">
                    {rT.noMatchingVariant}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Prominent modal popup for Previous_Verdict center database class assignment */}
      {showPrevVerdictModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="prev-verdict-modal-title"
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div className="bg-white border-2 border-amber-400 rounded-xl shadow-2xl max-w-lg w-full max-h-[calc(100vh-2rem)] overflow-y-auto">
            <div className="px-5 py-3.5 bg-[#FEF9C3] border-b border-amber-300 flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <h3 id="prev-verdict-modal-title" className="text-sm font-bold text-slate-900">
                    {rT.modalTitle(prevColDisplay)}
                  </h3>
                  <p className="text-xs text-slate-700 mt-0.5 leading-snug">
                    {rT.modalSubtitle(prevColDisplay)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPrevVerdictModal(false)}
                aria-label={rT.modalCloseAria}
                className="text-slate-500 hover:text-slate-900 p-0.5"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSavePrevVerdictMap} className="p-5 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                {rT.modalInstructions(prevColDisplay)}
              </p>

              <div className="space-y-2.5">
                {prevVerdictFields.map((field) => (
                  <div key={field.key} className="grid grid-cols-1 sm:grid-cols-[200px_1fr] items-center gap-2">
                    <label
                      htmlFor={`prev-map-${field.key}`}
                      className="text-xs font-semibold text-slate-800 whitespace-nowrap"
                    >
                      {field.label}
                    </label>
                    <input
                      id={`prev-map-${field.key}`}
                      type="text"
                      value={draftPrevVerdictMap[field.key]}
                      onChange={(e) =>
                        setDraftPrevVerdictMap((prev) => ({
                          ...prev,
                          [field.key]: e.target.value,
                        }))
                      }
                      placeholder={field.placeholder}
                      className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#007A33] focus:ring-2 focus:ring-[#007A33]/20"
                    />
                  </div>
                ))}
              </div>

              <div className="p-3 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-950 leading-relaxed">
                <strong className="font-semibold">{rT.modalNoticePrefix}</strong>{' '}
                {rT.modalNoticeBody(prevColDisplay)}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowPrevVerdictModal(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  {rT.modalCancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-[#007A33] hover:bg-[#006128] rounded-md transition-colors"
                >
                  {rT.modalApply}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
