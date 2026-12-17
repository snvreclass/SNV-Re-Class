import React from 'react';
import type { VerdictCategory } from '../types';
import type { ConflictTendency } from '../utils/conflictWeight';

export function isSafeHttpsUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const VerdictText: React.FC<{
  category: VerdictCategory;
  label: string;
  conflictTendency?: ConflictTendency;
}> = ({ category, label, conflictTendency }) => {
  switch (category) {
    case 'pathogenic':
      return (
        <span className="text-red-700 font-semibold inline-flex items-center gap-1.5">
          <span aria-hidden="true">▲</span>
          <span>{label}</span>
        </span>
      );
    case 'likely_pathogenic':
      return (
        <span className="text-red-600 font-medium inline-flex items-center gap-1.5">
          <span aria-hidden="true">▲</span>
          <span>{label}</span>
        </span>
      );
    case 'conflicting': {
      const colorClass =
        conflictTendency === 'pathogenic'
          ? 'text-red-700'
          : conflictTendency === 'benign'
            ? 'text-emerald-700'
            : 'text-slate-600';
      return (
        <span className={`${colorClass} font-semibold inline-flex items-center gap-1.5`}>
          <span aria-hidden="true">◆</span>
          <span>{label}</span>
        </span>
      );
    }
    case 'vus':
      return (
        <span className="text-indigo-700 font-medium inline-flex items-center gap-1.5">
          <span aria-hidden="true">○</span>
          <span>{label}</span>
        </span>
      );
    case 'benign':
    case 'likely_benign':
      return (
        <span className="text-emerald-700 font-medium inline-flex items-center gap-1.5">
          <span aria-hidden="true">●</span>
          <span>{label}</span>
        </span>
      );
    case 'other':
      return (
        <span className="text-amber-700 font-medium inline-flex items-center gap-1.5">
          <span aria-hidden="true">■</span>
          <span>{label}</span>
        </span>
      );
    case 'franklin':
      return (
        <span className="text-teal-700 font-semibold inline-flex items-center gap-1.5">
          <span aria-hidden="true">◇</span>
          <span>{label}</span>
        </span>
      );
    case 'not_found':
      return (
        <span className="text-rose-700 font-medium inline-flex items-center gap-1.5">
          <span aria-hidden="true">⚠</span>
          <span>{label}</span>
        </span>
      );
    case 'error':
      return (
        <span className="text-rose-700 font-medium inline-flex items-center gap-1.5">
          <span aria-hidden="true">✖</span>
          <span>{label}</span>
        </span>
      );
    default:
      return <span className="text-slate-700 font-medium">{label}</span>;
  }
};
