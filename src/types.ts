export type InputMode =
  | '3col_transcript'
  | '3col_protein'
  | '2col_mane'
  | '1col_clinvar'
  | '4col_genomic';

export type GenomicInputFormat = '1col_compact' | '4col_split';

export const BATCH_LIMIT_BY_MODE: Record<InputMode, number> = {
  '3col_transcript': 1000,
  '3col_protein': 500,
  '2col_mane': 500,
  '1col_clinvar': 1000,
  '4col_genomic': 1000,
};

export type GenomeBuild = 'GRCh37' | 'GRCh38';

export type QueryStage =
  | 'cache'
  | 'ensembl_catalog'
  | 'ensembl_sequence'
  | 'ensembl_vep_grch38'
  | 'ensembl_vep_grch37'
  | 'ensembl_vep_batch_grch38'
  | 'ensembl_vep_batch_grch37'
  | 'ncbi_clinvar'
  | 'ncbi_vcv'
  | 'ncbi_refseq'
  | 'franklin';

export type VerdictCategory =
  | 'pathogenic'
  | 'likely_pathogenic'
  | 'benign'
  | 'likely_benign'
  | 'vus'
  | 'conflicting'
  | 'other'
  | 'franklin'
  | 'not_found'
  | 'error';

export type TranscriptSource =
  | 'Usuario'
  | 'MANE Select (Ensembl)'
  | 'MANE Select (versión previa)'
  | 'MANE Plus Clinical'
  | 'Canónico (Ensembl/RefSeq)'
  | 'No canónico'
  | 'ClinVar RefSeq'
  | 'No resuelto';

export type ProteinCheckStatus = 'not_applicable' | 'matched' | 'not_matched';

export type VariantValidationState = 'BYPASS_ARITHMETIC' | '3_PRIME_UTR';

export interface VariantInputRow {
  id: string;
  rowIndex: number;
  gene: string;
  hgvs: string;
  transcript?: string;
  proteinChange?: string;
  clinvarId?: string;
  genomicCompact?: string;
  chrom?: string;
  pos?: string;
  ref?: string;
  alt?: string;
  originalColumns: Record<string, string>;
  extraColumns: Record<string, string>;
  isSkippedPlaceholder?: boolean;
}

export interface ConflictingSubmission {
  submitter: string;
  verdict: string;
  verdictEs: string;
  dateLastEvaluated: string;
  reviewCriteria?: string;
  accession?: string;
  comment?: string;
}

export interface AcmgCriterion {
  code: string;
  strength: 'Muy fuerte' | 'Fuerte' | 'Moderado' | 'Soporte' | 'Independiente';
  direction: 'Patogénico' | 'Benigno';
  evidence: string;
}

export interface FranklinAcmgResult {
  available: boolean;
  classification: string;
  classificationEn: string;
  franklinRawClassification?: string;
  franklinScore?: number | null;
  franklinTranscript?: string;
  sourceMethod: 'Franklin API';
  franklinUrl: string;
  genomeBuild: GenomeBuild;
  genomicKey?: string;
  consequence?: string;
  gnomadAf?: number | null;
  spliceAiMax?: number | null;
  caddPhred?: number | null;
  revelScore?: number | null;
  alphaMissenseScore?: number | null;
  criteria: AcmgCriterion[];
  summaryText: string;
}

export interface VariantAnnotationResult {
  cacheKey: string;
  gene: string;
  chromosome?: string;
  inputHgvs: string;
  normalizedHgvs: string;
  isNearIntronic: boolean;
  inputTranscript: string;
  inputProteinChange?: string;
  resolvedTranscript: string;
  transcriptSource: TranscriptSource;
  matchedProteinChange?: string;
  proteinCheckStatus?: ProteinCheckStatus;
  proteinCheckNote?: string;
  validationState?: VariantValidationState;
  failFastCode?: 'UNRESOLVED_TIMEOUT' | 'AMBIGUOUS_TRANSCRIPT';
  discardedTranscripts?: string[];
  maneWarning?: string;
  foundInClinVar: boolean;
  category: VerdictCategory;
  verdictLabelEs: string;
  verdictRawEn: string;
  verdictDate: string;
  reviewStatusEn: string;
  reviewStrengthLabel: string;
  reviewStars: number;
  sourceLabel: string;
  sourceUrl?: string;
  clinvarVariationId?: string;
  clinvarAccession?: string;
  vusSummary?: string;
  conflictingSubmissions?: ConflictingSubmission[];
  conflictSummaryText?: string;
  franklinResult?: FranklinAcmgResult;
  fromCache: boolean;
  cachedAt: string;
  latencyMs: number;
  errorMessage?: string;
}

export interface QueryHistoryEntry {
  id: string;
  timestamp: string;
  mode: InputMode;
  gene: string;
  hgvs: string;
  transcriptUsed: string;
  source: 'Caché local' | 'ClinVar (NCBI)' | 'Franklin / ACMG' | 'Error';
  latencyMs: number;
  status: 'completado' | 'error';
  verdictLabelEs: string;
  category: VerdictCategory;
  result: VariantAnnotationResult;
}

export interface CacheStats {
  totalEntries: number;
  hits: number;
  misses: number;
  fileSizeBytes: number;
  ttlHours?: number;
  entries: Array<{
    key: string;
    gene: string;
    hgvs: string;
    transcript: string;
    verdictLabelEs: string;
    category: VerdictCategory;
    cachedAt: string;
  }>;
}
