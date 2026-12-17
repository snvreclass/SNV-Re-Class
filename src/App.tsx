import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, ExternalLink } from 'lucide-react';
import {
  BATCH_LIMIT_BY_MODE,
  type GenomeBuild,
  type GenomicInputFormat,
  type InputMode,
  type QueryHistoryEntry,
  type QueryStage,
  type VariantAnnotationResult,
  type VariantInputRow,
} from './types';
import {
  buildVariantInputRows,
  createEmptyTabularRow,
  formatCompactGenomicString,
  getDefaultCoreColumns,
  getDefaultPrevVerdictColumn,
  getSampleCsv,
  isValidHgvsSyntax,
  looksLikeTranscriptAccession,
  parseCompactGenomicString,
  parseRawTextToTable,
  type TabularDataset,
} from './utils/csvParser';
import { exportResultsToExcel, type ExportRowPair } from './utils/excelExport';
import { getClientSessionHeaders } from './utils/sessionId';
import { VariantInputPanel } from './components/VariantInputPanel';
import { ResultsTable, type AnnotatedRow } from './components/ResultsTable';
import { HistoryView } from './components/HistoryView';
import { CacheView } from './components/CacheView';
import { InfoTooltip } from './components/InfoTooltip';
import { FlagIcon, SUPPORTED_LANGUAGES } from './components/LanguageFlags';
import {
  LanguageProvider,
  localizeHistorySource,
  localizeVerdictLabel,
  useLanguage,
  type Language,
} from './i18n';

type ActiveView = 'annotator' | 'history' | 'cache';

const HISTORY_STORAGE_KEY = 'snv_reclass_local_history_v1';

const GITHUB_REPO_URL = 'https://github.com/snvreclass/SNV-Re-Class';

function GitHubIcon({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 1.27a11 11 0 0 0-3.48 21.46c.55.09.73-.24.73-.53v-1.85c-3.03.66-3.67-1.45-3.67-1.45-.55-1.29-1.28-1.65-1.28-1.65-.92-.65.1-.65.1-.65 1.1.07 1.73 1.1 1.73 1.1.92 1.65 2.57 1.2 3.21.92a2.16 2.16 0 0 1 .64-1.47c-2.47-.27-5.04-1.19-5.04-5.5 0-1.1.46-2.1 1.2-2.84a3.76 3.76 0 0 1 .09-2.64s.93-.29 3.12 1.1a10.67 10.67 0 0 1 5.5 0c2.1-1.39 3.02-1.1 3.02-1.1a3.76 3.76 0 0 1 .1 2.64c.83.83 1.2 1.74 1.2 2.94 0 4.21-2.57 5.13-5.04 5.4.45.37.82.92.82 2.02v3.03c0 .27.1.64.73.55A11 11 0 0 0 12 1.27Z" />
    </svg>
  );
}

function loadSavedHistory(): QueryHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueryHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

function AppContent() {
  const { lang, setLang, locale, t } = useLanguage();
  const [activeView, setActiveView] = useState<ActiveView>('annotator');
  const [mode, setMode] = useState<InputMode>('3col_transcript');
  const [genomicFormat, setGenomicFormat] = useState<GenomicInputFormat>('4col_split');
  const [genomeBuild, setGenomeBuild] = useState<GenomeBuild>('GRCh37');
  const [dataset, setDataset] = useState<TabularDataset>(() =>
    parseRawTextToTable(getSampleCsv('3col_transcript', '4col_split', lang), '3col_transcript', false, '4col_split', lang)
  );
  const [delayMs, setDelayMs] = useState<number>(450);
  const [useNcbiApiKey, setUseNcbiApiKey] = useState<boolean>(false);
  const [isNcbiDrawerOpen, setIsNcbiDrawerOpen] = useState<boolean>(false);
  const [userNcbiApiKey, setUserNcbiApiKey] = useState<string>('');
  const [hasServerNcbiApiKey, setHasServerNcbiApiKey] = useState<boolean | null>(null);
  const [bypassCache, setBypassCache] = useState<boolean>(false);

  const [annotatedRows, setAnnotatedRows] = useState<AnnotatedRow[]>([]);
  const [lastBatchAllRows, setLastBatchAllRows] = useState<VariantInputRow[]>([]);
  const [filteredRowIds, setFilteredRowIds] = useState<string[] | null>(null);
  const [lastBatchCoreColumns, setLastBatchCoreColumns] = useState<string[]>([]);
  const [lastBatchExtraColumns, setLastBatchExtraColumns] = useState<string[]>([]);
  const [lastBatchMode, setLastBatchMode] = useState<InputMode>('3col_transcript');
  const [lastBatchGenomicFormat, setLastBatchGenomicFormat] = useState<GenomicInputFormat>('4col_split');

  const [runState, setRunState] = useState<'idle' | 'running' | 'paused'>('idle');
  const [retryingRowId, setRetryingRowId] = useState<string | null>(null);
  const isRunning = runState === 'running';
  const isPaused = runState === 'paused';
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
    activeLabel: string;
    activeStageText?: string;
    startedAt: number | null;
    endedAt: number | null;
    pausedAt?: number | null;
    pausedDurationMs?: number;
  }>({
    current: 0,
    total: 0,
    activeLabel: '',
    activeStageText: '',
    startedAt: null,
    endedAt: null,
    pausedAt: null,
    pausedDurationMs: 0,
  });
  const [history, setHistory] = useState<QueryHistoryEntry[]>(() => loadSavedHistory());

  const cancelRef = useRef<boolean>(false);
  const pauseRef = useRef<boolean>(false);
  const pauseResolverRef = useRef<(() => void) | null>(null);
  const pauseStartedAtRef = useRef<number | null>(null);

  // Poll live per-row external API stage while a batch or single-row retry is actively running
  useEffect(() => {
    if (!isRunning && !retryingRowId) return;
    let disposed = false;
    let inFlight = false;

    const pollStatus = async () => {
      if (disposed || inFlight) return;
      inFlight = true;
      try {
        const resp = await fetch('/api/annotate/status', {
          headers: getClientSessionHeaders(),
          cache: 'no-store',
        });
        if (!resp.ok || disposed) return;
        const data = (await resp.json()) as { stages?: Record<string, QueryStage> };
        const stages = data?.stages ?? {};
        const stageLabels = t.results.queryStages;

        setAnnotatedRows((prev) => {
          let changed = false;
          const next = prev.map((item) => {
            if (item.status !== 'loading') return item;
            const liveStage = stages[item.input.id];
            if (liveStage && liveStage !== item.activeStage) {
              changed = true;
              return { ...item, activeStage: liveStage };
            }
            return item;
          });
          return changed ? next : prev;
        });

        const prefetchStage = stages['__batch_prefetch__'];
        let nextStageText = '';
        if (prefetchStage && stageLabels[prefetchStage]) {
          nextStageText = stageLabels[prefetchStage];
        } else {
          const uniqueStages = Array.from(
            new Set(
              Object.entries(stages)
                .filter(([k]) => k !== '__batch_prefetch__')
                .map(([, s]) => s)
            )
          );
          if (uniqueStages.length > 0) {
            nextStageText = uniqueStages
              .slice(0, 2)
              .map((s) => stageLabels[s])
              .filter(Boolean)
              .join(' · ');
          }
        }

        if (isRunning && nextStageText) {
          setProgress((prev) =>
            prev.activeStageText === nextStageText ? prev : { ...prev, activeStageText: nextStageText }
          );
        }
      } catch {
        // Ignore transient status polling blips
      } finally {
        inFlight = false;
      }
    };

    void pollStatus();
    const timer = window.setInterval(() => {
      void pollStatus();
    }, 350);

    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [isRunning, retryingRowId, t.results.queryStages]);

  const { validRows, allRows, warnings: parseWarnings } = useMemo(
    () => buildVariantInputRows(dataset, mode, genomicFormat, lang),
    [dataset, mode, genomicFormat, lang]
  );
  const batchLimit: number = BATCH_LIMIT_BY_MODE[mode];

  const handleLanguageChange = (nextLang: Language) => {
    if (nextLang === lang) return;
    const prevDefaults = getDefaultCoreColumns(mode, genomicFormat, lang);
    const nextDefaults = getDefaultCoreColumns(mode, genomicFormat, nextLang);
    const prevExtraDefault = getDefaultPrevVerdictColumn(lang);
    const nextExtraDefault = getDefaultPrevVerdictColumn(nextLang);
    setLang(nextLang);
    setDataset((prev) => {
      const sameDefaultCore =
        prev.coreColumnNames.length === prevDefaults.length &&
        prev.coreColumnNames.every((c, i) => c === prevDefaults[i]);
      const hasDefaultPrevCol = prev.extraColumnNames.includes(prevExtraDefault);
      if (!sameDefaultCore && !hasDefaultPrevCol) return prev;
      const nextExtraNames = hasDefaultPrevCol
        ? prev.extraColumnNames.map((c) => (c === prevExtraDefault ? nextExtraDefault : c))
        : prev.extraColumnNames;
      const nextRows = hasDefaultPrevCol
        ? prev.rows.map((r) => {
            const nextExtra = { ...r.extra };
            nextExtra[nextExtraDefault] = nextExtra[prevExtraDefault] ?? '';
            delete nextExtra[prevExtraDefault];
            return { ...r, extra: nextExtra };
          })
        : prev.rows;
      return {
        ...prev,
        coreColumnNames: sameDefaultCore ? nextDefaults : prev.coreColumnNames,
        extraColumnNames: nextExtraNames,
        rows: nextRows,
      };
    });
  };

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history.slice(0, 300)));
    } catch {
      // Ignore quota or private-mode storage errors
    }
  }, [history]);

  useEffect(() => {
    fetch('/api/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { hasServerNcbiApiKey?: boolean } | null) => {
        if (data && typeof data.hasServerNcbiApiKey === 'boolean') {
          setHasServerNcbiApiKey(data.hasServerNcbiApiKey);
        }
      })
      .catch(() => {
        // Ignore network errors on optional capability check
      });
  }, []);

  const handleModeChange = (nextMode: InputMode) => {
    const prevMode = mode;
    setMode(nextMode);
    setDataset((prev) => {
      let nextRows = prev.rows;

      // If switching from 3col_transcript -> 3col_protein / 2col_mane and c. values were loaded into col 2 (transcript),
      // remap col 2 -> hgvs and col 3 (old hgvs, e.g. p.Q163*) -> proteinChange so the user doesn't have to re-import.
      if (
        prevMode === '3col_transcript' &&
        (nextMode === '3col_protein' || nextMode === '2col_mane')
      ) {
        const transcriptLooksLikeC = prev.rows.filter(
          (r) => isValidHgvsSyntax(r.transcript) && !isValidHgvsSyntax(r.hgvs)
        ).length;
        if (transcriptLooksLikeC > 0) {
          nextRows = prev.rows.map((r) => ({
            ...r,
            hgvs: r.transcript,
            proteinChange: nextMode === '3col_protein' ? r.hgvs : '',
            transcript: '',
          }));
        }
      } else if (prevMode === '3col_protein' && nextMode === '3col_transcript') {
        const hgvsLooksLikeTx = prev.rows.filter(
          (r) => looksLikeTranscriptAccession(r.hgvs) && isValidHgvsSyntax(r.proteinChange)
        ).length;
        if (hgvsLooksLikeTx > 0) {
          nextRows = prev.rows.map((r) => ({
            ...r,
            transcript: r.hgvs,
            hgvs: r.proteinChange,
            proteinChange: '',
          }));
        }
      }

      return {
        ...prev,
        coreColumnNames: getDefaultCoreColumns(nextMode, genomicFormat, lang),
        rows: nextRows,
      };
    });
  };

  const handleGenomicFormatChange = (nextFormat: GenomicInputFormat) => {
    if (nextFormat === genomicFormat) return;
    setGenomicFormat(nextFormat);
    setDataset((prev) => {
      const nextRows = prev.rows.map((r) => {
        if (nextFormat === '1col_compact') {
          const parsedExisting = parseCompactGenomicString(r.genomicCompact);
          const cleanChr = r.chrom.trim().replace(/^chr/i, '').toUpperCase();
          const cleanPos = r.pos.trim().replace(/[,\s]/g, '');
          const cleanRef = r.ref.trim().toUpperCase();
          const cleanAlt = r.alt.trim().toUpperCase();
          const existingMatchesSplit =
            parsedExisting &&
            parsedExisting.chrom === cleanChr &&
            parsedExisting.pos === cleanPos &&
            parsedExisting.ref === cleanRef &&
            parsedExisting.alt === cleanAlt;
          const compact =
            existingMatchesSplit && r.genomicCompact.trim()
              ? r.genomicCompact.trim()
              : formatCompactGenomicString(r.chrom, r.pos, r.ref, r.alt) || r.genomicCompact;
          return { ...r, genomicCompact: compact };
        }
        const parsed = parseCompactGenomicString(r.genomicCompact);
        if (parsed) {
          return {
            ...r,
            chrom: parsed.chrom,
            pos: parsed.pos,
            ref: parsed.ref,
            alt: parsed.alt,
          };
        }
        return r;
      });
      return {
        ...prev,
        coreColumnNames: getDefaultCoreColumns('4col_genomic', nextFormat, lang),
        rows: nextRows,
        warnings: [],
      };
    });
  };

  const handleTrimToBatchLimit = () => {
    if (validRows.length <= batchLimit) return;
    const allowedValidIds = new Set(validRows.slice(0, batchLimit).map((r) => r.id));
    const cutoffRowIndex = validRows[batchLimit - 1]?.rowIndex ?? batchLimit;
    setDataset((prev) => ({
      ...prev,
      rows: prev.rows.filter((r, idx) => idx + 1 <= cutoffRowIndex || allowedValidIds.has(r.id)),
      warnings: [],
    }));
  };

  const handleImportDataset = (
    nextDataset: TabularDataset,
    detectedMode?: InputMode,
    detectedGenomicFormat?: GenomicInputFormat
  ) => {
    if (detectedMode && detectedMode !== mode) {
      setMode(detectedMode);
    }
    if (detectedGenomicFormat && detectedGenomicFormat !== genomicFormat) {
      setGenomicFormat(detectedGenomicFormat);
    }
    setDataset(nextDataset);
  };

  const handleClearTable = () => {
    const prevCol = getDefaultPrevVerdictColumn(lang);
    setDataset({
      coreColumnNames: getDefaultCoreColumns(mode, genomicFormat, lang),
      extraColumnNames: [prevCol],
      rows: [createEmptyTabularRow([prevCol])],
      warnings: [],
    });
    setAnnotatedRows([]);
    setLastBatchAllRows([]);
    setFilteredRowIds(null);
    setLastBatchCoreColumns([]);
    setLastBatchExtraColumns([]);
    setProgress({ current: 0, total: 0, activeLabel: '', startedAt: null, endedAt: null });
  };

  const exportablePairs = useMemo<ExportRowPair[]>(() => {
    const completedById = new Map<string, AnnotatedRow>();
    let maxCompletedRowIndex = 0;
    for (const r of annotatedRows) {
      if (r.status === 'done' || r.status === 'error') {
        completedById.set(r.input.id, r);
        if (r.input.rowIndex > maxCompletedRowIndex) {
          maxCompletedRowIndex = r.input.rowIndex;
        }
      }
    }
    if (completedById.size === 0) return [];

    // Reconstruct exact 1-to-1 row order from the input batch, preserving empty/placeholder rows (e.g. 0 / 0 / 0)
    const allEvaluated = completedById.size === annotatedRows.length;
    if (lastBatchAllRows.length > 0) {
      const pairs: ExportRowPair[] = [];
      for (const row of lastBatchAllRows) {
        if (row.isSkippedPlaceholder) {
          if (allEvaluated || row.rowIndex <= maxCompletedRowIndex) {
            pairs.push({ input: row, isSkippedPlaceholder: true });
          }
          continue;
        }
        const doneRow = completedById.get(row.id);
        if (doneRow) {
          pairs.push({ input: doneRow.input, result: doneRow.result, error: doneRow.error });
        }
      }
      return pairs;
    }

    return annotatedRows
      .filter((r) => r.status === 'done' || r.status === 'error')
      .map((r) => ({ input: r.input, result: r.result, error: r.error }));
  }, [annotatedRows, lastBatchAllRows]);

  const exportableFilteredPairs = useMemo<ExportRowPair[]>(() => {
    if (filteredRowIds === null) return exportablePairs;
    const allowed = new Set(filteredRowIds);
    return exportablePairs.filter((pair) => !pair.isSkippedPlaceholder && allowed.has(pair.input.id));
  }, [exportablePairs, filteredRowIds]);

  const handleExportExcel = () => {
    if (exportablePairs.length === 0) return;
    void exportResultsToExcel(
      exportablePairs,
      lastBatchCoreColumns,
      lastBatchExtraColumns,
      lastBatchMode,
      { genomicFormat: lastBatchGenomicFormat, lang }
    );
  };

  const handleExportFilteredExcel = () => {
    if (exportableFilteredPairs.length === 0) return;
    void exportResultsToExcel(
      exportableFilteredPairs,
      lastBatchCoreColumns,
      lastBatchExtraColumns,
      lastBatchMode,
      {
        filenameSuffix: t.app.exportFilteredSuffix,
        genomicFormat: lastBatchGenomicFormat,
        lang,
      }
    );
  };

  const isValidAnnotationPayload = (data: unknown): data is VariantAnnotationResult => {
    if (!data || typeof data !== 'object') return false;
    const obj = data as Record<string, unknown>;
    return (
      typeof obj.gene === 'string' &&
      obj.gene.length > 0 &&
      typeof obj.category === 'string' &&
      typeof obj.latencyMs === 'number'
    );
  };

  const fetchAnnotationWithRetry = async (
    input: VariantInputRow,
    requestMode: InputMode
  ): Promise<VariantAnnotationResult> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...getClientSessionHeaders(),
    };
    if (useNcbiApiKey && userNcbiApiKey.trim()) {
      headers['X-NCBI-API-Key'] = userNcbiApiKey.trim();
    }
    const body = JSON.stringify({
      rowId: input.id,
      gene: input.gene,
      hgvs: input.hgvs,
      transcript: requestMode === '3col_transcript' ? input.transcript || '' : '',
      proteinChange: requestMode === '3col_protein' ? input.proteinChange || '' : '',
      clinvarId: requestMode === '1col_clinvar' ? input.clinvarId || '' : '',
      chrom: requestMode === '4col_genomic' ? input.chrom || '' : '',
      pos: requestMode === '4col_genomic' ? input.pos || '' : '',
      ref: requestMode === '4col_genomic' ? input.ref || '' : '',
      alt: requestMode === '4col_genomic' ? input.alt || '' : '',
      mode: requestMode,
      genomeBuild,
      bypassCache,
      delayMs: useNcbiApiKey ? 120 : delayMs,
      useNcbiApiKey,
    });

    let lastError = t.app.unexpectedError;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (cancelRef.current) {
        throw new Error(t.app.unexpectedError);
      }
      try {
        const resp = await fetch('/api/annotate', { method: 'POST', headers, body });
        const rawText = await resp.text();
        let parsed: unknown = null;
        try {
          parsed = rawText ? JSON.parse(rawText) : null;
        } catch {
          parsed = null;
        }

        if (!resp.ok) {
          const errMsg =
            parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
              ? (parsed as { error: string }).error
              : `HTTP ${resp.status}`;
          lastError = errMsg;
          if ((resp.status === 429 || resp.status >= 500) && attempt < 2) {
            await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
            continue;
          }
          throw new Error(errMsg);
        }

        if (isValidAnnotationPayload(parsed)) {
          return parsed;
        }

        // Guard against transient empty/HTML 200 responses (e.g. proxy blip or dev server reload)
        lastError = t.app.serverConnectionError;
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
          continue;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : t.app.serverConnectionError;
        if (attempt < 2 && !cancelRef.current) {
          await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
          continue;
        }
      }
    }
    throw new Error(lastError);
  };

  const recordHistoryEntry = (
    result: VariantAnnotationResult,
    input: VariantInputRow,
    entryMode: InputMode,
    idxSeed: number
  ) => {
    if (result.category === 'not_found' && result.proteinCheckStatus !== 'not_matched') return;
    const historyEntry: QueryHistoryEntry = {
      id: `${Date.now()}_${idxSeed}_${input.gene}`,
      timestamp: new Date().toISOString(),
      mode: entryMode,
      gene: result.gene,
      hgvs: result.normalizedHgvs || input.hgvs,
      transcriptUsed:
        result.proteinCheckStatus === 'not_matched'
          ? 'Sin coincidencia'
          : result.resolvedTranscript || input.transcript || '—',
      source: result.fromCache
        ? 'Caché local'
        : result.foundInClinVar
          ? 'ClinVar (NCBI)'
          : result.proteinCheckStatus === 'not_matched'
            ? 'ClinVar (NCBI)'
            : 'Franklin / ACMG',
      latencyMs: result.latencyMs,
      status: 'completado',
      verdictLabelEs:
        result.verdictLabelEs ||
        (result.proteinCheckStatus === 'not_matched'
          ? result.inputProteinChange
            ? 'Sin coincidencia proteica'
            : 'Sin coincidencia ref'
          : '—'),
      category: result.category,
      result,
    };
    setHistory((prev) => [historyEntry, ...prev].slice(0, 300));
  };

  const handleRetryRow = async (rowId: string) => {
    if (isRunning || isPaused) return;
    const target = annotatedRows.find((r) => r.input.id === rowId);
    if (!target) return;

    cancelRef.current = false;
    setRetryingRowId(rowId);
    setAnnotatedRows((prev) =>
      prev.map((item) =>
        item.input.id === rowId
          ? { ...item, status: 'loading', activeStage: 'cache', error: undefined }
          : item
      )
    );
    try {
      const result = await fetchAnnotationWithRetry(target.input, lastBatchMode);
      setAnnotatedRows((prev) =>
        prev.map((item) =>
          item.input.id === rowId
            ? { ...item, status: 'done', activeStage: undefined, result, error: undefined }
            : item
        )
      );
      recordHistoryEntry(result, target.input, lastBatchMode, target.input.rowIndex);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.app.unexpectedError;
      setAnnotatedRows((prev) =>
        prev.map((item) =>
          item.input.id === rowId
            ? { ...item, status: 'error', activeStage: undefined, error: msg }
            : item
        )
      );
    } finally {
      setRetryingRowId(null);
    }
  };

  const waitIfPaused = async () => {
    while (pauseRef.current && !cancelRef.current) {
      await new Promise<void>((resolve) => {
        pauseResolverRef.current = resolve;
      });
    }
  };

  const formatRowActiveLabel = (input: VariantInputRow, activeMode: InputMode): string => {
    if (activeMode === '1col_clinvar') return `ClinVar ID ${input.clinvarId || input.hgvs}`;
    if (activeMode === '4col_genomic') {
      return `chr${input.chrom || '?'}:${input.pos || '?'} ${input.ref || '?'}>${input.alt || '?'}`;
    }
    return `${input.gene} ${input.hgvs}`;
  };

  const handleRunBatch = async () => {
    if (validRows.length === 0 || runState !== 'idle') return;

    cancelRef.current = false;
    pauseRef.current = false;
    pauseResolverRef.current = null;
    pauseStartedAtRef.current = null;
    const batchStartedAt = Date.now();
    setRunState('running');
    setActiveView('annotator');
    setLastBatchCoreColumns([...dataset.coreColumnNames]);
    setLastBatchExtraColumns([...dataset.extraColumnNames]);
    setLastBatchMode(mode);
    setLastBatchGenomicFormat(genomicFormat);
    setLastBatchAllRows([...allRows]);

    const initialRows: AnnotatedRow[] = validRows.map((input) => ({
      input,
      status: 'pending',
    }));
    setAnnotatedRows(initialRows);
    setFilteredRowIds(null);
    setProgress({
      current: 0,
      total: initialRows.length,
      activeLabel: formatRowActiveLabel(initialRows[0].input, mode),
      activeStageText:
        mode === '4col_genomic' && initialRows.length > 1
          ? t.results.queryStages[
              genomeBuild === 'GRCh37' ? 'ensembl_vep_batch_grch37' : 'ensembl_vep_batch_grch38'
            ]
          : t.results.queryStages.cache,
      startedAt: batchStartedAt,
      endedAt: null,
      pausedAt: null,
      pausedDurationMs: 0,
    });

    // For genomic-coordinate batches (>1 row), batch-prefetch VEP coordinates via POST /vep/human/region in chunks of 30
    if (mode === '4col_genomic' && initialRows.length > 1) {
      const prefetchChunkSize = genomeBuild === 'GRCh37' ? 20 : 30;
      for (let offset = 0; offset < initialRows.length; offset += prefetchChunkSize) {
        await waitIfPaused();
        if (cancelRef.current) break;
        const slice = initialRows.slice(offset, offset + prefetchChunkSize);
        const variantsPayload = slice
          .filter((r) => r.input.chrom && r.input.pos && r.input.ref && r.input.alt)
          .map((r) => ({
            chrom: r.input.chrom!,
            pos: r.input.pos!,
            ref: r.input.ref!,
            alt: r.input.alt!,
          }));
        if (variantsPayload.length === 0) continue;
        try {
          await fetch('/api/vep-prefetch', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...getClientSessionHeaders(),
            },
            body: JSON.stringify({
              genomeBuild,
              bypassCache,
              variants: variantsPayload,
            }),
          });
        } catch {
          // Prefetch is best-effort; individual /api/annotate calls will resolve any remaining rows
        }
      }
    }

    // Controlled batch concurrency: 4 parallel workers with NCBI API key, 2 without
    // (server-side per-provider rate limiters & semaphores protect NCBI, Ensembl, and Franklin from saturation)
    const workerCount = Math.min(initialRows.length, useNcbiApiKey ? 4 : 2);
    let nextIndex = 0;
    let completedCount = 0;
    const inFlightLabels = new Set<string>();

    const updateProgressActiveLabel = () => {
      const labels = Array.from(inFlightLabels);
      const displayLabel =
        labels.length === 0
          ? ''
          : labels.length === 1
            ? labels[0]
            : `${labels[0]} (+${labels.length - 1})`;
      setProgress((prev) => ({
        ...prev,
        current: completedCount,
        total: initialRows.length,
        activeLabel: displayLabel || prev.activeLabel,
      }));
    };

    const runWorker = async () => {
      while (true) {
        await waitIfPaused();
        if (cancelRef.current) break;

        const idx = nextIndex++;
        if (idx >= initialRows.length) break;

        const row = initialRows[idx];
        const rowLabel = formatRowActiveLabel(row.input, mode);
        inFlightLabels.add(rowLabel);
        updateProgressActiveLabel();

        setAnnotatedRows((prev) =>
          prev.map((item, itemIdx) =>
            itemIdx === idx ? { ...item, status: 'loading', activeStage: 'cache' } : item
          )
        );

        try {
          const result = await fetchAnnotationWithRetry(row.input, mode);

          setAnnotatedRows((prev) =>
            prev.map((item, itemIdx) =>
              itemIdx === idx
                ? { ...item, status: 'done', activeStage: undefined, result, error: undefined }
                : item
            )
          );

          recordHistoryEntry(result, row.input, mode, idx);
        } catch (err) {
          // Never halt batch on a single variant failure (including MANE/network issues)
          const msg = err instanceof Error ? err.message : t.app.unexpectedError;
          setAnnotatedRows((prev) =>
            prev.map((item, itemIdx) =>
              itemIdx === idx
                ? { ...item, status: 'error', activeStage: undefined, error: msg }
                : item
            )
          );
        } finally {
          inFlightLabels.delete(rowLabel);
          completedCount += 1;
          updateProgressActiveLabel();
        }
      }
    };

    if (!cancelRef.current) {
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }

    const now = Date.now();
    if (pauseStartedAtRef.current !== null) {
      const extraPause = Math.max(0, now - pauseStartedAtRef.current);
      pauseStartedAtRef.current = null;
      setProgress((prev) => ({
        ...prev,
        pausedAt: null,
        pausedDurationMs: (prev.pausedDurationMs ?? 0) + extraPause,
        endedAt: now,
      }));
    } else {
      setProgress((prev) => ({ ...prev, pausedAt: null, endedAt: now }));
    }
    pauseRef.current = false;
    pauseResolverRef.current = null;
    setRunState('idle');
  };

  const handlePauseBatch = () => {
    if (runState !== 'running') return;
    pauseRef.current = true;
    const now = Date.now();
    pauseStartedAtRef.current = now;
    setProgress((prev) => ({ ...prev, pausedAt: now }));
    setRunState('paused');
  };

  const handleResumeBatch = () => {
    if (runState !== 'paused') return;
    pauseRef.current = false;
    const now = Date.now();
    const extraPause =
      pauseStartedAtRef.current !== null ? Math.max(0, now - pauseStartedAtRef.current) : 0;
    pauseStartedAtRef.current = null;
    setProgress((prev) => ({
      ...prev,
      pausedAt: null,
      pausedDurationMs: (prev.pausedDurationMs ?? 0) + extraPause,
    }));
    setRunState('running');
    const resolver = pauseResolverRef.current;
    pauseResolverRef.current = null;
    resolver?.();
  };

  const handleStopBatch = () => {
    cancelRef.current = true;
    pauseRef.current = false;
    const now = Date.now();
    const extraPause =
      pauseStartedAtRef.current !== null ? Math.max(0, now - pauseStartedAtRef.current) : 0;
    pauseStartedAtRef.current = null;
    setProgress((prev) => ({
      ...prev,
      pausedAt: null,
      pausedDurationMs: (prev.pausedDurationMs ?? 0) + extraPause,
      endedAt: now,
    }));
    setRunState('idle');
    const resolver = pauseResolverRef.current;
    pauseResolverRef.current = null;
    resolver?.();
  };

  const navItems: Array<{ key: ActiveView; label: string }> = [
    { key: 'annotator', label: t.app.navAnnotate },
    { key: 'history', label: t.app.navHistory },
    { key: 'cache', label: t.app.navCache },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Strict 3-zone Top Bar Contract */}
      <header data-nosnippet="" className="sticky top-0 z-20 bg-white border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-6 min-h-14 py-1.5 flex flex-wrap lg:flex-nowrap items-center justify-between gap-x-6 gap-y-2">
          <div className="flex flex-col items-center text-center min-w-0 py-0.5">
            <h1 className="leading-none m-0">
              <button
                type="button"
                onClick={() => setActiveView('annotator')}
                className="text-xl sm:text-2xl font-bold tracking-tight leading-none whitespace-nowrap bg-gradient-to-r from-red-600 via-slate-500 to-emerald-600 bg-clip-text text-transparent focus:outline-none cursor-pointer"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                SNV Re-Class
              </button>
            </h1>
            <p className="text-[11px] font-normal text-slate-500 leading-tight mt-1 max-w-md m-0">
              {t.app.subtitleLine1}
              <br />
              <span className="font-medium text-slate-600">{t.app.subtitleLine2}</span>
            </p>
          </div>

          <nav aria-label={t.app.mainNavAria} className="flex items-center gap-6 overflow-x-auto shrink-0">
            {navItems.map((item) => {
              const isActive = activeView === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveView(item.key)}
                  className={`py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'border-[#007A33] text-[#007A33]'
                      : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={exportablePairs.length === 0 || isRunning}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#007A33] hover:bg-[#006128] disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              {t.app.exportExcelBtn}
            </button>

            <button
              type="button"
              onClick={handleExportFilteredExcel}
              disabled={exportableFilteredPairs.length === 0 || isRunning}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#007A33] bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              {t.app.exportFilteredExcelBtn}
            </button>

            <InfoTooltip
              label={t.app.exportTooltipLabel}
              title={t.app.exportTooltipTitle}
              placement="bottom"
              align="right"
              widthClass="w-80"
            >
              <p>{t.app.exportTooltipP1}</p>
              <p>{t.app.exportTooltipP2}</p>
              <p>{t.app.exportTooltipP3}</p>
            </InfoTooltip>
          </div>
        </div>

        {/* Reference Genome Assembly Selector & European Flag Language Switcher */}
        <div className="border-t border-slate-200/80 bg-slate-50/90">
          <div className="max-w-[1440px] mx-auto px-6 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-medium text-slate-700">{t.app.assemblyLabel}</span>
              <div
                role="group"
                aria-label={t.app.assemblyToggleAria}
                className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 shadow-2xs"
              >
                {(['GRCh37', 'GRCh38'] as const).map((build) => {
                  const active = genomeBuild === build;
                  return (
                    <button
                      key={build}
                      type="button"
                      disabled={isRunning || isPaused}
                      onClick={() => setGenomeBuild(build)}
                      aria-pressed={active}
                      className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed ${
                        active
                          ? 'bg-[#007A33] text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      {build === 'GRCh37' ? 'GRCh37 (hg19)' : 'GRCh38 (hg38)'}
                    </button>
                  );
                })}
              </div>
              <InfoTooltip
                label={t.app.assemblyTooltipLabel}
                title={t.app.assemblyTooltipTitle}
                placement="bottom"
                align="left"
                widthClass="w-80"
              >
                <p>{t.app.assemblyTooltipP1}</p>
                <p>{t.app.assemblyTooltipP2}</p>
                <p>{t.app.assemblyTooltipP3}</p>
              </InfoTooltip>
            </div>

            {/* Right utility group: GitHub repository link + Language Switcher */}
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={GITHUB_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t.app.githubLinkAria}
                title={t.app.githubLinkAria}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md shadow-2xs hover:text-slate-950 hover:bg-slate-100 hover:border-slate-400 transition-colors whitespace-nowrap"
              >
                <GitHubIcon className="w-3.5 h-3.5 text-slate-800" />
                <span>GitHub</span>
              </a>

              {/* European Flag Language Switcher (English default; EN · DE · FR · IT · ES · PT) */}
              <div
                role="tablist"
                aria-label={t.app.languageSwitcherAria}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white p-0.5 shadow-2xs shrink-0"
              >
                {SUPPORTED_LANGUAGES.map((item) => {
                  const active = lang === item.code;
                  return (
                    <button
                      key={item.code}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-label={item.nativeName}
                      title={item.nativeName}
                      onClick={() => handleLanguageChange(item.code)}
                      className={`p-1.5 rounded transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007A33]/40 ${
                        active
                          ? 'bg-slate-900/10 ring-1 ring-slate-800/40 shadow-2xs opacity-100'
                          : 'opacity-60 hover:opacity-100 hover:bg-slate-100'
                      }`}
                    >
                      <FlagIcon
                        lang={item.code}
                        className="w-5 h-3.5 rounded-[2px] border border-slate-300/80 block"
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Stage */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6">
        {activeView === 'annotator' && (
          <div className="space-y-6">
            {/* Full-width Editable Tabular Input Grid */}
            <VariantInputPanel
              mode={mode}
              onModeChange={handleModeChange}
              genomicFormat={genomicFormat}
              onGenomicFormatChange={handleGenomicFormatChange}
              genomeBuild={genomeBuild}
              batchLimit={batchLimit}
              onTrimToBatchLimit={handleTrimToBatchLimit}
              dataset={dataset}
              onDatasetChange={setDataset}
              onImportDataset={handleImportDataset}
              onClearTable={handleClearTable}
              validRows={validRows}
              parseWarnings={parseWarnings}
              delayMs={delayMs}
              onDelayMsChange={setDelayMs}
              useNcbiApiKey={useNcbiApiKey}
              onUseNcbiApiKeyChange={(checked) => {
                setUseNcbiApiKey(checked);
                if (checked) {
                  setIsNcbiDrawerOpen(true);
                } else {
                  setUserNcbiApiKey('');
                  setIsNcbiDrawerOpen(false);
                }
              }}
              isNcbiDrawerOpen={isNcbiDrawerOpen}
              onNcbiDrawerOpenChange={setIsNcbiDrawerOpen}
              userNcbiApiKey={userNcbiApiKey}
              onUserNcbiApiKeyChange={setUserNcbiApiKey}
              hasServerNcbiApiKey={hasServerNcbiApiKey}
              bypassCache={bypassCache}
              onBypassCacheChange={setBypassCache}
              isRunning={isRunning}
              isPaused={isPaused}
              progress={progress}
              onRunBatch={handleRunBatch}
              onPauseBatch={handlePauseBatch}
              onResumeBatch={handleResumeBatch}
              onStopBatch={handleStopBatch}
            />

            {/* Results Table with side-by-side extra columns */}
            <ResultsTable
              rows={annotatedRows}
              extraColumnNames={lastBatchExtraColumns}
              isRunning={isRunning}
              onExportExcel={handleExportExcel}
              onExportFilteredExcel={handleExportFilteredExcel}
              onFilteredRowIdsChange={setFilteredRowIds}
              onDeleteRow={(rowId) => {
                setAnnotatedRows((prev) => prev.filter((item) => item.input.id !== rowId));
                setLastBatchAllRows((prev) => prev.filter((item) => item.id !== rowId));
              }}
              onRetryRow={(rowId) => {
                void handleRetryRow(rowId);
              }}
            />

            {/* Real-time compact query history feed directly visible on the main workbench */}
            {history.length > 0 && (
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800">
                    {t.app.recentActivityTitle} ({Math.min(history.length, 6)}/{history.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setActiveView('history')}
                    className="text-xs font-medium text-[#007A33] hover:underline whitespace-nowrap"
                  >
                    {t.app.recentActivitySeeAll}
                  </button>
                </div>
                <div className="divide-y divide-slate-100">
                  {history.slice(0, 6).map((item) => (
                    <div
                      key={item.id}
                      className="px-4 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 font-mono text-slate-800">
                        <span className="text-slate-400 tabular-nums">
                          {new Date(item.timestamp).toLocaleTimeString(locale, {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </span>
                        <span className="font-semibold text-slate-900">{item.gene}</span>
                        <span>{item.hgvs}</span>
                        <span className="text-slate-400">
                          (
                          {item.transcriptUsed === 'Sin coincidencia'
                            ? t.excel.noMatchPrefix
                            : item.transcriptUsed}
                          )
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-slate-600">
                        <span>
                          {localizeVerdictLabel(item.category, item.verdictLabelEs, lang, item.result)}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span>{localizeHistorySource(item.source, lang)}</span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span className="font-mono tabular-nums">{item.latencyMs} ms</span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {activeView === 'history' && (
          <HistoryView
            history={history}
            onClearHistory={() => {
              setHistory([]);
              try {
                localStorage.removeItem(HISTORY_STORAGE_KEY);
              } catch {
                // Ignore storage errors
              }
            }}
          />
        )}

        {activeView === 'cache' && <CacheView />}
      </main>

      <footer className="mt-auto border-t border-slate-200 bg-white">
        <div className="max-w-[1440px] mx-auto px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[11px] text-slate-600 leading-relaxed">
          <div>
            <strong className="font-semibold text-slate-800">{t.app.disclaimerPrefix}</strong>{' '}
            {t.app.disclaimerBody}
          </div>
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.app.githubLinkAria}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-[#007A33] transition-colors whitespace-nowrap shrink-0"
          >
            <GitHubIcon className="w-3.5 h-3.5" />
            <span>{t.app.githubFooterText}</span>
            <ExternalLink className="w-3 h-3 opacity-70" />
          </a>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <AppContent />
    </LanguageProvider>
  );
}
