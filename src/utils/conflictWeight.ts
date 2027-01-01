import type { ConflictingSubmission } from '../types';

export type ConflictTendency = 'pathogenic' | 'benign' | 'vus';

export interface ConflictWeightCounts {
  b: number;
  lb: number;
  vus: number;
  lp: number;
  p: number;
}

export interface ConflictWeightResult {
  counts: ConflictWeightCounts;
  total: number;
  /** Symmetric net score: P = +2, LP = +1, VUS = 0, LB = -1, B = -2 (so P cancels B and LP cancels LB) */
  netScore: number;
  /** Weighted mean on [-2, +2]: netScore / total */
  weightedMean: number;
  /** > +0.5 => P/LP (red), < -0.5 => B/LB (green), [-0.5, +0.5] => VUS (gray) */
  tendency: ConflictTendency;
  tendencyLabelEs: 'P/LP' | 'B/LB' | 'VUS';
}

function classifySubmissionTier(rawVerdict: string): keyof ConflictWeightCounts | null {
  const v = rawVerdict.trim().toLowerCase();
  if (!v) return null;
  if (v.includes('likely benign') || v.includes('probablemente benigna')) return 'lb';
  if (v.includes('benign') || v.includes('benigna')) return 'b';
  if (v.includes('uncertain') || v.includes('vus') || v.includes('incierto')) return 'vus';
  if (
    v.includes('likely pathogenic') ||
    v.includes('probablemente patogénica') ||
    v.includes('probablemente patogenica')
  ) {
    return 'lp';
  }
  if (v.includes('pathogenic') || v.includes('patogénica') || v.includes('patogenica')) return 'p';
  return null;
}

function parseCountsFromFallbackText(text?: string): ConflictWeightCounts | null {
  if (!text) return null;
  const counts: ConflictWeightCounts = { b: 0, lb: 0, vus: 0, lp: 0, p: 0 };
  let matchedAny = false;

  const patterns: Array<[keyof ConflictWeightCounts, RegExp]> = [
    ['lb', /(?:likely\s+benign|probablemente\s+benignas?)\s*(?:\((\d+)\)|:\s*(\d+))/gi],
    ['b', /(?<!likely\s)(?<!probablemente\s)(?:benign|benignas?)\s*(?:\((\d+)\)|:\s*(\d+))/gi],
    ['vus', /(?:uncertain\s+significance|vus|significado\s+incierto)\s*(?:\((\d+)\)|:\s*(\d+))/gi],
    ['lp', /(?:likely\s+pathogenic|probablemente\s+patog[eé]nicas?)\s*(?:\((\d+)\)|:\s*(\d+))/gi],
    ['p', /(?<!likely\s)(?<!probablemente\s)(?:pathogenic|patog[eé]nicas?)\s*(?:\((\d+)\)|:\s*(\d+))/gi],
  ];

  for (const [tier, regex] of patterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const n = Number(m[1] ?? m[2]);
      if (Number.isFinite(n) && n >= 0) {
        counts[tier] += n;
        matchedAny = true;
      }
    }
  }

  return matchedAny ? counts : null;
}

/**
 * Computes a symmetric weighted balance across ClinVar conflicting submissions:
 *   P  = +2   |   B  = -2   (1 P cancels 1 B)
 *   LP = +1   |   LB = -1   (1 LP cancels 1 LB)
 *   VUS = 0
 *
 * Weighted mean = netScore / total (in [-2, +2]):
 *   > +0.5  => 'pathogenic' (predominantly P/LP -> red)
 *   < -0.5  => 'benign'     (predominantly B/LB -> green)
 *   else    => 'vus'        (balanced toward VUS -> gray)
 */
export function evaluateConflictingWeight(
  submissions?: ConflictingSubmission[],
  fallbackText?: string
): ConflictWeightResult | null {
  const counts: ConflictWeightCounts = { b: 0, lb: 0, vus: 0, lp: 0, p: 0 };

  if (Array.isArray(submissions) && submissions.length > 0) {
    // Match ClinVar's own aggregate rule: exclude 0-star "no assertion criteria provided" submissions
    // (e.g. legacy OMIM entries) from conflict weighting whenever criteria-provided submissions exist.
    const criteriaSubs = submissions.filter(
      (s) => s.hasAssertionCriteria === true || (s.hasAssertionCriteria !== false && Boolean(s.reviewCriteria))
    );
    const activeSubs = criteriaSubs.length > 0 ? criteriaSubs : submissions;
    for (const s of activeSubs) {
      const tier = classifySubmissionTier(s.verdict || s.verdictEs || '');
      if (tier) counts[tier] += 1;
    }
  } else {
    const parsed = parseCountsFromFallbackText(fallbackText);
    if (!parsed) return null;
    Object.assign(counts, parsed);
  }

  const total = counts.b + counts.lb + counts.vus + counts.lp + counts.p;
  if (total === 0) return null;

  const netScore = 2 * (counts.p - counts.b) + 1 * (counts.lp - counts.lb);
  const weightedMean = netScore / total;

  let tendency: ConflictTendency = 'vus';
  let tendencyLabelEs: 'P/LP' | 'B/LB' | 'VUS' = 'VUS';
  if (weightedMean > 0.5) {
    tendency = 'pathogenic';
    tendencyLabelEs = 'P/LP';
  } else if (weightedMean < -0.5) {
    tendency = 'benign';
    tendencyLabelEs = 'B/LB';
  }

  return {
    counts,
    total,
    netScore,
    weightedMean,
    tendency,
    tendencyLabelEs,
  };
}
