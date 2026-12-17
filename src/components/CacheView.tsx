import React, { useEffect, useRef, useState } from 'react';
import {
  RefreshCw,
  Trash2,
  Search,
  Download,
  Upload,
  SlidersHorizontal,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import type { CacheStats } from '../types';
import { getClientSessionHeaders } from '../utils/sessionId';
import { VerdictText } from './VerdictDisplay';
import { ConfirmDialog } from './ConfirmDialog';
import { localizeVerdictLabel, useLanguage } from '../i18n';

function formatLocalDateStamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const CacheView: React.FC = () => {
  const { lang, locale, t } = useLanguage();
  const cT = t.cache;
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );
  const mergeInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingReplacePayload, setPendingReplacePayload] = useState<unknown | null>(null);

  const loadCache = async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/cache', {
        headers: getClientSessionHeaders(),
        cache: 'no-store',
      });
      if (resp.ok) {
        const data = (await resp.json()) as CacheStats;
        setStats(data);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCache();
  }, []);

  const handleDeleteEntry = async (key: string) => {
    const resp = await fetch(`/api/cache/entry?key=${encodeURIComponent(key)}`, {
      method: 'DELETE',
      headers: getClientSessionHeaders(),
      cache: 'no-store',
    });
    if (resp.ok) {
      const data = (await resp.json()) as { stats: CacheStats };
      setStats(data.stats);
    }
  };

  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const handleClearAll = async () => {
    setConfirmClearOpen(false);
    const resp = await fetch('/api/cache', {
      method: 'DELETE',
      headers: getClientSessionHeaders(),
      cache: 'no-store',
    });
    if (resp.ok) {
      const data = (await resp.json()) as { stats: CacheStats };
      setStats(data.stats);
      setFeedback(null);
    }
  };

  const handleExportJson = async () => {
    setIsExporting(true);
    setFeedback(null);
    try {
      const resp = await fetch('/api/cache/export', {
        headers: getClientSessionHeaders(),
        cache: 'no-store',
      });
      if (!resp.ok) {
        throw new Error(cT.exportError);
      }
      const payload = (await resp.json()) as {
        totalEntries?: number;
        records?: Record<string, unknown>;
      };
      const exportedCount =
        payload.records && typeof payload.records === 'object'
          ? Object.keys(payload.records).length
          : (payload.totalEntries ?? stats?.totalEntries ?? 0);
      const filename = `snv_reclass_cache_${formatLocalDateStamp()}.json`;
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      void loadCache();
      setFeedback({
        type: 'success',
        message: cT.exportSuccess(exportedCount, filename),
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : cT.exportError,
      });
    } finally {
      setIsExporting(false);
    }
  };

  const parseUploadedCacheFile = async (file: File): Promise<Record<string, unknown> | null> => {
    const text = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      !('records' in parsed) ||
      typeof (parsed as { records?: unknown }).records !== 'object' ||
      (parsed as { records?: unknown }).records === null
    ) {
      return null;
    }
    return parsed as Record<string, unknown>;
  };

  const executeImportRequest = async (payload: unknown, mode: 'merge' | 'replace') => {
    setIsImporting(true);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/cache/import?mode=${mode}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getClientSessionHeaders(),
        },
        cache: 'no-store',
        body: JSON.stringify({ mode, payload }),
      });

      const data = (await resp.json()) as {
        added?: number;
        duplicates?: number;
        skipped?: number;
        totalEntries?: number;
        stats?: CacheStats;
        error?: string;
      };

      if (!resp.ok) {
        setFeedback({
          type: 'error',
          message: data.error || cT.importInvalidJson,
        });
        return;
      }

      if (data.stats) {
        setStats(data.stats);
      } else {
        await loadCache();
      }
      const totalAfter = data.stats?.totalEntries ?? data.totalEntries ?? data.added ?? 0;
      setFeedback({
        type: 'success',
        message:
          mode === 'replace'
            ? cT.replaceSuccess(data.added ?? 0, data.skipped ?? 0)
            : cT.importSuccess(
                data.added ?? 0,
                data.duplicates ?? 0,
                data.skipped ?? 0,
                totalAfter
              ),
      });
    } catch {
      setFeedback({ type: 'error', message: cT.importError });
    } finally {
      setIsImporting(false);
    }
  };

  const handleMergeFilesChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;

    setIsImporting(true);
    setFeedback(null);
    let totalAdded = 0;
    let totalDuplicates = 0;
    let totalSkipped = 0;
    let latestStats: CacheStats | null = null;
    let anySucceeded = false;

    try {
      for (const file of files) {
        const parsed = await parseUploadedCacheFile(file);
        if (!parsed) {
          if (files.length === 1) {
            setFeedback({ type: 'error', message: cT.importInvalidJson });
            return;
          }
          totalSkipped += 1;
          continue;
        }
        const resp = await fetch('/api/cache/import?mode=merge', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getClientSessionHeaders(),
          },
          cache: 'no-store',
          body: JSON.stringify({ mode: 'merge', payload: parsed }),
        });
        const data = (await resp.json()) as {
          added?: number;
          duplicates?: number;
          skipped?: number;
          stats?: CacheStats;
          error?: string;
        };
        if (!resp.ok) {
          if (files.length === 1) {
            setFeedback({ type: 'error', message: data.error || cT.importInvalidJson });
            return;
          }
          continue;
        }
        anySucceeded = true;
        totalAdded += data.added ?? 0;
        totalDuplicates += data.duplicates ?? 0;
        totalSkipped += data.skipped ?? 0;
        if (data.stats) latestStats = data.stats;
      }

      if (!anySucceeded) {
        setFeedback({ type: 'error', message: cT.importInvalidJson });
        return;
      }

      if (latestStats) {
        setStats(latestStats);
      } else {
        await loadCache();
      }
      setFeedback({
        type: 'success',
        message: cT.importSuccess(
          totalAdded,
          totalDuplicates,
          totalSkipped,
          latestStats?.totalEntries ?? stats?.totalEntries ?? totalAdded
        ),
      });
    } catch {
      setFeedback({ type: 'error', message: cT.importError });
    } finally {
      setIsImporting(false);
    }
  };

  const handleReplaceFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const parsed = await parseUploadedCacheFile(file);
    if (!parsed) {
      setFeedback({ type: 'error', message: cT.importInvalidJson });
      return;
    }

    if ((stats?.totalEntries ?? 0) > 0) {
      setPendingReplacePayload(parsed);
      return;
    }

    await executeImportRequest(parsed, 'replace');
  };

  const totalLookups = (stats?.hits ?? 0) + (stats?.misses ?? 0);
  const hitRate = totalLookups > 0 ? Math.round(((stats?.hits ?? 0) / totalLookups) * 100) : 0;

  const filteredEntries = (stats?.entries ?? []).filter((e) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return [
      e.gene,
      e.hgvs,
      e.transcript,
      e.verdictLabelEs,
      localizeVerdictLabel(e.category, e.verdictLabelEs, lang),
    ]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
        <div className="p-4">
          <div className="text-xs text-slate-500">{cT.statEntries}</div>
          <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900">
            {stats?.totalEntries ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">{cT.statHits}</div>
          <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-emerald-700">
            {stats?.hits ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">{cT.statSavings}</div>
          <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900">
            {hitRate}%
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">{cT.statDisk}</div>
          <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900">
            {((stats?.fileSizeBytes ?? 0) / 1024).toFixed(1)}
            <span className="text-xs font-normal text-slate-400 ml-1">KB</span>
          </div>
        </div>
      </div>

      {/* Advanced Options: Full Cache JSON Export & Re-import */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((prev) => !prev)}
          aria-expanded={showAdvanced}
          className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50/70 transition-colors"
        >
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
            <span className="text-xs font-semibold text-slate-800">{cT.advancedTitle}</span>
          </div>
          {showAdvanced ? (
            <ChevronDown className="w-4 h-4 text-slate-400" />
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-400" />
          )}
        </button>

        {showAdvanced && (
          <div className="px-4 pb-4 pt-1 border-t border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500 max-w-2xl">{cT.advancedSubtitle}</p>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleExportJson}
                  disabled={isExporting || loading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#007A33] hover:bg-[#006128] disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  {isExporting ? cT.exportingJson : cT.exportJsonBtn}
                </button>
                <input
                  ref={mergeInputRef}
                  type="file"
                  accept=".json,application/json"
                  multiple
                  onChange={handleMergeFilesChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => mergeInputRef.current?.click()}
                  disabled={isImporting}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#007A33] bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 disabled:opacity-60 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {isImporting ? cT.importingJson : cT.importJsonBtn}
                </button>
                <input
                  ref={replaceInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleReplaceFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => replaceInputRef.current?.click()}
                  disabled={isImporting}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {cT.replaceJsonBtn}
                </button>
              </div>
            </div>

            {feedback && (
              <div
                role="status"
                className={`px-3 py-2 rounded-md border text-xs flex items-center gap-2 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                )}
                <span>{feedback.message}</span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">{cT.title}</h2>
            <p className="text-xs text-slate-500 mt-0.5">{cT.subtitle(stats?.ttlHours ?? 24)}</p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-52">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={cT.filterPlaceholder}
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#007A33]"
              />
            </div>
            <button
              type="button"
              onClick={loadCache}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {cT.refresh}
            </button>
            {(stats?.totalEntries ?? 0) > 0 && (
              <button
                type="button"
                onClick={() => setConfirmClearOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-md whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {cT.clearCache}
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">{cT.loading}</div>
        ) : filteredEntries.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">{cT.empty}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                  <th className="py-2.5 px-4">{cT.colVariant}</th>
                  <th className="py-2.5 px-3">{cT.colTranscript}</th>
                  <th className="py-2.5 px-3">{cT.colVerdict}</th>
                  <th className="py-2.5 px-3">{cT.colSavedAt}</th>
                  <th className="py-2.5 px-4 text-right">{cT.colAction}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredEntries.map((entry) => (
                  <tr key={entry.key} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono text-slate-900">
                      <span className="font-semibold">{entry.gene}</span> {entry.hgvs}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700">
                      {entry.transcript === 'Sin coincidencia' ? t.excel.noMatchPrefix : entry.transcript}
                    </td>
                    <td className="py-2.5 px-3">
                      <VerdictText
                        category={entry.category}
                        label={localizeVerdictLabel(entry.category, entry.verdictLabelEs, lang)}
                      />
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {new Date(entry.cachedAt).toLocaleString(locale)}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteEntry(entry.key)}
                        className="text-slate-500 hover:text-red-700 text-xs font-medium"
                      >
                        {cT.deleteBtn}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmClearOpen}
        title={t.confirm.clearCacheTitle}
        description={t.confirm.clearCacheDesc}
        confirmLabel={t.confirm.clearCacheConfirm}
        cancelLabel={t.confirm.cancel}
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={() => {
          void handleClearAll();
        }}
      />
      <ConfirmDialog
        open={pendingReplacePayload !== null}
        title={cT.replaceConfirmTitle}
        description={cT.replaceConfirmDesc}
        confirmLabel={cT.replaceConfirmBtn}
        cancelLabel={t.confirm.cancel}
        onCancel={() => setPendingReplacePayload(null)}
        onConfirm={() => {
          const payloadToLoad = pendingReplacePayload;
          setPendingReplacePayload(null);
          if (payloadToLoad) {
            void executeImportRequest(payloadToLoad, 'replace');
          }
        }}
      />
    </div>
  );
};
