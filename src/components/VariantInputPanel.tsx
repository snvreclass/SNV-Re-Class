import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Upload,
  ClipboardPaste,
  Play,
  Pause,
  Square,
  Plus,
  X,
  AlertTriangle,
  Eraser,
  Columns3,
  Trash2,
  KeyRound,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  ExternalLink,
  ShieldCheck,
  FileSpreadsheet,
  Check,
  FlaskConical,
  Download,
} from 'lucide-react';
import type { GenomeBuild, GenomicInputFormat, InputMode, VariantInputRow } from '../types';
import {
  createEmptyTabularRow,
  getDefaultPrevVerdictColumn,
  getSampleCsv,
  parseExcelBufferToTable,
  parseRawTextToTable,
  type TabularDataset,
  type TabularRow,
} from '../utils/csvParser';
import { InfoTooltip } from './InfoTooltip';
import { ConfirmDialog } from './ConfirmDialog';
import { computeViewportClampedPosition } from '../utils/viewportPosition';
import { exportInvalidRowsToExcel } from '../utils/excelExport';
import { useLanguage } from '../i18n';

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

interface VariantInputPanelProps {
  mode: InputMode;
  onModeChange: (mode: InputMode) => void;
  genomicFormat: GenomicInputFormat;
  onGenomicFormatChange: (fmt: GenomicInputFormat) => void;
  genomeBuild: GenomeBuild;
  dataset: TabularDataset;
  onDatasetChange: (next: TabularDataset) => void;
  onImportDataset?: (
    next: TabularDataset,
    detectedMode?: InputMode,
    detectedGenomicFormat?: GenomicInputFormat
  ) => void;
  onClearTable: () => void;
  validRows: VariantInputRow[];
  invalidRows: VariantInputRow[];
  parseWarnings: string[];
  delayMs: number;
  onDelayMsChange: (ms: number) => void;
  useNcbiApiKey: boolean;
  onUseNcbiApiKeyChange: (val: boolean) => void;
  isNcbiDrawerOpen: boolean;
  onNcbiDrawerOpenChange: (open: boolean) => void;
  userNcbiApiKey: string;
  onUserNcbiApiKeyChange: (key: string) => void;
  hasServerNcbiApiKey: boolean | null;
  bypassCache: boolean;
  onBypassCacheChange: (val: boolean) => void;
  isRunning: boolean;
  isPaused: boolean;
  progress: {
    current: number;
    total: number;
    onlineCompleted?: number;
    cacheHits?: number;
    activeLabel: string;
    activeStageText?: string;
    activeLines?: Array<{ id: string; label: string; stageText?: string }>;
    startedAt: number | null;
    endedAt: number | null;
    pausedAt?: number | null;
    pausedDurationMs?: number;
  };
  onRunBatch: () => void;
  onPauseBatch: () => void;
  onResumeBatch: () => void;
  onStopBatch: () => void;
}

export const VariantInputPanel: React.FC<VariantInputPanelProps> = ({
  mode,
  onModeChange,
  genomicFormat,
  onGenomicFormatChange,
  genomeBuild,
  dataset,
  onDatasetChange,
  onImportDataset,
  onClearTable,
  validRows,
  invalidRows,
  parseWarnings,
  delayMs,
  onDelayMsChange,
  useNcbiApiKey,
  onUseNcbiApiKeyChange,
  isNcbiDrawerOpen,
  onNcbiDrawerOpenChange,
  userNcbiApiKey,
  onUserNcbiApiKeyChange,
  hasServerNcbiApiKey,
  bypassCache,
  onBypassCacheChange,
  isRunning,
  isPaused,
  progress,
  onRunBatch,
  onPauseBatch,
  onResumeBatch,
  onStopBatch,
}) => {
  const { lang, t, tInput } = useLanguage();
  const isBatchActive = isRunning || isPaused;
  const assemblyLabel = genomeBuild === 'GRCh37' ? 'GRCh37 (hg19)' : 'GRCh38 (hg38)';
  const [fileName, setFileName] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteBuffer, setPasteBuffer] = useState('');
  const [showAddColBox, setShowAddColBox] = useState(false);
  const [newColName, setNewColName] = useState(() => getDefaultPrevVerdictColumn(lang));
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [showApiKeyValue, setShowApiKeyValue] = useState<boolean>(false);
  const [isModeMenuOpen, setIsModeMenuOpen] = useState<boolean>(false);
  const [modeMenuCoords, setModeMenuCoords] = useState<{
    top: number;
    left: number;
    minWidth: number;
    maxHeight: number;
    ready: boolean;
  }>({ top: 0, left: 0, minWidth: 260, maxHeight: 360, ready: false });
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [etaSnapshot, setEtaSnapshot] = useState<{
    totalMs: number | null;
    remainingMs: number | null;
  }>({ totalMs: null, remainingMs: null });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const ncbiDrawerRef = useRef<HTMLDivElement | null>(null);
  const modeMenuRef = useRef<HTMLDivElement | null>(null);
  const modeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const modeListboxRef = useRef<HTMLDivElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});
  const [activeInvalidRowId, setActiveInvalidRowId] = useState<string | null>(null);
  const [isInvalidBannerDismissed, setIsInvalidBannerDismissed] = useState<boolean>(false);
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const hasInitialEtaRef = useRef(false);

  const invalidRowIds = useMemo(() => new Set(invalidRows.map((r) => r.id)), [invalidRows]);
  const activeInvalidIndex = useMemo(
    () => (activeInvalidRowId ? invalidRows.findIndex((r) => r.id === activeInvalidRowId) : -1),
    [activeInvalidRowId, invalidRows]
  );

  useEffect(() => {
    if (invalidRows.length === 0) {
      if (activeInvalidRowId !== null) setActiveInvalidRowId(null);
      if (isInvalidBannerDismissed) setIsInvalidBannerDismissed(false);
      return;
    }
    if (activeInvalidRowId && !invalidRowIds.has(activeInvalidRowId)) {
      setActiveInvalidRowId(null);
    }
  }, [invalidRows.length, invalidRowIds, activeInvalidRowId, isInvalidBannerDismissed]);

  const handleJumpInvalidRow = useCallback(
    (direction: 1 | -1) => {
      if (invalidRows.length === 0) return;
      const nextIdx =
        activeInvalidIndex === -1
          ? direction === 1
            ? 0
            : invalidRows.length - 1
          : (activeInvalidIndex + direction + invalidRows.length) % invalidRows.length;
      const target = invalidRows[nextIdx];
      setActiveInvalidRowId(target.id);

      const container = tableScrollRef.current;
      const rowEl = rowRefs.current[target.id];
      if (container && rowEl) {
        const containerRect = container.getBoundingClientRect();
        const rowRect = rowEl.getBoundingClientRect();
        const targetTop =
          container.scrollTop +
          (rowRect.top - containerRect.top) -
          container.clientHeight / 2 +
          rowRect.height / 2;
        container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      } else {
        rowEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    },
    [invalidRows, activeInvalidIndex]
  );

  const handleExportInvalidRows = useCallback(() => {
    if (invalidRows.length === 0) return;
    void exportInvalidRowsToExcel(
      invalidRows,
      dataset.coreColumnNames,
      dataset.extraColumnNames,
      mode,
      { genomicFormat, lang }
    );
  }, [invalidRows, dataset.coreColumnNames, dataset.extraColumnNames, mode, genomicFormat, lang]);

  const updateModeMenuPosition = useCallback(() => {
    const triggerEl = modeTriggerRef.current;
    const listboxEl = modeListboxRef.current;
    if (!triggerEl || !listboxEl) return;

    const anchorRect = triggerEl.getBoundingClientRect();
    const floatingRect = listboxEl.getBoundingClientRect();
    const width = Math.max(anchorRect.width, floatingRect.width || listboxEl.offsetWidth);
    const height = listboxEl.scrollHeight || floatingRect.height || listboxEl.offsetHeight;

    const next = computeViewportClampedPosition({
      anchorRect,
      floatingWidth: width,
      floatingHeight: height,
      preferredPlacement: 'bottom',
      align: 'left',
      offset: 4,
      margin: 12,
    });

    const nextMinWidth = Math.round(anchorRect.width);
    setModeMenuCoords((prev) =>
      prev.top === next.top &&
      prev.left === next.left &&
      prev.minWidth === nextMinWidth &&
      prev.maxHeight === next.maxHeight &&
      prev.ready
        ? prev
        : {
            top: next.top,
            left: next.left,
            minWidth: nextMinWidth,
            maxHeight: next.maxHeight,
            ready: true,
          }
    );
  }, []);

  useLayoutEffect(() => {
    if (!isModeMenuOpen || isRunning) {
      setModeMenuCoords((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    updateModeMenuPosition();
  }, [isModeMenuOpen, isRunning, updateModeMenuPosition]);

  useEffect(() => {
    if (!isModeMenuOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        modeMenuRef.current &&
        !modeMenuRef.current.contains(target) &&
        (!modeListboxRef.current || !modeListboxRef.current.contains(target))
      ) {
        setIsModeMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsModeMenuOpen(false);
    };
    const handleReposition = () => updateModeMenuPosition();

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [isModeMenuOpen, updateModeMenuPosition]);

  // Open the top consent & NCBI API key panel automatically whenever the option is checked
  useEffect(() => {
    if (!useNcbiApiKey) {
      setShowApiKeyValue(false);
    }
  }, [useNcbiApiKey]);

  // Keep selectedRowIds in sync when rows are removed or replaced
  useEffect(() => {
    const validIds = new Set(dataset.rows.map((r) => r.id));
    setSelectedRowIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [dataset.rows]);

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  // Refresh estimated total and remaining time every 2 seconds, excluding cache-resolved variants
  // so fast cache hits never underestimate the remaining time for external server queries.
  useEffect(() => {
    const computeEta = () => {
      const p = progressRef.current;
      if (p.startedAt === null || p.total <= 0) {
        return { totalMs: null, remainingMs: null };
      }
      const refNow = p.endedAt ?? p.pausedAt ?? Date.now();
      const elapsed = Math.max(0, refNow - p.startedAt - (p.pausedDurationMs ?? 0));
      const remainingCount = Math.max(0, p.total - p.current);
      if (remainingCount === 0 && p.current > 0) {
        return { totalMs: elapsed, remainingMs: 0 };
      }
      const onlineCompleted = p.onlineCompleted ?? p.current;
      if (onlineCompleted <= 0) {
        return { totalMs: null, remainingMs: null };
      }
      const remaining = (elapsed / onlineCompleted) * remainingCount;
      const total = elapsed + remaining;
      return { totalMs: total, remainingMs: remaining };
    };

    const applyEta = (next: { totalMs: number | null; remainingMs: number | null }) => {
      setEtaSnapshot((prev) =>
        prev.totalMs === next.totalMs && prev.remainingMs === next.remainingMs ? prev : next
      );
    };

    if (!isRunning) {
      hasInitialEtaRef.current = false;
      applyEta(computeEta());
      return;
    }

    const initialOnlineDone = progressRef.current.onlineCompleted ?? progressRef.current.current;
    hasInitialEtaRef.current = initialOnlineDone > 0;
    applyEta(computeEta());
    const etaTimer = window.setInterval(() => {
      applyEta(computeEta());
    }, 2000);
    return () => window.clearInterval(etaTimer);
  }, [isRunning, progress.startedAt]);

  // Populate first estimate immediately upon completing the first non-cached variant, then let the 2s timer drive updates
  useEffect(() => {
    if (!isRunning || hasInitialEtaRef.current) return;
    const onlineCompleted = progress.onlineCompleted ?? progress.current;
    if (progress.startedAt !== null && progress.total > 0 && onlineCompleted > 0) {
      hasInitialEtaRef.current = true;
      const elapsed = Math.max(0, Date.now() - progress.startedAt - (progress.pausedDurationMs ?? 0));
      const remainingCount = Math.max(0, progress.total - progress.current);
      const remaining = (elapsed / onlineCompleted) * remainingCount;
      setEtaSnapshot({ totalMs: elapsed + remaining, remainingMs: remaining });
    }
  }, [
    isRunning,
    progress.current,
    progress.onlineCompleted,
    progress.total,
    progress.startedAt,
    progress.pausedDurationMs,
  ]);

  const showProgressStrip = progress.total > 0 && progress.startedAt !== null;
  const effectiveNowMs = progress.endedAt ?? progress.pausedAt ?? nowMs;
  const elapsedMs =
    progress.startedAt !== null
      ? Math.max(0, effectiveNowMs - progress.startedAt - (progress.pausedDurationMs ?? 0))
      : 0;
  const ratio =
    progress.total > 0 ? Math.min(1, Math.max(0, progress.current / progress.total)) : 0;
  const pct = Math.round(ratio * 100);
  const estimatedTotalMs = etaSnapshot.totalMs;
  const estimatedRemainingMs = etaSnapshot.remainingMs;

  const handleImportText = (text: string, sourceLabel?: string) => {
    const parsed = parseRawTextToTable(text, mode, true, genomicFormat, lang);
    if (parsed.rows.length > 0) {
      if (onImportDataset) {
        onImportDataset(parsed, parsed.detectedMode, parsed.detectedGenomicFormat);
      } else {
        onDatasetChange(parsed);
      }
      if (sourceLabel !== undefined) setFileName(sourceLabel);
    }
  };

  const handleFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.xlsx')) {
      try {
        const buffer = await file.arrayBuffer();
        const parsed = await parseExcelBufferToTable(buffer, mode, true, genomicFormat, lang);
        if (parsed.rows.length > 0) {
          if (onImportDataset) {
            onImportDataset(parsed, parsed.detectedMode, parsed.detectedGenomicFormat);
          } else {
            onDatasetChange(parsed);
          }
          setFileName(file.name);
        } else {
          onDatasetChange({
            ...dataset,
            warnings:
              parsed.warnings.length > 0 ? parsed.warnings : [tInput.excelEmptyErr(file.name)],
          });
        }
      } catch {
        onDatasetChange({
          ...dataset,
          warnings: [tInput.excelReadErr(file.name)],
        });
      }
      return;
    }

    if (lowerName.endsWith('.xls')) {
      onDatasetChange({
        ...dataset,
        warnings: [tInput.xlsLegacyErr],
      });
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      const content = typeof ev.target?.result === 'string' ? ev.target.result : '';
      handleImportText(content, file.name);
    };
    reader.readAsText(file, 'UTF-8');
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (isRunning) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  };

  const loadSample = () => {
    setFileName('');
    setShowPasteBox(false);
    const sampleCsv = getSampleCsv(mode, genomicFormat, lang);
    const parsed = parseRawTextToTable(sampleCsv, mode, false, genomicFormat, lang);
    onDatasetChange(parsed);
  };

  const handleApplyPaste = () => {
    if (!pasteBuffer.trim()) return;
    handleImportText(pasteBuffer, '');
    setPasteBuffer('');
    setShowPasteBox(false);
  };

  const handleCellChange = (
    rowId: string,
    field:
      | 'gene'
      | 'hgvs'
      | 'transcript'
      | 'proteinChange'
      | 'clinvarId'
      | 'genomicCompact'
      | 'chrom'
      | 'pos'
      | 'ref'
      | 'alt'
      | { extraCol: string },
    value: string
  ) => {
    const nextRows: TabularRow[] = dataset.rows.map((r) => {
      if (r.id !== rowId) return r;
      if (typeof field === 'string') {
        return { ...r, [field]: value };
      }
      return {
        ...r,
        extra: { ...r.extra, [field.extraCol]: value },
      };
    });
    onDatasetChange({ ...dataset, rows: nextRows, warnings: [] });
  };

  // Smart spreadsheet paste: if user pastes multi-line or tab/comma/semicolon table directly into any cell
  const handleCellPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    const isTabularPaste = text.includes('\n') || text.includes('\t');
    if (isTabularPaste) {
      e.preventDefault();
      handleImportText(text, '');
    }
  };

  const handleAddRow = () => {
    onDatasetChange({
      ...dataset,
      rows: [...dataset.rows, createEmptyTabularRow(dataset.extraColumnNames)],
    });
  };

  const handleDeleteRow = (rowId: string) => {
    const remaining = dataset.rows.filter((r) => r.id !== rowId);
    setSelectedRowIds((prev) => prev.filter((id) => id !== rowId));
    onDatasetChange({
      ...dataset,
      rows: remaining.length > 0 ? remaining : [createEmptyTabularRow(dataset.extraColumnNames)],
    });
  };

  const handleToggleSelectRow = (rowId: string) => {
    setSelectedRowIds((prev) =>
      prev.includes(rowId) ? prev.filter((id) => id !== rowId) : [...prev, rowId]
    );
  };

  const allRowsSelected =
    dataset.rows.length > 0 && selectedRowIds.length === dataset.rows.length;

  const handleToggleSelectAllRows = () => {
    if (allRowsSelected) {
      setSelectedRowIds([]);
    } else {
      setSelectedRowIds(dataset.rows.map((r) => r.id));
    }
  };

  const handleDeleteSelectedRows = () => {
    if (selectedRowIds.length === 0) return;
    const toDelete = new Set(selectedRowIds);
    const remaining = dataset.rows.filter((r) => !toDelete.has(r.id));
    setSelectedRowIds([]);
    onDatasetChange({
      ...dataset,
      rows: remaining.length > 0 ? remaining : [createEmptyTabularRow(dataset.extraColumnNames)],
    });
  };

  const handleAddExtraColumn = () => {
    const trimmed = newColName.trim();
    if (!trimmed) return;
    if (
      dataset.extraColumnNames.some((c) => c.toLowerCase() === trimmed.toLowerCase()) ||
      dataset.coreColumnNames.some((c) => c.toLowerCase() === trimmed.toLowerCase())
    ) {
      return;
    }
    const nextExtraCols = [...dataset.extraColumnNames, trimmed];
    const nextRows = dataset.rows.map((r) => ({
      ...r,
      extra: { ...r.extra, [trimmed]: '' },
    }));
    onDatasetChange({
      ...dataset,
      extraColumnNames: nextExtraCols,
      rows: nextRows,
    });
    setNewColName('');
    setShowAddColBox(false);
  };

  const handleRenameExtraColumn = (oldName: string, updatedName: string) => {
    const clean = updatedName.trim();
    if (!clean || clean === oldName) return;
    if (dataset.extraColumnNames.some((c) => c !== oldName && c.toLowerCase() === clean.toLowerCase())) {
      return;
    }
    const nextExtraCols = dataset.extraColumnNames.map((c) => (c === oldName ? clean : c));
    const nextRows = dataset.rows.map((r) => {
      const nextExtra = { ...r.extra };
      nextExtra[clean] = nextExtra[oldName] ?? '';
      delete nextExtra[oldName];
      return { ...r, extra: nextExtra };
    });
    onDatasetChange({
      ...dataset,
      extraColumnNames: nextExtraCols,
      rows: nextRows,
    });
  };

  const handleRemoveExtraColumn = (colName: string) => {
    const nextExtraCols = dataset.extraColumnNames.filter((c) => c !== colName);
    const nextRows = dataset.rows.map((r) => {
      const nextExtra = { ...r.extra };
      delete nextExtra[colName];
      return { ...r, extra: nextExtra };
    });
    onDatasetChange({
      ...dataset,
      extraColumnNames: nextExtraCols,
      rows: nextRows,
    });
  };

  const handleRemoveAllExtraColumns = () => {
    if (dataset.extraColumnNames.length === 0) return;
    onDatasetChange({
      ...dataset,
      extraColumnNames: [],
      rows: dataset.rows.map((r) => ({
        ...r,
        extra: {},
      })),
    });
  };

  const [pendingConfirm, setPendingConfirm] = useState<'clear_table' | 'stop_mapping' | null>(null);

  const executeClearTable = () => {
    setFileName('');
    setShowPasteBox(false);
    setShowAddColBox(false);
    setSelectedRowIds([]);
    onClearTable();
  };

  const handleClearTable = () => {
    setPendingConfirm('clear_table');
  };

  return (
    <section
      onDragOver={(e) => {
        e.preventDefault();
        if (!isRunning) setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      className={`bg-white border rounded-lg transition-colors ${
        isDragging ? 'border-[#007A33] ring-2 ring-[#007A33]/15' : 'border-slate-200'
      }`}
    >
      {/* Hidden CSV file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.tsv,.txt"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFile(file);
          e.target.value = '';
        }}
      />

      {/* Hidden Excel (.xlsx) file input */}
      <input
        ref={excelInputRef}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFile(file);
          e.target.value = '';
        }}
      />

      {/* Top Toolbar: Column Mode Dropdown + Table Actions + Vertical Import Stack */}
      <div className="p-4 border-b border-slate-200 flex flex-col gap-3 rounded-t-lg">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex flex-col gap-3 flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex items-center gap-1.5">
                <h2 className="text-sm font-semibold text-slate-900 whitespace-nowrap">
                  {tInput.title}
                </h2>
                <InfoTooltip
                  label={tInput.infoTooltipLabel}
                  title={tInput.infoTooltipTitle}
                  placement="bottom"
                  align="left"
                  widthClass="w-96"
                >
                  <p>{tInput.infoMode1}</p>
                  <p>{tInput.infoMode2}</p>
                  <p>{tInput.infoMode3}</p>
                  <p>{tInput.infoMode4}</p>
                  <p>{tInput.infoMode5}</p>
                  <div className="pt-1 border-t border-amber-300/70">
                    <div className="font-medium text-slate-900 mb-1">{tInput.infoCsvTitle}</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-700">
                      <li>{tInput.infoCsvBullet1}</li>
                      <li>{tInput.infoCsvBullet2}</li>
                      <li>{tInput.infoCsvBullet3}</li>
                    </ul>
                  </div>
                </InfoTooltip>
              </div>

              {/* Color-coded custom mode dropdown */}
              {(() => {
                const modeOptions: Array<{
                  value: InputMode;
                  label: string;
                  triggerClass: string;
                  optionClass: string;
                }> = [
                  {
                    value: '3col_transcript',
                    label: tInput.modeLabels['3col_transcript'],
                    triggerClass: 'bg-sky-100 border-sky-300 hover:bg-sky-200/70',
                    optionClass: 'bg-sky-100 hover:bg-sky-200/70',
                  },
                  {
                    value: '1col_clinvar',
                    label: tInput.modeLabels['1col_clinvar'],
                    triggerClass: 'bg-sky-100 border-sky-300 hover:bg-sky-200/70',
                    optionClass: 'bg-sky-100 hover:bg-sky-200/70',
                  },
                  {
                    value: '4col_genomic',
                    label: tInput.modeLabels['4col_genomic'],
                    triggerClass: 'bg-sky-100 border-sky-300 hover:bg-sky-200/70',
                    optionClass: 'bg-sky-100 hover:bg-sky-200/70',
                  },
                  {
                    value: '3col_protein',
                    label: tInput.modeLabels['3col_protein'],
                    triggerClass: 'bg-[#FEFCE8] border-amber-200 hover:bg-[#FEF9C3]',
                    optionClass: 'bg-[#FEFCE8] hover:bg-[#FEF9C3]',
                  },
                  {
                    value: '2col_mane',
                    label: tInput.modeLabels['2col_mane'],
                    triggerClass: 'bg-orange-100 border-orange-300 hover:bg-orange-200/80',
                    optionClass: 'bg-orange-100 hover:bg-orange-200/80',
                  },
                ];
                const activeOption = modeOptions.find((opt) => opt.value === mode) || modeOptions[0];

                return (
                  <div ref={modeMenuRef} className="relative max-w-full">
                    <button
                      ref={modeTriggerRef}
                      id="column-mode-select"
                      type="button"
                      disabled={isBatchActive}
                      aria-haspopup="listbox"
                      aria-expanded={isModeMenuOpen}
                      aria-label={tInput.modeSelectAria}
                      onClick={() => setIsModeMenuOpen((prev) => !prev)}
                      className={`inline-flex items-center justify-between gap-2 px-3 py-1.5 text-xs font-medium border rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#007A33]/20 focus:border-[#007A33] disabled:opacity-50 transition-colors max-w-full ${activeOption.triggerClass}`}
                    >
                      <span className="truncate text-left">{activeOption.label}</span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 text-slate-600 shrink-0 transition-transform ${
                          isModeMenuOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {isModeMenuOpen &&
                      !isBatchActive &&
                      typeof document !== 'undefined' &&
                      createPortal(
                        <div
                          ref={modeListboxRef}
                          role="listbox"
                          aria-label={tInput.modeSelectAria}
                          style={{
                            top: `${modeMenuCoords.top}px`,
                            left: `${modeMenuCoords.left}px`,
                            minWidth: `${modeMenuCoords.minWidth}px`,
                            maxHeight: `${modeMenuCoords.maxHeight}px`,
                            visibility: modeMenuCoords.ready ? 'visible' : 'hidden',
                          }}
                          className="fixed z-50 w-[min(calc(100vw-1.5rem),540px)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-md border border-slate-300 shadow-lg divide-y divide-slate-200/80"
                        >
                          {modeOptions.map((opt) => {
                            const isSelected = opt.value === mode;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                onClick={() => {
                                  onModeChange(opt.value);
                                  setIsModeMenuOpen(false);
                                }}
                                className={`w-full px-3 py-2 text-left text-xs text-slate-900 flex items-center justify-between gap-2 transition-colors ${opt.optionClass} ${
                                  isSelected ? 'font-semibold' : 'font-medium'
                                }`}
                              >
                                <span>{opt.label}</span>
                                {isSelected && <Check className="w-3.5 h-3.5 text-[#007A33] shrink-0" />}
                              </button>
                            );
                          })}
                        </div>,
                        document.body
                      )}
                  </div>
                );
              })()}

              {/* Sub-mode toggle once Genomic Coordinates mode is selected: 1 compact column vs 4 split columns */}
              {mode === '4col_genomic' && (
                <div
                  role="group"
                  aria-label={tInput.genomicFormatAria}
                  className="inline-flex items-center rounded-md border border-sky-300 bg-sky-50 p-0.5 text-xs shrink-0"
                >
                  <button
                    type="button"
                    disabled={isBatchActive}
                    onClick={() => onGenomicFormatChange('1col_compact')}
                    aria-pressed={genomicFormat === '1col_compact'}
                    className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
                      genomicFormat === '1col_compact'
                        ? 'bg-sky-700 text-white shadow-2xs'
                        : 'text-sky-900 hover:bg-sky-100'
                    }`}
                  >
                    {tInput.genomic1Col}
                  </button>
                  <button
                    type="button"
                    disabled={isBatchActive}
                    onClick={() => onGenomicFormatChange('4col_split')}
                    aria-pressed={genomicFormat === '4col_split'}
                    className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
                      genomicFormat === '4col_split'
                        ? 'bg-sky-700 text-white shadow-2xs'
                        : 'text-sky-900 hover:bg-sky-100'
                    }`}
                  >
                    {tInput.genomic4Col}
                  </button>
                </div>
              )}
            </div>

            {/* Table editing actions + Clinical example */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleAddRow}
                disabled={isBatchActive}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                {tInput.addRow}
              </button>

              <button
                type="button"
                onClick={() => {
                  const defaultPrev = getDefaultPrevVerdictColumn(lang);
                  const knownPrevNames = new Set([
                    'veredicto_previo',
                    'previous_verdict',
                    'vorherige_bewertung',
                    'verdict_precedent',
                    'verdetto_precedente',
                    'veredito_anterior',
                  ]);
                  const hasPrev = dataset.extraColumnNames.some((c) =>
                    knownPrevNames.has(c.trim().toLowerCase())
                  );
                  setNewColName(
                    hasPrev
                      ? `${t.csv.defaultExtraPrefix}_${dataset.extraColumnNames.length + 1}`
                      : defaultPrev
                  );
                  setShowAddColBox((prev) => !prev);
                }}
                disabled={isBatchActive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Columns3 className="w-3.5 h-3.5" />
                {tInput.addExtraCols}
              </button>

              <button
                type="button"
                onClick={handleRemoveAllExtraColumns}
                disabled={isBatchActive || dataset.extraColumnNames.length === 0}
                title={tInput.removeExtraColsTitle}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-red-50 hover:text-red-700 hover:border-red-200 rounded-md whitespace-nowrap shrink-0 disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-slate-700 disabled:hover:border-slate-300"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {tInput.removeExtraCols}
              </button>

              <button
                type="button"
                onClick={handleDeleteSelectedRows}
                disabled={isBatchActive || selectedRowIds.length === 0}
                title={tInput.deleteRowsTitle}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md whitespace-nowrap shrink-0 disabled:opacity-40 disabled:text-slate-600 disabled:border-slate-300 disabled:hover:bg-white"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {tInput.deleteRows}
                {selectedRowIds.length > 0 ? ` (${selectedRowIds.length})` : ''}
              </button>

              <button
                type="button"
                onClick={handleClearTable}
                disabled={isBatchActive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Eraser className="w-3.5 h-3.5" />
                {tInput.clearTable}
              </button>

              <span aria-hidden="true" className="hidden sm:inline-block h-4 w-px bg-slate-200 mx-0.5" />

              <button
                type="button"
                onClick={loadSample}
                disabled={isBatchActive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#007A33] bg-emerald-50/80 border border-emerald-300 hover:bg-emerald-100/80 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                {tInput.clinicalExample}
              </button>
            </div>
          </div>

          {/* Vertical stack of the 3 import options (one above another) */}
          <div className="flex flex-col gap-1.5 w-full sm:w-52 shrink-0 lg:pl-4 lg:border-l lg:border-slate-200">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isBatchActive}
              className="w-full inline-flex items-center justify-start gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5 shrink-0" />
              {tInput.importCsv}
            </button>

            <button
              type="button"
              onClick={() => excelInputRef.current?.click()}
              disabled={isBatchActive}
              className="w-full inline-flex items-center justify-start gap-2 px-3 py-1.5 text-xs font-medium text-[#007A33] bg-white border border-emerald-300 hover:bg-emerald-50 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
              {tInput.importExcel}
            </button>

            <button
              type="button"
              onClick={() => setShowPasteBox((prev) => !prev)}
              disabled={isBatchActive}
              className={`w-full inline-flex items-center justify-start gap-2 px-3 py-1.5 text-xs font-medium border rounded-md whitespace-nowrap disabled:opacity-50 ${
                showPasteBox
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
              }`}
            >
              <ClipboardPaste className="w-3.5 h-3.5 shrink-0" />
              {tInput.pasteTable}
            </button>
          </div>
        </div>

        {/* Mode-specific clinical guidance & column-order banners (all 5 modes) */}
        {mode === '3col_transcript' && (
          <div className="p-3 rounded-md bg-sky-50 border border-sky-200 text-xs text-sky-950 leading-relaxed flex gap-2.5 items-start">
            <ShieldCheck className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <div>
                <span className="font-semibold">{tInput.banner3TranscriptTitle}</span>{' '}
                {tInput.banner3TranscriptBody}
              </div>
              <p className="text-sky-900">{tInput.banner3TranscriptOrder}</p>
            </div>
          </div>
        )}

        {mode === '3col_protein' && (
          <div className="p-3 rounded-md bg-[#FEFCE8] border border-amber-200 text-xs text-amber-950 leading-relaxed flex gap-2.5 items-start">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <div>
                <span className="font-semibold">{tInput.banner3ProteinTitle}</span>{' '}
                {tInput.banner3ProteinBody}
              </div>
              <p className="text-amber-900">
                <span className="font-semibold">{tInput.banner3ProteinIntronicTitle}</span>{' '}
                {tInput.banner3ProteinIntronicBody}
              </p>
              <p className="text-amber-900">{tInput.banner3ProteinOrder}</p>
            </div>
          </div>
        )}

        {mode === '2col_mane' && (
          <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed flex gap-2.5 items-start">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <div>
                <span className="font-semibold">{tInput.banner2ManeTitle}</span>{' '}
                {tInput.banner2ManeBody}
              </div>
              <p className="text-amber-950">{tInput.banner2ManeOrder}</p>
            </div>
          </div>
        )}

        {mode === '1col_clinvar' && (
          <div className="p-3 rounded-md bg-sky-50 border border-sky-200 text-xs text-sky-950 leading-relaxed flex gap-2.5 items-start">
            <ShieldCheck className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <div>
                <span className="font-semibold">{tInput.banner1ClinvarTitle}</span>{' '}
                {tInput.banner1ClinvarBody}
              </div>
              <p className="text-sky-900">{tInput.banner1ClinvarOrder}</p>
            </div>
          </div>
        )}

        {mode === '4col_genomic' && (
          <div className="p-3 rounded-md bg-sky-50 border border-sky-200 text-xs text-sky-950 leading-relaxed flex gap-2.5 items-start">
            <ShieldCheck className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <div>
                <span className="font-semibold">
                  {tInput.bannerGenomicTitle(genomicFormat === '1col_compact')}
                </span>{' '}
                {tInput.bannerGenomicBody(assemblyLabel, genomeBuild)}
              </div>
              <p className="text-sky-900">
                {genomicFormat === '1col_compact'
                  ? tInput.bannerGenomic1ColOrder
                  : tInput.bannerGenomic4ColOrder}
              </p>
              <div className="text-sky-900 font-medium">{tInput.bannerGenomicWarning}</div>
            </div>
          </div>
        )}

        {/* Inline Paste Drawer (optional: users can also Ctrl+V directly into any cell) */}
        {showPasteBox && (
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700">{tInput.pasteHeading}</span>
              <button
                type="button"
                onClick={() => setShowPasteBox(false)}
                className="text-slate-400 hover:text-slate-700"
                aria-label={tInput.closePasteAria}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              value={pasteBuffer}
              onChange={(e) => setPasteBuffer(e.target.value)}
              rows={4}
              spellCheck={false}
              placeholder={getSampleCsv(mode, genomicFormat, lang)
                .split('\n')
                .slice(0, 3)
                .map((line) => line.replace(/,/g, '\t'))
                .join('\n')}
              className="w-full p-2.5 font-mono text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-[#007A33]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPasteBox(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                {tInput.cancel}
              </button>
              <button
                type="button"
                onClick={handleApplyPaste}
                disabled={!pasteBuffer.trim()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-[#007A33] hover:bg-[#006128] disabled:bg-slate-300 rounded-md"
              >
                {tInput.loadIntoTable}
              </button>
            </div>
          </div>
        )}

        {/* Inline Add Extra Column Prompt */}
        {showAddColBox && (
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200 flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-medium text-slate-700">{tInput.newExtraColLabel}</span>
            <input
              type="text"
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAddExtraColumn();
              }}
              placeholder={tInput.newExtraColPlaceholder}
              className="px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-[#007A33] w-56"
            />
            <button
              type="button"
              onClick={handleAddExtraColumn}
              disabled={!newColName.trim()}
              className="px-3 py-1 text-xs font-medium text-white bg-[#007A33] hover:bg-[#006128] disabled:bg-slate-300 rounded-md whitespace-nowrap"
            >
              {tInput.addColumnBtn}
            </button>
            <button
              type="button"
              onClick={() => setShowAddColBox(false)}
              className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800"
            >
              {tInput.cancel}
            </button>
          </div>
        )}
      </div>

      {/* Interactive Spreadsheet Input Table */}
      <div ref={tableScrollRef} className="overflow-x-auto max-h-[340px] overflow-y-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
            <tr className="text-slate-600">
              <th className="py-2 px-2.5 w-14 text-center font-mono text-[11px] text-slate-400 border-r border-slate-200">
                <div className="inline-flex items-center justify-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={allRowsSelected}
                    disabled={isBatchActive || dataset.rows.length === 0}
                    onChange={handleToggleSelectAllRows}
                    aria-label={tInput.selectAllRowsAria}
                    title={tInput.selectAllRowsTitle}
                    className="rounded border-slate-300 text-[#007A33] focus:ring-[#007A33] cursor-pointer"
                  />
                  <span>#</span>
                </div>
              </th>
              {mode === '1col_clinvar' ? (
                <th className="py-2 px-3 min-w-[200px] border-r border-slate-200">
                  <div className="font-semibold text-slate-800">
                    {dataset.coreColumnNames[0] || 'ClinVar_ID'}
                  </div>
                  <div className="text-[10px] text-slate-400 font-normal">
                    {tInput.evalClinvarSub}
                  </div>
                </th>
              ) : mode === '4col_genomic' && genomicFormat === '1col_compact' ? (
                <th className="py-2 px-3 min-w-[250px] border-r border-slate-200">
                  <div className="font-semibold text-slate-800">
                    {dataset.coreColumnNames[0] || 'Coordinate'}
                  </div>
                  <div className="text-[10px] text-slate-400 font-normal">
                    {tInput.evalCompactSub(genomeBuild)}
                  </div>
                </th>
              ) : mode === '4col_genomic' ? (
                <>
                  <th className="py-2 px-3 min-w-[105px] border-r border-slate-200">
                    <div className="font-semibold text-slate-800">
                      {dataset.coreColumnNames[0] || 'Chr'}
                    </div>
                    <div className="text-[10px] text-slate-400 font-normal">
                      {tInput.evalChrSub(genomeBuild)}
                    </div>
                  </th>
                  <th className="py-2 px-3 min-w-[140px] border-r border-slate-200">
                    <div className="font-semibold text-slate-800">
                      {dataset.coreColumnNames[1] || 'Pos'}
                    </div>
                    <div className="text-[10px] text-slate-400 font-normal">
                      {tInput.evalPosSub}
                    </div>
                  </th>
                  <th className="py-2 px-3 min-w-[95px] border-r border-slate-200">
                    <div className="font-semibold text-slate-800">
                      {dataset.coreColumnNames[2] || 'Ref'}
                    </div>
                    <div className="text-[10px] text-slate-400 font-normal">
                      {tInput.evalRefSub}
                    </div>
                  </th>
                  <th className="py-2 px-3 min-w-[95px] border-r border-slate-200">
                    <div className="font-semibold text-slate-800">
                      {dataset.coreColumnNames[3] || 'Alt'}
                    </div>
                    <div className="text-[10px] text-slate-400 font-normal">
                      {tInput.evalAltSub}
                    </div>
                  </th>
                </>
              ) : (
                <>
                  <th className="py-2 px-3 min-w-[130px] border-r border-slate-200">
                    <div className="font-semibold text-slate-800">
                      {dataset.coreColumnNames[0] || 'Gene'}
                    </div>
                    <div className="text-[10px] text-slate-400 font-normal">
                      {tInput.evalHgncSub}
                    </div>
                  </th>
                  {mode === '3col_transcript' ? (
                    <>
                      <th className="py-2 px-3 min-w-[165px] border-r border-slate-200">
                        <div className="font-semibold text-slate-800">
                          {dataset.coreColumnNames[1] || 'Transcript'}
                        </div>
                        <div className="text-[10px] text-slate-400 font-normal">
                          {tInput.evalTranscriptSub}
                        </div>
                      </th>
                      <th className="py-2 px-3 min-w-[175px] border-r border-slate-200">
                        <div className="font-semibold text-slate-800">
                          {dataset.coreColumnNames[2] || 'HGVS_c'}
                        </div>
                        <div className="text-[10px] text-slate-400 font-normal">
                          {tInput.evalHgvsSub}
                        </div>
                      </th>
                    </>
                  ) : (
                    <>
                      <th className="py-2 px-3 min-w-[175px] border-r border-slate-200">
                        <div className="font-semibold text-slate-800">{dataset.coreColumnNames[1] || 'HGVS_c'}</div>
                        <div className="text-[10px] text-slate-400 font-normal">
                          {tInput.evalHgvsSub}
                        </div>
                      </th>
                      {mode === '3col_protein' && (
                        <th className="py-2 px-3 min-w-[175px] border-r border-slate-200">
                          <div className="font-semibold text-slate-800">
                            {dataset.coreColumnNames[2] || 'HGVS_p'}
                          </div>
                          <div className="text-[10px] text-slate-400 font-normal">
                            {tInput.evalProteinSub}
                          </div>
                        </th>
                      )}
                    </>
                  )}
                </>
              )}
              {dataset.extraColumnNames.map((colName) => (
                <th key={colName} className="py-2 px-3 min-w-[170px] border-r border-slate-200 bg-slate-100/60">
                  <div className="flex items-center justify-between gap-1.5">
                    <input
                      type="text"
                      defaultValue={colName}
                      disabled={isBatchActive}
                      onBlur={(e) => handleRenameExtraColumn(colName, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      }}
                      aria-label={tInput.renameExtraAria(colName)}
                      className="font-semibold text-slate-700 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-[#007A33] focus:bg-white focus:outline-none px-0.5 w-full text-xs"
                    />
                    {!isBatchActive && (
                      <button
                        type="button"
                        onClick={() => handleRemoveExtraColumn(colName)}
                        title={tInput.removeExtraTitle(colName)}
                        className="text-slate-400 hover:text-red-700 shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-500 font-normal">
                    {tInput.extraColSub}
                  </div>
                </th>
              ))}
              <th className="sticky right-0 z-10 py-2 px-2 w-10 text-center bg-slate-50 border-l border-slate-200 text-[10px] font-medium text-slate-400">
                {tInput.colDel}
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-200">
            {dataset.rows.map((row, idx) => {
              const isSelected = selectedRowIds.includes(row.id);
              const isInvalid = invalidRowIds.has(row.id);
              const isActiveInvalid = activeInvalidRowId === row.id && isInvalid;
              const rowBgClass = isActiveInvalid
                ? 'bg-yellow-200 hover:bg-yellow-200 ring-2 ring-inset ring-amber-400'
                : isSelected
                  ? 'bg-red-50/40 hover:bg-red-50/60'
                  : isInvalid
                    ? 'bg-yellow-50/70 hover:bg-yellow-100/70'
                    : 'hover:bg-slate-50/60';
              const rowNumBgClass = isActiveInvalid
                ? 'bg-yellow-300/80 text-amber-950 font-semibold'
                : isInvalid
                  ? 'bg-yellow-100/70 text-amber-800'
                  : 'bg-slate-50/40 text-slate-400';
              return (
              <tr
                key={row.id}
                ref={(el) => {
                  rowRefs.current[row.id] = el;
                }}
                className={`group transition-colors ${rowBgClass}`}
              >
                <td className={`px-2.5 py-1.5 text-center font-mono tabular-nums text-[11px] border-r border-slate-200 select-none ${rowNumBgClass}`}>
                  <div className="inline-flex items-center justify-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={isBatchActive}
                      onChange={() => handleToggleSelectRow(row.id)}
                      aria-label={tInput.selectRowAria(idx + 1)}
                      className="rounded border-slate-300 text-[#007A33] focus:ring-[#007A33] cursor-pointer"
                    />
                    <span className="w-4 text-right">{idx + 1}</span>
                  </div>
                </td>
                {mode === '1col_clinvar' ? (
                  <td className="p-0 border-r border-slate-200">
                    <input
                      type="text"
                      value={row.clinvarId}
                      disabled={isBatchActive}
                      onPaste={handleCellPaste}
                      onChange={(e) => handleCellChange(row.id, 'clinvarId', e.target.value)}
                      placeholder={`${tInput.egPrefix} 55480 ${tInput.orWord} VCV000009325`}
                      className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                    />
                  </td>
                ) : mode === '4col_genomic' && genomicFormat === '1col_compact' ? (
                  <td className="p-0 border-r border-slate-200">
                    <input
                      type="text"
                      value={row.genomicCompact}
                      disabled={isBatchActive}
                      onPaste={handleCellPaste}
                      onChange={(e) => handleCellChange(row.id, 'genomicCompact', e.target.value)}
                      placeholder={`${tInput.egPrefix} chr17-41215948-G-A ${tInput.orWord} 17:41215948 G>A`}
                      className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                    />
                  </td>
                ) : mode === '4col_genomic' ? (
                  <>
                    <td className="p-0 border-r border-slate-200">
                      <input
                        type="text"
                        value={row.chrom}
                        disabled={isBatchActive}
                        onPaste={handleCellPaste}
                        onChange={(e) => handleCellChange(row.id, 'chrom', e.target.value)}
                        placeholder={`${tInput.egPrefix} 17`}
                        className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                      />
                    </td>
                    <td className="p-0 border-r border-slate-200">
                      <input
                        type="text"
                        value={row.pos}
                        disabled={isBatchActive}
                        onPaste={handleCellPaste}
                        onChange={(e) => handleCellChange(row.id, 'pos', e.target.value)}
                        placeholder={`${tInput.egPrefix} 41215920`}
                        className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                      />
                    </td>
                    <td className="p-0 border-r border-slate-200">
                      <input
                        type="text"
                        value={row.ref}
                        disabled={isBatchActive}
                        onPaste={handleCellPaste}
                        onChange={(e) => handleCellChange(row.id, 'ref', e.target.value)}
                        placeholder={`${tInput.egPrefix} G`}
                        className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                      />
                    </td>
                    <td className="p-0 border-r border-slate-200">
                      <input
                        type="text"
                        value={row.alt}
                        disabled={isBatchActive}
                        onPaste={handleCellPaste}
                        onChange={(e) => handleCellChange(row.id, 'alt', e.target.value)}
                        placeholder={`${tInput.egPrefix} A`}
                        className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                      />
                    </td>
                  </>
                ) : (
                  <>
                    <td className="p-0 border-r border-slate-200">
                      <input
                        type="text"
                        value={row.gene}
                        disabled={isBatchActive}
                        onPaste={handleCellPaste}
                        onChange={(e) => handleCellChange(row.id, 'gene', e.target.value)}
                        placeholder={`${tInput.egPrefix} BRCA1`}
                        className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                      />
                    </td>
                    {mode === '3col_transcript' ? (
                      <>
                        <td className="p-0 border-r border-slate-200">
                          <input
                            type="text"
                            value={row.transcript}
                            disabled={isBatchActive}
                            onPaste={handleCellPaste}
                            onChange={(e) => handleCellChange(row.id, 'transcript', e.target.value)}
                            placeholder={`${tInput.egPrefix} NM_007294.4`}
                            className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                          />
                        </td>
                        <td className="p-0 border-r border-slate-200">
                          <input
                            type="text"
                            value={row.hgvs}
                            disabled={isBatchActive}
                            onPaste={handleCellPaste}
                            onChange={(e) => handleCellChange(row.id, 'hgvs', e.target.value)}
                            placeholder={`${tInput.egPrefix} c.5277+1G>A`}
                            className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                          />
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="p-0 border-r border-slate-200">
                          <input
                            type="text"
                            value={row.hgvs}
                            disabled={isBatchActive}
                            onPaste={handleCellPaste}
                            onChange={(e) => handleCellChange(row.id, 'hgvs', e.target.value)}
                            placeholder={`${tInput.egPrefix} c.5277+1G>A`}
                            className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                          />
                        </td>
                        {mode === '3col_protein' && (
                          <td className="p-0 border-r border-slate-200">
                            <input
                              type="text"
                              value={row.proteinChange}
                              disabled={isBatchActive}
                              onPaste={handleCellPaste}
                              onChange={(e) => handleCellChange(row.id, 'proteinChange', e.target.value)}
                              placeholder={`${tInput.egPrefix} p.Arg1699Trp`}
                              className="w-full px-3 py-2 font-mono text-xs text-slate-900 bg-transparent focus:bg-emerald-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                            />
                          </td>
                        )}
                      </>
                    )}
                  </>
                )}
                {dataset.extraColumnNames.map((colName) => (
                  <td key={colName} className="p-0 border-r border-slate-200 bg-slate-50/30">
                    <input
                      type="text"
                      value={row.extra[colName] ?? ''}
                      disabled={isBatchActive}
                      onPaste={handleCellPaste}
                      onChange={(e) => handleCellChange(row.id, { extraCol: colName }, e.target.value)}
                      placeholder={tInput.optionalValue}
                      className="w-full px-3 py-2 text-xs text-slate-700 bg-transparent focus:bg-white focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#007A33]/30"
                    />
                  </td>
                ))}
                <td
                  className={`sticky right-0 px-2 py-1 text-center border-l border-slate-200 ${
                    isActiveInvalid
                      ? 'bg-yellow-200'
                      : isSelected
                        ? 'bg-red-50/60'
                        : isInvalid
                          ? 'bg-yellow-50'
                          : 'bg-white group-hover:bg-slate-50'
                  }`}
                >
                  {!isBatchActive && (
                    <button
                      type="button"
                      onClick={() => handleDeleteRow(row.id)}
                      title={tInput.deleteRowLabel(idx + 1)}
                      aria-label={tInput.deleteRowLabel(idx + 1)}
                      className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Invalid rows interactive banner (export Excel + jump/highlight like Ctrl+F + Enter + green tick dismiss) */}
      {invalidRows.length > 0 && !isInvalidBannerDismissed && (
        <div
          className="px-4 py-2 border-t border-amber-200 bg-amber-50/80 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.target as HTMLElement)?.tagName !== 'BUTTON') {
              e.preventDefault();
              handleJumpInvalidRow(e.shiftKey ? -1 : 1);
            }
          }}
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span className="font-medium">{t.csv.invalidRowsSummary(invalidRows.length)}</span>
            {activeInvalidIndex >= 0 && invalidRows[activeInvalidIndex] && (
              <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-yellow-200 text-amber-950 border border-amber-300 tabular-nums">
                {tInput.invalidRowPosition(
                  activeInvalidIndex + 1,
                  invalidRows.length,
                  invalidRows[activeInvalidIndex].rowIndex
                )}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <div className="inline-flex items-center rounded-md border border-amber-300 bg-white overflow-hidden shadow-2xs">
              <button
                type="button"
                onClick={() => handleJumpInvalidRow(-1)}
                title={tInput.prevInvalidRow}
                aria-label={tInput.prevInvalidRow}
                className="px-2 py-1 text-amber-900 hover:bg-yellow-100 border-r border-amber-200 transition-colors"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleJumpInvalidRow(1)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && e.shiftKey) {
                    e.preventDefault();
                    handleJumpInvalidRow(-1);
                  }
                }}
                title={tInput.nextInvalidRowHint}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-amber-950 hover:bg-yellow-100 focus:outline-none focus:bg-yellow-100 transition-colors whitespace-nowrap"
              >
                <span>{tInput.nextInvalidRow}</span>
                <kbd className="px-1 py-0.5 leading-none text-[10px] font-mono bg-amber-50 border border-amber-300 rounded text-amber-900">
                  Enter
                </kbd>
                <ChevronDown className="w-3.5 h-3.5 text-amber-700" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportInvalidRows}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-md shadow-2xs transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-amber-700" />
              <span>{tInput.exportInvalidExcel}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsInvalidBannerDismissed(true);
                setActiveInvalidRowId(null);
              }}
              title={tInput.dismissInvalidWarning}
              aria-label={tInput.dismissInvalidWarning}
              className="inline-flex items-center justify-center p-1 text-[#007A33] bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 rounded-md shadow-2xs transition-colors shrink-0"
            >
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
            </button>
          </div>
        </div>
      )}

      {/* Warnings strip if any */}
      {parseWarnings.length > 0 && (
        <div className="px-4 py-2 border-t border-slate-200 bg-slate-50 text-[11px] text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
          {parseWarnings.slice(0, 3).map((w, i) => (
            <span key={i}>{w}</span>
          ))}
        </div>
      )}

      {/* Bottom Execution & Rate-Limit Control Bar */}
      <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            {invalidRows.length > 0 && isInvalidBannerDismissed && (
              <button
                type="button"
                onClick={() => setIsInvalidBannerDismissed(false)}
                title={tInput.showInvalidWarning(invalidRows.length)}
                aria-label={tInput.showInvalidWarning(invalidRows.length)}
                aria-expanded={false}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-md transition-colors shrink-0"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span className="font-mono tabular-nums font-semibold">{invalidRows.length}</span>
                <ChevronDown className="w-3 h-3 text-amber-700 shrink-0" />
              </button>
            )}
            <span className="font-mono tabular-nums font-semibold text-slate-900">
              {validRows.length} {tInput.variantReady(validRows.length)}
            </span>
            {dataset.extraColumnNames.length > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  {dataset.extraColumnNames.length} {tInput.extraColsCount(dataset.extraColumnNames.length)}
                </span>
              </>
            )}
            {fileName && (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span className="font-mono text-slate-500">{fileName}</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="ncbi-delay" className="text-xs text-slate-600 whitespace-nowrap">
              {tInput.ncbiLatency}
            </label>
            <InfoTooltip
              label={tInput.ncbiLatencyTooltipLabel}
              title={tInput.ncbiLatencyTooltipTitle}
              placement="top"
              align="center"
              widthClass="w-80"
            >
              <p>{tInput.ncbiLatencyP1}</p>
              <p>{tInput.ncbiLatencyP2}</p>
            </InfoTooltip>
            <input
              id="ncbi-delay"
              type="range"
              min={useNcbiApiKey ? 120 : 350}
              max={2000}
              step={useNcbiApiKey ? 10 : 50}
              value={useNcbiApiKey ? 120 : delayMs}
              disabled={isBatchActive || useNcbiApiKey}
              onChange={(e) => onDelayMsChange(Number(e.target.value))}
              className="w-24 accent-[#007A33] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            />
            {useNcbiApiKey ? (
              <span className="font-mono tabular-nums font-semibold text-[#007A33] whitespace-nowrap">
                0.12 s <span className="text-[11px] font-normal text-slate-500">{tInput.fixedTag}</span>
              </span>
            ) : (
              <span className="font-mono tabular-nums text-slate-700 w-14">{delayMs} ms</span>
            )}
          </div>

          <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
              <input
                type="checkbox"
                checked={useNcbiApiKey}
                disabled={isBatchActive}
                onChange={(e) => onUseNcbiApiKeyChange(e.target.checked)}
                className="rounded border-slate-300 text-[#007A33] focus:ring-[#007A33]"
              />
              <span>{tInput.useNcbiApiKey}</span>
            </label>
            <InfoTooltip
              label={tInput.ncbiKeyTooltipLabel}
              title={tInput.ncbiKeyTooltipTitle}
              placement="top"
              align="center"
              widthClass="w-96"
            >
              <p>{tInput.ncbiKeyP1}</p>
              <p>{tInput.ncbiKeyP2}</p>
              <div className="pt-1.5 border-t border-amber-300/70">
                <div className="font-semibold text-slate-900 mb-1">{tInput.ncbiKeyHowToTitle}</div>
                <ol className="list-decimal pl-4 space-y-1 text-[11px] text-slate-800">
                  {tInput.ncbiKeySteps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </div>
            </InfoTooltip>
            {useNcbiApiKey && !userNcbiApiKey.trim() && hasServerNcbiApiKey === false && (
              <button
                type="button"
                onClick={() => {
                  onNcbiDrawerOpenChange(true);
                  ncbiDrawerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }}
                className="text-[11px] font-medium text-amber-900 bg-[#FEF9C3] border border-amber-300 hover:bg-amber-100 px-2 py-0.5 rounded whitespace-nowrap"
              >
                {tInput.enterKeyBelow}
              </button>
            )}
          </div>

          <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
              <input
                type="checkbox"
                checked={bypassCache}
                disabled={isBatchActive}
                onChange={(e) => onBypassCacheChange(e.target.checked)}
                className="rounded border-slate-300 text-[#007A33] focus:ring-[#007A33]"
              />
              <span>{tInput.bypassCache}</span>
            </label>
            <InfoTooltip
              label={tInput.cacheTooltipLabel}
              title={tInput.cacheTooltipTitle}
              placement="top"
              align="center"
              widthClass="w-80"
            >
              <p>{tInput.cacheP1}</p>
              <p>{tInput.cacheP2}</p>
            </InfoTooltip>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isPaused ? (
            <>
              <button
                type="button"
                onClick={onResumeBatch}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#007A33] hover:bg-[#006128] rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                {tInput.resumeMapping}
              </button>
              <button
                type="button"
                onClick={() => setPendingConfirm('stop_mapping')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-800 hover:bg-red-700 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                {tInput.stopMapping}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onRunBatch}
                disabled={isRunning || validRows.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#007A33] hover:bg-[#006128] disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                {tInput.runMapping(validRows.length)}
              </button>
              <button
                type="button"
                onClick={onPauseBatch}
                disabled={!isRunning}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-900 bg-amber-100 border border-amber-300 hover:bg-amber-200/80 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <Pause className="w-3.5 h-3.5" />
                {tInput.pauseMapping}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Expandable NCBI API Key privacy commitment, consent & session key panel directly beneath the control bar */}
      {useNcbiApiKey && (
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70">
          <div
            ref={ncbiDrawerRef}
            className="rounded-md bg-[#FEF9C3] border border-amber-300 text-xs text-slate-800 overflow-hidden"
          >
            <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onNcbiDrawerOpenChange(!isNcbiDrawerOpen)}
                aria-expanded={isNcbiDrawerOpen}
                className="inline-flex items-center gap-2 font-semibold text-slate-900 hover:text-[#007A33] text-left"
              >
                <ShieldCheck className="w-4 h-4 text-[#007A33] shrink-0" />
                <span>{tInput.ncbiConsentTitle}</span>
                {isNcbiDrawerOpen ? (
                  <ChevronUp className="w-4 h-4 text-slate-600 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-600 shrink-0" />
                )}
              </button>

              <button
                type="button"
                disabled={isBatchActive}
                onClick={() => {
                  onUserNcbiApiKeyChange('');
                  onUseNcbiApiKeyChange(false);
                }}
                className="text-[11px] font-medium text-slate-700 hover:text-red-700 hover:underline whitespace-nowrap disabled:opacity-50"
              >
                {tInput.ncbiNoConsent}
              </button>
            </div>

            {isNcbiDrawerOpen && (
              <div className="px-3.5 pb-3.5 pt-2 border-t border-amber-300/80 space-y-2.5 leading-relaxed">
                <p className="text-slate-800">{tInput.ncbiConsentP1}</p>
                <p className="text-slate-800">{tInput.ncbiConsentP2}</p>

                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[260px] max-w-md">
                    <KeyRound className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showApiKeyValue ? 'text' : 'password'}
                      value={userNcbiApiKey}
                      disabled={isBatchActive}
                      autoComplete="new-password"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      spellCheck={false}
                      onChange={(e) => onUserNcbiApiKeyChange(e.target.value)}
                      placeholder={
                        hasServerNcbiApiKey
                          ? tInput.ncbiKeyPlaceholderServer
                          : tInput.ncbiKeyPlaceholderLocal
                      }
                      aria-label={tInput.ncbiKeyAria}
                      className="w-full pl-8 pr-8 py-1.5 font-mono text-xs bg-white border border-amber-300 rounded-md text-slate-900 placeholder:text-slate-400 placeholder:font-sans focus:outline-none focus:border-[#007A33] focus:ring-2 focus:ring-[#007A33]/20 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKeyValue((prev) => !prev)}
                      aria-label={showApiKeyValue ? tInput.hideKey : tInput.showKey}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    >
                      {showApiKeyValue ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  {userNcbiApiKey && !isBatchActive && (
                    <button
                      type="button"
                      onClick={() => onUserNcbiApiKeyChange('')}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-amber-300 hover:bg-amber-50 rounded-md whitespace-nowrap"
                    >
                      {tInput.clearKey}
                    </button>
                  )}

                  <a
                    href="https://www.ncbi.nlm.nih.gov/account/settings/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#007A33] hover:underline whitespace-nowrap"
                  >
                    {tInput.getFreeNcbiKey}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Live Progress Bar with Fixed 4-Line Active Mappings & Non-Wrapping Timers */}
      {showProgressStrip && (
        <div className="px-4 py-3 border-t border-slate-200 bg-white space-y-2">
          <div className="flex items-start justify-between gap-4 text-xs">
            <div className="flex items-start gap-2 min-w-0 flex-1 text-slate-700">
              <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0 leading-5">
                {progress.current}/{progress.total} ({pct}%)
              </span>
              <span aria-hidden="true" className="text-slate-300 shrink-0 leading-5">
                ·
              </span>
              <div className="min-w-0 flex-1 leading-5">
                {isRunning ? (
                  progress.activeLines && progress.activeLines.length > 0 ? (
                    <div className="flex flex-col gap-0.5 whitespace-pre-line min-w-0">
                      {progress.activeLines.slice(0, 4).map((line) => (
                        <div key={line.id} className="font-mono text-slate-600 truncate">
                          {tInput.mappingActive(line.label)}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="font-mono text-slate-600 truncate">
                      {tInput.mappingActive(progress.activeLabel)}
                    </div>
                  )
                ) : isPaused ? (
                  <span className="text-amber-700 font-medium">{tInput.mappingPaused}</span>
                ) : progress.current >= progress.total ? (
                  <span className="text-[#007A33] font-medium">{tInput.mappingCompleted}</span>
                ) : (
                  <span className="text-amber-700 font-medium">{tInput.mappingStopped}</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 text-slate-600 font-mono tabular-nums shrink-0 whitespace-nowrap leading-5">
              <span>
                {tInput.elapsedLabel}
                <strong className="text-slate-900">{formatDuration(elapsedMs)}</strong>
              </span>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span>
                {tInput.estTotalLabel}
                <strong className="text-slate-900">
                  {estimatedTotalMs !== null ? formatDuration(estimatedTotalMs) : tInput.calculating}
                </strong>
              </span>
              {(isRunning || isPaused) && estimatedRemainingMs !== null && (
                <>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span>
                    {tInput.remainingLabel}
                    <strong className="text-[#007A33]">~{formatDuration(estimatedRemainingMs)}</strong>
                  </span>
                </>
              )}
            </div>
          </div>

          <div
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            className="w-full h-2 bg-slate-100 rounded-full overflow-hidden border border-slate-200/80"
          >
            <div
              className={`h-full transition-all duration-200 ${
                isPaused
                  ? 'bg-amber-500'
                  : !isRunning && progress.current >= progress.total
                    ? 'bg-[#007A33]'
                    : 'bg-[#5B9A3C]'
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}
      <ConfirmDialog
        open={pendingConfirm !== null}
        title={
          pendingConfirm === 'stop_mapping'
            ? t.confirm.stopMappingTitle
            : t.confirm.clearTableTitle
        }
        description={
          pendingConfirm === 'stop_mapping'
            ? t.confirm.stopMappingDesc
            : t.confirm.clearTableDesc
        }
        confirmLabel={
          pendingConfirm === 'stop_mapping'
            ? t.confirm.stopMappingConfirm
            : t.confirm.clearTableConfirm
        }
        cancelLabel={t.confirm.cancel}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          const action = pendingConfirm;
          setPendingConfirm(null);
          if (action === 'stop_mapping') {
            onStopBatch();
          } else if (action === 'clear_table') {
            executeClearTable();
          }
        }}
      />
    </section>
  );
};
