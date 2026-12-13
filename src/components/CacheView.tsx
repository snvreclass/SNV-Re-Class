import React, { useEffect, useState } from 'react';
import { RefreshCw, Trash2, Search } from 'lucide-react';
import type { CacheStats } from '../types';
import { getClientSessionHeaders } from '../utils/sessionId';
import { VerdictText } from './VerdictDisplay';
import { localizeVerdictLabel, useLanguage } from '../i18n';

export const CacheView: React.FC = () => {
  const { lang, locale, t } = useLanguage();
  const cT = t.cache;
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const loadCache = async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/cache', { headers: getClientSessionHeaders() });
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
    });
    if (resp.ok) {
      const data = (await resp.json()) as { stats: CacheStats };
      setStats(data.stats);
    }
  };

  const handleClearAll = async () => {
    const resp = await fetch('/api/cache', {
      method: 'DELETE',
      headers: getClientSessionHeaders(),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { stats: CacheStats };
      setStats(data.stats);
    }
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
                onClick={handleClearAll}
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
    </div>
  );
};
