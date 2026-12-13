import React, { useMemo, useState } from 'react';
import { Search, Trash2, ExternalLink } from 'lucide-react';
import type { QueryHistoryEntry } from '../types';
import { VerdictText, isSafeHttpsUrl } from './VerdictDisplay';
import { localizeHistorySource, localizeVerdictLabel, useLanguage } from '../i18n';

interface HistoryViewProps {
  history: QueryHistoryEntry[];
  onClearHistory: () => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({ history, onClearHistory }) => {
  const { lang, locale, t } = useLanguage();
  const hT = t.history;
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return history;
    return history.filter((item) =>
      [
        item.gene,
        item.hgvs,
        item.transcriptUsed,
        item.source,
        localizeHistorySource(item.source, lang),
        item.verdictLabelEs,
        localizeVerdictLabel(item.category, item.verdictLabelEs, lang, item.result),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [history, query, lang]);

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">{hT.title}</h2>
          {hT.subtitle && <p className="text-xs text-slate-500 mt-0.5">{hT.subtitle}</p>}
        </div>

        <div className="flex items-center gap-2.5">
          <div className="relative w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={hT.searchPlaceholder}
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:bg-white focus:border-[#007A33]"
            />
          </div>
          {history.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {hT.clearHistory}
            </button>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-12 text-center text-sm text-slate-500">
          {history.length === 0 ? hT.empty : hT.emptyFiltered}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 px-4">{hT.colTime}</th>
                <th className="py-2.5 px-3">{hT.colVariant}</th>
                <th className="py-2.5 px-3">{hT.colTranscript}</th>
                <th className="py-2.5 px-3">{hT.colSource}</th>
                <th className="py-2.5 px-3 text-right">{hT.colLatency}</th>
                <th className="py-2.5 px-3">{hT.colVerdict}</th>
                <th className="py-2.5 px-4">{hT.colLink}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-50/70">
                  <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                    {new Date(entry.timestamp).toLocaleTimeString(locale, {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-slate-900 whitespace-nowrap">
                    <span className="font-semibold">{entry.gene}</span> {entry.hgvs}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                    {entry.transcriptUsed === 'Sin coincidencia'
                      ? t.excel.noMatchPrefix
                      : entry.transcriptUsed || '—'}
                  </td>
                  <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                    {localizeHistorySource(entry.source, lang)}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 text-right whitespace-nowrap">
                    {entry.latencyMs} ms
                  </td>
                  <td className="py-2.5 px-3">
                    <VerdictText
                      category={entry.category}
                      label={localizeVerdictLabel(entry.category, entry.verdictLabelEs, lang, entry.result)}
                    />
                  </td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    {isSafeHttpsUrl(entry.result.sourceUrl) ? (
                      <a
                        href={entry.result.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#007A33] hover:underline"
                      >
                        {hT.viewSource}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
