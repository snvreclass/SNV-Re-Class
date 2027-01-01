import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import type {
  AcmgCriterion,
  ConflictingSubmission,
  FranklinAcmgResult,
  GenomeBuild,
  InputMode,
  ProteinCheckStatus,
  QueryStage,
  TranscriptSource,
  VariantAnnotationResult,
  VariantValidationState,
  VerdictCategory,
} from '../src/types.ts';
import { getScopedVariantCache, resolveCacheScopeId } from './cache.ts';

export const MAX_VARIANT_EXTERNAL_MS = 600_000; // Hard 10 min cap per variant on external servers

export class VariantTimeoutError extends Error {
  readonly code = 'EXCESSIVE_TIMEOUT' as const;
  constructor(message = 'External query exceeded the 10 min time limit.') {
    super(message);
    this.name = 'VariantTimeoutError';
  }
}

interface QueryRunContext {
  onStage?: (stage: QueryStage) => void;
  deadlineMs?: number;
  signal?: AbortSignal;
}

const queryStageStorage = new AsyncLocalStorage<QueryRunContext>();

export function runWithQueryStageTracker<T>(
  onStage: (stage: QueryStage) => void,
  fn: () => Promise<T>,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<T> {
  const deadlineMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? Date.now() + options.timeoutMs
      : undefined;
  return queryStageStorage.run({ onStage, deadlineMs, signal: options?.signal }, fn);
}

function emitQueryStage(stage: QueryStage): void {
  const ctx = queryStageStorage.getStore();
  if (ctx?.onStage) {
    ctx.onStage(stage);
  }
}

function isDeadlineExceeded(): boolean {
  const ctx = queryStageStorage.getStore();
  if (!ctx) return false;
  if (ctx.signal?.aborted) return true;
  if (ctx.deadlineMs !== undefined && Date.now() >= ctx.deadlineMs) return true;
  return false;
}

function throwIfDeadlineExceeded(): void {
  if (isDeadlineExceeded()) {
    throw new VariantTimeoutError();
  }
}

function createScopedFetchAbort(requestedTimeoutMs: number): {
  controller: AbortController;
  cleanup: () => void;
} {
  throwIfDeadlineExceeded();
  const ctx = queryStageStorage.getStore();
  const remainingMs =
    ctx?.deadlineMs !== undefined
      ? Math.max(250, ctx.deadlineMs - Date.now())
      : requestedTimeoutMs;
  const effectiveTimeoutMs = Math.min(requestedTimeoutMs, remainingMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  const onParentAbort = () => controller.abort();
  if (ctx?.signal) {
    if (ctx.signal.aborted) {
      clearTimeout(timer);
      controller.abort();
      throw new VariantTimeoutError();
    }
    ctx.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      if (ctx?.signal) {
        ctx.signal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

function emitStageForNcbiUrl(url: string): void {
  if (url.includes('db=nuccore')) {
    emitQueryStage('ncbi_refseq');
  } else if (url.includes('efetch.fcgi')) {
    emitQueryStage('ncbi_vcv');
  } else {
    emitQueryStage('ncbi_clinvar');
  }
}

function emitStageForEnsemblUrl(url: string, isBatchVep = false): void {
  const isGrch37 = url.startsWith(ENSEMBL_GRCH37_BASE);
  if (url.includes('/vep/human/')) {
    if (isBatchVep) {
      emitQueryStage(isGrch37 ? 'ensembl_vep_batch_grch37' : 'ensembl_vep_batch_grch38');
    } else {
      emitQueryStage(isGrch37 ? 'ensembl_vep_grch37' : 'ensembl_vep_grch38');
    }
  } else if (url.includes('/sequence/region/')) {
    emitQueryStage('ensembl_sequence');
  } else if (isGrch37 || url.startsWith(ENSEMBL_BASE)) {
    emitQueryStage('ensembl_catalog');
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  const runWorker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

const NCBI_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const ENSEMBL_BASE = 'https://rest.ensembl.org';
const ENSEMBL_GRCH37_BASE = 'https://grch37.rest.ensembl.org';
const FRANKLIN_WEB_BASE = 'https://franklin.genoox.com/clinical-db/variant/snp';
const FRANKLIN_API_CLASSIFY_URL = 'https://franklin.genoox.com/api/classify';

const USER_AGENT = 'SNVReClass/1.0 (Clinical Genomics Annotation Workbench)';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseAttributeValue: false,
  trimValues: true,
  isArray: (tagName) =>
    [
      'ClinicalAssertion',
      'AttributeSet',
      'Attribute',
      'Comment',
      'Citation',
      'Trait',
      'SimpleAllele',
      'SequenceLocation',
      'HGVS',
      'XRef',
      'ObservedIn',
    ].includes(tagName),
});

// ---------------------------------------------------------------------------
// Per-provider rate limiters, bounded concurrency semaphores & 429 cooldowns
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  const ctx = queryStageStorage.getStore();
  if (!ctx || (!ctx.signal && ctx.deadlineMs === undefined)) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (isDeadlineExceeded()) {
    return Promise.reject(new VariantTimeoutError());
  }
  const remaining =
    ctx.deadlineMs !== undefined ? Math.max(0, ctx.deadlineMs - Date.now()) : ms;
  const effectiveWait = Math.min(ms, remaining);
  const willExpire = ctx.deadlineMs !== undefined && remaining <= ms;

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new VariantTimeoutError());
    };
    const timer = setTimeout(() => {
      if (ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
      if (willExpire || isDeadlineExceeded()) {
        reject(new VariantTimeoutError());
      } else {
        resolve();
      }
    }, effectiveWait);
    if (ctx.signal) {
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

class ConcurrencySemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private maxConcurrent: number;

  constructor(maxConcurrent: number) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  setLimit(limit: number): void {
    this.maxConcurrent = Math.max(1, limit);
    this.drain();
  }

  private drain(): void {
    while (this.active < this.maxConcurrent && this.waiters.length > 0) {
      const next = this.waiters.shift();
      if (next) {
        this.active += 1;
        next();
      }
    }
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
    } else {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.drain();
    };
  }
}

function parseRetryAfterMs(retryAfterHdr: string | null, fallbackMs: number, maxMs = 5000): number {
  const retrySec = retryAfterHdr ? Number.parseFloat(retryAfterHdr) : Number.NaN;
  if (Number.isFinite(retrySec) && retrySec > 0) {
    return Math.max(500, Math.min(Math.ceil(retrySec * 1000) + 150, maxMs));
  }
  return Math.min(fallbackMs, maxMs);
}

// 1) NCBI E-utilities: official limits are 3 req/s without key, 10 req/s with API key.
// Decoupled dispatch pacer + bounded in-flight semaphore + global 429 cooldown.
let lastNcbiDispatchTime = 0;
let ncbiBackoffUntil = 0;
let ncbiSlotQueue: Promise<void> = Promise.resolve();
const ncbiSemaphore = new ConcurrencySemaphore(6);

async function waitForNcbiSlot(effectiveDelay: number): Promise<void> {
  let release!: () => void;
  const prev = ncbiSlotQueue;
  ncbiSlotQueue = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    const now = Date.now();
    const earliest = Math.max(lastNcbiDispatchTime + effectiveDelay, ncbiBackoffUntil);
    if (earliest > now) {
      await sleep(earliest - now);
    }
    lastNcbiDispatchTime = Date.now();
  } finally {
    release();
  }
}

async function throttledNcbiFetch(
  url: string,
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<Response> {
  const apiKey = useNcbiApiKey ? (requestApiKey?.trim() || process.env.NCBI_API_KEY?.trim() || '') : '';
  const hasEffectiveKey = Boolean(apiKey);
  const effectiveDelay = hasEffectiveKey ? 120 : Math.max(350, Math.min(delayMs, 5000));
  const fullUrl = apiKey ? `${url}&api_key=${encodeURIComponent(apiKey)}` : url;

  // Keep in-flight NCBI concurrency tight when no API key is active (<=2), or up to 5 with key
  ncbiSemaphore.setLimit(hasEffectiveKey ? 5 : 2);
  const releaseSem = await ncbiSemaphore.acquire();

  try {
    emitStageForNcbiUrl(url);
    for (let attempt = 0; attempt < 3; attempt++) {
      throwIfDeadlineExceeded();
      await waitForNcbiSlot(effectiveDelay);
      const { controller, cleanup } = createScopedFetchAbort(24000);
      try {
        const resp = await fetch(fullUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json, application/xml, text/xml' },
          signal: controller.signal,
        });
        cleanup();
        if (resp.status === 429 || resp.status >= 500) {
          const waitMs = parseRetryAfterMs(
            resp.headers.get('retry-after'),
            1200 * (attempt + 1),
            6000
          );
          if (resp.status === 429) {
            ncbiBackoffUntil = Math.max(ncbiBackoffUntil, Date.now() + waitMs);
          }
          if (attempt < 2) {
            await sleep(waitMs);
            continue;
          }
        }
        return resp;
      } catch (err) {
        cleanup();
        if (err instanceof VariantTimeoutError || isDeadlineExceeded()) {
          throw new VariantTimeoutError();
        }
        // On timeout/network abort, retry up to 2 times (3 attempts total)
        if (attempt >= 2) {
          throw new Error('Failed to connect to NCBI E-utilities after retries.');
        }
        await sleep(1200 * (attempt + 1));
      }
    }
    throw new Error('NCBI E-utilities did not respond after retries.');
  } finally {
    releaseSem();
  }
}

// 2) Ensembl REST API: official limit is 15 req/s per IP (55,000 req/hr).
// Separate dispatch pacers & in-flight semaphores for GRCh38 (rest.ensembl.org) and legacy GRCh37 (grch37.rest.ensembl.org).
interface EnsemblHostLimiter {
  minGapMs: number;
  lastDispatch: number;
  backoffUntil: number;
  slotQueue: Promise<void>;
  semaphore: ConcurrencySemaphore;
}

const ensemblLimiters: Record<'grch38' | 'grch37', EnsemblHostLimiter> = {
  grch38: {
    minGapMs: 90, // <= ~11.1 req/s (safe margin below 15 req/s)
    lastDispatch: 0,
    backoffUntil: 0,
    slotQueue: Promise.resolve(),
    semaphore: new ConcurrencySemaphore(4),
  },
  grch37: {
    minGapMs: 120, // <= ~8.3 req/s (legacy GRCh37 archive server is slower)
    lastDispatch: 0,
    backoffUntil: 0,
    slotQueue: Promise.resolve(),
    semaphore: new ConcurrencySemaphore(2),
  },
};

function getEnsemblHostKey(url: string): 'grch38' | 'grch37' | null {
  if (url.startsWith(ENSEMBL_GRCH37_BASE)) return 'grch37';
  if (url.startsWith(ENSEMBL_BASE)) return 'grch38';
  return null;
}

async function waitForEnsemblSlot(hostKey: 'grch38' | 'grch37' = 'grch38'): Promise<void> {
  const limiter = ensemblLimiters[hostKey];
  let release!: () => void;
  const prev = limiter.slotQueue;
  limiter.slotQueue = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    const now = Date.now();
    const earliest = Math.max(limiter.lastDispatch + limiter.minGapMs, limiter.backoffUntil);
    if (earliest > now) {
      await sleep(earliest - now);
    }
    limiter.lastDispatch = Date.now();
  } finally {
    release();
  }
}

function recordEnsemblBackoff(hostKey: 'grch38' | 'grch37', waitMs: number): void {
  const limiter = ensemblLimiters[hostKey];
  limiter.backoffUntil = Math.max(limiter.backoffUntil, Date.now() + waitMs);
}

// 3) Franklin (Genoox) API: no public API key; protect strictly with <=2 concurrent requests & 250ms spacing.
let lastFranklinDispatchTime = 0;
let franklinBackoffUntil = 0;
let franklinSlotQueue: Promise<void> = Promise.resolve();
const FRANKLIN_MIN_GAP_MS = 250;
const franklinSemaphore = new ConcurrencySemaphore(2);

async function waitForFranklinSlot(): Promise<void> {
  let release!: () => void;
  const prev = franklinSlotQueue;
  franklinSlotQueue = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    const now = Date.now();
    const earliest = Math.max(lastFranklinDispatchTime + FRANKLIN_MIN_GAP_MS, franklinBackoffUntil);
    if (earliest > now) {
      await sleep(earliest - now);
    }
    lastFranklinDispatchTime = Date.now();
  } finally {
    release();
  }
}

interface JsonFetchResult<T> {
  data: T | null;
  status: number;
  transientError: boolean;
}

async function safeJsonFetchWithStatus<T>(
  url: string,
  timeoutMs = 22000,
  maxAttempts = 3
): Promise<JsonFetchResult<T>> {
  const hostKey = getEnsemblHostKey(url);
  let lastStatus = 0;

  const releaseSem = hostKey ? await ensemblLimiters[hostKey].semaphore.acquire() : null;
  try {
    if (hostKey) {
      emitStageForEnsemblUrl(url);
    }
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      throwIfDeadlineExceeded();
      if (hostKey) {
        await waitForEnsemblSlot(hostKey);
      }
      const { controller, cleanup } = createScopedFetchAbort(timeoutMs);
      try {
        const resp = await fetch(url, {
          headers: {
            'User-Agent': USER_AGENT,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
        cleanup();
        lastStatus = resp.status;

        if (resp.ok) {
          return { data: (await resp.json()) as T, status: resp.status, transientError: false };
        }

        // Retry transient rate-limit (429) or server errors (5xx)
        if (resp.status === 429 || resp.status >= 500) {
          const waitMs = parseRetryAfterMs(
            resp.headers.get('retry-after'),
            1200 * (attempt + 1),
            6000
          );
          if (hostKey && resp.status === 429) {
            recordEnsemblBackoff(hostKey, waitMs);
          }
          if (attempt < maxAttempts - 1) {
            await sleep(waitMs);
            continue;
          }
          return { data: null, status: resp.status, transientError: true };
        }

        // Definitive client error (e.g. HTTP 400 allele mismatch or 404 not found): do not retry
        return { data: null, status: resp.status, transientError: false };
      } catch (err) {
        cleanup();
        if (err instanceof VariantTimeoutError || isDeadlineExceeded()) {
          throw new VariantTimeoutError();
        }
        if (attempt < maxAttempts - 1) {
          await sleep(1000 * (attempt + 1));
          continue;
        }
        return { data: null, status: lastStatus, transientError: true };
      }
    }

    return { data: null, status: lastStatus, transientError: true };
  } finally {
    if (releaseSem) releaseSem();
  }
}

async function safeJsonFetch<T>(url: string, timeoutMs = 22000): Promise<T | null> {
  const res = await safeJsonFetchWithStatus<T>(url, timeoutMs, 3);
  return res.data;
}

async function safeEnsemblPostJson<T>(
  url: string,
  payload: unknown,
  timeoutMs = 26000,
  maxAttempts = 3,
  stageOverride?: QueryStage
): Promise<JsonFetchResult<T>> {
  const hostKey = getEnsemblHostKey(url) ?? 'grch38';
  let lastStatus = 0;

  const releaseSem = await ensemblLimiters[hostKey].semaphore.acquire();
  try {
    if (stageOverride) {
      emitQueryStage(stageOverride);
    } else {
      emitStageForEnsemblUrl(url);
    }
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      throwIfDeadlineExceeded();
      await waitForEnsemblSlot(hostKey);
      const { controller, cleanup } = createScopedFetchAbort(timeoutMs);
      try {
        const resp = await fetch(url, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
          },
          body: JSON.stringify(payload),
        });
        cleanup();
        lastStatus = resp.status;

        if (resp.ok) {
          return { data: (await resp.json()) as T, status: resp.status, transientError: false };
        }

        if (resp.status === 429 || resp.status >= 500) {
          const waitMs = parseRetryAfterMs(
            resp.headers.get('retry-after'),
            900 * (attempt + 1),
            4500
          );
          if (resp.status === 429) {
            recordEnsemblBackoff(hostKey, waitMs);
          }
          if (attempt < maxAttempts - 1) {
            await sleep(waitMs);
            continue;
          }
          return { data: null, status: resp.status, transientError: true };
        }

        return { data: null, status: resp.status, transientError: false };
      } catch (err) {
        cleanup();
        if (err instanceof VariantTimeoutError || isDeadlineExceeded()) {
          throw new VariantTimeoutError();
        }
        if (attempt < maxAttempts - 1) {
          await sleep(600 * (attempt + 1));
          continue;
        }
        return { data: null, status: lastStatus, transientError: true };
      }
    }

    return { data: null, status: lastStatus, transientError: true };
  } finally {
    releaseSem();
  }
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

  const colonIdx = clean.lastIndexOf(':');
  if (colonIdx > 0 && /^(NM_|NR_|ENST|LRG_|NC_)/i.test(clean)) {
    clean = clean.slice(colonIdx + 1);
  }

  clean = clean.replace(/(?:\(p\.\([^)]+\)\)|\(p\.[^)]+\))$/i, '');
  // Normalize optional colon between position and change (e.g. c.3292-1:G>T -> c.3292-1G>T)
  clean = clean.replace(/^((?:[cnmgr]\.)?\*?-?\d+(?:[+~-]\d+)?):([ACGTU]+>[ACGTU]+|del|dup|ins|inv)/i, '$1$2');
  if (/^p\./i.test(clean)) return false;

  const pos = '(?:\\(?[*-]?\\d+(?:[+~-]\\d+)?\\)?)';
  const change =
    '(?:[ACGTU]>[ACGTU]|delins[ACGTUN]+|del[ACGTUN0-9]*|dup[ACGTUN0-9]*|ins[ACGTUN0-9]+|inv[ACGTUN0-9]*|con[ACGTUN0-9._+-]+|\\[[0-9_?]+\\]|=)';
  const hgvsRegex = new RegExp(`^(?:[cnmgr]\\.)?${pos}(?:_${pos})?${change}$`, 'i');
  return hgvsRegex.test(clean);
}

export function normalizeGene(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

export function normalizeTranscript(raw?: string): string {
  if (!raw) return '';
  return raw.trim().replace(/\s+/g, '');
}

export function normalizeHgvs(raw: string): { normalized: string; isNearIntronic: boolean } {
  let clean = raw
    .trim()
    .replace(/[−–—]/g, '-') // Normalize unicode minus dashes
    .replace(/\s*([+\->_*])\s*/g, '$1')
    .replace(/\s+/g, '');

  // Strip accidental transcript prefix if user pasted NM_0001.2:c.123+1G>A inside the HGVS column
  const colonIdx = clean.lastIndexOf(':');
  if (colonIdx > 0 && /^(NM_|NR_|ENST|LRG_|NC_)/i.test(clean)) {
    clean = clean.slice(colonIdx + 1);
  }

  // Strip trailing protein annotation if pasted like "c.123G>A(p.Arg41Gln)" or "c.123G>A(p.(R41Q))"
  clean = clean.replace(/(?:\(p\.\([^)]+\)\)|\(p\.[^)]+\))$/i, '');

  // Normalize optional colon between intronic/exonic position and nucleotide change (e.g. c.3292-1:G>T -> c.3292-1G>T)
  clean = clean.replace(/^((?:[cnmgr]\.)?\*?-?\d+(?:[+~-]\d+)?):([ACGTU]+>[ACGTU]+|del|dup|ins|inv)/i, '$1$2');

  if (!/^[cgnprm]\./i.test(clean)) {
    clean = `c.${clean}`;
  } else {
    clean = clean[0].toLowerCase() + clean.slice(1);
  }

  // Detect exonic +/-/~ near-intronic or exon-intron boundary spanning offsets (e.g. c.5277+1G>A, c.456-2A>G, c.5277_5277+4del)
  const isNearIntronic = /^[cn]\.(?:\*?-?\d+[+~-]\d+|[^_]+_\*?-?\d+[+~-]\d+)/i.test(clean);
  return { normalized: clean, isNearIntronic };
}

function stripDelDupTrailingBases(hgvs: string): string {
  // 1) Multi-nucleotide range del/dup with trailing bases or numeric length:
  //    c.300_302delATG / c.300_302del3 -> c.300_302del
  if (hgvs.includes('_')) {
    return hgvs.replace(/(del|dup)(?:[ACGTNacgtn]+|\d+)$/i, '$1');
  }

  // 2) Single-position shorthand with >1 deleted/duplicated bases or numeric length > 1:
  //    c.300delATG -> c.300_302del, c.300del3 -> c.300_302del
  const singleCodingMulti = hgvs.match(/^([cn]\.)(\d+)(del|dup)([ACGTNacgtn]{2,}|\d+)$/i);
  if (singleCodingMulti) {
    const startPos = Number.parseInt(singleCodingMulti[2], 10);
    const suffix = singleCodingMulti[4];
    const len = /^\d+$/.test(suffix) ? Number.parseInt(suffix, 10) : suffix.length;
    if (Number.isFinite(startPos) && startPos > 0 && Number.isFinite(len)) {
      if (len === 1) {
        return `${singleCodingMulti[1]}${startPos}${singleCodingMulti[3].toLowerCase()}`;
      }
      if (len > 1 && len <= 100000) {
        return `${singleCodingMulti[1]}${startPos}_${startPos + len - 1}${singleCodingMulti[3].toLowerCase()}`;
      }
    }
  }

  // 3) Single-position 1-base del/dup (including intronic): c.5946delT -> c.5946del, c.5946del1 -> c.5946del
  return hgvs.replace(/(del|dup)(?:[ACGTNacgtn]|1)$/i, '$1');
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractExplicitDelDupBases(hgvs: string): { isRange: boolean; op: 'del' | 'dup'; bases: string } | null {
  const m = hgvs.match(/(?:^|:|[cnmgr]\.)([^:\s()]*?)(del|dup)([ACGTNacgtn]+)$/i);
  if (!m) return null;
  return {
    isRange: m[1].includes('_'),
    op: m[2].toLowerCase() as 'del' | 'dup',
    bases: m[3].toUpperCase(),
  };
}

function normalizeCandidateDelDupForMatch(candidate: string): string {
  // Safely normalize candidate del/dup tokens WITHOUT ever collapsing multi-base single-position
  // deletions/duplications (e.g. c.100del3 or c.100delATG) into a 1-bp deletion (c.100del).
  return candidate.replace(
    /((?:^|:|\s)[cnmgr]\.)([^:\s(),;]*?)(del|dup)([ACGTNacgtn]+|\d+)(?=$|\s|\(|,|;)/gi,
    (full, prefix: string, coordPart: string, op: string, suffix: string) => {
      const cleanOp = op.toLowerCase();
      if (coordPart.includes('_')) {
        return `${prefix}${coordPart}${cleanOp}`;
      }
      if (/^\d+$/.test(suffix)) {
        const len = Number.parseInt(suffix, 10);
        if (len === 1) return `${prefix}${coordPart}${cleanOp}`;
        if (Number.isFinite(len) && len > 1 && len <= 100000 && /^\d+$/.test(coordPart)) {
          const start = Number.parseInt(coordPart, 10);
          return `${prefix}${start}_${start + len - 1}${cleanOp}`;
        }
        return full;
      }
      if (suffix.length === 1) {
        return `${prefix}${coordPart}${cleanOp}`;
      }
      if (suffix.length > 1 && /^\d+$/.test(coordPart)) {
        const start = Number.parseInt(coordPart, 10);
        return `${prefix}${start}_${start + suffix.length - 1}${cleanOp}`;
      }
      return full;
    }
  );
}

function matchesExactHgvs(candidate: string, targetHgvs: string): boolean {
  if (!candidate || !targetHgvs) return false;
  const cleanCand = candidate.replace(/[−–—]/g, '-').trim();
  const cleanTarget = targetHgvs.replace(/[−–—]/g, '-').trim();

  // Never let a single-variant target match inside a cis haplotype / compound expression like c.[500C>T;600G>A]
  if (!cleanTarget.includes('[') && /\[[^\]\n]*;[^\]\n]*\]/.test(cleanCand)) {
    return false;
  }

  // Exact match first (does not accept ';' as a valid delimiter unless target itself is bracketed)
  const boundaryEnd = cleanTarget.includes('[') ? '(?:$|\\s|\\(|,|;)' : '(?:$|\\s|\\(|,)';
  const exactPattern = new RegExp(`(?:^|:|\\s)${escapeRegex(cleanTarget)}${boundaryEnd}`, 'i');
  if (exactPattern.test(cleanCand)) return true;

  // If BOTH target and candidate explicitly specify del/dup nucleotide sequences, verify they match
  // instead of stripping both sides (prevents c.100delA from matching c.100delG).
  const targetDelDup = extractExplicitDelDupBases(cleanTarget);
  const candHgvsTokens = cleanCand.match(/(?:^|:|\s)[cnmgr]\.[^\s(),;]+/gi) ?? [];
  if (targetDelDup) {
    for (const rawTok of candHgvsTokens) {
      const tok = rawTok.replace(/^[:\s]+/, '');
      const candDelDup = extractExplicitDelDupBases(tok);
      if (candDelDup && candDelDup.op === targetDelDup.op && candDelDup.bases !== targetDelDup.bases) {
        return false;
      }
    }
  }

  const stripped = stripDelDupTrailingBases(cleanTarget);
  const targetVariants = stripped !== cleanTarget ? [cleanTarget, stripped] : [cleanTarget];
  const candNormalized = normalizeCandidateDelDupForMatch(cleanCand);

  for (const variant of targetVariants) {
    const pattern = new RegExp(`(?:^|:|\\s)${escapeRegex(variant)}${boundaryEnd}`, 'i');
    if (pattern.test(cleanCand)) return true;
    if (pattern.test(candNormalized)) return true;
  }
  return false;
}

// Complete IUPAC 1-letter to 3-letter amino acid & stop-codon mapping for HGVS.p (RefSeq / NCBI / VEP / clinical labs)
const AA1_TO_AA3: Record<string, string> = {
  A: 'ala',
  B: 'asx', // IUPAC ambiguous Asp/Asn
  R: 'arg',
  N: 'asn',
  D: 'asp',
  C: 'cys',
  Q: 'gln',
  E: 'glu',
  G: 'gly',
  H: 'his',
  I: 'ile',
  J: 'xle', // IUPAC ambiguous Leu/Ile
  L: 'leu',
  K: 'lys',
  M: 'met',
  F: 'phe',
  P: 'pro',
  S: 'ser',
  T: 'thr',
  W: 'trp',
  Y: 'tyr',
  V: 'val',
  U: 'sec', // Selenocysteine
  O: 'pyl', // Pyrrolysine
  Z: 'glx', // IUPAC ambiguous Glu/Gln
  '*': 'ter', // Standard HGVS/RefSeq/VEP 1-letter stop codon
  X: 'ter', // Legacy clinical/HGMD/BIC 1-letter stop codon (e.g. p.R1699X, p.S1982RfsX22)
};

const AA3_SET = new Set<string>([
  'ala',
  'asx',
  'arg',
  'asn',
  'asp',
  'cys',
  'gln',
  'glu',
  'glx',
  'gly',
  'his',
  'ile',
  'leu',
  'lys',
  'met',
  'phe',
  'pro',
  'ser',
  'thr',
  'trp',
  'tyr',
  'val',
  'sec',
  'pyl',
  'xle',
  'ter',
]);

// Detect splicing / no-protein-change HGVS.p sentinels (e.g. p.0, 0, ==0, p.==0, p.(0), p.0?, p.?, -, ~, ., splice, intronic)
export function isNoProteinChangeNotation(raw?: string): boolean {
  if (!raw) return false;
  let clean = raw
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/%3D/gi, '=')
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
  clean = clean.replace(/^p\./i, '');
  while (
    (clean.startsWith('(') && clean.endsWith(')')) ||
    (clean.startsWith('[') && clean.endsWith(']'))
  ) {
    clean = clean.slice(1, -1);
  }
  return /^(?:==?0\??|0\??|=|\?|-|~|\.|none|n\/?a|null|splic(?:e|ing)(?:[_-]?(?:site|donor|acceptor|region|variant))?|intron(?:ic|ica|ico)?|no[_-]?protein|no[_-]?change|sincambio|unknown|desconocid[oa])$/i.test(
    clean
  );
}

// Detect any intronic HGVS.c/n notation (coding intronic, exon-intron spanning, or UTR intronic like c.-12+1G>A)
export function isAnyIntronicHgvs(hgvsC?: string): boolean {
  if (!hgvsC) return false;
  return /^[cn]\.(?:\*?-?\d+[+~-]\d+|[^_]+_\*?-?\d+[+~-]\d+)/i.test(hgvsC.trim());
}

// Detect 3' UTR variants (HGVS.c containing "*", e.g. c.*141C>T)
export function isThreePrimeUtrHgvs(hgvsC?: string): boolean {
  if (!hgvsC) return false;
  return /\*/.test(hgvsC.trim());
}

// Exclude indels, duplications, insertions, delins, and frameshifts (including legacy no-'fs' frameshifts) from the linear 3n/3n-1/3n-2 arithmetic filter
function shouldBypassArithmeticCodonCheck(hgvsC: string, proteinP: string): boolean {
  if (/(?:delins|del|dup|ins)/i.test(hgvsC || '')) return true;
  if (/(?:fs|delins|del|dup|ins)/i.test(proteinP || '')) return true;
  const normP = normalizeProteinChange(proteinP);
  if (normP) {
    const body = normP.slice(2).replace(/^\((.+)\)$/, '$1');
    if (parseFrameshift(body) !== null) return true;
  }
  return false;
}

// Convert a 1-letter or 3-letter amino acid token (or multi-residue sequence, including */X/Ter/Stop) into canonical 3-letter lowercase forms
function expandAaSequenceTo3Letter(rawSeq: string): string[] {
  const clean = rawSeq.trim();
  if (!clean) return [];
  if (clean === '=' || clean === '?') return [clean];

  const results = new Set<string>();

  // Single 1-letter code (including * / X for stop)
  if (clean.length === 1) {
    const mapped = AA1_TO_AA3[clean.toUpperCase()];
    if (mapped) results.add(mapped);
    return Array.from(results);
  }

  // Try parsing as a sequence of 3-letter codes (supporting 'Stop' (4 chars), 'Ter', '*', and trailing 'X' as 'ter')
  const tryParseAsThreeLetter = (s: string): string | null => {
    let i = 0;
    let out = '';
    while (i < s.length) {
      if (s[i] === '*' || (s[i].toUpperCase() === 'X' && i === s.length - 1)) {
        out += 'ter';
        i += 1;
        continue;
      }
      if (s.slice(i, i + 4).toLowerCase() === 'stop') {
        out += 'ter';
        i += 4;
        continue;
      }
      const chunk = s.slice(i, i + 3).toLowerCase();
      if (chunk.length === 3 && AA3_SET.has(chunk)) {
        out += chunk;
        i += 3;
        continue;
      }
      return null;
    }
    return out || null;
  };

  const asThree = tryParseAsThreeLetter(clean);
  if (asThree) {
    results.add(asThree);
  }

  // Also parse as 1-letter sequence when all characters are valid 1-letter AA codes
  // (e.g. "AG", "W*", or all-caps "ALA" which could be 3-letter Ala or 1-letter A-L-A)
  const isLikelyThreeLetterMixedCase =
    asThree !== null && clean.length >= 3 && /[a-z]/.test(clean);
  if (!isLikelyThreeLetterMixedCase) {
    let allValid1 = true;
    let out1 = '';
    for (const ch of clean) {
      const m = AA1_TO_AA3[ch.toUpperCase()];
      if (!m) {
        allValid1 = false;
        break;
      }
      out1 += m;
    }
    if (allValid1 && out1) {
      results.add(out1);
    }
  }

  return Array.from(results);
}

// Normalize a single amino-acid residue (1-letter, 3-letter, or 'Stop', including */X/Ter/Stop) to 3-letter lowercase
function normalizeSingleAa(token: string): string {
  const clean = token.trim();
  if (!clean) return '';
  if (clean === '=' || clean === '?') return clean;
  if (clean.length === 1) {
    return AA1_TO_AA3[clean.toUpperCase()] || '';
  }
  const low = clean.toLowerCase();
  if (
    low === 'stop' ||
    low === 'ter*' ||
    low === '*ter' ||
    low === 'stop*' ||
    low === '*stop' ||
    low === 'x*' ||
    low === '*x'
  ) {
    return 'ter';
  }
  return AA3_SET.has(low) ? low : '';
}

export function normalizeProteinChange(raw?: string): string {
  if (!raw) return '';
  let clean = raw
    .trim()
    .replace(/%3D/gi, '=') // Ensembl VEP encodes '=' as %3D in hgvsp
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, '');
  if (!clean) return '';
  // Strip surrounding parentheses/brackets like (p.Arg1699Trp), (p.(Arg1699Trp)), [p.R1699W]
  while (
    (clean.startsWith('(') && clean.endsWith(')')) ||
    (clean.startsWith('[') && clean.endsWith(']'))
  ) {
    clean = clean.slice(1, -1);
  }
  // Strip NP_ / ENSP prefix if pasted like NP_009225.1:p.Arg1699Trp or NP_009225.1:p.(R1699W)
  const colonIdx = clean.lastIndexOf(':');
  if (colonIdx > 0 && /^(NP_|ENSP)/i.test(clean)) {
    clean = clean.slice(colonIdx + 1);
  }
  // Normalize p.(Arg1699Trp) / p.[(Arg1699Trp)] -> p.Arg1699Trp
  clean = clean.replace(/^p\.\[(.+)\]$/i, 'p.$1');
  clean = clean.replace(/^p\.\((.+)\)$/i, 'p.$1');
  if (!/^p\./i.test(clean)) {
    clean = `p.${clean}`;
  } else {
    clean = `p.${clean.slice(2)}`;
  }
  return clean;
}

interface ParsedFrameshift {
  refAa: string;
  pos: string;
  endRefAa?: string; // Optional end residue for range frameshifts like p.S1982_L1983fs / p.Ser1982_Leu1983delinsArgfsTer22
  endPos?: string;
  altAa: string; // '' if omitted (RefSeq/ClinVar short form p.Ser1982fs or p.S1982fs)
  terDist: string; // '' if omitted, '?' if unknown termination (fs*? / fsTer?), or digits ('22')
}

function parseFrameshift(body: string): ParsedFrameshift | null {
  // Matches RefSeq, NCBI ClinVar, Ensembl VEP, and legacy clinical frameshift notations (both 1-letter and 3-letter AA):
  // Long forms:  Ser1982ArgfsTer22, Ser1982Argfs*22, Ser1982ArgfsX22, Ser1982ArgfsStop22, Ser1982Argfs22,
  //              Ser1982Argfs*?, Ser1982ArgfsTer?, Ser1982Argfs, S1982Rfs*22, S1982RfsTer22, S1982RfsX22,
  //              S1982Rfs22, S1982Rfs, Glu1829TerfsTer1, E1829*fs*1, Glu1829Terfs, S1982R_fs*22, S1982RfsTer*22
  // Short forms: Ser1982fs (NCBI ClinVar standard!), S1982fs, Ser1982fs*22, Ser1982fsTer22, Ser1982fsX22,
  //              Ser1982fsStop22, Ser1982fs22, Ser1982fs*?, S1982_fs
  // Range/delins forms: S1982_L1983fs, Ser1982_Leu1983fs*22, S1982_L1983delinsRfs*22, Ser1982_Leu1983delinsArgfsTer22,
  //                     S1982delinsRfs*22, Ser1982delfs*22
  const m = body.match(
    /^([A-Za-z*]{1,4})(\d+)(?:_([A-Za-z*]{1,4})(\d+))?(?:delins|del)?([A-Za-z*]{1,4})?_?fs(?:(?:\*|ter|stop|x)+(\d+|\?)?|(\d+|\?))?$/i
  );
  if (m) {
    const refAa = normalizeSingleAa(m[1]);
    if (!refAa) return null;
    const endRefAa = m[3] ? normalizeSingleAa(m[3]) : undefined;
    if (m[3] && !endRefAa) return null;
    const altAa = m[5] ? normalizeSingleAa(m[5]) : '';
    if (m[5] && !altAa) return null;
    return {
      refAa,
      pos: m[2],
      endRefAa,
      endPos: m[4] || undefined,
      altAa,
      terDist: m[6] || m[7] || '',
    };
  }

  // Rare legacy frameshift omitting 'fs' when alt AA + stop + explicit distance are present (e.g. S1982R*22, Ser1982ArgTer22)
  const legacyNoFs = body.match(
    /^([A-Za-z*]{1,4})(\d+)([A-Za-z]{1,4})(?:\*|ter|stop|x)+(\d+|\?)$/i
  );
  if (legacyNoFs) {
    const refAa = normalizeSingleAa(legacyNoFs[1]);
    const altAa = normalizeSingleAa(legacyNoFs[3]);
    if (refAa && altAa && altAa !== 'ter') {
      return {
        refAa,
        pos: legacyNoFs[2],
        altAa,
        terDist: legacyNoFs[4] || '',
      };
    }
  }

  return null;
}

interface ParsedExtension {
  refAa: string;
  pos: string;
  altAa: string; // '' if omitted (e.g. Met1ext-5 or Ter123ext*15)
  dist: string; // '' if omitted, '?' if unknown, or signed/unsigned digits ('15', '-5')
}

function parseExtension(body: string): ParsedExtension | null {
  // Stop-loss / Start-loss extension in 1-letter or 3-letter AA:
  // *123Qext*15, Ter123GlnextTer15, Stop123GlnextStop15, X123Qext*?, Ter123ext*15, *123Qext, Met1ext-5, M1ext-5
  const extMatch = body.match(
    /^([A-Za-z*]{1,4})(\d+)([A-Za-z*]{1,4})?ext(?:\*|ter|stop|x)*(-?\d+|\?)?$/i
  );
  if (!extMatch) return null;
  const refAa = normalizeSingleAa(extMatch[1]);
  const altAa = extMatch[3] ? normalizeSingleAa(extMatch[3]) : '';
  if (!refAa || (extMatch[3] && !altAa)) return null;
  return {
    refAa,
    pos: extMatch[2],
    altAa,
    dist: extMatch[4] || '',
  };
}

interface ParsedSubstitution {
  refAa: string;
  pos: string;
  altAa: string;
}

function parseSingleSubstitution(body: string): ParsedSubstitution | null {
  // Single-residue substitution / nonsense / synonymous / start-loss (1-letter or 3-letter AA):
  // Arg1699Trp, R1699W, R1699>W, Arg1699*, R1699*, R1699X, R1699Ter, R1699Stop, Arg1699Stop, Arg1699X,
  // Thr854=, T854=, T854T, Met1?, M1?
  const m = body.match(/^([A-Za-z*]{1,4})(\d+)>?([A-Za-z*=?]{1,5})$/);
  if (!m) return null;
  const refAa = normalizeSingleAa(m[1]);
  const altAa = normalizeSingleAa(m[3]);
  if (!refAa || !altAa) return null;
  return { refAa, pos: m[2], altAa };
}

function buildProteinCanonicalKeys(raw: string): Set<string> {
  const keys = new Set<string>();
  const norm = normalizeProteinChange(raw);
  if (!norm) return keys;

  if (isNoProteinChangeNotation(norm)) {
    keys.add('__no_protein_change__');
    return keys;
  }

  let body = norm.slice(2); // remove "p."
  body = body.replace(/^\((.+)\)$/, '$1');
  const lower = body.toLowerCase();
  keys.add(lower);
  keys.add(lower.replace(/\*/g, 'ter'));

  // Synonymous p.(=) / p.=
  if (lower === '=' || lower === '(=)') {
    keys.add('=');
    return keys;
  }

  // 1. Frameshift (RefSeq / ClinVar / VEP / legacy: 1-letter, 3-letter, short/long, range/delins, */Ter/X/Stop)
  const fs = parseFrameshift(body);
  if (fs) {
    const locus = fs.endRefAa && fs.endPos ? `${fs.refAa}${fs.pos}_${fs.endRefAa}${fs.endPos}` : `${fs.refAa}${fs.pos}`;
    if (fs.altAa && fs.terDist) {
      keys.add(`${locus}${fs.altAa}fster${fs.terDist}`);
    } else if (fs.altAa) {
      keys.add(`${locus}${fs.altAa}fs`);
    } else if (fs.terDist) {
      keys.add(`${locus}fster${fs.terDist}`);
    } else {
      keys.add(`${locus}fs`);
    }
    // Immediate-stop frameshift (HGVS/RefSeq reports distance-1 frameshifts as nonsense p.XxxNNTer / p.XxxNN*)
    if (fs.altAa === 'ter' && (!fs.terDist || fs.terDist === '1')) {
      keys.add(`${fs.refAa}${fs.pos}ter`);
    } else if (!fs.altAa && fs.terDist === '1') {
      keys.add(`${fs.refAa}${fs.pos}ter`);
    }
    return keys;
  }

  // 2. Stop-loss / Start-loss extension: e.g. *123Qext*15, Ter123GlnextTer15, Stop123GlnextStop15, X123Qext*?, Ter123ext*15, Met1ext-5
  const ext = parseExtension(body);
  if (ext) {
    keys.add(`${ext.refAa}${ext.pos}${ext.altAa}ext${ext.dist}`);
    if (ext.dist) keys.add(`${ext.refAa}${ext.pos}${ext.altAa}extter${ext.dist}`);
    if (ext.refAa === 'ter' && ext.altAa) {
      keys.add(`${ext.refAa}${ext.pos}${ext.altAa}`);
    }
    return keys;
  }

  // 3. Single-residue substitution / nonsense / synonymous / start-loss
  const sub = parseSingleSubstitution(body);
  if (sub) {
    keys.add(`${sub.refAa}${sub.pos}${sub.altAa}`);
    if (sub.altAa === '=' || sub.refAa === sub.altAa) {
      keys.add(`${sub.refAa}${sub.pos}=`);
      keys.add(`${sub.refAa}${sub.pos}${sub.refAa}`);
    }
  }

  // 4. Delins (single residue or range): e.g. V600delinsE, Glu746_Ser752delinsVal, E746_S752delinsV, V600delins*
  const delinsMatch = body.match(
    /^([A-Za-z*]{1,4})(\d+)(?:_([A-Za-z*]{1,4})(\d+))?delins([A-Za-z*]+)$/i
  );
  if (delinsMatch) {
    const a1 = normalizeSingleAa(delinsMatch[1]);
    const p1 = delinsMatch[2];
    const a2 = delinsMatch[3] ? normalizeSingleAa(delinsMatch[3]) : '';
    const p2 = delinsMatch[4] || '';
    const insSeqs = expandAaSequenceTo3Letter(delinsMatch[5]);
    if (a1 && (!delinsMatch[3] || a2)) {
      const locus = a2 ? `${a1}${p1}_${a2}${p2}` : `${a1}${p1}`;
      for (const seq of insSeqs) {
        keys.add(`${locus}delins${seq}`);
      }
    }
  }

  // 5. Insertion: e.g. K23_L24insA, Lys23_Leu24insAlaGly, K23_L24insAG, K23_L24insTer
  const insMatch = body.match(/^([A-Za-z*]{1,4})(\d+)_([A-Za-z*]{1,4})(\d+)ins([A-Za-z*]+)$/i);
  if (insMatch) {
    const a1 = normalizeSingleAa(insMatch[1]);
    const a2 = normalizeSingleAa(insMatch[3]);
    const insSeqs = expandAaSequenceTo3Letter(insMatch[5]);
    if (a1 && a2) {
      for (const seq of insSeqs) {
        keys.add(`${a1}${insMatch[2]}_${a2}${insMatch[4]}ins${seq}`);
      }
    }
  }

  // 6. Deletion or duplication (single or range, ignoring optional trailing deleted bases like delELREA):
  // e.g. F508del, Phe508del, E746_A750del, Glu746_Ala750del, K23dup, Lys23dup
  const delDupMatch = body.match(
    /^([A-Za-z*]{1,4})(\d+)(?:_([A-Za-z*]{1,4})(\d+))?(del|dup)[A-Za-z*]*$/i
  );
  if (delDupMatch) {
    const a1 = normalizeSingleAa(delDupMatch[1]);
    const p1 = delDupMatch[2];
    const a2 = delDupMatch[3] ? normalizeSingleAa(delDupMatch[3]) : '';
    const p2 = delDupMatch[4] || '';
    const op = delDupMatch[5].toLowerCase();
    if (a1 && (!delDupMatch[3] || a2)) {
      const locus = a2 ? `${a1}${p1}_${a2}${p2}` : `${a1}${p1}`;
      keys.add(`${locus}${op}`);
    }
  }

  return keys;
}

// Produce a single canonical lowercase 3-letter cache key component so 1-letter and 3-letter AA inputs share cache hits
export function canonicalizeProteinForCacheKey(raw?: string): string {
  const norm = normalizeProteinChange(raw);
  if (!norm) return '';
  if (isNoProteinChangeNotation(norm)) return 'NO_PROTEIN';
  const body = norm.slice(2).replace(/^\((.+)\)$/, '$1');

  const fs = parseFrameshift(body);
  if (fs) {
    const locus = fs.endRefAa && fs.endPos ? `${fs.refAa}${fs.pos}_${fs.endRefAa}${fs.endPos}` : `${fs.refAa}${fs.pos}`;
    const dist = fs.terDist ? `ter${fs.terDist}` : '';
    return `p.${locus}${fs.altAa}fs${dist}`;
  }

  const ext = parseExtension(body);
  if (ext) {
    return `p.${ext.refAa}${ext.pos}${ext.altAa}ext${ext.dist}`;
  }

  const sub = parseSingleSubstitution(body);
  if (sub) {
    if (sub.altAa === '=' || sub.refAa === sub.altAa) {
      return `p.${sub.refAa}${sub.pos}=`;
    }
    return `p.${sub.refAa}${sub.pos}${sub.altAa}`;
  }

  const delinsMatch = body.match(
    /^([A-Za-z*]{1,4})(\d+)(?:_([A-Za-z*]{1,4})(\d+))?delins([A-Za-z*]+)$/i
  );
  if (delinsMatch) {
    const a1 = normalizeSingleAa(delinsMatch[1]);
    const a2 = delinsMatch[3] ? normalizeSingleAa(delinsMatch[3]) : '';
    const insSeqs = expandAaSequenceTo3Letter(delinsMatch[5]);
    if (a1 && (!delinsMatch[3] || a2) && insSeqs.length > 0) {
      const locus = a2 ? `${a1}${delinsMatch[2]}_${a2}${delinsMatch[4]}` : `${a1}${delinsMatch[2]}`;
      return `p.${locus}delins${insSeqs[0]}`;
    }
  }

  const insMatch = body.match(/^([A-Za-z*]{1,4})(\d+)_([A-Za-z*]{1,4})(\d+)ins([A-Za-z*]+)$/i);
  if (insMatch) {
    const a1 = normalizeSingleAa(insMatch[1]);
    const a2 = normalizeSingleAa(insMatch[3]);
    const insSeqs = expandAaSequenceTo3Letter(insMatch[5]);
    if (a1 && a2 && insSeqs.length > 0) {
      return `p.${a1}${insMatch[2]}_${a2}${insMatch[4]}ins${insSeqs[0]}`;
    }
  }

  const delDupMatch = body.match(
    /^([A-Za-z*]{1,4})(\d+)(?:_([A-Za-z*]{1,4})(\d+))?(del|dup)[A-Za-z*]*$/i
  );
  if (delDupMatch) {
    const a1 = normalizeSingleAa(delDupMatch[1]);
    const a2 = delDupMatch[3] ? normalizeSingleAa(delDupMatch[3]) : '';
    if (a1 && (!delDupMatch[3] || a2)) {
      const locus = a2 ? `${a1}${delDupMatch[2]}_${a2}${delDupMatch[4]}` : `${a1}${delDupMatch[2]}`;
      return `p.${locus}${delDupMatch[5].toLowerCase()}`;
    }
  }

  return norm.toLowerCase();
}

export function proteinChangesMatch(candidateP: string, targetP: string): boolean {
  if (!candidateP || !targetP) return false;

  if (isNoProteinChangeNotation(candidateP) && isNoProteinChangeNotation(targetP)) {
    return true;
  }

  const normCand = normalizeProteinChange(candidateP);
  const normTarget = normalizeProteinChange(targetP);
  if (!normCand || !normTarget) return false;

  const bodyCand = normCand.slice(2).replace(/^\((.+)\)$/, '$1');
  const bodyTarget = normTarget.slice(2).replace(/^\((.+)\)$/, '$1');

  // Smart frameshift comparison: supports RefSeq/VEP long forms (p.Ser1982ArgfsTer22, p.S1982Rfs*22, p.S1982RfsX22, p.Ser1982Argfs*?),
  // range/delins frameshifts (p.S1982_L1983delinsRfs*22, p.Ser1982_Leu1983fs), and NCBI ClinVar short forms (p.Ser1982fs, p.S1982fs),
  // while rejecting conflicting alt AAs or conflicting numeric Ter distances
  const fsCand = parseFrameshift(bodyCand);
  const fsTarget = parseFrameshift(bodyTarget);
  if (fsCand && fsTarget) {
    if (fsCand.refAa !== fsTarget.refAa || fsCand.pos !== fsTarget.pos) return false;
    if (
      fsCand.endPos &&
      fsTarget.endPos &&
      (fsCand.endPos !== fsTarget.endPos || fsCand.endRefAa !== fsTarget.endRefAa)
    ) {
      return false;
    }
    if (fsCand.altAa && fsTarget.altAa && fsCand.altAa !== fsTarget.altAa) return false;
    const bothNumericDist =
      /^\d+$/.test(fsCand.terDist) && /^\d+$/.test(fsTarget.terDist);
    if (bothNumericDist && fsCand.terDist !== fsTarget.terDist) return false;
    return true;
  }

  // Smart stop-loss / start-loss extension comparison across 1-letter & 3-letter AA and known/unknown distances
  const extCand = parseExtension(bodyCand);
  const extTarget = parseExtension(bodyTarget);
  if (extCand && extTarget) {
    if (extCand.refAa !== extTarget.refAa || extCand.pos !== extTarget.pos) return false;
    if (extCand.altAa && extTarget.altAa && extCand.altAa !== extTarget.altAa) return false;
    const bothNumericExtDist =
      /^-?\d+$/.test(extCand.dist) && /^-?\d+$/.test(extTarget.dist);
    if (bothNumericExtDist && extCand.dist !== extTarget.dist) return false;
    return true;
  }

  // Immediate-stop frameshift equivalence: HGVS/RefSeq reports distance-1 frameshifts as nonsense (e.g. p.Glu1829Ter / p.E1829*)
  // while some pipelines report p.Glu1829TerfsTer1, p.Glu1829*fs*1, p.Glu1829fs*1, or p.Glu1829Terfs
  const subCand = parseSingleSubstitution(bodyCand);
  const subTarget = parseSingleSubstitution(bodyTarget);
  if (fsCand && subTarget && subTarget.altAa === 'ter') {
    const isImmediateStopFs =
      (fsCand.altAa === 'ter' && (!fsCand.terDist || fsCand.terDist === '1')) ||
      (!fsCand.altAa && fsCand.terDist === '1');
    if (isImmediateStopFs && fsCand.refAa === subTarget.refAa && fsCand.pos === subTarget.pos) {
      return true;
    }
  }
  if (fsTarget && subCand && subCand.altAa === 'ter') {
    const isImmediateStopFs =
      (fsTarget.altAa === 'ter' && (!fsTarget.terDist || fsTarget.terDist === '1')) ||
      (!fsTarget.altAa && fsTarget.terDist === '1');
    if (isImmediateStopFs && fsTarget.refAa === subCand.refAa && fsTarget.pos === subCand.pos) {
      return true;
    }
  }

  // Immediate-stop insTer equivalence: e.g. p.Gln46_Ser47insTer (ClinVar HGVS for frameshift creating immediate stop
  // at residue 47) is biologically equivalent to p.Ser47Ter / p.S47*
  const insTerRegex = /^([a-z]{3})(\d+)_([a-z]{3})(\d+)inster$/i;
  const insTerCand = bodyCand.match(insTerRegex);
  const insTerTarget = bodyTarget.match(insTerRegex);
  if (insTerCand && subTarget && subTarget.altAa === 'ter') {
    if (
      (insTerCand[3].toLowerCase() === subTarget.refAa && insTerCand[4] === subTarget.pos) ||
      (insTerCand[1].toLowerCase() === subTarget.refAa && insTerCand[2] === subTarget.pos)
    ) {
      return true;
    }
  }
  if (insTerTarget && subCand && subCand.altAa === 'ter') {
    if (
      (insTerTarget[3].toLowerCase() === subCand.refAa && insTerTarget[4] === subCand.pos) ||
      (insTerTarget[1].toLowerCase() === subCand.refAa && insTerTarget[2] === subCand.pos)
    ) {
      return true;
    }
  }

  // Start-loss equivalence: Ensembl VEP reports p.Met1? while NCBI ClinVar often reports p.Met1Val / p.Met1Ile (or vice versa)
  if (subCand && subTarget && subCand.pos === '1' && subTarget.pos === '1' && subCand.refAa === 'met' && subTarget.refAa === 'met') {
    if (
      (subCand.altAa === '?' && subTarget.altAa !== 'met' && subTarget.altAa !== '=') ||
      (subTarget.altAa === '?' && subCand.altAa !== 'met' && subCand.altAa !== '=')
    ) {
      return true;
    }
  }

  // General synonymous shorthand p.(=) / p.= matching residue-specific synonymous p.Thr854= / p.Thr854Thr
  const candIsSilent = bodyCand === '=' || (subCand !== null && (subCand.altAa === '=' || subCand.refAa === subCand.altAa));
  const targetIsSilent = bodyTarget === '=' || (subTarget !== null && (subTarget.altAa === '=' || subTarget.refAa === subTarget.altAa));
  if ((bodyCand === '=' && targetIsSilent) || (bodyTarget === '=' && candIsSilent)) {
    return true;
  }

  const candKeys = buildProteinCanonicalKeys(normCand);
  const targetKeys = buildProteinCanonicalKeys(normTarget);
  for (const k of targetKeys) {
    if (candKeys.has(k)) return true;
  }
  return false;
}

function extractRefSeqFromText(text: string): string {
  // Always extract RefSeq NM_ accessions (never ENST)
  const nm = text.match(/\b(NM_\d+\.\d+|NM_\d+)\b/i);
  return nm ? nm[1].replace(/^nm_/i, 'NM_') : '';
}

function extractProteinFromClinVarTitle(text: string): string {
  // Handle double parentheses first, e.g. "(p.(Arg1699Trp))" or "(p.(R1699W))"
  const nested = text.match(/\(p\.\(([^)]+)\)\)/i);
  if (nested) return `p.${nested[1]}`;
  const m = text.match(/\(p\.([^)]+)\)/i);
  if (m) return `p.${m[1]}`;
  // Handle predicted notation without outer parens, e.g. "NP_009225.1:p.(Ser1982ArgfsTer22)"
  const predicted = text.match(/(?:^|[\s(:])p\.\(([^)]+)\)/i);
  if (predicted) return `p.${predicted[1]}`;
  // Avoid trailing \b so stop (*), synonymous (=), and unknown (?) at the end of HGVS.p are never truncated
  const m2 = text.match(/(?:^|[\s(:])(p\.[A-Za-z0-9_*=?-]+)(?=$|[\s,;)])/i);
  return m2 ? m2[1] : '';
}

function parseTranscriptVersion(acc: string): { base: string; version: number } {
  const parts = acc.trim().split('.');
  const base = parts[0].toUpperCase();
  const ver = parts.length > 1 ? Number.parseInt(parts[1], 10) : 0;
  return { base, version: Number.isFinite(ver) ? ver : 0 };
}

interface ExonCdsBoundary {
  exonNumber: number; // 1-based exon index in 5' -> 3' transcription order
  totalExons: number;
  cdsStart: number; // 1-based coding nucleotide start of this exon
  cdsEnd: number; // 1-based coding nucleotide end of this exon
  genomicStart: number; // 1-based GRCh38 genomic start of coding portion of this exon (<= genomicEnd)
  genomicEnd: number; // 1-based GRCh38 genomic end of coding portion of this exon (>= genomicStart)
  strand: number; // 1 or -1
  hasDonorAfter: boolean; // true if an intron immediately follows cdsEnd (c.X+N)
  hasAcceptorBefore: boolean; // true if an intron immediately precedes cdsStart (c.X-N)
}

interface TranscriptGeometry {
  enstId: string;
  enstBase: string;
  isCanonical: boolean;
  cdsLength: number;
  boundaries: ExonCdsBoundary[];
}

interface IntronicAnchor {
  anchorPos: number; // XXXX in c.XXXX+P or c.XXXX-P
  sign: '+' | '-';
  offset: number; // P in c.XXXX+P or c.XXXX-P
  endOffset?: number; // P2 in range like c.XXXX-P1_XXXX-P2delAG
  refAllele: string; // Expected reference nucleotide(s) N in transcript orientation (uppercase ACGT, '' if omitted)
  altAllele: string; // Alt nucleotide(s) for substitutions
}

function parseIntronicAnchor(normalizedHgvs: string): IntronicAnchor | null {
  // Matches coding-exon-anchored intronic positions like c.8223+2dupT, c.3292-1G>T, c.395+1_395+4delGTAA
  // Excludes UTR positions like c.-12+1G>A or c.*15-2A>G which do not anchor to a coding exon nucleotide X
  const clean = normalizedHgvs.trim();

  // 1) Range anchored to same exon with optional explicit deleted/duplicated reference bases
  const rangeMatch = clean.match(
    /^c\.(\d+)([+-])(\d+)_(\d+)([+-])(\d+)(?:(del|dup)([ACGT]*)(?:ins[ACGT]+)?|ins[ACGT]+)?$/i
  );
  if (rangeMatch && rangeMatch[1] === rangeMatch[4] && rangeMatch[2] === rangeMatch[5]) {
    const anchorPos = Number.parseInt(rangeMatch[1], 10);
    const offset = Number.parseInt(rangeMatch[3], 10);
    const endOffset = Number.parseInt(rangeMatch[6], 10);
    if (
      Number.isFinite(anchorPos) &&
      anchorPos > 0 &&
      Number.isFinite(offset) &&
      offset > 0 &&
      Number.isFinite(endOffset) &&
      endOffset > 0
    ) {
      const span = Math.abs(endOffset - offset) + 1;
      const explicitRef = (rangeMatch[8] || '').toUpperCase();
      return {
        anchorPos,
        sign: rangeMatch[2] === '+' ? '+' : '-',
        offset,
        endOffset,
        refAllele: explicitRef.length === span ? explicitRef : '',
        altAllele: '',
      };
    }
  }

  // 2) Single-position substitution: c.XXXX-PN>N' or c.XXXX+PN>N'
  const subMatch = clean.match(/^c\.(\d+)([+-])(\d+)([ACGT]+)>([ACGT]+)$/i);
  if (subMatch) {
    const anchorPos = Number.parseInt(subMatch[1], 10);
    const offset = Number.parseInt(subMatch[3], 10);
    if (Number.isFinite(anchorPos) && anchorPos > 0 && Number.isFinite(offset) && offset > 0) {
      return {
        anchorPos,
        sign: subMatch[2] === '+' ? '+' : '-',
        offset,
        refAllele: subMatch[4].toUpperCase(),
        altAllele: subMatch[5].toUpperCase(),
      };
    }
  }

  // 3) Single-position del/dup with explicit single reference base: c.8223+2dupT, c.3292-1delG
  const singleDelDup = clean.match(/^c\.(\d+)([+-])(\d+)(?:del|dup)([ACGT])(?:ins[ACGT]+)?$/i);
  if (singleDelDup) {
    const anchorPos = Number.parseInt(singleDelDup[1], 10);
    const offset = Number.parseInt(singleDelDup[3], 10);
    if (Number.isFinite(anchorPos) && anchorPos > 0 && Number.isFinite(offset) && offset > 0) {
      return {
        anchorPos,
        sign: singleDelDup[2] === '+' ? '+' : '-',
        offset,
        refAllele: singleDelDup[4].toUpperCase(),
        altAllele: '',
      };
    }
  }

  // 4) Generic intronic coding offset (e.g. c.3292-1del, c.395+1_395+4del, c.3292-2_3292-1insA)
  const m = clean.match(/^c\.(\d+)([+-])(\d+)/i);
  if (m) {
    const anchorPos = Number.parseInt(m[1], 10);
    const offset = Number.parseInt(m[3], 10);
    if (Number.isFinite(anchorPos) && anchorPos > 0 && Number.isFinite(offset) && offset > 0) {
      return {
        anchorPos,
        sign: m[2] === '+' ? '+' : '-',
        offset,
        refAllele: '',
        altAllele: '',
      };
    }
  }

  // 5) Exon-to-intron junction spanning range (e.g. c.5277_5277+4del, c.5270_5277+2del)
  const spanIntoIntron = clean.match(/^c\.\d+_(\d+)([+-])(\d+)/i);
  if (spanIntoIntron) {
    const anchorPos = Number.parseInt(spanIntoIntron[1], 10);
    const offset = Number.parseInt(spanIntoIntron[3], 10);
    if (Number.isFinite(anchorPos) && anchorPos > 0 && Number.isFinite(offset) && offset > 0) {
      return {
        anchorPos,
        sign: spanIntoIntron[2] === '+' ? '+' : '-',
        offset,
        refAllele: '',
        altAllele: '',
      };
    }
  }

  return null;
}

function computeIntronicGenomicRegion(
  chromosome: string,
  boundary: ExonCdsBoundary,
  anchor: IntronicAnchor
): string | null {
  if (!chromosome) return null;
  const p1 = anchor.offset;
  const p2 = anchor.endOffset ?? anchor.offset;
  const minOff = Math.min(p1, p2);
  const maxOff = Math.max(p1, p2);
  const strand = boundary.strand === -1 ? -1 : 1;

  let posStart: number;
  let posEnd: number;
  if (strand === 1) {
    if (anchor.sign === '-') {
      // Upstream into preceding intron on + strand (lower genomic coordinates)
      posStart = boundary.genomicStart - maxOff;
      posEnd = boundary.genomicStart - minOff;
    } else {
      // Downstream into following intron on + strand (higher genomic coordinates)
      posStart = boundary.genomicEnd + minOff;
      posEnd = boundary.genomicEnd + maxOff;
    }
  } else {
    if (anchor.sign === '-') {
      // Upstream into preceding intron on - strand (5' exon start = genomicEnd, intron is HIGHER genomic coords)
      posStart = boundary.genomicEnd + minOff;
      posEnd = boundary.genomicEnd + maxOff;
    } else {
      // Downstream into following intron on - strand (3' exon end = genomicStart, intron is LOWER genomic coords)
      posStart = boundary.genomicStart - maxOff;
      posEnd = boundary.genomicStart - minOff;
    }
  }

  if (!Number.isFinite(posStart) || !Number.isFinite(posEnd) || posStart <= 0 || posEnd < posStart) {
    return null;
  }
  if (posEnd - posStart > 50) return null;
  return `${chromosome}:${posStart}..${posEnd}:${strand}`;
}

const genomicRegionSeqCache = new Map<string, string>();

async function fetchGenomicRegionSequences(
  regionKeys: string[],
  genomeBuild: GenomeBuild = 'GRCh38'
): Promise<Record<string, string>> {
  const unique = Array.from(new Set(regionKeys.filter(Boolean)));
  const result: Record<string, string> = {};
  const missing: string[] = [];
  const ensemblHost = genomeBuild === 'GRCh37' ? ENSEMBL_GRCH37_BASE : ENSEMBL_BASE;

  for (const key of unique) {
    const cacheKey = `${genomeBuild}|${key}`;
    const cached = genomicRegionSeqCache.get(cacheKey);
    if (cached) {
      result[key] = cached;
    } else {
      missing.push(key);
    }
  }
  if (missing.length === 0) return result;

  if (missing.length === 1) {
    const key = missing[0];
    const url = `${ensemblHost}/sequence/region/human/${encodeURIComponent(key)}?content-type=application/json`;
    const res = await safeJsonFetchWithStatus<{ seq?: string }>(url, 20000, 3);
    const seq = res.data?.seq?.trim().toUpperCase();
    if (seq) {
      setBoundedMapEntry(genomicRegionSeqCache, `${genomeBuild}|${key}`, seq, 4000);
      result[key] = seq;
    }
    return result;
  }

  // Batch all unique genomic loci in chunks of 50 (Ensembl POST limit), routed through Ensembl rate limiter
  for (let offset = 0; offset < missing.length; offset += 50) {
    const batch = missing.slice(offset, offset + 50);
    const res = await safeEnsemblPostJson<Array<{ query?: string; seq?: string }>>(
      `${ensemblHost}/sequence/region/human`,
      { regions: batch },
      24000,
      3
    );
    const data = res.data;
    if (Array.isArray(data) && data.length === batch.length) {
      for (let i = 0; i < batch.length; i++) {
        const seq = data[i]?.seq?.trim().toUpperCase();
        if (seq) {
          setBoundedMapEntry(genomicRegionSeqCache, `${genomeBuild}|${batch[i]}`, seq, 4000);
          result[batch[i]] = seq;
        }
      }
    }
  }

  return result;
}

function buildGenomicRefRegionKey(chr: string, pos: number, refLength: number): string | null {
  if (!chr || !Number.isFinite(pos) || pos <= 0 || !Number.isFinite(refLength) || refLength <= 0 || refLength > 5000) {
    return null;
  }
  const cleanChr = chr.replace(/^chr/i, '').toUpperCase();
  const ensemblChr = cleanChr === 'M' ? 'MT' : cleanChr;
  return `${ensemblChr}:${pos}..${pos + refLength - 1}:1`;
}

async function verifyGenomicRefAlleles(
  variants: Array<{ chr: string; pos: number; ref: string }>,
  genomeBuild: GenomeBuild
): Promise<Map<string, { ok: boolean; observedRef: string }>> {
  const outcomes = new Map<string, { ok: boolean; observedRef: string }>();
  const keyToVariants = new Map<string, Array<{ chr: string; pos: number; ref: string }>>();

  for (const v of variants) {
    const refUpper = v.ref.toUpperCase();
    // Skip ambiguous N bases for strict REF mismatch rejection
    if (!/^[ACGT]+$/.test(refUpper)) continue;
    const regionKey = buildGenomicRefRegionKey(v.chr, v.pos, refUpper.length);
    if (!regionKey) continue;
    const list = keyToVariants.get(regionKey) ?? [];
    list.push({ chr: v.chr, pos: v.pos, ref: refUpper });
    keyToVariants.set(regionKey, list);
  }

  if (keyToVariants.size === 0) return outcomes;
  const seqMap = await fetchGenomicRegionSequences(Array.from(keyToVariants.keys()), genomeBuild);

  for (const [regionKey, items] of keyToVariants.entries()) {
    const observed = seqMap[regionKey];
    if (!observed || !/^[ACGT]+$/.test(observed)) continue;
    for (const item of items) {
      const idKey = `${item.chr}|${item.pos}|${item.ref}`;
      outcomes.set(idKey, {
        ok: observed === item.ref,
        observedRef: observed,
      });
    }
  }

  return outcomes;
}

interface CodingRefAnchor {
  startPos: number;
  endPos: number;
  refAllele: string;
}

function parseCodingRefAnchor(normalizedHgvs: string): CodingRefAnchor | null {
  const clean = normalizedHgvs.trim();
  if (!/^c\.\d+/i.test(clean)) return null;
  if (/[+-]\d+/.test(clean)) return null;

  // Single-base substitution: c.5095C>T
  const snv = clean.match(/^c\.(\d+)([ACGT])>([ACGT])$/i);
  if (snv) {
    const pos = Number.parseInt(snv[1], 10);
    if (!Number.isFinite(pos) || pos <= 0) return null;
    return { startPos: pos, endPos: pos, refAllele: snv[2].toUpperCase() };
  }

  // Single-position del/dup with optional explicit reference nucleotide(s) or numeric length:
  // c.5946delT, c.5946del, c.300delATG, c.300del3
  const singleDelDup = clean.match(/^c\.(\d+)(?:del|dup)([ACGT]*|\d+)$/i);
  if (singleDelDup) {
    const pos = Number.parseInt(singleDelDup[1], 10);
    if (!Number.isFinite(pos) || pos <= 0) return null;
    const suffix = singleDelDup[2] || '';
    if (/^\d+$/.test(suffix)) {
      const len = Number.parseInt(suffix, 10);
      if (!Number.isFinite(len) || len <= 0) return null;
      return {
        startPos: pos,
        endPos: len > 1 ? pos + len - 1 : pos,
        refAllele: '',
      };
    }
    const refAllele = suffix.toUpperCase();
    return {
      startPos: pos,
      endPos: refAllele.length > 1 ? pos + refAllele.length - 1 : pos,
      refAllele: refAllele.length <= 50 ? refAllele : '',
    };
  }

  // Single-position delins: c.5946delinsAA (no explicit ref base)
  const singleDelins = clean.match(/^c\.(\d+)delins[ACGTN]+$/i);
  if (singleDelins) {
    const pos = Number.parseInt(singleDelins[1], 10);
    if (!Number.isFinite(pos) || pos <= 0) return null;
    return { startPos: pos, endPos: pos, refAllele: '' };
  }

  // Range del/dup with optional explicit reference bases or numeric length:
  // c.300_302del, c.300_302delATG, c.300_302del3
  const rangeDelDup = clean.match(/^c\.\(?(\d+)_(\d+)\)?(?:del|dup)([ACGT]*|\d+)$/i);
  if (rangeDelDup) {
    const startPos = Number.parseInt(rangeDelDup[1], 10);
    const endPos = Number.parseInt(rangeDelDup[2], 10);
    if (!Number.isFinite(startPos) || !Number.isFinite(endPos) || startPos <= 0 || endPos < startPos) {
      return null;
    }
    const suffix = rangeDelDup[3] || '';
    const rawRef = /^\d+$/.test(suffix) ? '' : suffix.toUpperCase();
    const expectedLen = endPos - startPos + 1;
    const refAllele = rawRef && rawRef.length === expectedLen && expectedLen <= 50 ? rawRef : '';
    return { startPos, endPos, refAllele };
  }

  // Range ins / delins / inv (no explicit ref bases): c.100_101insA, c.300_302delinsGT, c.300_302inv
  const rangeOther = clean.match(/^c\.\(?(\d+)_(\d+)\)?(?:ins[ACGTN0-9]+|delins[ACGTN]+|inv[ACGTN0-9]*)$/i);
  if (rangeOther) {
    const startPos = Number.parseInt(rangeOther[1], 10);
    const endPos = Number.parseInt(rangeOther[2], 10);
    if (!Number.isFinite(startPos) || !Number.isFinite(endPos) || startPos <= 0 || endPos < startPos) {
      return null;
    }
    return { startPos, endPos, refAllele: '' };
  }

  return null;
}

function computeCodingGenomicRegion(
  chromosome: string,
  boundaries: ExonCdsBoundary[],
  startPos: number,
  endPos: number
): string | null {
  if (!chromosome || endPos < startPos || endPos - startPos > 50) return null;
  const exon = boundaries.find((b) => b.cdsStart <= startPos && endPos <= b.cdsEnd);
  if (!exon) return null;

  const strand = exon.strand === -1 ? -1 : 1;
  const offStart = startPos - exon.cdsStart;
  const offEnd = endPos - exon.cdsStart;

  let posStart: number;
  let posEnd: number;
  if (strand === 1) {
    posStart = exon.genomicStart + offStart;
    posEnd = exon.genomicStart + offEnd;
  } else {
    // On minus strand, 5' start of coding exon is genomicEnd
    posEnd = exon.genomicEnd - offStart;
    posStart = exon.genomicEnd - offEnd;
  }

  if (!Number.isFinite(posStart) || !Number.isFinite(posEnd) || posStart <= 0 || posEnd < posStart) {
    return null;
  }
  return `${chromosome}:${posStart}..${posEnd}:${strand}`;
}

function findExonBoundaryMatch(
  boundaries: ExonCdsBoundary[],
  anchor: IntronicAnchor
): ExonCdsBoundary | null {
  if (anchor.sign === '+') {
    // c.X+N: nucleotide X must be the LAST coding nucleotide of an exon followed by an intron
    return boundaries.find((b) => b.cdsEnd === anchor.anchorPos && b.hasDonorAfter) ?? null;
  }
  // c.X-N: nucleotide X must be the FIRST coding nucleotide of an exon preceded by an intron
  return boundaries.find((b) => b.cdsStart === anchor.anchorPos && b.hasAcceptorBefore) ?? null;
}

function computeTranscriptBoundaries(
  exons: Array<{ start: number; end: number }> | undefined,
  translation: { start: number; end: number } | undefined,
  strand: number
): { boundaries: ExonCdsBoundary[]; cdsLength: number } {
  if (!translation || !Array.isArray(exons) || exons.length === 0) {
    return { boundaries: [], cdsLength: 0 };
  }
  const sorted = [...exons].sort((a, b) => (strand === -1 ? b.start - a.start : a.start - b.start));
  const tStart = translation.start;
  const tEnd = translation.end;
  const boundaries: ExonCdsBoundary[] = [];
  let cum = 0;

  for (let i = 0; i < sorted.length; i++) {
    const ex = sorted[i];
    const ovStart = Math.max(ex.start, tStart);
    const ovEnd = Math.min(ex.end, tEnd);
    if (ovStart <= ovEnd) {
      const len = ovEnd - ovStart + 1;
      const cdsStart = cum + 1;
      const cdsEnd = cum + len;
      cum = cdsEnd;
      const hasDonorAfter =
        i < sorted.length - 1 && (strand === 1 ? tEnd >= ex.end : tStart <= ex.start);
      const hasAcceptorBefore =
        i > 0 && (strand === 1 ? tStart <= ex.start : tEnd >= ex.end);
      boundaries.push({
        exonNumber: i + 1,
        totalExons: sorted.length,
        cdsStart,
        cdsEnd,
        genomicStart: ovStart,
        genomicEnd: ovEnd,
        strand: strand === -1 ? -1 : 1,
        hasDonorAfter,
        hasAcceptorBefore,
      });
    }
  }
  return { boundaries, cdsLength: cum };
}

interface GeneTranscriptCatalog {
  gene: string;
  chromosome: string;
  strand: number;
  genomicLengthBp: number;
  maneSelect: string;
  manePlusClinical: string[];
  canonicalRefseq: string;
  canonicalEnst: string;
  nonCanonicalEnsts: string[];
  nonCanonicalRefseqs: string[];
  nonCanonicalRefseqsLoaded: boolean;
  ncbiRefseqs: string[];
  ncbiRefseqsLoaded: boolean;
  enstToRefseq: Record<string, string>;
  enstToRefseqs: Record<string, string[]>;
  refseqToEnstBase: Record<string, string>;
  allCodingGeometries: TranscriptGeometry[];
  geometryByEnstBase: Record<string, TranscriptGeometry>;
  resolvedApprovedSymbol?: string;
  hgncVerifiedInvalid?: boolean;
  failedReason?: string;
}

const geneCatalogCache = new Map<string, { data: GeneTranscriptCatalog; fetchedAt: number }>();
const GENE_CATALOG_TTL_MS = 1000 * 60 * 30; // 30 min
const enstToRefseqListGlobalCache = new Map<string, string[]>();

async function fetchRefSeqListForEnst(enstId: string): Promise<string[]> {
  interface EnsemblXref {
    display_id?: string;
    primary_id?: string;
    version?: string;
  }
  const baseId = enstId.trim().split('.')[0].toUpperCase();
  if (!baseId) return [];
  if (enstToRefseqListGlobalCache.has(baseId)) {
    return enstToRefseqListGlobalCache.get(baseId) || [];
  }

  const xrefUrl = `${ENSEMBL_BASE}/xrefs/id/${encodeURIComponent(baseId)}?external_db=RefSeq_mRNA;content-type=application/json`;
  const res = await safeJsonFetchWithStatus<EnsemblXref[]>(xrefUrl, 20000, 3);
  if (res.transientError) {
    return [];
  }
  const rawList = (res.data ?? [])
    .map((x) => {
      const base = x.display_id || x.primary_id || '';
      if (!/^NM_/i.test(base)) return '';
      const withVer = x.version && !base.includes('.') ? `${base}.${x.version}` : base;
      return withVer.replace(/^nm_/i, 'NM_');
    })
    .filter(Boolean)
    .sort((a, b) => parseTranscriptVersion(b).version - parseTranscriptVersion(a).version);

  // Deduplicate by NM_ base, keeping the newest version of each RefSeq accession
  const seenBases = new Set<string>();
  const deduped: string[] = [];
  for (const acc of rawList) {
    const nmBase = parseTranscriptVersion(acc).base;
    if (!seenBases.has(nmBase)) {
      seenBases.add(nmBase);
      deduped.push(acc);
    }
  }
  enstToRefseqListGlobalCache.set(baseId, deduped);
  return deduped;
}

async function fetchRefSeqForEnst(enstId: string): Promise<string> {
  const list = await fetchRefSeqListForEnst(enstId);
  return list[0] || '';
}

function registerEnstRefseqMapping(
  catalog: GeneTranscriptCatalog,
  enstId: string,
  refseqs: string[]
): void {
  const enstBase = parseTranscriptVersion(enstId).base;
  if (!enstBase || refseqs.length === 0) return;
  const existing = catalog.enstToRefseqs[enstBase] ?? [];
  const merged = Array.from(new Set([...existing, ...refseqs]));
  catalog.enstToRefseqs[enstBase] = merged;
  if (!catalog.enstToRefseq[enstBase]) {
    catalog.enstToRefseq[enstBase] = merged[0];
  }
  for (const acc of merged) {
    const nmBase = parseTranscriptVersion(acc).base;
    if (nmBase && !catalog.refseqToEnstBase[nmBase]) {
      catalog.refseqToEnstBase[nmBase] = enstBase;
    }
  }
}

// Convert any ENST or RefSeq accession to RefSeq NM_ format; returns '' if no NM_ exists (never returns ENST)
async function ensureRefSeqNm(
  acc?: string,
  catalog?: GeneTranscriptCatalog
): Promise<string> {
  const clean = (acc || '').trim();
  if (!clean) return '';
  if (/^NM_\d+/i.test(clean)) {
    return clean.replace(/^nm_/i, 'NM_');
  }
  if (/^ENST\d+/i.test(clean)) {
    const base = parseTranscriptVersion(clean).base;
    const fromCatalog = catalog?.enstToRefseq[base];
    if (fromCatalog && /^NM_/i.test(fromCatalog)) {
      return fromCatalog.replace(/^nm_/i, 'NM_');
    }
    const fetchedList = await fetchRefSeqListForEnst(clean);
    if (fetchedList.length > 0 && catalog) {
      registerEnstRefseqMapping(catalog, base, fetchedList);
    }
    return fetchedList[0] || '';
  }
  return '';
}

const geneCatalogInFlight = new Map<string, Promise<GeneTranscriptCatalog>>();

async function getGeneTranscriptCatalog(gene: string): Promise<GeneTranscriptCatalog> {
  const cached = geneCatalogCache.get(gene);
  if (cached && Date.now() - cached.fetchedAt < GENE_CATALOG_TTL_MS) {
    return cached.data;
  }
  const existingFlight = geneCatalogInFlight.get(gene);
  if (existingFlight) {
    return existingFlight;
  }

  const flight = fetchGeneTranscriptCatalogUncached(gene);
  geneCatalogInFlight.set(gene, flight);
  try {
    return await flight;
  } finally {
    geneCatalogInFlight.delete(gene);
  }
}

interface HgncGeneResolution {
  status: 'valid' | 'invalid' | 'unknown';
  approvedSymbol?: string;
  ensemblGeneId?: string;
  matchedVia?: 'symbol' | 'prev_symbol' | 'alias_symbol' | 'ncbi_gene';
}

const hgncResolutionCache = new Map<string, { data: HgncGeneResolution; fetchedAt: number }>();
const hgncResolutionInFlight = new Map<string, Promise<HgncGeneResolution>>();
const HGNC_RESOLUTION_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

async function fetchHgncField(
  field: 'symbol' | 'prev_symbol' | 'alias_symbol',
  gene: string
): Promise<{ ok: boolean; docs: Array<{ symbol?: string; status?: string; ensembl_gene_id?: string }> }> {
  const url = `https://rest.genenames.org/fetch/${field}/${encodeURIComponent(gene)}`;
  const { controller, cleanup } = createScopedFetchAbort(10000);
  try {
    throwIfDeadlineExceeded();
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
    });
    cleanup();
    if (!resp.ok) return { ok: false, docs: [] };
    const parsed = (await resp.json()) as {
      response?: {
        numFound?: number;
        docs?: Array<{ symbol?: string; status?: string; ensembl_gene_id?: string }>;
      };
    };
    const docs = Array.isArray(parsed?.response?.docs) ? parsed.response.docs : [];
    return { ok: true, docs };
  } catch (err) {
    cleanup();
    if (err instanceof VariantTimeoutError || isDeadlineExceeded()) {
      throw new VariantTimeoutError();
    }
    return { ok: false, docs: [] };
  }
}

async function checkNcbiHumanGeneExists(gene: string): Promise<'found' | 'not_found' | 'unknown'> {
  const term = `${gene}[Gene Name] AND 9606[Taxonomy ID]`;
  const url = `${NCBI_BASE}/esearch.fcgi?db=gene&term=${encodeURIComponent(term)}&retmax=5&retmode=json`;
  const res = await safeJsonFetchWithStatus<{ esearchresult?: { count?: string; idlist?: string[] } }>(
    url,
    14000,
    2
  );
  if (res.transientError || !res.data?.esearchresult) {
    return 'unknown';
  }
  const count = Number.parseInt(res.data.esearchresult.count || '0', 10);
  if (Number.isFinite(count) && count > 0) return 'found';
  return 'not_found';
}

/**
 * Verifies a gene symbol against official HGNC (approved symbol, previous symbol, alias symbol)
 * and NCBI Human Gene. NEVER reports 'invalid' unless BOTH HGNC (all 3 endpoints) and NCBI Gene
 * explicitly returned HTTP 200 with zero matches.
 */
async function verifyAndResolveHgncGene(gene: string): Promise<HgncGeneResolution> {
  const key = gene.trim().toUpperCase();
  const cached = hgncResolutionCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < HGNC_RESOLUTION_TTL_MS) {
    return cached.data;
  }
  const inFlight = hgncResolutionInFlight.get(key);
  if (inFlight) return inFlight;

  const task = (async (): Promise<HgncGeneResolution> => {
    const pickBestDoc = (
      docs: Array<{ symbol?: string; status?: string; ensembl_gene_id?: string }>
    ) => {
      if (docs.length === 0) return null;
      return (
        docs.find((d) => d.status === 'Approved' && d.ensembl_gene_id) ??
        docs.find((d) => d.status === 'Approved') ??
        docs.find((d) => d.ensembl_gene_id) ??
        docs[0]
      );
    };

    const symRes = await fetchHgncField('symbol', key);
    const symDoc = pickBestDoc(symRes.docs);
    if (symDoc) {
      const out: HgncGeneResolution = {
        status: 'valid',
        approvedSymbol: symDoc.symbol || key,
        ensemblGeneId: symDoc.ensembl_gene_id,
        matchedVia: 'symbol',
      };
      hgncResolutionCache.set(key, { data: out, fetchedAt: Date.now() });
      return out;
    }

    const prevRes = await fetchHgncField('prev_symbol', key);
    const prevDoc = pickBestDoc(prevRes.docs);
    if (prevDoc) {
      const out: HgncGeneResolution = {
        status: 'valid',
        approvedSymbol: prevDoc.symbol || key,
        ensemblGeneId: prevDoc.ensembl_gene_id,
        matchedVia: 'prev_symbol',
      };
      hgncResolutionCache.set(key, { data: out, fetchedAt: Date.now() });
      return out;
    }

    const aliasRes = await fetchHgncField('alias_symbol', key);
    const aliasDoc = pickBestDoc(aliasRes.docs);
    if (aliasDoc) {
      const out: HgncGeneResolution = {
        status: 'valid',
        approvedSymbol: aliasDoc.symbol || key,
        ensemblGeneId: aliasDoc.ensembl_gene_id,
        matchedVia: 'alias_symbol',
      };
      hgncResolutionCache.set(key, { data: out, fetchedAt: Date.now() });
      return out;
    }

    const ncbiCheck = await checkNcbiHumanGeneExists(key);
    if (ncbiCheck === 'found') {
      const out: HgncGeneResolution = {
        status: 'valid',
        approvedSymbol: key,
        matchedVia: 'ncbi_gene',
      };
      hgncResolutionCache.set(key, { data: out, fetchedAt: Date.now() });
      return out;
    }

    // Only mark as definitively invalid when ALL authoritative checks returned clean HTTP 200 zero-match responses
    if (symRes.ok && prevRes.ok && aliasRes.ok && ncbiCheck === 'not_found') {
      const out: HgncGeneResolution = { status: 'invalid' };
      hgncResolutionCache.set(key, { data: out, fetchedAt: Date.now() });
      return out;
    }

    return { status: 'unknown' };
  })();

  hgncResolutionInFlight.set(key, task);
  try {
    return await task;
  } finally {
    hgncResolutionInFlight.delete(key);
  }
}

async function fetchGeneTranscriptCatalogUncached(gene: string): Promise<GeneTranscriptCatalog> {

  interface EnsemblLookup {
    id?: string;
    display_name?: string;
    seq_region_name?: string;
    start?: number;
    end?: number;
    strand?: number;
    Transcript?: Array<{
      id: string;
      is_canonical?: number;
      gencode_primary?: number;
      version?: number;
      biotype?: string;
      strand?: number;
      Exon?: Array<{ id?: string; start: number; end: number }>;
      Translation?: { start: number; end: number; length?: number };
    }>;
  }
  interface EnsemblManeOverlap {
    id?: string;
    Parent?: string;
    type?: string;
    refseq_match?: string;
  }

  const empty: GeneTranscriptCatalog = {
    gene,
    chromosome: '',
    strand: 1,
    genomicLengthBp: 0,
    maneSelect: '',
    manePlusClinical: [],
    canonicalRefseq: '',
    canonicalEnst: '',
    nonCanonicalEnsts: [],
    nonCanonicalRefseqs: [],
    nonCanonicalRefseqsLoaded: false,
    ncbiRefseqs: [],
    ncbiRefseqsLoaded: false,
    enstToRefseq: {},
    enstToRefseqs: {},
    refseqToEnstBase: {},
    allCodingGeometries: [],
    geometryByEnstBase: {},
  };

  try {
    const lookupUrl = `${ENSEMBL_BASE}/lookup/symbol/homo_sapiens/${encodeURIComponent(gene)}?expand=1;content-type=application/json`;
    let lookupRes = await safeJsonFetchWithStatus<EnsemblLookup>(lookupUrl, 26000, 3);
    let lookup = lookupRes.data;
    let resolvedApprovedSymbol: string | undefined;
    let hgncCheck: HgncGeneResolution | null = null;
    let hadAnyTransientError = lookupRes.transientError;

    // Fallback 1: Official HGNC symbol / previous symbol / alias symbol resolution -> Ensembl ID or approved symbol
    if (!lookup?.id && !lookupRes.transientError) {
      hgncCheck = await verifyAndResolveHgncGene(gene);
      if (hgncCheck.status === 'valid') {
        resolvedApprovedSymbol = hgncCheck.approvedSymbol;
        if (hgncCheck.ensemblGeneId) {
          const byIdUrl = `${ENSEMBL_BASE}/lookup/id/${encodeURIComponent(hgncCheck.ensemblGeneId)}?expand=1;content-type=application/json`;
          const byIdRes = await safeJsonFetchWithStatus<EnsemblLookup>(byIdUrl, 26000, 3);
          if (byIdRes.transientError) hadAnyTransientError = true;
          if (byIdRes.data?.id) {
            lookup = byIdRes.data;
            lookupRes = byIdRes;
          }
        }
        if (
          !lookup?.id &&
          hgncCheck.approvedSymbol &&
          hgncCheck.approvedSymbol.toUpperCase() !== gene.toUpperCase()
        ) {
          const altSymUrl = `${ENSEMBL_BASE}/lookup/symbol/homo_sapiens/${encodeURIComponent(hgncCheck.approvedSymbol)}?expand=1;content-type=application/json`;
          const altSymRes = await safeJsonFetchWithStatus<EnsemblLookup>(altSymUrl, 26000, 3);
          if (altSymRes.transientError) hadAnyTransientError = true;
          if (altSymRes.data?.id) {
            lookup = altSymRes.data;
            lookupRes = altSymRes;
          }
        }
      }

      // Fallback 2: Ensembl xrefs/symbol lookup (handles synonyms, mitochondrial genes, and non-primary display names)
      if (!lookup?.id && hgncCheck?.status !== 'invalid') {
        const xrefUrl = `${ENSEMBL_BASE}/xrefs/symbol/homo_sapiens/${encodeURIComponent(gene)}?content-type=application/json`;
        const xrefRes = await safeJsonFetchWithStatus<Array<{ id?: string; type?: string }>>(
          xrefUrl,
          20000,
          2
        );
        if (xrefRes.transientError) hadAnyTransientError = true;
        const ensgHit = Array.isArray(xrefRes.data)
          ? xrefRes.data.find((x) => x.type === 'gene' && x.id && /^ENSG\d+/i.test(x.id))
          : undefined;
        if (ensgHit?.id) {
          const byXrefIdUrl = `${ENSEMBL_BASE}/lookup/id/${encodeURIComponent(ensgHit.id)}?expand=1;content-type=application/json`;
          const byXrefIdRes = await safeJsonFetchWithStatus<EnsemblLookup>(byXrefIdUrl, 26000, 3);
          if (byXrefIdRes.transientError) hadAnyTransientError = true;
          if (byXrefIdRes.data?.id) {
            lookup = byXrefIdRes.data;
            lookupRes = byXrefIdRes;
          }
        }
      }
    }

    if (!lookup?.id) {
      if (hadAnyTransientError) {
        return {
          ...empty,
          resolvedApprovedSymbol,
          hgncVerifiedInvalid: false,
          failedReason: `Ensembl service temporarily rate-limited while looking up gene ${gene}`,
        };
      }
      if (hgncCheck?.status === 'invalid') {
        return {
          ...empty,
          hgncVerifiedInvalid: true,
          failedReason: `Confirmed invalid HGNC symbol: ${gene}`,
        };
      }
      return {
        ...empty,
        resolvedApprovedSymbol,
        hgncVerifiedInvalid: false,
        failedReason: `Ensembl transcript catalog unavailable for ${gene}`,
      };
    }

    let maneSelect = '';
    const manePlusClinical: string[] = [];
    const enstToRefseq: Record<string, string> = {};
    const enstToRefseqs: Record<string, string[]> = {};
    const refseqToEnstBase: Record<string, string> = {};

    const recordMapping = (enstId: string | undefined, nmAcc: string | undefined) => {
      if (!enstId || !nmAcc || !/^NM_/i.test(nmAcc)) return;
      const enstBase = parseTranscriptVersion(enstId).base;
      const cleanNm = nmAcc.replace(/^nm_/i, 'NM_');
      const nmBase = parseTranscriptVersion(cleanNm).base;
      if (!enstToRefseq[enstBase]) enstToRefseq[enstBase] = cleanNm;
      enstToRefseqs[enstBase] = Array.from(new Set([...(enstToRefseqs[enstBase] ?? []), cleanNm]));
      if (!refseqToEnstBase[nmBase]) refseqToEnstBase[nmBase] = enstBase;
    };

    const maneUrl = `${ENSEMBL_BASE}/overlap/id/${encodeURIComponent(lookup.id)}?feature=mane;content-type=application/json`;
    const maneRes = await safeJsonFetchWithStatus<EnsemblManeOverlap[]>(maneUrl, 22000, 3);
    const maneList = maneRes.data;
    if (Array.isArray(maneList)) {
      // Strictly filter to MANE features belonging to this gene (overlap/id also returns overlapping neighboring genes like NDE1 on MYH11)
      const ownManeList = maneList.filter((item) => !item.Parent || item.Parent === lookup.id);
      const select = ownManeList.find(
        (item) => item.type === 'MANE_Select' && item.refseq_match && /^N[MR]_/.test(item.refseq_match)
      );
      if (select?.refseq_match) {
        maneSelect = select.refseq_match;
        recordMapping(select.id, select.refseq_match);
      }
      for (const item of ownManeList) {
        if (item.type === 'MANE_Plus_Clinical' && item.refseq_match && /^N[MR]_/.test(item.refseq_match)) {
          manePlusClinical.push(item.refseq_match);
          recordMapping(item.id, item.refseq_match);
        }
      }
      if (!maneSelect) {
        const anyMane = ownManeList.find((item) => item.refseq_match && /^N[MR]_/.test(item.refseq_match));
        if (anyMane?.refseq_match) {
          maneSelect = anyMane.refseq_match;
          recordMapping(anyMane.id, anyMane.refseq_match);
        }
      }
    }

    // Sort MANE Plus Clinical newest version first
    manePlusClinical.sort(
      (a, b) => parseTranscriptVersion(b).version - parseTranscriptVersion(a).version
    );

    const transcripts = lookup.Transcript ?? [];
    const geneStrand = lookup.strand ?? 1;

    // Precompute exact exon-CDS boundaries for ALL protein-coding transcripts (zero extra network calls)
    const allCodingGeometries: TranscriptGeometry[] = [];
    const geometryByEnstBase: Record<string, TranscriptGeometry> = {};
    for (const tx of transcripts) {
      if (tx.biotype && tx.biotype !== 'protein_coding') continue;
      if (!tx.Translation || !Array.isArray(tx.Exon) || tx.Exon.length === 0) continue;
      const enstBase = parseTranscriptVersion(tx.id).base;
      const enstId = tx.version ? `${tx.id}.${tx.version}` : tx.id;
      const { boundaries, cdsLength } = computeTranscriptBoundaries(
        tx.Exon,
        tx.Translation,
        tx.strand ?? geneStrand
      );
      if (boundaries.length === 0) continue;
      const geom: TranscriptGeometry = {
        enstId,
        enstBase,
        isCanonical: tx.is_canonical === 1,
        cdsLength,
        boundaries,
      };
      allCodingGeometries.push(geom);
      geometryByEnstBase[enstBase] = geom;
    }

    const canonicalObj = transcripts.find((t) => t.is_canonical === 1) ?? transcripts[0];
    const canonicalEnst = canonicalObj
      ? canonicalObj.version
        ? `${canonicalObj.id}.${canonicalObj.version}`
        : canonicalObj.id
      : '';

    let canonicalRefseq = '';
    if (canonicalObj?.id) {
      const canBase = parseTranscriptVersion(canonicalObj.id).base;
      if (enstToRefseq[canBase]) {
        canonicalRefseq = enstToRefseq[canBase];
      } else {
        const fetchedList = await fetchRefSeqListForEnst(canonicalObj.id);
        for (const nm of fetchedList) {
          recordMapping(canonicalObj.id, nm);
        }
        canonicalRefseq = fetchedList[0] || '';
      }
    }

    const genomicLengthBp =
      typeof lookup.start === 'number' && typeof lookup.end === 'number' && lookup.end >= lookup.start
        ? lookup.end - lookup.start + 1
        : 0;

    // Non-canonical protein-coding transcripts, prioritized by gencode_primary & longest CDS (full-length curated isoforms first, no complex-gene cap)
    const nonCanonicalObjs = transcripts
      .filter((t) => t.id !== canonicalObj?.id && (t.biotype === 'protein_coding' || !t.biotype))
      .sort((a, b) => {
        const gpDiff = (b.gencode_primary ?? 0) - (a.gencode_primary ?? 0);
        if (gpDiff !== 0) return gpDiff;
        const lenA = geometryByEnstBase[parseTranscriptVersion(a.id).base]?.cdsLength ?? a.Translation?.length ?? 0;
        const lenB = geometryByEnstBase[parseTranscriptVersion(b.id).base]?.cdsLength ?? b.Translation?.length ?? 0;
        if (lenB !== lenA) return lenB - lenA;
        return (b.version ?? 0) - (a.version ?? 0);
      });

    const nonCanonicalEnsts = nonCanonicalObjs.map((t) => (t.version ? `${t.id}.${t.version}` : t.id));

    const catalog: GeneTranscriptCatalog = {
      gene,
      chromosome: lookup.seq_region_name || '',
      strand: geneStrand === -1 ? -1 : 1,
      genomicLengthBp,
      maneSelect,
      manePlusClinical,
      canonicalRefseq,
      canonicalEnst,
      nonCanonicalEnsts,
      nonCanonicalRefseqs: [],
      nonCanonicalRefseqsLoaded: nonCanonicalEnsts.length === 0,
      ncbiRefseqs: [],
      ncbiRefseqsLoaded: false,
      enstToRefseq,
      enstToRefseqs,
      refseqToEnstBase,
      allCodingGeometries,
      geometryByEnstBase,
      resolvedApprovedSymbol: resolvedApprovedSymbol || lookup.display_name,
      hgncVerifiedInvalid: false,
      failedReason:
        !maneSelect && !canonicalRefseq
          ? `No MANE Select RefSeq transcript available for ${gene}`
          : undefined,
    };

    if (!maneRes.transientError && (maneList !== null || maneSelect)) {
      geneCatalogCache.set(gene, { data: catalog, fetchedAt: Date.now() });
    }
    return catalog;
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Ensembl network or service failure';
    return { ...empty, failedReason: reason };
  }
}

// Lazily resolve all NM_ RefSeq equivalents for non-canonical Ensembl transcripts using bounded concurrency & local cache first
async function populateNonCanonicalRefseqs(
  catalog: GeneTranscriptCatalog,
  options?: { minCdsLength?: number; maxEnsts?: number }
): Promise<void> {
  if (catalog.nonCanonicalRefseqsLoaded) return;

  const seenNmBases = new Set<string>(
    [catalog.maneSelect, ...catalog.manePlusClinical, catalog.canonicalRefseq, ...catalog.nonCanonicalRefseqs]
      .filter(Boolean)
      .map((acc) => parseTranscriptVersion(acc).base)
  );

  // Filter in-memory by minimum required CDS length before making HTTP xref requests
  let targetEnsts = catalog.nonCanonicalEnsts;
  const minCds = options?.minCdsLength ?? 0;
  if (minCds > 0) {
    const compatible = targetEnsts.filter((enst) => {
      const geom = catalog.geometryByEnstBase[parseTranscriptVersion(enst).base];
      return !geom || geom.cdsLength >= minCds;
    });
    if (compatible.length > 0) {
      targetEnsts = compatible;
    }
  }
  const capped = options?.maxEnsts ? targetEnsts.slice(0, options.maxEnsts) : targetEnsts;

  const resolvedGroups = await mapWithConcurrency(capped, 3, async (enst) => {
    const base = parseTranscriptVersion(enst).base;
    const list =
      catalog.enstToRefseqs[base]?.length > 0
        ? catalog.enstToRefseqs[base]
        : await fetchRefSeqListForEnst(base);
    return { base, list };
  });

  for (const { base, list } of resolvedGroups) {
    if (list.length > 0) {
      registerEnstRefseqMapping(catalog, base, list);
      for (const resolved of list) {
        const nmBase = parseTranscriptVersion(resolved).base;
        if (!seenNmBases.has(nmBase)) {
          seenNmBases.add(nmBase);
          catalog.nonCanonicalRefseqs.push(resolved);
        }
      }
    }
  }
  if (!options?.maxEnsts && minCds === 0) {
    catalog.nonCanonicalRefseqsLoaded = true;
  }
}

// Lazily fetch the complete list of curated NCBI RefSeq NM_ transcripts for a gene (used only when Tier 1 & Ensembl xrefs fail)
async function populateNcbiRefseqsForGene(
  catalog: GeneTranscriptCatalog,
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<void> {
  if (catalog.ncbiRefseqsLoaded) return;
  try {
    const term = `${catalog.gene}[Gene Name] AND Homo sapiens[Organism] AND srcdb_refseq[PROP] AND biomol_mrna[PROP]`;
    const searchUrl = `${NCBI_BASE}/esearch.fcgi?db=nuccore&retmode=json&retmax=50&term=${encodeURIComponent(term)}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
    const searchResp = await throttledNcbiFetch(searchUrl, delayMs, useNcbiApiKey, requestApiKey);
    if (!searchResp.ok) return;
    const searchData = (await searchResp.json()) as { esearchresult?: { idlist?: string[] } };
    const ids = searchData.esearchresult?.idlist ?? [];
    if (ids.length === 0) {
      catalog.ncbiRefseqsLoaded = true;
      return;
    }

    const summaryUrl = `${NCBI_BASE}/esummary.fcgi?db=nuccore&retmode=json&id=${encodeURIComponent(ids.join(','))}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
    const summaryResp = await throttledNcbiFetch(summaryUrl, delayMs, useNcbiApiKey, requestApiKey);
    if (!summaryResp.ok) return;
    const summaryData = (await summaryResp.json()) as {
      result?: Record<string, { accessionversion?: string } | string[]>;
    };
    const resultMap = summaryData.result ?? {};
    const found: string[] = [];
    const seenBases = new Set<string>();
    for (const id of ids) {
      const rec = resultMap[id];
      if (!rec || Array.isArray(rec)) continue;
      const acc = (rec.accessionversion || '').trim();
      if (!/^NM_\d+/i.test(acc)) continue;
      const clean = acc.replace(/^nm_/i, 'NM_');
      const base = parseTranscriptVersion(clean).base;
      if (!seenBases.has(base)) {
        seenBases.add(base);
        found.push(clean);
      }
    }
    catalog.ncbiRefseqs = found;
    catalog.ncbiRefseqsLoaded = true;
  } catch {
    // Fault-tolerant fallback
  }
}

// Rational transcript priority:
// 1. MANE Select (newest version -> older versions)
// 2. MANE Plus Clinical (newest -> older)
// 3. Canonical Ensembl/RefSeq (newest -> older)
// 4. Non-canonical transcripts (newest -> older)
function scoreTranscriptCandidate(
  acc: string,
  catalog: GeneTranscriptCatalog
): { score: number; source: TranscriptSource } {
  const { base, version } = parseTranscriptVersion(acc);
  const maneBase = catalog.maneSelect ? parseTranscriptVersion(catalog.maneSelect).base : '';
  const maneVer = catalog.maneSelect ? parseTranscriptVersion(catalog.maneSelect).version : 0;

  if (maneBase && base === maneBase) {
    if (version >= maneVer || version === 0) {
      return { score: 4000 + version, source: 'MANE Select (Ensembl)' };
    }
    return { score: 3500 + version, source: 'MANE Select (versión previa)' };
  }

  const mpcMatch = catalog.manePlusClinical.find((m) => parseTranscriptVersion(m).base === base);
  if (mpcMatch) {
    return { score: 3000 + version, source: 'MANE Plus Clinical' };
  }

  const canRefBase = catalog.canonicalRefseq ? parseTranscriptVersion(catalog.canonicalRefseq).base : '';
  const canEnstBase = catalog.canonicalEnst ? parseTranscriptVersion(catalog.canonicalEnst).base : '';
  if ((canRefBase && base === canRefBase) || (canEnstBase && base === canEnstBase)) {
    return { score: 2000 + version, source: 'Canónico (Ensembl/RefSeq)' };
  }

  if (!maneBase && !canRefBase && !canEnstBase && catalog.manePlusClinical.length === 0) {
    return { score: 1500 + version, source: 'ClinVar RefSeq' };
  }

  return { score: 1000 + version, source: 'No canónico' };
}

// Resolve latest MANE Select RefSeq transcript from Ensembl REST API (fault-tolerant: never throws)
async function resolveManeSelectTranscript(gene: string): Promise<{
  transcript: string;
  source: TranscriptSource;
  hgncVerifiedInvalid?: boolean;
  failedReason?: string;
}> {
  const catalog = await getGeneTranscriptCatalog(gene);
  if (catalog.maneSelect) {
    return { transcript: catalog.maneSelect, source: 'MANE Select (Ensembl)', hgncVerifiedInvalid: false };
  }
  if (catalog.canonicalRefseq) {
    return { transcript: catalog.canonicalRefseq, source: 'Canónico (Ensembl/RefSeq)', hgncVerifiedInvalid: false };
  }
  return {
    transcript: '',
    source: 'No resuelto',
    hgncVerifiedInvalid: catalog.hgncVerifiedInvalid,
    failedReason: catalog.failedReason || `No MANE Select RefSeq transcript available for ${gene}`,
  };
}

interface VepGenomicResolution {
  chr: string;
  pos: number;
  ref: string;
  alt: string;
  genomeBuild: GenomeBuild;
  consequence: string;
  impact: string;
  spliceAiMax: number | null;
  caddPhred: number | null;
  alphaMissense: number | null;
  transcriptUsed: string;
  geneSymbol: string;
}

// Convert Ensembl VEP transcript-strand alleles to GRCh38 forward (+) strand when hit.strand === -1
function reverseComplementAllele(allele: string): string {
  if (!allele || allele === '-') return allele;
  const comp: Record<string, string> = { A: 'T', T: 'A', C: 'G', G: 'C', N: 'N' };
  let out = '';
  for (let i = allele.length - 1; i >= 0; i--) {
    const ch = allele[i].toUpperCase();
    out += comp[ch] ?? ch;
  }
  return out;
}

function normalizeVepGenomicAlleles(
  alleleString: string,
  strand?: number
): { ref: string; alt: string } {
  const parts = alleleString.split('/');
  const rawRef = parts[0] || '-';
  const rawAlt = parts[1] || '-';
  if (strand === -1) {
    return {
      ref: reverseComplementAllele(rawRef),
      alt: reverseComplementAllele(rawAlt),
    };
  }
  return { ref: rawRef, alt: rawAlt };
}

// Trim redundant common prefix/suffix bases from multi-base VCF alleles (delins/MNV) while
// preserving the standard 1-bp VCF anchor on pure deletions and pure insertions.
function minimizeVcfAlleles(
  pos: number,
  ref: string,
  alt: string
): { pos: number; ref: string; alt: string } {
  let p = pos;
  let r = ref.toUpperCase();
  let a = alt.toUpperCase();
  if (!/^[ACGTN]+$/.test(r) || !/^[ACGTN]+$/.test(a) || r === a) {
    return { pos: p, ref: r, alt: a };
  }
  while (r.length > 1 && a.length > 1 && r[r.length - 1] === a[a.length - 1]) {
    r = r.slice(0, -1);
    a = a.slice(0, -1);
  }
  while (r.length > 1 && a.length > 1 && r[0] === a[0]) {
    r = r.slice(1);
    a = a.slice(1);
    p += 1;
  }
  return { pos: p, ref: r, alt: a };
}

function parseVepVcfCoords(hit: {
  seq_region_name?: string;
  start?: number;
  strand?: number;
  allele_string?: string;
  vcf_string?: string;
}): { chr: string; pos: number; ref: string; alt: string } | null {
  if (typeof hit.vcf_string === 'string') {
    const m = hit.vcf_string.trim().match(/^([^-]+)-(\d+)-([ACGTN]+)-([ACGTN]+)$/i);
    if (m) {
      const min = minimizeVcfAlleles(Number(m[2]), m[3], m[4]);
      return {
        chr: m[1].replace(/^chr/i, ''),
        pos: min.pos,
        ref: min.ref,
        alt: min.alt,
      };
    }
  }
  if (!hit.seq_region_name || !hit.start || !hit.allele_string) return null;
  const { ref, alt } = normalizeVepGenomicAlleles(hit.allele_string, hit.strand);
  const min = minimizeVcfAlleles(hit.start, ref, alt);
  return {
    chr: String(hit.seq_region_name).replace(/^chr/i, ''),
    pos: min.pos,
    ref: min.ref,
    alt: min.alt,
  };
}

const VEP_MEM_CACHE_TTL_MS = 30 * 60 * 1000;
const vepHgvsMemCache = new Map<string, { data: VepGenomicResolution; fetchedAt: number }>();

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.size >= maxEntries) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  map.set(key, value);
}

async function resolveWithEnsemblVep(
  gene: string,
  transcript: string,
  normalizedHgvs: string,
  options?: {
    includePredictors?: boolean;
    includeSpliceAi?: boolean;
    genomeBuild?: GenomeBuild;
    strictTranscript?: boolean;
  }
): Promise<VepGenomicResolution | null> {
  const genomeBuild: GenomeBuild = options?.genomeBuild === 'GRCh38' ? 'GRCh38' : 'GRCh37';
  const ensemblHost = genomeBuild === 'GRCh37' ? ENSEMBL_GRCH37_BASE : ENSEMBL_BASE;
  const primaryQuery = transcript ? `${transcript}:${normalizedHgvs}` : `${gene}:${normalizedHgvs}`;
  const includePredictors = options?.includePredictors === true;
  const includeSpliceAi = includePredictors && options?.includeSpliceAi === true;
  const memKey = `${genomeBuild}|${primaryQuery.toUpperCase()}|${options?.strictTranscript ? '1' : '0'}|${includePredictors ? '1' : '0'}|${includeSpliceAi ? '1' : '0'}`;
  const cachedVep = vepHgvsMemCache.get(memKey);
  if (cachedVep && Date.now() - cachedVep.fetchedAt < VEP_MEM_CACHE_TTL_MS) {
    return cachedVep.data;
  }

  // GRCh37 Ensembl REST supports CADD=1 and vcf_string=1; AlphaMissense & SpliceAI plugins are GRCh38-only
  const predictorParams = includePredictors
    ? genomeBuild === 'GRCh38'
      ? `&CADD=1&AlphaMissense=1${includeSpliceAi ? '&SpliceAI=1' : ''}`
      : '&CADD=1'
    : '';
  const refseqParam = transcript && /^N[MR]_/i.test(transcript) ? '&refseq=1' : '';
  const maneParam = genomeBuild === 'GRCh38' ? '&mane=1' : '';

  interface VepResponseItem {
    seq_region_name?: string;
    start?: number;
    end?: number;
    strand?: number;
    allele_string?: string;
    vcf_string?: string;
    most_severe_consequence?: string;
    transcript_consequences?: Array<{
      gene_symbol?: string;
      transcript_id?: string;
      mane_select?: string;
      canonical?: number;
      hgvsc?: string;
      consequence_terms?: string[];
      impact?: string;
      cadd_phred?: number;
      alphamissense?: { am_pathogenicity?: number };
      spliceai?: {
        DS_AG?: number;
        DS_AL?: number;
        DS_DG?: number;
        DS_DL?: number;
      };
    }>;
  }

  const inputIsIntronic = parseIntronicAnchor(normalizedHgvs) !== null || isAnyIntronicHgvs(normalizedHgvs);
  const targetBase = transcript ? parseTranscriptVersion(transcript).base : '';
  const urls = [
    `${ensemblHost}/vep/human/hgvs/${encodeURIComponent(primaryQuery)}?content-type=application/json&hgvs=1&canonical=1${maneParam}&vcf_string=1${refseqParam}${predictorParams}`,
  ];
  // Never fall back to a versionless NM_xxx:c.yyy query on GRCh37: older RefSeq versions can have shifted ATG/exons.
  // When an exact RefSeq version is absent on GRCh37, annotateVariant maps it strictly on GRCh38 and lifts over with reference verification.
  if (transcript && !options?.strictTranscript) {
    urls.push(
      `${ensemblHost}/vep/human/hgvs/${encodeURIComponent(`${gene}:${normalizedHgvs}`)}?content-type=application/json&hgvs=1&canonical=1${maneParam}&vcf_string=1${refseqParam}${predictorParams}`
    );
  }

  for (const url of urls) {
    const data = await safeJsonFetch<VepResponseItem[]>(url, includePredictors ? 26000 : 22000);
    if (!Array.isArray(data) || data.length === 0) continue;

    const hit = data[0];
    const coords = parseVepVcfCoords(hit);
    if (!coords) continue;

    const tcs = hit.transcript_consequences ?? [];
    const matchedTc =
      (targetBase
        ? tcs.find(
            (tc) =>
              (tc.transcript_id && parseTranscriptVersion(tc.transcript_id).base === targetBase) ||
              (tc.mane_select && parseTranscriptVersion(tc.mane_select).base === targetBase)
          )
        : undefined) ??
      tcs.find((tc) => tc.gene_symbol?.toUpperCase() === gene && tc.mane_select) ??
      tcs.find((tc) => tc.gene_symbol?.toUpperCase() === gene && tc.canonical === 1) ??
      tcs.find((tc) => tc.gene_symbol?.toUpperCase() === gene) ??
      tcs[0];

    // Guard against Ensembl VEP silently collapsing an intronic offset (e.g. c.223+1G>A on a transcript where c.223
    // is mid-exon) into an exonic coding coordinate (c.224G>A, missense_variant).
    if (inputIsIntronic && matchedTc) {
      if (matchedTc.hgvsc) {
        const afterColon = matchedTc.hgvsc.includes(':')
          ? matchedTc.hgvsc.split(':').slice(1).join(':')
          : matchedTc.hgvsc;
        if (!/^c\.[-*]?\d+[+-]\d+/i.test(afterColon) && !/_\d+[+-]\d+/i.test(afterColon)) {
          continue;
        }
      } else if (
        matchedTc.consequence_terms &&
        matchedTc.consequence_terms.length > 0 &&
        !matchedTc.consequence_terms.some((t) => /splice|intron|utr|non_coding/i.test(t))
      ) {
        continue;
      }
    }

    let spliceAiMax: number | null = null;
    if (includeSpliceAi && matchedTc?.spliceai) {
      const vals = [
        matchedTc.spliceai.DS_AG,
        matchedTc.spliceai.DS_AL,
        matchedTc.spliceai.DS_DG,
        matchedTc.spliceai.DS_DL,
      ].filter((v): v is number => typeof v === 'number' && !Number.isNaN(v));
      if (vals.length > 0) spliceAiMax = Math.max(...vals);
    }

    // For intronic +/- variants on GRCh37, supplement SpliceAI delta from GRCh38 VEP while keeping GRCh37 coordinates
    if (includeSpliceAi && genomeBuild === 'GRCh37' && spliceAiMax === null) {
      const spliceUrl = `${ENSEMBL_BASE}/vep/human/hgvs/${encodeURIComponent(primaryQuery)}?content-type=application/json&canonical=1&mane=1${refseqParam}&SpliceAI=1`;
      const spliceData = await safeJsonFetch<VepResponseItem[]>(spliceUrl, 22000);
      const sTcs = spliceData?.[0]?.transcript_consequences ?? [];
      const sTc =
        (targetBase
          ? sTcs.find(
              (tc) =>
                (tc.transcript_id && parseTranscriptVersion(tc.transcript_id).base === targetBase) ||
                (tc.mane_select && parseTranscriptVersion(tc.mane_select).base === targetBase)
            )
          : undefined) ??
        sTcs.find((tc) => tc.gene_symbol?.toUpperCase() === gene && tc.mane_select) ??
        sTcs.find((tc) => tc.gene_symbol?.toUpperCase() === gene && tc.canonical === 1) ??
        sTcs[0];
      if (sTc?.spliceai) {
        const vals = [sTc.spliceai.DS_AG, sTc.spliceai.DS_AL, sTc.spliceai.DS_DG, sTc.spliceai.DS_DL].filter(
          (v): v is number => typeof v === 'number' && !Number.isNaN(v)
        );
        if (vals.length > 0) spliceAiMax = Math.max(...vals);
      }
    }

    const resolvedVepNm =
      (/^NM_/i.test(transcript) ? transcript.replace(/^nm_/i, 'NM_') : '') ||
      (matchedTc?.transcript_id && /^NM_/i.test(matchedTc.transcript_id)
        ? matchedTc.transcript_id.replace(/^nm_/i, 'NM_')
        : '') ||
      (matchedTc?.mane_select && /^NM_/i.test(matchedTc.mane_select) ? matchedTc.mane_select : '') ||
      (matchedTc?.transcript_id ? await ensureRefSeqNm(matchedTc.transcript_id) : '') ||
      (transcript ? await ensureRefSeqNm(transcript) : '');

    const resolved: VepGenomicResolution = {
      chr: coords.chr,
      pos: coords.pos,
      ref: coords.ref,
      alt: coords.alt,
      genomeBuild,
      consequence: matchedTc?.consequence_terms?.[0] || hit.most_severe_consequence || 'unknown',
      impact: matchedTc?.impact || 'MODIFIER',
      spliceAiMax,
      caddPhred: typeof matchedTc?.cadd_phred === 'number' ? matchedTc.cadd_phred : null,
      alphaMissense:
        typeof matchedTc?.alphamissense?.am_pathogenicity === 'number'
          ? matchedTc.alphamissense.am_pathogenicity
          : null,
      transcriptUsed: resolvedVepNm,
      geneSymbol: matchedTc?.gene_symbol || gene,
    };
    setBoundedMapEntry(vepHgvsMemCache, memKey, { data: resolved, fetchedAt: Date.now() }, 2000);
    return resolved;
  }
  return null;
}

function formatGenomicCoordinate(
  chr?: string | null,
  pos?: number | string | null,
  ref?: string | null,
  alt?: string | null,
  stop?: number | string | null
): string | undefined {
  if (!chr || pos === undefined || pos === null || pos === '') return undefined;
  const cleanChr = String(chr).trim().replace(/^chr/i, '').toUpperCase();
  const normChr = cleanChr === 'M' ? 'MT' : cleanChr;
  if (!/^(?:[1-9]|1[0-9]|2[0-2]|X|Y|MT)$/.test(normChr)) return undefined;
  const posNum = typeof pos === 'number' ? pos : Number.parseInt(String(pos).trim(), 10);
  if (!Number.isFinite(posNum) || posNum <= 0) return undefined;

  const cleanRef = (ref || '').trim().toUpperCase();
  const cleanAlt = (alt || '').trim().toUpperCase();
  if (/^[ACGTN]+$/.test(cleanRef) && /^[ACGTN]+$/.test(cleanAlt)) {
    const min = minimizeVcfAlleles(posNum, cleanRef, cleanAlt);
    return `chr${normChr}-${min.pos}-${min.ref}-${min.alt}`;
  }
  const stopNum =
    stop !== undefined && stop !== null && stop !== ''
      ? typeof stop === 'number'
        ? stop
        : Number.parseInt(String(stop).trim(), 10)
      : NaN;
  if (Number.isFinite(stopNum) && stopNum > posNum) {
    return `chr${normChr}:${posNum}-${stopNum}`;
  }
  return `chr${normChr}:${posNum}`;
}

function parseFormattedVcfCoord(
  coord?: string
): { chr: string; pos: number; ref: string; alt: string } | null {
  if (!coord) return null;
  const m = coord.trim().match(/^chr([1-9]|1[0-9]|2[0-2]|X|Y|MT)-(\d+)-([ACGTN]+)-([ACGTN]+)$/i);
  if (!m) return null;
  const pos = Number.parseInt(m[2], 10);
  if (!Number.isFinite(pos) || pos <= 0) return null;
  return {
    chr: m[1].toUpperCase(),
    pos,
    ref: m[3].toUpperCase(),
    alt: m[4].toUpperCase(),
  };
}

// Official Ensembl bidirectional GRCh38 <-> GRCh37 coordinate liftover with strict target reference-base verification.
async function liftoverVepCoords(
  vep: VepGenomicResolution,
  targetBuild: GenomeBuild
): Promise<VepGenomicResolution | null> {
  if (vep.genomeBuild === targetBuild) return vep;
  const sourceBuild = vep.genomeBuild;
  const cleanChr = String(vep.chr).replace(/^chr/i, '').toUpperCase();
  const ref = vep.ref.toUpperCase();
  const alt = vep.alt.toUpperCase();
  if (!cleanChr || !Number.isFinite(vep.pos) || vep.pos <= 0) return null;
  if (!/^[ACGTN]+$/.test(ref) || !/^[ACGTN]+$/.test(alt)) return null;

  const span = Math.max(1, ref.length);
  const endPos = vep.pos + span - 1;
  const mapUrl = `${ENSEMBL_BASE}/map/human/${sourceBuild}/${encodeURIComponent(cleanChr)}:${vep.pos}..${endPos}:1/${targetBuild}?content-type=application/json`;

  interface EnsemblMapResp {
    mappings?: Array<{
      mapped?: {
        assembly?: string;
        coord_system?: string;
        seq_region_name?: string;
        start?: number;
        end?: number;
        strand?: number;
      };
    }>;
  }

  const mapData = await safeJsonFetch<EnsemblMapResp>(mapUrl, 16000);
  const mappings = mapData?.mappings ?? [];
  if (mappings.length !== 1) return null;
  const mapped = mappings[0]?.mapped;
  if (
    !mapped ||
    mapped.assembly !== targetBuild ||
    mapped.coord_system !== 'chromosome' ||
    mapped.strand !== 1 ||
    typeof mapped.start !== 'number' ||
    typeof mapped.end !== 'number'
  ) {
    return null;
  }
  const mappedChr = String(mapped.seq_region_name || '').replace(/^chr/i, '').toUpperCase();
  if (mappedChr !== cleanChr) return null;
  if (mapped.end - mapped.start !== span - 1) return null;

  // Verify the exact target-assembly reference nucleotide(s) match vep.ref before accepting lifted-over coordinates
  const targetHost = targetBuild === 'GRCh37' ? ENSEMBL_GRCH37_BASE : ENSEMBL_BASE;
  const seqUrl = `${targetHost}/sequence/region/human/${encodeURIComponent(cleanChr)}:${mapped.start}..${mapped.end}:1?content-type=application/json`;
  const seqData = await safeJsonFetch<{ seq?: string }>(seqUrl, 16000);
  const observedRef = (seqData?.seq || '').trim().toUpperCase();
  if (!observedRef || observedRef !== ref) return null;

  return {
    ...vep,
    chr: cleanChr,
    pos: mapped.start,
    ref,
    alt,
    genomeBuild: targetBuild,
  };
}

async function liftoverGrch38ToGrch37(
  vep38: VepGenomicResolution
): Promise<VepGenomicResolution | null> {
  return liftoverVepCoords(vep38, 'GRCh37');
}

function truncateAtWordBoundary(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen - 1);
  // Prefer ending at a complete sentence boundary when within the last 40% of the window
  const minSentenceCut = Math.floor(maxLen * 0.6);
  const lastPeriod = slice.lastIndexOf('. ');
  if (lastPeriod >= minSentenceCut) {
    return slice.slice(0, lastPeriod + 1).trim();
  }
  const minWordCut = Math.floor(maxLen * 0.5);
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace >= minWordCut) {
    return `${slice.slice(0, lastSpace).replace(/[,;:\-–]+$/, '').trim()}...`;
  }
  return `${clean.slice(0, maxLen - 3).trim()}...`;
}

function classifyVerdictEn(rawEn: string): { category: VerdictCategory; labelEs: string } {
  const lower = rawEn.toLowerCase().trim();
  const appendQualifiersEs = (base: string): string => {
    let out = base;
    if (/low\s+penetrance/.test(lower)) out += ' (baja penetrancia)';
    if (/drug\s+response/.test(lower)) out += ' + respuesta a fármacos';
    if (/risk\s+factor/.test(lower)) out += ' + factor de riesgo';
    return out;
  };

  if (lower.includes('conflicting')) {
    return { category: 'conflicting', labelEs: 'Interpretación conflictiva' };
  }
  if (lower.includes('uncertain significance') || lower === 'vus') {
    return { category: 'vus', labelEs: appendQualifiersEs('Significado incierto (VUS)') };
  }
  if (lower.includes('pathogenic/likely pathogenic')) {
    return { category: 'pathogenic', labelEs: appendQualifiersEs('Patogénica / Prob. patogénica') };
  }
  if (lower.includes('likely pathogenic')) {
    return { category: 'likely_pathogenic', labelEs: appendQualifiersEs('Probablemente patogénica') };
  }
  if (lower.includes('pathogenic') && !lower.includes('benign')) {
    return { category: 'pathogenic', labelEs: appendQualifiersEs('Patogénica') };
  }
  if (lower.includes('benign/likely benign')) {
    return { category: 'benign', labelEs: appendQualifiersEs('Benigna / Prob. benigna') };
  }
  if (lower.includes('likely benign')) {
    return { category: 'likely_benign', labelEs: appendQualifiersEs('Probablemente benigna') };
  }
  if (lower.includes('benign')) {
    return { category: 'benign', labelEs: appendQualifiersEs('Benigna') };
  }

  // Non-5-tier ClinVar classifications translated and normalized consistently
  if (/^not\s+provided$|^no\s+classification\s+provided$/.test(lower)) {
    return { category: 'other', labelEs: 'No proporcionada' };
  }
  if (lower.includes('drug response')) {
    return { category: 'other', labelEs: 'Respuesta a fármacos' };
  }
  if (lower.includes('established risk allele')) {
    return { category: 'other', labelEs: 'Alelo de riesgo establecido' };
  }
  if (lower.includes('likely risk allele')) {
    return { category: 'other', labelEs: 'Probable alelo de riesgo' };
  }
  if (lower.includes('uncertain risk allele')) {
    return { category: 'other', labelEs: 'Alelo de riesgo incierto' };
  }
  if (lower.includes('risk factor')) {
    return { category: 'other', labelEs: 'Factor de riesgo' };
  }
  if (lower.includes('protective')) {
    return { category: 'other', labelEs: 'Protectora' };
  }
  if (lower.includes('association')) {
    return { category: 'other', labelEs: 'Asociación' };
  }
  if (lower === 'affects') {
    return { category: 'other', labelEs: 'Efecto funcional' };
  }
  if (lower === 'other') {
    return { category: 'other', labelEs: 'Otra clasificación' };
  }
  return { category: 'other', labelEs: rawEn || 'Otros' };
}

function mapReviewStatus(reviewStatusEn: string): { stars: number; labelEs: string } {
  const s = reviewStatusEn.toLowerCase().trim();
  if (s.includes('practice guideline')) {
    return { stars: 4, labelEs: '★★★★ Guía práctica clínica (4/4)' };
  }
  if (s.includes('reviewed by expert panel')) {
    return { stars: 3, labelEs: '★★★ Revisado por panel de expertos (3/4)' };
  }
  if (s.includes('multiple submitters, no conflicts')) {
    return { stars: 2, labelEs: '★★ Múltiples remitentes, sin conflicto (2/4)' };
  }
  if (s.includes('conflicting classifications') || s.includes('conflicting interpretations')) {
    return { stars: 1, labelEs: '★ Criterios proporcionados, conflicto entre remitentes (1/4)' };
  }
  if (s.includes('single submitter')) {
    return { stars: 1, labelEs: '★ Criterios proporcionados, un remitente (1/4)' };
  }
  if (s.includes('no assertion criteria')) {
    return { stars: 0, labelEs: '☆ Sin criterios de aserción (0/4)' };
  }
  if (s.includes('no classification provided') || s.includes('no interpretation')) {
    return { stars: 0, labelEs: '☆ Sin clasificación proporcionada (0/4)' };
  }
  return { stars: 0, labelEs: reviewStatusEn || 'Sin especificar' };
}

function extractText(node: unknown): string {
  if (typeof node === 'string') return node.trim();
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) {
    return node.map(extractText).filter(Boolean).join(' ').trim();
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if ('#text' in obj) return extractText(obj['#text']);
    if ('Description' in obj) return extractText(obj['Description']);
  }
  return '';
}

interface ClinVarSummaryRecord {
  uid: string;
  accession?: string;
  obj_type?: string;
  title?: string;
  protein_change?: string;
  germline_classification?: {
    description?: string;
    last_evaluated?: string;
    review_status?: string;
  };
  clinical_significance?: {
    description?: string;
    last_evaluated?: string;
    review_status?: string;
  };
  variation_set?: Array<{
    variation_name?: string;
    cdna_change?: string;
    canonical_spdi?: string;
    aliases?: string[];
    variation_loc?: Array<{
      assembly_name?: string;
      chr?: string;
      start?: string;
      stop?: string;
      ref?: string;
      alt?: string;
    }>;
  }>;
  genes?: Array<{ symbol?: string }>;
}

// Reject ClinVar haplotype / compound-heterozygote / diplotype records (e.g. c.[varA;varB])
// so a multi-variant cis-haplotype classification is NEVER assigned to an individual variant.
function isCompoundOrHaplotypeClinVarRecord(rec: ClinVarSummaryRecord): boolean {
  const vsCount = rec.variation_set?.length ?? 0;
  if (vsCount > 1) return true;

  const objType = (rec.obj_type || '').toLowerCase();
  if (
    objType.includes('haplotype') ||
    objType.includes('compound') ||
    objType.includes('diplotype') ||
    objType.includes('genotype') ||
    objType.includes('phase unknown')
  ) {
    return true;
  }

  const title = (rec.title || '').trim();
  const varName = (rec.variation_set?.[0]?.variation_name || '').trim();
  for (const label of [title, varName]) {
    if (!label) continue;
    if (/\[[^\]\n]*;[^\]\n]*\]/.test(label)) return true;
    if (/\b(?:haplotype|compound heterozygote|diplotype)\b/i.test(label)) return true;
    // Two distinct HGVS expressions joined by " and " or "; "
    if (/:[cnmg]\.[^\s]+.*\s+and\s+.*:[cnmg]\./i.test(label)) return true;
    if (/:[cnmg]\.[^\s]+.*;\s*(?:NM_|NR_|NC_|[cnmg]\.)/i.test(label)) return true;
  }
  return false;
}

function extractAllRefSeqBasesFromTexts(texts: string[]): Set<string> {
  const bases = new Set<string>();
  for (const txt of texts) {
    if (!txt) continue;
    for (const m of txt.matchAll(/\b(N[MR]_\d+)(?:\.\d+)?\b/gi)) {
      bases.add(m[1].toUpperCase());
    }
  }
  return bases;
}

function isCyclicRotation(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return (a + a).includes(b);
}

// Verify two indels represent the EXACT same inserted or deleted sequence motif (allowing cyclic
// rotation for 5'-vs-3' tandem-repeat normalization, e.g. AAG/AGA/GAA, while strictly rejecting
// unrelated indels of the same length such as insG vs insA or delATG vs delCCC).
function areEquivalentRepeatIndels(
  vepDel: string,
  vepIns: string,
  spdiDelRaw: string,
  spdiInsRaw: string
): boolean {
  const vDel = vepDel.toUpperCase();
  const vIns = vepIns.toUpperCase();
  // Trim common prefix/suffix from SPDI alleles (ClinVar SPDI over-reports the full repeat tract)
  let sDel = spdiDelRaw.toUpperCase();
  let sIns = spdiInsRaw.toUpperCase();
  while (sDel.length > 0 && sIns.length > 0 && sDel[sDel.length - 1] === sIns[sIns.length - 1]) {
    sDel = sDel.slice(0, -1);
    sIns = sIns.slice(0, -1);
  }
  while (sDel.length > 0 && sIns.length > 0 && sDel[0] === sIns[0]) {
    sDel = sDel.slice(1);
    sIns = sIns.slice(1);
  }

  // Exact minimal allele match
  if (vDel === sDel && vIns === sIns) return true;

  // Pure deletion repeat-shift equivalence
  if (vIns === '' && sIns === '' && vDel.length > 0 && vDel.length === sDel.length) {
    return isCyclicRotation(vDel, sDel);
  }
  // Pure insertion repeat-shift equivalence
  if (vDel === '' && sDel === '' && vIns.length > 0 && vIns.length === sIns.length) {
    return isCyclicRotation(vIns, sIns);
  }
  return false;
}

function matchesClinVarGenomicVepAllele(
  rec: ClinVarSummaryRecord,
  vepCoords: VepGenomicResolution
): boolean {
  const vepRef = vepCoords.ref.toUpperCase();
  const vepAlt = vepCoords.alt.toUpperCase();
  if (!/^[ACGTN]+$/.test(vepRef) || !/^[ACGTN]+$/.test(vepAlt) || vepRef === vepAlt) {
    return false;
  }
  const minimal = trimVcfToMinimalInterval(vepCoords.pos, vepRef, vepAlt);
  const expectedSpdiPos0 = String(minimal.start - 1);
  const isSingleSnv = minimal.delSeq.length === 1 && minimal.insSeq.length === 1;
  const vepChr = String(vepCoords.chr).replace(/^chr/i, '').toUpperCase();

  for (const vs of rec.variation_set ?? []) {
    const loc = vs.variation_loc?.find(
      (l) =>
        l.assembly_name === vepCoords.genomeBuild &&
        String(l.chr || '').replace(/^chr/i, '').toUpperCase() === vepChr
    );
    if (!loc) continue;

    const locStart = Number.parseInt(loc.start || '', 10);
    const locStop = Number.parseInt(loc.stop || loc.start || '', 10);
    if (!Number.isFinite(locStart)) continue;

    const spdi = (vs as { canonical_spdi?: string }).canonical_spdi;
    if (spdi) {
      const spdiParts = spdi.split(':');
      if (spdiParts.length === 4) {
        const spdiPos0 = spdiParts[1];
        const spdiPos0Num = Number.parseInt(spdiPos0, 10);
        const spdiDel = spdiParts[2].toUpperCase();
        const spdiIns = spdiParts[3].toUpperCase();
        // ClinVar canonical_spdi over-reports the full repeat/homopolymer tract (e.g. CCCCC->CCCCCC, TAAATTAA->TAA),
        // whereas variation_loc for insertions often reports only a 2-bp 5' anchor (locStart..locStart+1).
        // Compute the true repeat-tract coordinate span so 3'-shifted HGVS/VEP indels match accurately.
        const repeatSpanLen = Math.max(spdiDel.length, spdiIns.length);

        if (vepCoords.genomeBuild === 'GRCh38') {
          // Exact 0-based SPDI position + exact deleted/inserted alleles
          if (spdiPos0 === expectedSpdiPos0 && spdiDel === minimal.delSeq && spdiIns === minimal.insSeq) {
            return true;
          }
          // Tandem-repeat / homopolymer left-vs-right shifted indel within the true SPDI repeat span WITH identical motif
          const spdiStart1 = Number.isFinite(spdiPos0Num) ? spdiPos0Num + 1 : locStart;
          const spanStart = Math.min(locStart, spdiStart1);
          const spanEnd = Math.max(
            Number.isFinite(locStop) ? locStop : locStart,
            spdiStart1 + repeatSpanLen
          );
          if (
            !isSingleSnv &&
            minimal.start >= spanStart - 1 &&
            minimal.start <= spanEnd + 1 &&
            areEquivalentRepeatIndels(minimal.delSeq, minimal.insSeq, spdiDel, spdiIns)
          ) {
            return true;
          }
        } else {
          // GRCh37: variation_loc already matched chr + GRCh37 coordinates
          const posMatches = isSingleSnv
            ? locStart === minimal.start && (!Number.isFinite(locStop) || locStop === minimal.start)
            : locStart === minimal.start || locStart === vepCoords.pos;
          if (posMatches && spdiDel === minimal.delSeq && spdiIns === minimal.insSeq) {
            return true;
          }
          const spanStart = locStart;
          const spanEnd = Math.max(
            Number.isFinite(locStop) ? locStop : locStart,
            locStart + repeatSpanLen
          );
          if (
            !isSingleSnv &&
            minimal.start >= spanStart - 1 &&
            minimal.start <= spanEnd + 1 &&
            areEquivalentRepeatIndels(minimal.delSeq, minimal.insSeq, spdiDel, spdiIns)
          ) {
            return true;
          }
        }
      }
    }

    // Fallback to explicit variation_loc ref/alt when populated
    if (loc.ref && loc.alt) {
      const locRef = loc.ref.toUpperCase();
      const locAlt = loc.alt.toUpperCase();
      const posMatches = isSingleSnv
        ? locStart === minimal.start
        : locStart === minimal.start || locStart === vepCoords.pos;
      if (
        posMatches &&
        ((locRef === vepRef && locAlt === vepAlt) ||
          (locRef === minimal.delSeq && locAlt === minimal.insSeq))
      ) {
        return true;
      }
    }
  }
  return false;
}

async function searchClinVarId(
  gene: string,
  transcript: string,
  normalizedHgvs: string,
  delayMs: number,
  vepCoords: VepGenomicResolution | null,
  useNcbiApiKey = false,
  requestApiKey?: string,
  coordsOnly = false,
  approvedGene?: string
): Promise<{ variationId: string; summary: ClinVarSummaryRecord } | null> {
  const hgvsStripped = stripDelDupTrailingBases(normalizedHgvs);
  const transcriptBase = transcript ? parseTranscriptVersion(transcript).base : '';
  const queryGene = (approvedGene || gene).trim().toUpperCase();
  const allowedGenes = new Set<string>([gene.trim().toUpperCase()]);
  if (queryGene) allowedGenes.add(queryGene);

  // Build efficient, intronic-safe quoted Entrez queries (combining terms into minimal round-trips).
  // ALWAYS query by mapped Transcript / Gene + HGVS.c FIRST (assembly-independent), using genomic coordinates
  // ONLY as a secondary fallback when the HGVS.c query does not find a match.
  const queries: Array<{ term: string; retmax: number }> = [];
  if (!coordsOnly) {
    const primaryClauses: string[] = [];
    if (transcript) {
      primaryClauses.push(`"${transcript}(${queryGene}):${normalizedHgvs}"`);
      primaryClauses.push(`"${transcript}:${normalizedHgvs}"`);
    }
    primaryClauses.push(`("${queryGene}"[gene] AND "${normalizedHgvs}")`);
    if (queryGene !== gene.trim().toUpperCase()) {
      primaryClauses.push(`("${gene}"[gene] AND "${normalizedHgvs}")`);
    }
    if (hgvsStripped !== normalizedHgvs) {
      primaryClauses.push(`("${queryGene}"[gene] AND "${hgvsStripped}")`);
    }
    queries.push({ term: primaryClauses.join(' OR '), retmax: 20 });

    if (transcriptBase && transcriptBase !== transcript) {
      queries.push({ term: `"${transcriptBase}" AND "${normalizedHgvs}"`, retmax: 20 });
    }
  }
  if (vepCoords) {
    // Official ClinVar Entrez position tags: [chrpos] for GRCh38 (supports both exact & range start:end), [chrpos37] for GRCh37
    const chrPosTag = vepCoords.genomeBuild === 'GRCh37' ? 'chrpos37' : 'chrpos';
    const minimal = trimVcfToMinimalInterval(vepCoords.pos, vepCoords.ref, vepCoords.alt);
    const isSingleSnv = minimal.delSeq.length === 1 && minimal.insSeq.length === 1;
    if (!isSingleSnv) {
      // Repeat/homopolymer indels and 3' UTR indels can be 5'-aligned in ClinVar vs 3'-aligned in VEP/HGVS.c.
      // Query a tight local repeat-shift window with retmax=100; matchesClinVarGenomicVepAllele then enforces strict SPDI motif identity.
      const pad = Math.min(60, Math.max(20, Math.abs(vepCoords.ref.length - vepCoords.alt.length) + 15));
      const rangeStart = Math.max(1, Math.min(vepCoords.pos, minimal.start) - pad);
      const rangeEnd = Math.max(vepCoords.pos, minimal.stop) + pad;
      queries.push({
        term: `"${queryGene}"[gene] AND ${vepCoords.chr}[chr] AND ${rangeStart}:${rangeEnd}[${chrPosTag}]`,
        retmax: 100,
      });
    } else if (minimal.start !== vepCoords.pos) {
      queries.push({
        term: `"${queryGene}"[gene] AND ${vepCoords.chr}[chr] AND (${vepCoords.pos}[${chrPosTag}] OR ${minimal.start}[${chrPosTag}])`,
        retmax: 25,
      });
    } else {
      queries.push({
        term: `"${queryGene}"[gene] AND ${vepCoords.chr}[chr] AND ${vepCoords.pos}[${chrPosTag}]`,
        retmax: 25,
      });
    }
  }

  const seenIds = new Set<string>();

  for (const { term, retmax } of queries) {
    const searchUrl = `${NCBI_BASE}/esearch.fcgi?db=clinvar&retmode=json&retmax=${retmax}&term=${encodeURIComponent(term)}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
    const searchResp = await throttledNcbiFetch(searchUrl, delayMs, useNcbiApiKey, requestApiKey);
    if (!searchResp.ok) continue;

    const searchData = (await searchResp.json()) as {
      esearchresult?: { idlist?: string[] };
    };
    const ids = (searchData.esearchresult?.idlist ?? []).filter((id) => !seenIds.has(id));
    if (ids.length === 0) continue;
    ids.forEach((id) => seenIds.add(id));

    const summaryUrl = `${NCBI_BASE}/esummary.fcgi?db=clinvar&retmode=json&id=${encodeURIComponent(ids.join(','))}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
    const summaryResp = await throttledNcbiFetch(summaryUrl, delayMs, useNcbiApiKey, requestApiKey);
    if (!summaryResp.ok) continue;

    const summaryData = (await summaryResp.json()) as {
      result?: Record<string, ClinVarSummaryRecord | string[]>;
    };
    const resultMap = summaryData.result;
    if (!resultMap) continue;

    // Pass 1: Strict HGVS + Gene + Transcript match (rejecting compound haplotypes & cross-isoform collisions)
    for (const id of ids) {
      const rec = resultMap[id] as ClinVarSummaryRecord | undefined;
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
      if (isCompoundOrHaplotypeClinVarRecord(rec)) continue;

      const titleUpper = (rec.title ?? '').toUpperCase();
      const geneMatches =
        !rec.genes?.length ||
        rec.genes.some((g) => g.symbol && allowedGenes.has(g.symbol.toUpperCase())) ||
        Array.from(allowedGenes).some((g) => titleUpper.includes(`(${g})`));

      if (!geneMatches) continue;

      const candidateStrings: string[] = [];
      if (rec.title) candidateStrings.push(rec.title);
      for (const vs of rec.variation_set ?? []) {
        if (vs.variation_name) candidateStrings.push(vs.variation_name);
        if (vs.cdna_change) candidateStrings.push(vs.cdna_change);
        if (Array.isArray(vs.aliases)) candidateStrings.push(...vs.aliases);
      }

      const hgvsExactMatch = candidateStrings.some((s) => matchesExactHgvs(s, normalizedHgvs));
      if (hgvsExactMatch) {
        // When a specific RefSeq transcript was provided/resolved, require that ClinVar matches
        // that transcript base OR matches the exact verified genomic allele (vepCoords), preventing
        // an unrelated isoform's identical c. coordinate from being misassigned!
        if (transcriptBase && /^N[MR]_\d+$/i.test(transcriptBase)) {
          const recTxBases = extractAllRefSeqBasesFromTexts(candidateStrings);
          const sameTxBase = recTxBases.has(transcriptBase);
          if (sameTxBase) {
            return { variationId: id, summary: rec };
          }
          if (vepCoords && matchesClinVarGenomicVepAllele(rec, vepCoords)) {
            return { variationId: id, summary: rec };
          }
          // ClinVar record belongs to a DIFFERENT RefSeq isoform and genomic concordance is not proven: skip!
          continue;
        }
        return { variationId: id, summary: rec };
      }

      // Pass 2: Strict genomic allele / SPDI / repeat-motif match (NEVER length-only ±1 bp wildcard)
      if (vepCoords && matchesClinVarGenomicVepAllele(rec, vepCoords)) {
        return { variationId: id, summary: rec };
      }
    }
  }

  return null;
}

interface ParsedVcvDetails {
  accession: string;
  variationName: string;
  verdictEn: string;
  verdictDate: string;
  reviewStatusEn: string;
  submissions: ConflictingSubmission[];
  vusSummary?: string;
  coordsHg19?: string;
  coordsHg38?: string;
}

function extractSummaryCoordsByAssembly(
  summary: ClinVarSummaryRecord,
  assembly: 'GRCh37' | 'GRCh38'
): string | undefined {
  for (const vs of summary.variation_set ?? []) {
    for (const loc of vs.variation_loc ?? []) {
      if (loc.assembly_name !== assembly) continue;
      const formatted = formatGenomicCoordinate(loc.chr, loc.start, loc.ref, loc.alt, loc.stop);
      if (formatted) return formatted;
    }
  }
  return undefined;
}

// Sanitize ClinVar evaluation dates: NCBI esummary emits sentinel values like "1/01/01 00:00"
// or "0001-01-01" when DateLastEvaluated is absent. Reject sentinel/unrealistic years (< 1990)
// and normalize valid dates consistently to YYYY-MM-DD.
function sanitizeClinVarDate(raw: string | undefined | null, fallback = 'No disponible'): string {
  const clean = (raw || '').trim();
  if (!clean || /^(-|n\/a|none|null|unknown)$/i.test(clean)) return fallback;

  // ISO-like or slash-delimited YYYY-MM-DD / YYYY/MM/DD (with optional time)
  const ymd = clean.match(/^(\d{1,4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/);
  if (ymd) {
    const year = Number.parseInt(ymd[1], 10);
    const month = Number.parseInt(ymd[2], 10);
    const day = Number.parseInt(ymd[3], 10);
    if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
      return fallback;
    }
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // Fallback JS Date parser for formats like "Apr 12, 2025"
  const parsed = new Date(clean);
  if (!Number.isNaN(parsed.getTime())) {
    const year = parsed.getUTCFullYear();
    if (year < 1990 || year > 2100) return fallback;
    return parsed.toISOString().slice(0, 10);
  }

  return fallback;
}

async function fetchClinVarVcvXml(
  variationId: string,
  summary: ClinVarSummaryRecord,
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<ParsedVcvDetails> {
  const fallbackSig = summary.germline_classification ?? summary.clinical_significance;
  const fallback: ParsedVcvDetails = {
    accession: summary.accession || `VCV${variationId.padStart(9, '0')}`,
    variationName: summary.title || '',
    verdictEn: fallbackSig?.description || 'Not provided',
    verdictDate: sanitizeClinVarDate(fallbackSig?.last_evaluated, 'No disponible'),
    reviewStatusEn: fallbackSig?.review_status || 'no assertion criteria provided',
    submissions: [],
    coordsHg19: extractSummaryCoordsByAssembly(summary, 'GRCh37'),
    coordsHg38: extractSummaryCoordsByAssembly(summary, 'GRCh38'),
  };

  try {
    const url = `${NCBI_BASE}/efetch.fcgi?db=clinvar&rettype=vcv&is_variationid&id=${encodeURIComponent(variationId)}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
    const resp = await throttledNcbiFetch(url, delayMs, useNcbiApiKey, requestApiKey);
    if (!resp.ok) return fallback;

    const xmlText = await resp.text();
    const parsed = xmlParser.parse(xmlText) as Record<string, unknown>;
    const rootSet = (parsed['ClinVarResult-Set'] ?? parsed) as Record<string, unknown>;
    const archiveRaw = rootSet['VariationArchive'];
    const archive = (Array.isArray(archiveRaw) ? archiveRaw[0] : archiveRaw) as
      | Record<string, unknown>
      | undefined;

    if (!archive) return fallback;

    const accession = String(archive['@_Accession'] || fallback.accession);
    const variationName = String(archive['@_VariationName'] || fallback.variationName);

    const classified = (archive['ClassifiedRecord'] ?? archive['InterpretedRecord']) as
      | Record<string, unknown>
      | undefined;

    let verdictEn = fallback.verdictEn;
    let verdictDate = fallback.verdictDate;
    let reviewStatusEn = fallback.reviewStatusEn;
    let topLevelComment = '';

    if (classified) {
      const classifications = classified['Classifications'] as Record<string, unknown> | undefined;
      const germline = (classifications?.['GermlineClassification'] ??
        classified['Interpretations'] ??
        classified['ClinicalSignificance']) as Record<string, unknown> | undefined;

      if (germline) {
        const desc = extractText(germline['Description']);
        if (desc) verdictEn = desc;
        const rev = extractText(germline['ReviewStatus']);
        if (rev) reviewStatusEn = rev;
        const dt = sanitizeClinVarDate(String(germline['@_DateLastEvaluated'] || ''), '');
        if (dt) verdictDate = dt;
        topLevelComment = extractText(germline['Comment']);
      }
    }

    // Parse strictly GERMLINE SCV ClinicalAssertions (excluding somatic clinical impact & oncogenicity assertions)
    const submissions: ConflictingSubmission[] = [];
    const assertionList = classified?.['ClinicalAssertionList'] as Record<string, unknown> | undefined;
    const rawAssertions = assertionList?.['ClinicalAssertion'];
    const assertions = Array.isArray(rawAssertions) ? rawAssertions : rawAssertions ? [rawAssertions] : [];

    for (const item of assertions) {
      const a = item as Record<string, unknown>;
      const cls = (a['Classification'] ?? a['Interpretation']) as Record<string, unknown> | undefined;
      if (!cls) continue;

      // Skip purely somatic / oncogenicity assertions so they never corrupt germline conflict counts
      const germlineVal = extractText(cls['GermlineClassification']);
      const hasSomaticOrOncogenic = Boolean(
        cls['OncogenicityClassification'] || cls['SomaticClinicalImpact']
      );
      if (hasSomaticOrOncogenic && !germlineVal) {
        continue;
      }

      const subVerdictEn = germlineVal || extractText(cls['Description']) || '';
      if (!subVerdictEn || /^no(?:t|\s+classification)?\s+provided$/i.test(subVerdictEn.trim())) {
        continue;
      }

      const scvAcc = a['ClinVarAccession'] as Record<string, unknown> | undefined;
      const subId = a['ClinVarSubmissionID'] as Record<string, unknown> | undefined;

      const submitter =
        String(scvAcc?.['@_SubmitterName'] || subId?.['@_submitter'] || 'Remitente no especificado').trim();
      const scvAccession = String(scvAcc?.['@_Acc'] || '').trim();
      const dateUpdated = sanitizeClinVarDate(String(scvAcc?.['@_DateUpdated'] || ''), '');

      const subDate =
        sanitizeClinVarDate(String(cls['@_DateLastEvaluated'] || ''), '') || dateUpdated || 'Sin fecha';

      const commentText = extractText(cls['Comment']);

      // Extract assertion method / criteria name if present (handling both single-node and array XML shapes)
      let reviewCriteria = '';
      const rawAttrSets = a['AttributeSet'];
      const attrSetList = Array.isArray(rawAttrSets) ? rawAttrSets : rawAttrSets ? [rawAttrSets] : [];
      for (const aset of attrSetList) {
        const rawAttrs = (aset as Record<string, unknown>)?.['Attribute'];
        const attrList = Array.isArray(rawAttrs) ? rawAttrs : rawAttrs ? [rawAttrs] : [];
        const methodAttr = attrList.find(
          (at) => (at as Record<string, unknown>)?.['@_Type'] === 'AssertionMethod'
        );
        if (methodAttr) {
          reviewCriteria = extractText(methodAttr);
          break;
        }
      }

      // Submission-level ReviewStatus determines whether this SCV counts toward ClinVar aggregate conflict
      const subReviewStatus = extractText(cls['ReviewStatus']);
      const hasAssertionCriteria =
        Boolean(reviewCriteria) ||
        (Boolean(subReviewStatus) && !/no assertion criteria|no classification/i.test(subReviewStatus));

      // Extract primary condition / phenotype name(s) from <TraitSet><Trait><Name><ElementValue>
      const conditionNames: string[] = [];
      const traitSet = a['TraitSet'] as Record<string, unknown> | undefined;
      const rawTraits = traitSet?.['Trait'];
      const traitList = Array.isArray(rawTraits) ? rawTraits : rawTraits ? [rawTraits] : [];
      for (const tr of traitList) {
        const rawNames = (tr as Record<string, unknown>)?.['Name'];
        const nameList = Array.isArray(rawNames) ? rawNames : rawNames ? [rawNames] : [];
        const preferred = nameList.find((n) => {
          const ev = (n as Record<string, unknown>)?.['ElementValue'] as Record<string, unknown> | undefined;
          return String(ev?.['@_Type'] || '').toLowerCase() === 'preferred';
        });
        const picked = preferred ?? nameList[0];
        const traitText = picked ? extractText((picked as Record<string, unknown>)?.['ElementValue'] ?? picked) : '';
        if (traitText && !conditionNames.includes(traitText)) {
          conditionNames.push(traitText);
        }
      }
      const specificConditions = conditionNames.filter(
        (c) => !/^not\s+(?:provided|specified)$/i.test(c.trim())
      );
      const conditionText =
        specificConditions.length > 0
          ? specificConditions.slice(0, 2).join('; ')
          : conditionNames.slice(0, 1).join('; ');

      const { labelEs } = classifyVerdictEn(subVerdictEn);
      submissions.push({
        submitter,
        verdict: subVerdictEn,
        verdictEs: labelEs,
        dateLastEvaluated: subDate,
        reviewCriteria: reviewCriteria || undefined,
        hasAssertionCriteria,
        condition: conditionText || undefined,
        accession: scvAccession || undefined,
        comment: commentText || undefined,
      });
    }

    // Sort submissions newest date first
    submissions.sort((a, b) => (a.dateLastEvaluated < b.dateLastEvaluated ? 1 : -1));

    // If ClinVar's top-level GermlineClassification omitted @_DateLastEvaluated, fall back to the
    // newest valid submission evaluation/update date (preferring criteria-provided submissions).
    if (!verdictDate || verdictDate === 'No disponible') {
      const validCriteriaDate = submissions.find(
        (s) => s.hasAssertionCriteria && /^\d{4}-\d{2}-\d{2}$/.test(s.dateLastEvaluated)
      )?.dateLastEvaluated;
      const validAnyDate = submissions.find((s) =>
        /^\d{4}-\d{2}-\d{2}$/.test(s.dateLastEvaluated)
      )?.dateLastEvaluated;
      if (validCriteriaDate || validAnyDate) {
        verdictDate = validCriteriaDate || validAnyDate || verdictDate;
      }
    }

    // Synthesize VUS summary if VUS
    let vusSummary: string | undefined;
    const { category } = classifyVerdictEn(verdictEn);
    if (category === 'vus') {
      const comments = submissions
        .map((s) => (s.comment ? `${s.submitter}: ${s.comment}` : ''))
        .filter(Boolean);
      const criteriaSet = Array.from(
        new Set(submissions.map((s) => s.reviewCriteria).filter(Boolean))
      );

      if (comments.length > 0) {
        const excerpt = truncateAtWordBoundary(comments[0], 340);
        vusSummary = `${excerpt}${
          criteriaSet.length > 0 ? ` (Cited criteria: ${criteriaSet.slice(0, 2).join('; ')}).` : ''
        }`;
      } else if (topLevelComment) {
        vusSummary = truncateAtWordBoundary(topLevelComment, 340);
      } else {
        const submitterList = submissions
          .slice(0, 3)
          .map((s) => s.submitter)
          .join(', ');
        vusSummary = `Classified as VUS by ${submissions.length || 1} submitter(s)${
          submitterList ? ` (${submitterList})` : ''
        } due to insufficient clinical, functional, or segregation evidence to establish pathogenicity or benignity${
          criteriaSet.length > 0 ? ` under ${criteriaSet.slice(0, 2).join(', ')}` : ''
        }.`;
      }
    }

    // Extract exact VCF genomic coordinates for GRCh37 (hg19) and GRCh38 (hg38) from VCV XML <SequenceLocation>
    let coordsHg19 = fallback.coordsHg19;
    let coordsHg38 = fallback.coordsHg38;
    const recordForCoords = (classified ?? archive['IncludedRecord']) as Record<string, unknown> | undefined;
    const rawSimpleAlleles = recordForCoords?.['SimpleAllele'];
    const simpleAlleles = Array.isArray(rawSimpleAlleles)
      ? rawSimpleAlleles
      : rawSimpleAlleles
        ? [rawSimpleAlleles]
        : [];
    if (simpleAlleles.length === 1) {
      const alleleObj = simpleAlleles[0] as Record<string, unknown>;
      const locObj = alleleObj?.['Location'] as Record<string, unknown> | undefined;
      const rawSeqLocs = locObj?.['SequenceLocation'];
      const seqLocs = Array.isArray(rawSeqLocs) ? rawSeqLocs : rawSeqLocs ? [rawSeqLocs] : [];
      for (const sl of seqLocs) {
        const s = sl as Record<string, unknown>;
        const asm = String(s['@_Assembly'] || '').trim();
        if (asm !== 'GRCh37' && asm !== 'GRCh38') continue;
        const chr = String(s['@_Chr'] || '').trim();
        const posVcf = String(s['@_positionVCF'] || '').trim();
        const refVcf = String(s['@_referenceAlleleVCF'] || '').trim();
        const altVcf = String(s['@_alternateAlleleVCF'] || '').trim();
        const startAttr = String(s['@_start'] || '').trim();
        const stopAttr = String(s['@_stop'] || '').trim();
        const coord =
          formatGenomicCoordinate(chr, posVcf || startAttr, refVcf, altVcf, stopAttr) ||
          formatGenomicCoordinate(chr, startAttr, undefined, undefined, stopAttr);
        if (!coord) continue;
        if (asm === 'GRCh37' && (!coordsHg19 || Boolean(posVcf && refVcf && altVcf))) {
          coordsHg19 = coord;
        }
        if (asm === 'GRCh38' && (!coordsHg38 || Boolean(posVcf && refVcf && altVcf))) {
          coordsHg38 = coord;
        }
      }
    }

    return {
      accession,
      variationName,
      verdictEn,
      verdictDate,
      reviewStatusEn,
      submissions,
      vusSummary,
      coordsHg19,
      coordsHg38,
    };
  } catch {
    return fallback;
  }
}

interface FranklinApiSubRuleLeaf {
  description?: string;
  met?: boolean;
}

interface FranklinApiSubRuleGroup {
  description?: string;
  rules?: FranklinApiSubRuleLeaf[];
}

interface FranklinApiRule {
  name?: string;
  description?: string;
  assessment?: string;
  weight?: number;
  acmg_influence?: string;
  notes?: string[];
  sub_rules?: FranklinApiSubRuleGroup[];
}

interface FranklinClassifyApiResponse {
  classification?: string;
  score?: number;
  bayes_score?: number;
  transcript?: string;
  c_dot?: string;
  p_dot?: string;
  gene?: string;
  assembly_version?: string;
  rules?: FranklinApiRule[];
}

function mapFranklinClassification(rawClassification: string): {
  classification: string;
  classificationEn: string;
} {
  const clean = (rawClassification || '').trim();
  const key = clean.toLowerCase().replace(/[\s_-]+/g, '');
  switch (key) {
    case 'pathogenic':
      return {
        classification: 'Patogénica (Franklin)',
        classificationEn: 'Pathogenic',
      };
    case 'likelypathogenic':
    case 'suspectedpathogenic':
      return {
        classification: 'Probablemente patogénica (Franklin)',
        classificationEn: 'Likely pathogenic',
      };
    case 'moderatepathogenicsupport':
      return {
        classification: 'Significado incierto (VUS — Soporte patogénico moderado)',
        classificationEn: 'Uncertain significance (VUS — Moderate Pathogenic Support)',
      };
    case 'lowpathogenicsupport':
    case 'vusleaningpathogenic':
      return {
        classification: 'Significado incierto (VUS — Tendencia patogénica leve)',
        classificationEn: 'Uncertain significance (VUS — Low Pathogenic Support)',
      };
    case 'uncertain':
    case 'uncertainsignificance':
    case 'vus':
      return {
        classification: 'Significado incierto (VUS)',
        classificationEn: 'Uncertain significance (VUS)',
      };
    case 'moderatebenignsupport':
      return {
        classification: 'Significado incierto (VUS — Soporte benigno moderado)',
        classificationEn: 'Uncertain significance (VUS — Moderate Benign Support)',
      };
    case 'lowbenignsupport':
    case 'vusleaningbenign':
      return {
        classification: 'Significado incierto (VUS — Tendencia benigna leve)',
        classificationEn: 'Uncertain significance (VUS — Low Benign Support)',
      };
    case 'likelybenign':
    case 'suspectedbenign':
      return {
        classification: 'Probablemente benigna (Franklin)',
        classificationEn: 'Likely benign',
      };
    case 'benign':
      return {
        classification: 'Benigna (Franklin)',
        classificationEn: 'Benign',
      };
    default:
      return {
        classification: clean ? `${clean} (Franklin)` : 'Sin clasificación en Franklin',
        classificationEn: clean || 'Franklin classification unavailable',
      };
  }
}

function parseFranklinInfluence(
  influence?: string,
  ruleName?: string
): {
  direction: AcmgCriterion['direction'];
  strength: AcmgCriterion['strength'];
  strengthSuffix: string;
  noInfluence: boolean;
} {
  const inf = (influence || '').trim();
  if (inf === 'MetNoInfluence' || inf === 'NoInfluence') {
    return {
      direction: 'Patogénico',
      strength: 'Soporte',
      strengthSuffix: '',
      noInfluence: true,
    };
  }
  switch (inf) {
    case 'PathogenicStandAlone':
      return { direction: 'Patogénico', strength: 'Independiente', strengthSuffix: 'StandAlone', noInfluence: false };
    case 'VeryStrongPathogenic':
      return { direction: 'Patogénico', strength: 'Muy fuerte', strengthSuffix: 'VeryStrong', noInfluence: false };
    case 'StrongPathogenic':
      return { direction: 'Patogénico', strength: 'Fuerte', strengthSuffix: 'Strong', noInfluence: false };
    case 'ModeratePathogenic':
      return { direction: 'Patogénico', strength: 'Moderado', strengthSuffix: 'Moderate', noInfluence: false };
    case 'SupportingPathogenic':
      return { direction: 'Patogénico', strength: 'Soporte', strengthSuffix: 'Supporting', noInfluence: false };
    case 'BenignStandAlone':
      return { direction: 'Benigno', strength: 'Independiente', strengthSuffix: 'StandAlone', noInfluence: false };
    case 'BenignVeryStrong':
      return { direction: 'Benigno', strength: 'Muy fuerte', strengthSuffix: 'VeryStrong', noInfluence: false };
    case 'StrongBenign':
      return { direction: 'Benigno', strength: 'Fuerte', strengthSuffix: 'Strong', noInfluence: false };
    case 'ModerateBenign':
      return { direction: 'Benigno', strength: 'Moderado', strengthSuffix: 'Moderate', noInfluence: false };
    case 'SupportingBenign':
      return { direction: 'Benigno', strength: 'Soporte', strengthSuffix: 'Supporting', noInfluence: false };
    default: {
      const code = (ruleName || '').trim().toUpperCase();
      const isBenign = inf ? /benign/i.test(inf) : /^B/.test(code);
      let strength: AcmgCriterion['strength'];
      let strengthSuffix: string;
      if (inf) {
        strength = /standalone/i.test(inf)
          ? 'Independiente'
          : /verystrong/i.test(inf)
            ? 'Muy fuerte'
            : /strong/i.test(inf)
              ? 'Fuerte'
              : /moderate/i.test(inf)
                ? 'Moderado'
                : 'Soporte';
        strengthSuffix = /standalone/i.test(inf)
          ? 'StandAlone'
          : /verystrong/i.test(inf)
            ? 'VeryStrong'
            : /strong/i.test(inf)
              ? 'Strong'
              : /moderate/i.test(inf)
                ? 'Moderate'
                : 'Supporting';
      } else if (/^BA\d/.test(code)) {
        strength = 'Independiente';
        strengthSuffix = 'StandAlone';
      } else if (/^PVS\d/.test(code)) {
        strength = 'Muy fuerte';
        strengthSuffix = 'VeryStrong';
      } else if (/^[PB]S\d/.test(code)) {
        strength = 'Fuerte';
        strengthSuffix = 'Strong';
      } else if (/^PM\d/.test(code)) {
        strength = 'Moderado';
        strengthSuffix = 'Moderate';
      } else {
        strength = 'Soporte';
        strengthSuffix = 'Supporting';
      }
      return { direction: isBenign ? 'Benigno' : 'Patogénico', strength, strengthSuffix, noInfluence: false };
    }
  }
}

function getDefaultAcmgStrengthSuffix(ruleName: string): string {
  const upper = ruleName.toUpperCase();
  if (upper.startsWith('PVS')) return 'VeryStrong';
  if (upper.startsWith('PS')) return 'Strong';
  if (upper.startsWith('PM')) return 'Moderate';
  if (upper.startsWith('PP')) return 'Supporting';
  if (upper.startsWith('BA')) return 'StandAlone';
  if (upper.startsWith('BS')) return 'Strong';
  if (upper.startsWith('BP')) return 'Supporting';
  return '';
}

function formatFranklinRuleCode(ruleName: string, strengthSuffix: string): string {
  const cleanName = ruleName.trim();
  const defaultSuffix = getDefaultAcmgStrengthSuffix(cleanName);
  if (!strengthSuffix || !defaultSuffix || strengthSuffix === defaultSuffix) {
    return cleanName;
  }
  return `${cleanName}_${strengthSuffix}`;
}

function extractFranklinRuleEvidence(rule: FranklinApiRule): string {
  const parts: string[] = [];
  if (rule.description && rule.description.trim()) {
    parts.push(rule.description.trim());
  }
  if (Array.isArray(rule.sub_rules)) {
    const metDetails: string[] = [];
    for (const grp of rule.sub_rules) {
      for (const leaf of grp.rules ?? []) {
        if (leaf.met && leaf.description) {
          const firstLine = leaf.description
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(0, 2)
            .join(' ');
          if (firstLine) metDetails.push(firstLine);
        }
      }
    }
    if (metDetails.length > 0) {
      const joined = metDetails.slice(0, 2).join(' · ');
      parts.push(joined.length > 220 ? `${joined.slice(0, 217)}...` : joined);
    }
  }
  return parts.join(' — ') || 'Met in Franklin ACMG evaluation.';
}

interface FranklinPostResult {
  data: FranklinClassifyApiResponse | null;
  transientError: boolean;
}

async function postFranklinClassify(payload: {
  variant: {
    chrom: string;
    pos: number;
    ref: string;
    alt: string;
    reference_version: 'hg19' | 'hg38';
  };
  transcript?: string;
}): Promise<FranklinPostResult> {
  const releaseSem = await franklinSemaphore.acquire();
  try {
    emitQueryStage('franklin');
    for (let attempt = 0; attempt < 3; attempt++) {
      throwIfDeadlineExceeded();
      await waitForFranklinSlot();
      const { controller, cleanup } = createScopedFetchAbort(22000);
      try {
        const resp = await fetch(FRANKLIN_API_CLASSIFY_URL, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Origin: 'https://franklin.genoox.com',
            Referer: 'https://franklin.genoox.com/',
            'User-Agent': USER_AGENT,
          },
          body: JSON.stringify(payload),
        });
        cleanup();

        if (resp.status === 429 || resp.status >= 500) {
          const waitMs = parseRetryAfterMs(resp.headers.get('retry-after'), 1500 * (attempt + 1), 6000);
          franklinBackoffUntil = Math.max(franklinBackoffUntil, Date.now() + waitMs);
          if (attempt < 2) {
            await sleep(waitMs);
            continue;
          }
          return { data: null, transientError: true };
        }

        if (!resp.ok) {
          return { data: null, transientError: false };
        }

        const data = (await resp.json()) as FranklinClassifyApiResponse;
        if (!data || typeof data !== 'object' || !data.classification) {
          return { data: null, transientError: false };
        }
        return { data, transientError: false };
      } catch (err) {
        cleanup();
        if (err instanceof VariantTimeoutError || isDeadlineExceeded()) {
          throw new VariantTimeoutError();
        }
        if (attempt < 2) {
          await sleep(1200 * (attempt + 1));
          continue;
        }
        return { data: null, transientError: true };
      }
    }
    return { data: null, transientError: true };
  } finally {
    releaseSem();
  }
}

// Query Franklin's own official ACMG weighted classification & triggered criteria directly.
// NEVER computes a local/proprietary ACMG score or fallback weighting.
async function fetchFranklinClassification(
  gene: string,
  transcript: string,
  normalizedHgvs: string,
  vep: VepGenomicResolution | null,
  genomeBuild: GenomeBuild,
  approvedGene?: string
): Promise<FranklinAcmgResult> {
  // Always honor vep.genomeBuild (the exact assembly from which vep.pos/ref/alt were extracted)
  // so GRCh38 coordinates can NEVER be sent or labeled as hg19 (or vice versa).
  const effectiveBuild: GenomeBuild = vep?.genomeBuild ?? genomeBuild;
  const buildSuffix: 'hg19' | 'hg38' = effectiveBuild === 'GRCh37' ? 'hg19' : 'hg38';
  const hasValidVcfAlleles = Boolean(
    vep && /^[ACGTN]+$/i.test(vep.ref) && /^[ACGTN]+$/i.test(vep.alt)
  );
  const cleanChr = vep ? String(vep.chr).replace(/^chr/i, '') : '';
  const genomicKey =
    vep && hasValidVcfAlleles
      ? `chr${cleanChr}-${vep.pos}-${vep.ref}-${vep.alt}-${buildSuffix}`
      : undefined;
  const franklinUrl = genomicKey
    ? `${FRANKLIN_WEB_BASE}/${encodeURIComponent(genomicKey)}`
    : `https://franklin.genoox.com/clinical-db/home`;

  let franklinData: FranklinClassifyApiResponse | null = null;
  if (vep && hasValidVcfAlleles) {
    const baseVariant = {
      chrom: cleanChr,
      pos: vep.pos,
      ref: vep.ref.toUpperCase(),
      alt: vep.alt.toUpperCase(),
      reference_version: buildSuffix,
    };

    // Pass transcript when available; only retry without transcript if Franklin cleanly rejected the specific version
    // (skip redundant retry on network timeout / 429 / 5xx to avoid doubling latency).
    let hadTransientError = false;
    if (transcript && /^N[MR]_/i.test(transcript)) {
      const first = await postFranklinClassify({
        variant: baseVariant,
        transcript,
      });
      franklinData = first.data;
      hadTransientError = first.transientError;
    }
    if (!franklinData && !hadTransientError) {
      const fallback = await postFranklinClassify({ variant: baseVariant });
      franklinData = fallback.data;
    }
  }

  // Safety lock: when querying a known HGNC gene (non-genomic fallback), verify that Franklin's returned
  // locus actually corresponds to our gene / transcript / HGVS.c (rejecting both intergenic/wrong-gene hits
  // AND intra-gene coordinate shifts on the same transcript base in large genes such as DMD, TTN, USH2A).
  const isKnownGeneQuery = Boolean(gene && !/^chr/i.test(gene) && !/^clinvar:/i.test(gene));
  if (franklinData && franklinData.classification && isKnownGeneQuery) {
    const fGene = (franklinData.gene || '').trim().toUpperCase();
    const fParsed = franklinData.transcript ? parseTranscriptVersion(franklinData.transcript) : null;
    const targetParsed = transcript ? parseTranscriptVersion(transcript) : null;
    const fTxBase = fParsed?.base || '';
    const targetTxBase = targetParsed?.base || '';
    const fCdot = (franklinData.c_dot || '').trim();

    const allowedGenes = new Set<string>([gene.trim().toUpperCase()]);
    if (approvedGene) allowedGenes.add(approvedGene.trim().toUpperCase());

    const sameGene = Boolean(fGene && allowedGenes.has(fGene));
    const sameTxBase = Boolean(fTxBase && targetTxBase && fTxBase === targetTxBase);
    const sameTxExactVersion =
      sameTxBase &&
      ((fParsed?.version || 0) === 0 ||
        (targetParsed?.version || 0) === 0 ||
        fParsed?.version === targetParsed?.version);
    const sameHgvs = Boolean(fCdot && normalizedHgvs && matchesExactHgvs(fCdot, normalizedHgvs));

    // When Franklin annotates on the EXACT same transcript version and returns a c_dot,
    // verify c_dot concordance so an intra-gene shift cannot slip through.
    // Different versions of the same NM_ base (e.g. hg19 NM_019026.4 vs hg38 NM_019026.6)
    // legitimately have shifted CDS starts and must NOT be rejected when genomic coords are verified.
    let sameTxCdotConflict = false;
    if (sameTxExactVersion && fCdot && normalizedHgvs && !sameHgvs) {
      const isSimpleSnv = /^c\.[\-*]?\d+(?:[+-]\d+)?[ACGT]>[ACGT]$/i.test(normalizedHgvs);
      if (isSimpleSnv) {
        sameTxCdotConflict = true;
      } else {
        const targetAnchor = normalizedHgvs.match(/^c\.([\-*]?\d+)/i);
        const fAnchor = fCdot.match(/^c\.([\-*]?\d+)/i);
        if (targetAnchor && fAnchor) {
          const p1 = Number.parseInt(targetAnchor[1].replace('*', ''), 10);
          const p2 = Number.parseInt(fAnchor[1].replace('*', ''), 10);
          if (Number.isFinite(p1) && Number.isFinite(p2) && Math.abs(p1 - p2) > 25) {
            sameTxCdotConflict = true;
          }
        }
      }
    }

    if ((!sameGene && !sameTxBase && !sameHgvs) || sameTxCdotConflict) {
      console.warn(
        `[franklin] Rejected mismatched locus for ${gene} ${transcript || ''} ${normalizedHgvs} (${genomicKey || 'unknown'}): Franklin returned gene=${fGene || 'intergenic'}, tx=${franklinData.transcript || '-'}, c_dot=${fCdot || '-'}`
      );
      franklinData = null;
    }
  }

  if (!franklinData || !franklinData.classification) {
    return {
      available: false,
      classification: 'Sin respuesta de Franklin',
      classificationEn: 'Franklin classification unavailable',
      franklinScore: null,
      sourceMethod: 'Franklin API',
      franklinUrl,
      genomeBuild: effectiveBuild,
      genomicKey,
      consequence: vep?.consequence,
      criteria: [],
      summaryText: genomicKey
        ? `Not found in ClinVar. Franklin API did not return a classification for ${genomicKey}. Open the direct Franklin link to verify manually.`
        : `Not found in ClinVar and genomic coordinates could not be queried in Franklin for ${transcript || gene}:${normalizedHgvs}.`,
    };
  }

  const mapped = mapFranklinClassification(franklinData.classification);
  const franklinScore =
    typeof franklinData.score === 'number' && Number.isFinite(franklinData.score)
      ? franklinData.score
      : null;

  const criteria: AcmgCriterion[] = [];
  for (const rule of franklinData.rules ?? []) {
    const assessment = (rule.assessment || '').toUpperCase();
    const hasNumericWeight = typeof rule.weight === 'number' && Number.isFinite(rule.weight) && rule.weight !== 0;
    const isUnmet = !assessment || /UNMET|NOT_MET|NOT_APPLICABLE|^NA$/.test(assessment);
    if (!rule.name || (assessment !== 'MET' && (!hasNumericWeight || isUnmet))) continue;

    let inf = parseFranklinInfluence(rule.acmg_influence, rule.name);
    if (inf.noInfluence) {
      if (!hasNumericWeight) continue;
      // Franklin occasionally assigns non-zero Bayesian/point weight to a MET rule while marking acmg_influence as MetNoInfluence
      const absW = Math.abs(rule.weight as number);
      const direction: AcmgCriterion['direction'] = (rule.weight as number) < 0 ? 'Benigno' : 'Patogénico';
      const strength: AcmgCriterion['strength'] =
        absW >= 10
          ? 'Independiente'
          : absW >= 8
            ? 'Muy fuerte'
            : absW >= 4
              ? 'Fuerte'
              : absW >= 2
                ? 'Moderado'
                : 'Soporte';
      const strengthSuffix =
        absW >= 10
          ? 'StandAlone'
          : absW >= 8
            ? 'VeryStrong'
            : absW >= 4
              ? 'Strong'
              : absW >= 2
                ? 'Moderate'
                : 'Supporting';
      inf = { direction, strength, strengthSuffix, noInfluence: false };
    }
    criteria.push({
      code: formatFranklinRuleCode(rule.name, inf.strengthSuffix),
      strength: inf.strength,
      direction: inf.direction,
      evidence: extractFranklinRuleEvidence(rule),
    });
  }

  const hasNonNeutralScoreWithoutMet =
    criteria.length === 0 &&
    ((franklinScore !== null && franklinScore !== 0) ||
      franklinData.classification.toLowerCase() !== 'uncertain');
  const codesStr =
    criteria.length > 0
      ? criteria.map((c) => c.code).join(', ')
      : hasNonNeutralScoreWithoutMet
        ? 'Internal weighted score without formal MET ACMG criteria'
        : 'No ACMG criteria triggered';
  const scorePart = franklinScore !== null ? ` [Score: ${franklinScore}]` : '';
  const coordsPart = genomicKey ? ` [${genomicKey}]` : '';
  const summaryText = `Franklin: ${mapped.classificationEn}${scorePart} (${codesStr})${coordsPart}.`;

  return {
    available: true,
    classification: mapped.classification,
    classificationEn: mapped.classificationEn,
    franklinRawClassification: franklinData.classification,
    franklinScore,
    franklinTranscript: franklinData.transcript || undefined,
    sourceMethod: 'Franklin API',
    franklinUrl,
    genomeBuild: effectiveBuild,
    genomicKey,
    consequence: vep?.consequence,
    criteria,
    summaryText,
  };
}

interface ProteinTranscriptResolution {
  resolvedTranscript: string;
  transcriptSource: TranscriptSource;
  liftedHgvsC?: string;
  matchedProteinChange?: string;
  proteinCheckStatus: ProteinCheckStatus;
  proteinCheckNote?: string;
  failFastCode?: 'UNRESOLVED_TIMEOUT' | 'AMBIGUOUS_TRANSCRIPT';
  discardedTranscripts?: string[];
  hadTransientError?: boolean;
  clinvarMatch: { variationId: string; summary: ClinVarSummaryRecord } | null;
  vepCoords: VepGenomicResolution | null;
}

// Extract coding position and normalized mutation suffix for frame-preserving codon offset checks
function parseCodingChangeForOffset(hgvs: string): { pos: number; span: number; suffix: string } | null {
  const clean = hgvs.trim();
  const single = clean.match(/^c\.(\d+)([ACGT]>[ACGT]|del[ACGT]*|dup[ACGT]*|delins[ACGT]+)$/i);
  if (single) {
    return {
      pos: Number.parseInt(single[1], 10),
      span: 0,
      suffix: stripDelDupTrailingBases(`c.1${single[2]}`).slice(3).toUpperCase(),
    };
  }
  const range = clean.match(/^c\.(\d+)_(\d+)(del[ACGT]*|dup[ACGT]*|ins[ACGT]+|delins[ACGT]+)$/i);
  if (range) {
    const p1 = Number.parseInt(range[1], 10);
    const p2 = Number.parseInt(range[2], 10);
    return {
      pos: p1,
      span: p2 - p1,
      suffix: stripDelDupTrailingBases(`c.1${range[3]}`).slice(3).toUpperCase(),
    };
  }
  return null;
}

// Shift residue codon position(s) in an HGVS.p string by deltaCodons (preserving frameshift Ter distance)
function shiftProteinCodonPosition(rawProtein: string, deltaCodons: number): string | null {
  if (!Number.isInteger(deltaCodons)) return null;
  const norm = normalizeProteinChange(rawProtein);
  if (!norm) return null;
  const body = norm.slice(2).replace(/^\((.+)\)$/, '$1');

  const fs = parseFrameshift(body);
  if (fs) {
    const nextPos = Number.parseInt(fs.pos, 10) + deltaCodons;
    if (nextPos <= 0) return null;
    const dist = fs.terDist ? `Ter${fs.terDist}` : '';
    return `p.${fs.refAa}${nextPos}${fs.altAa}fs${dist}`;
  }

  const sub = parseSingleSubstitution(body);
  if (sub) {
    const nextPos = Number.parseInt(sub.pos, 10) + deltaCodons;
    if (nextPos <= 0) return null;
    return `p.${sub.refAa}${nextPos}${sub.altAa}`;
  }

  const rangeOrSingleOp = body.match(
    /^([A-Za-z*]{1,4})(\d+)(?:_([A-Za-z*]{1,4})(\d+))?(delins[A-Za-z*]+|ins[A-Za-z*]+|del[A-Za-z*]*|dup[A-Za-z*]*)$/i
  );
  if (rangeOrSingleOp) {
    const p1 = Number.parseInt(rangeOrSingleOp[2], 10) + deltaCodons;
    if (p1 <= 0) return null;
    if (rangeOrSingleOp[3] && rangeOrSingleOp[4]) {
      const p2 = Number.parseInt(rangeOrSingleOp[4], 10) + deltaCodons;
      if (p2 <= 0) return null;
      return `p.${rangeOrSingleOp[1]}${p1}_${rangeOrSingleOp[3]}${p2}${rangeOrSingleOp[5]}`;
    }
    return `p.${rangeOrSingleOp[1]}${p1}${rangeOrSingleOp[5]}`;
  }

  return null;
}

interface CodingCodonMismatch {
  cStart: number;
  cEnd: number;
  expectedCodonStart: number;
  expectedCodonEnd: number;
  inputCodonStart: number;
  inputCodonEnd: number;
  expectedCdnaMin: number;
  expectedCdnaMax: number;
}

// Parse coding-region nucleotide range [cStart, cEnd] (strictly excludes intronic +/-, 5'UTR c.-, 3'UTR c.*, and g./n./m.)
// Supports single-base SNVs/indels AND multi-nucleotide deletions/duplications/insertions/delins/inversions
// (e.g. c.300_302del, c.300_302delATG, c.300_302del3, c.300delATG, c.300del3, c.(300_302)del, c.1521_1523del).
function parseCodingPositionRange(hgvsC: string): { cStart: number; cEnd: number } | null {
  const clean = hgvsC.trim();
  if (!/^c\.\(?\d+/i.test(clean)) return null;
  if (/[+-]\d+/.test(clean)) return null;

  // Multi-nucleotide range: c.300_302del, c.300_302delATG, c.300_302del3, c.300_302dup, c.300_301insGTA, c.300_302delinsGT, c.300_302inv
  const range = clean.match(
    /^c\.\(?(\d+)_(\d+)\)?(?:del[ACGTUN0-9]*|dup[ACGTUN0-9]*|ins[ACGTUN0-9]+|delins[ACGTUN]+|inv[ACGTUN0-9]*)$/i
  );
  if (range) {
    const p1 = Number.parseInt(range[1], 10);
    const p2 = Number.parseInt(range[2], 10);
    if (!Number.isFinite(p1) || !Number.isFinite(p2) || p1 <= 0 || p2 <= 0) return null;
    return { cStart: Math.min(p1, p2), cEnd: Math.max(p1, p2) };
  }

  // Single-position shorthand multi-base del/dup (e.g. c.300delATG -> [300, 302], c.300del3 -> [300, 302], c.5946delT -> [5946, 5946])
  const singleDelDup = clean.match(/^c\.(\d+)(?:del|dup)([ACGTUN]*|\d+)$/i);
  if (singleDelDup) {
    const pos = Number.parseInt(singleDelDup[1], 10);
    if (!Number.isFinite(pos) || pos <= 0) return null;
    const suffix = singleDelDup[2] || '';
    const spanLen = /^\d+$/.test(suffix)
      ? Number.parseInt(suffix, 10)
      : Math.max(1, suffix.length);
    if (!Number.isFinite(spanLen) || spanLen <= 0) return null;
    return { cStart: pos, cEnd: pos + spanLen - 1 };
  }

  // Single-base SNV / delins / inv / '='
  const single = clean.match(
    /^c\.(\d+)(?:[ACGTU]>[ACGTU]|delins[ACGTUN]+|inv[ACGTUN0-9]*|=)$/i
  );
  if (single) {
    const pos = Number.parseInt(single[1], 10);
    if (!Number.isFinite(pos) || pos <= 0) return null;
    return { cStart: pos, cEnd: pos };
  }

  return null;
}

// Parse codon number (or range) from any coding HGVS.p notation (missense, nonsense, synonymous, frameshift, del, dup, ins, delins, ext, start-loss)
function parseProteinCodonRange(proteinP: string): { pStart: number; pEnd: number } | null {
  if (isNoProteinChangeNotation(proteinP)) return null;
  const normP = normalizeProteinChange(proteinP);
  if (!normP) return null;
  const body = normP.slice(2).replace(/^\((.+)\)$/, '$1');
  if (!body || body === '=' || body === '?' || body === '0') return null;

  // Multi-residue range: p.Ala100_Gly102del, p.Ala100_Gly101insVal, p.Lys50_Leu55dup, p.Ala100_Gly102delinsVal
  const rangeMatch = body.match(
    /^([A-Za-z*]{1,4})(\d+)_([A-Za-z*]{1,4})(\d+)(?:del|dup|ins|delins|ext|fs|=|\?)/i
  );
  if (rangeMatch && normalizeSingleAa(rangeMatch[1]) && normalizeSingleAa(rangeMatch[3])) {
    const p1 = Number.parseInt(rangeMatch[2], 10);
    const p2 = Number.parseInt(rangeMatch[4], 10);
    if (Number.isFinite(p1) && Number.isFinite(p2) && p1 > 0 && p2 > 0) {
      return { pStart: Math.min(p1, p2), pEnd: Math.max(p1, p2) };
    }
  }

  // Frameshift: p.Ser1982ArgfsTer22, p.Ser1982fs, p.S1982Rfs*22, p.S1982_L1983delinsRfs*22
  const fs = parseFrameshift(body);
  if (fs) {
    const pos = Number.parseInt(fs.pos, 10);
    const endPos = fs.endPos ? Number.parseInt(fs.endPos, 10) : pos;
    if (Number.isFinite(pos) && pos > 0 && Number.isFinite(endPos) && endPos > 0) {
      return { pStart: Math.min(pos, endPos), pEnd: Math.max(pos, endPos) };
    }
  }

  // Single substitution / synonymous / nonsense / start-loss: p.Arg1699Trp, p.Thr854=, p.Gln163Ter, p.Met1?
  const sub = parseSingleSubstitution(body);
  if (sub) {
    const pos = Number.parseInt(sub.pos, 10);
    if (Number.isFinite(pos) && pos > 0) return { pStart: pos, pEnd: pos };
  }

  // Single-residue del, dup, delins, ext, synonymous '=' or unknown '?': p.Phe508del, p.Ter100Argext*5, p.Ter100ext*5, p.Met1?
  const singleOp = body.match(
    /^([A-Za-z*]{1,4})(\d+)(?:=|\?|del|dup|delins|(?:[A-Za-z*]{1,4})?ext)/i
  );
  if (singleOp && normalizeSingleAa(singleOp[1])) {
    const pos = Number.parseInt(singleOp[2], 10);
    if (Number.isFinite(pos) && pos > 0) return { pStart: pos, pEnd: pos };
  }

  return null;
}

// FIRST SAFETY CHECK for coding-region variants in 3-column HGVS.p mode:
// For codon n, valid coding nucleotide positions are strictly 3n, 3n-1, or 3n-2 ([3n-2, 3n]).
// For multi-nucleotide variants (e.g. c.300_302del -> codons 100–101, or c.1521_1523del -> codons 507–508),
// every codon referenced in HGVS.p [pStart, pEnd] must be touched by [cStart, cEnd] via {3n-2, 3n-1, 3n},
// i.e. pStart >= ceil(cStart/3) && pEnd <= ceil(cEnd/3).
function getCodingCodonMismatch(
  gene: string,
  hgvsC: string,
  proteinP: string
): CodingCodonMismatch | null {
  if (gene.trim().toUpperCase() === 'OAZ1') return null; // Programmed ribosomal frameshift exception
  if (isThreePrimeUtrHgvs(hgvsC)) return null; // 3' UTR non-coding region: never run codon arithmetic check
  if (shouldBypassArithmeticCodonCheck(hgvsC, proteinP)) return null; // Indels/dup/ins/delins/frameshift: BYPASS_ARITHMETIC
  const cRange = parseCodingPositionRange(hgvsC);
  if (!cRange) return null;
  const pRange = parseProteinCodonRange(proteinP);
  if (!pRange) return null;

  const expectedCodonStart = Math.ceil(cRange.cStart / 3);
  const expectedCodonEnd = Math.ceil(cRange.cEnd / 3);
  const expectedCdnaMin = pRange.pStart * 3 - 2;
  const expectedCdnaMax = pRange.pEnd * 3;

  // Every codon in [pStart, pEnd] must contain at least one nucleotide from [cStart, cEnd]
  // (for single-base variants: cStart === cEnd -> expectedCodonStart === expectedCodonEnd === pStart === pEnd;
  // for multi-nucleotide deletions like c.300_302del [codons 100–101]: passes codon 100, codon 101, or 100–101,
  // and rejects disjoint codons like 102 or over-wide spans like 90–102).
  if (pRange.pStart >= expectedCodonStart && pRange.pEnd <= expectedCodonEnd) {
    return null;
  }

  return {
    cStart: cRange.cStart,
    cEnd: cRange.cEnd,
    expectedCodonStart,
    expectedCodonEnd,
    inputCodonStart: pRange.pStart,
    inputCodonEnd: pRange.pEnd,
    expectedCdnaMin,
    expectedCdnaMax,
  };
}

// Verify whether a coding variant's nucleotide position(s) match codon n range (3n-2, 3n-1, 3n)
function isSubstitutionCodonConsistent(hgvsC: string, proteinP: string): boolean {
  return getCodingCodonMismatch('', hgvsC, proteinP) === null;
}

// Mode 3col_protein: Cross-check HGVS.p across prioritized transcripts
// Order: 1) MANE Select (newest -> oldest, including ClinVar historical versions), 2) MANE Plus Clinical, 3) Canonical, 4) Non-canonical
interface RefNucleotideTranscriptResolution {
  resolvedTranscript: string;
  transcriptSource: TranscriptSource;
  liftedHgvsC?: string;
  proteinCheckStatus: ProteinCheckStatus;
  proteinCheckNote?: string;
  maneWarning?: string;
  discardedTranscripts?: string[];
  hadTransientError?: boolean;
  vepCoords: VepGenomicResolution | null;
}

// =============================================================================
// Generic Historical RefSeq CDS Sweep, Translation & Unique Flanking Liftover
// =============================================================================
// Handles variants reported on earlier RefSeq versions with shifted CDS starts
// (or NCBI RefSeq isoforms absent from Ensembl's GRCh38 VEP cache) without any
// hardcoding and with strict reference-nucleotide + translated HGVS.p validation.

const STANDARD_CODON_TABLE: Record<string, string> = {
  TTT: 'Phe', TTC: 'Phe', TTA: 'Leu', TTG: 'Leu',
  CTT: 'Leu', CTC: 'Leu', CTA: 'Leu', CTG: 'Leu',
  ATT: 'Ile', ATC: 'Ile', ATA: 'Ile', ATG: 'Met',
  GTT: 'Val', GTC: 'Val', GTA: 'Val', GTG: 'Val',
  TCT: 'Ser', TCC: 'Ser', TCA: 'Ser', TCG: 'Ser',
  CCT: 'Pro', CCC: 'Pro', CCA: 'Pro', CCG: 'Pro',
  ACT: 'Thr', ACC: 'Thr', ACA: 'Thr', ACG: 'Thr',
  GCT: 'Ala', GCC: 'Ala', GCA: 'Ala', GCG: 'Ala',
  TAT: 'Tyr', TAC: 'Tyr', TAA: 'Ter', TAG: 'Ter',
  CAT: 'His', CAC: 'His', CAA: 'Gln', CAG: 'Gln',
  AAT: 'Asn', AAC: 'Asn', AAA: 'Lys', AAG: 'Lys',
  GAT: 'Asp', GAC: 'Asp', GAA: 'Glu', GAG: 'Glu',
  TGT: 'Cys', TGC: 'Cys', TGA: 'Ter', TGG: 'Trp',
  CGT: 'Arg', CGC: 'Arg', CGA: 'Arg', CGG: 'Arg',
  AGT: 'Ser', AGC: 'Ser', AGA: 'Arg', AGG: 'Arg',
  GGT: 'Gly', GGC: 'Gly', GGA: 'Gly', GGG: 'Gly',
};

const MITO_CODON_TABLE: Record<string, string> = {
  ...STANDARD_CODON_TABLE,
  ATA: 'Met',
  TGA: 'Trp',
  AGA: 'Ter',
  AGG: 'Ter',
};

const ncbiCdsMemCache = new Map<string, string | null>();

async function fetchNcbiRefSeqCdsBatch(
  accessions: string[],
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const toFetch: string[] = [];
  const seen = new Set<string>();

  for (const raw of accessions) {
    const acc = raw.trim().replace(/^nm_/i, 'NM_');
    if (!/^NM_\d+\.\d+$/i.test(acc)) continue;
    const key = acc.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (ncbiCdsMemCache.has(key)) {
      const cached = ncbiCdsMemCache.get(key);
      if (cached) result.set(key, cached);
    } else {
      toFetch.push(key);
    }
  }

  // Fetch uncached accessions in compact batches (up to 18 per call) via NCBI nuccore fasta_cds_na
  for (let i = 0; i < toFetch.length; i += 18) {
    const batch = toFetch.slice(i, i + 18);
    try {
      const url = `${NCBI_BASE}/efetch.fcgi?db=nuccore&id=${encodeURIComponent(batch.join(','))}&rettype=fasta_cds_na&retmode=text&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
      const resp = await throttledNcbiFetch(url, delayMs, useNcbiApiKey, requestApiKey);
      if (!resp.ok) continue;
      const text = await resp.text();
      if (!text || !text.includes('>')) continue;

      const parsedBatch = new Map<string, string>();
      let currentAcc = '';
      let seqParts: string[] = [];
      const flushCurrent = () => {
        if (!currentAcc || seqParts.length === 0) return;
        const seq = seqParts.join('').replace(/[^ACGTN]/gi, '').toUpperCase();
        if (seq.length >= 6) {
          const prev = parsedBatch.get(currentAcc);
          if (!prev || seq.length > prev.length) {
            parsedBatch.set(currentAcc, seq);
          }
        }
      };

      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('>')) {
          flushCurrent();
          seqParts = [];
          const m = line.match(/\|(NM_\d+\.\d+)_cds_/i) || line.match(/\b(NM_\d+\.\d+)\b/i);
          currentAcc = m ? m[1].toUpperCase() : '';
        } else if (currentAcc) {
          seqParts.push(line);
        }
      }
      flushCurrent();

      for (const acc of batch) {
        const seq = parsedBatch.get(acc) ?? null;
        setBoundedMapEntry(ncbiCdsMemCache, acc, seq, 1800);
        if (seq) result.set(acc, seq);
      }
    } catch {
      // Fault-tolerant: skip failed batch without poisoning cache
    }
  }

  return result;
}

const ncbiMrnaMemCache = new Map<string, string | null>();

async function fetchNcbiRefSeqMrnaBatch(
  accessions: string[],
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const toFetch: string[] = [];
  const seen = new Set<string>();

  for (const raw of accessions) {
    const acc = raw.trim().replace(/^nm_/i, 'NM_');
    if (!/^NM_\d+\.\d+$/i.test(acc)) continue;
    const key = acc.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (ncbiMrnaMemCache.has(key)) {
      const cached = ncbiMrnaMemCache.get(key);
      if (cached) result.set(key, cached);
    } else {
      toFetch.push(key);
    }
  }

  // Fetch full spliced RefSeq mRNA sequences (including 5' UTR + CDS + 3' UTR) in compact batches
  for (let i = 0; i < toFetch.length; i += 10) {
    const batch = toFetch.slice(i, i + 10);
    try {
      const url = `${NCBI_BASE}/efetch.fcgi?db=nuccore&id=${encodeURIComponent(batch.join(','))}&rettype=fasta&retmode=text&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
      const resp = await throttledNcbiFetch(url, delayMs, useNcbiApiKey, requestApiKey);
      if (!resp.ok) continue;
      const text = await resp.text();
      if (!text || !text.includes('>')) continue;

      const parsedBatch = new Map<string, string>();
      let currentAcc = '';
      let seqParts: string[] = [];
      const flushCurrent = () => {
        if (!currentAcc || seqParts.length === 0) return;
        const seq = seqParts.join('').replace(/[^ACGTN]/gi, '').toUpperCase();
        if (seq.length >= 20) {
          const prev = parsedBatch.get(currentAcc);
          if (!prev || seq.length > prev.length) {
            parsedBatch.set(currentAcc, seq);
          }
        }
      };

      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('>')) {
          flushCurrent();
          seqParts = [];
          const m = line.match(/^>(?:gi\|\d+\|ref\|)?(NM_\d+\.\d+)\b/i) || line.match(/\b(NM_\d+\.\d+)\b/i);
          currentAcc = m ? m[1].toUpperCase() : '';
        } else if (currentAcc) {
          seqParts.push(line);
        }
      }
      flushCurrent();

      for (const acc of batch) {
        const seq = parsedBatch.get(acc) ?? null;
        setBoundedMapEntry(ncbiMrnaMemCache, acc, seq, 900);
        if (seq) result.set(acc, seq);
      }
    } catch {
      // Fault-tolerant: skip failed batch without poisoning cache
    }
  }

  return result;
}


interface ParsedCodingMutation {
  kind: 'snv' | 'del' | 'dup' | 'ins' | 'delins';
  cStart: number; // 1-based start (for ins: flanking left base)
  cEnd: number;   // 1-based end (for ins: flanking right base = cStart + 1)
  explicitRef: string;
  altSeq: string; // alt base(s) for snv/ins/delins
}

function parseCodingMutationForCds(normalizedHgvs: string): ParsedCodingMutation | null {
  const clean = normalizedHgvs.trim();
  if (!/^c\.\d+/i.test(clean) || /[+-]\d+/.test(clean)) return null;

  const snv = clean.match(/^c\.(\d+)([ACGT])>([ACGT])$/i);
  if (snv) {
    const pos = Number.parseInt(snv[1], 10);
    if (!Number.isFinite(pos) || pos <= 0) return null;
    return {
      kind: 'snv',
      cStart: pos,
      cEnd: pos,
      explicitRef: snv[2].toUpperCase(),
      altSeq: snv[3].toUpperCase(),
    };
  }

  const singleDelDup = clean.match(/^c\.(\d+)(del|dup)([ACGT]*)$/i);
  if (singleDelDup) {
    const pos = Number.parseInt(singleDelDup[1], 10);
    if (!Number.isFinite(pos) || pos <= 0) return null;
    const explicitRef = (singleDelDup[3] || '').toUpperCase();
    const span = Math.max(1, explicitRef.length);
    return {
      kind: singleDelDup[2].toLowerCase() === 'dup' ? 'dup' : 'del',
      cStart: pos,
      cEnd: pos + span - 1,
      explicitRef,
      altSeq: '',
    };
  }

  const rangeDelDup = clean.match(/^c\.(\d+)_(\d+)(del|dup)([ACGT]*)$/i);
  if (rangeDelDup) {
    const p1 = Number.parseInt(rangeDelDup[1], 10);
    const p2 = Number.parseInt(rangeDelDup[2], 10);
    if (!Number.isFinite(p1) || !Number.isFinite(p2) || p1 <= 0 || p2 < p1) return null;
    const explicitRef = (rangeDelDup[4] || '').toUpperCase();
    return {
      kind: rangeDelDup[3].toLowerCase() === 'dup' ? 'dup' : 'del',
      cStart: p1,
      cEnd: p2,
      explicitRef: explicitRef.length === p2 - p1 + 1 ? explicitRef : '',
      altSeq: '',
    };
  }

  const ins = clean.match(/^c\.(\d+)_(\d+)ins([ACGT]+)$/i);
  if (ins) {
    const p1 = Number.parseInt(ins[1], 10);
    const p2 = Number.parseInt(ins[2], 10);
    if (!Number.isFinite(p1) || !Number.isFinite(p2) || p1 <= 0 || p2 !== p1 + 1) return null;
    return {
      kind: 'ins',
      cStart: p1,
      cEnd: p2,
      explicitRef: '',
      altSeq: ins[3].toUpperCase(),
    };
  }

  const delins = clean.match(/^c\.(\d+)(?:_(\d+))?delins([ACGT]+)$/i);
  if (delins) {
    const p1 = Number.parseInt(delins[1], 10);
    const p2 = delins[2] ? Number.parseInt(delins[2], 10) : p1;
    if (!Number.isFinite(p1) || !Number.isFinite(p2) || p1 <= 0 || p2 < p1) return null;
    return {
      kind: 'delins',
      cStart: p1,
      cEnd: p2,
      explicitRef: '',
      altSeq: delins[3].toUpperCase(),
    };
  }

  return null;
}

function translateCdsToAaList(cds: string, isMito = false): string[] {
  const table = isMito ? MITO_CODON_TABLE : STANDARD_CODON_TABLE;
  const aa: string[] = [];
  for (let i = 0; i + 2 < cds.length; i += 3) {
    const codon = cds.slice(i, i + 3);
    const res = table[codon] ?? 'Xaa';
    aa.push(res);
    if (res === 'Ter') break;
  }
  return aa;
}

function simulateCodingVariantOnCds(
  cdsSeq: string,
  normalizedHgvs: string,
  isMito = false
): { hgvsP: string; refVerified: boolean } | null {
  const mut = parseCodingMutationForCds(normalizedHgvs);
  if (!mut) return null;
  if (mut.cEnd > cdsSeq.length || mut.cStart < 1) return null;

  let mutCds = '';
  let refVerified = false;

  if (mut.kind === 'snv') {
    if (cdsSeq[mut.cStart - 1] !== mut.explicitRef) return null;
    refVerified = true;
    mutCds = cdsSeq.slice(0, mut.cStart - 1) + mut.altSeq + cdsSeq.slice(mut.cStart);
  } else if (mut.kind === 'del') {
    const actualRef = cdsSeq.slice(mut.cStart - 1, mut.cEnd);
    if (mut.explicitRef && actualRef !== mut.explicitRef) return null;
    refVerified = Boolean(mut.explicitRef);
    mutCds = cdsSeq.slice(0, mut.cStart - 1) + cdsSeq.slice(mut.cEnd);
  } else if (mut.kind === 'dup') {
    const actualRef = cdsSeq.slice(mut.cStart - 1, mut.cEnd);
    if (mut.explicitRef && actualRef !== mut.explicitRef) return null;
    refVerified = Boolean(mut.explicitRef);
    mutCds = cdsSeq.slice(0, mut.cEnd) + actualRef + cdsSeq.slice(mut.cEnd);
  } else if (mut.kind === 'ins') {
    mutCds = cdsSeq.slice(0, mut.cStart) + mut.altSeq + cdsSeq.slice(mut.cStart);
  } else if (mut.kind === 'delins') {
    mutCds = cdsSeq.slice(0, mut.cStart - 1) + mut.altSeq + cdsSeq.slice(mut.cEnd);
  }

  const wtAa = translateCdsToAaList(cdsSeq, isMito);
  const mutAa = translateCdsToAaList(mutCds, isMito);
  if (wtAa.length < 2 || mutAa.length < 1) return null;

  // Find first differing residue (automatically aligns to 3' most-shifted first changed residue for frameshifts/indels)
  const minLen = Math.min(wtAa.length, mutAa.length);
  let firstDiff = -1;
  for (let i = 0; i < minLen; i++) {
    if (wtAa[i] !== mutAa[i]) {
      firstDiff = i;
      break;
    }
  }
  if (firstDiff === -1 && wtAa.length !== mutAa.length) {
    firstDiff = minLen;
  }

  // Identical protein -> synonymous
  if (firstDiff === -1) {
    const affectedCodonIdx = Math.min(wtAa.length - 1, Math.floor((mut.cStart - 1) / 3));
    return { hgvsP: `p.${wtAa[affectedCodonIdx]}${affectedCodonIdx + 1}=`, refVerified };
  }

  // Start codon altered -> start-loss
  if (firstDiff === 0) {
    return { hgvsP: 'p.Met1?', refVerified };
  }

  // Stop codon altered -> stop-loss or synonymous stop
  if (firstDiff === wtAa.length - 1 && wtAa[firstDiff] === 'Ter') {
    if (mutAa[firstDiff] === 'Ter') {
      return { hgvsP: `p.Ter${firstDiff + 1}=`, refVerified };
    }
    const nextStopIdx = mutAa.indexOf('Ter', firstDiff);
    const extDist = nextStopIdx > firstDiff ? String(nextStopIdx - firstDiff) : '?';
    return { hgvsP: `p.Ter${firstDiff + 1}${mutAa[firstDiff]}extTer${extDist}`, refVerified };
  }

  const lenDelta = mutCds.length - cdsSeq.length;
  const isFrameshift = lenDelta % 3 !== 0;

  // Nonsense or immediate-stop frameshift (stop occurs at firstDiff)
  if (mutAa[firstDiff] === 'Ter') {
    return { hgvsP: `p.${wtAa[firstDiff]}${firstDiff + 1}Ter`, refVerified };
  }

  if (isFrameshift) {
    const stopIdx = mutAa.indexOf('Ter', firstDiff);
    const dist = stopIdx > firstDiff ? String(stopIdx - firstDiff + 1) : '';
    return {
      hgvsP: `p.${wtAa[firstDiff]}${firstDiff + 1}${mutAa[firstDiff]}fs${dist ? `Ter${dist}` : ''}`,
      refVerified,
    };
  }

  // Single-residue substitution (missense)
  if (wtAa.length === mutAa.length) {
    let tailIdentical = true;
    for (let i = firstDiff + 1; i < wtAa.length; i++) {
      if (wtAa[i] !== mutAa[i]) {
        tailIdentical = false;
        break;
      }
    }
    if (tailIdentical) {
      return { hgvsP: `p.${wtAa[firstDiff]}${firstDiff + 1}${mutAa[firstDiff]}`, refVerified };
    }
  }

  // In-frame deletion / insertion / duplication / delins
  let wtEnd = wtAa.length - 1;
  let mutEnd = mutAa.length - 1;
  while (wtEnd >= firstDiff && mutEnd >= firstDiff && wtAa[wtEnd] === mutAa[mutEnd]) {
    wtEnd--;
    mutEnd--;
  }
  const wtSlice = wtAa.slice(firstDiff, wtEnd + 1);
  const mutSlice = mutAa.slice(firstDiff, mutEnd + 1);

  if (mutSlice.length === 0 && wtSlice.length > 0) {
    if (wtSlice.length === 1) {
      return { hgvsP: `p.${wtAa[firstDiff]}${firstDiff + 1}del`, refVerified };
    }
    return { hgvsP: `p.${wtAa[firstDiff]}${firstDiff + 1}_${wtAa[wtEnd]}${wtEnd + 1}del`, refVerified };
  }

  if (wtSlice.length === 0 && mutSlice.length > 0) {
    // Check if the inserted AA sequence duplicates the immediately preceding residues
    const dupStart = firstDiff - mutSlice.length;
    if (
      dupStart >= 0 &&
      wtAa.slice(dupStart, firstDiff).join('') === mutSlice.join('')
    ) {
      if (mutSlice.length === 1) {
        return { hgvsP: `p.${wtAa[dupStart]}${dupStart + 1}dup`, refVerified };
      }
      return {
        hgvsP: `p.${wtAa[dupStart]}${dupStart + 1}_${wtAa[firstDiff - 1]}${firstDiff}dup`,
        refVerified,
      };
    }
    const leftIdx = Math.max(0, firstDiff - 1);
    const rightIdx = Math.min(wtAa.length - 1, firstDiff);
    return {
      hgvsP: `p.${wtAa[leftIdx]}${leftIdx + 1}_${wtAa[rightIdx]}${rightIdx + 1}ins${mutSlice.join('')}`,
      refVerified,
    };
  }

  if (wtSlice.length === 1) {
    return { hgvsP: `p.${wtAa[firstDiff]}${firstDiff + 1}delins${mutSlice.join('')}`, refVerified };
  }
  return {
    hgvsP: `p.${wtAa[firstDiff]}${firstDiff + 1}_${wtAa[wtEnd]}${wtEnd + 1}delins${mutSlice.join('')}`,
    refVerified,
  };
}

function liftCodingVariantBetweenCds(
  sourceCds: string,
  targetCds: string,
  normalizedHgvs: string
): { liftedHgvsC: string; deltaC: number } | null {
  const mut = parseCodingMutationForCds(normalizedHgvs);
  if (!mut) return null;
  if (mut.cEnd > sourceCds.length || mut.cStart < 1) return null;

  const refStart0 = mut.cStart - 1;
  const refEnd0 = mut.cEnd; // exclusive
  const refSpan = sourceCds.slice(refStart0, refEnd0);
  if (!refSpan) return null;

  // Try increasingly wide flanking anchors and require a UNIQUE exact match in targetCds (min 24 bp anchor)
  for (const flank of [24, 42, 65]) {
    let aStart = Math.max(0, refStart0 - flank);
    let aEnd = Math.min(sourceCds.length, refEnd0 + flank);
    // Near CDS boundaries, extend the opposite side so total anchor stays >= 30 bp when possible
    if (aEnd - aStart < 30) {
      if (aStart === 0) aEnd = Math.min(sourceCds.length, aStart + 36);
      else if (aEnd === sourceCds.length) aStart = Math.max(0, aEnd - 36);
    }
    const anchor = sourceCds.slice(aStart, aEnd);
    if (anchor.length < 24) continue;

    const firstHit = targetCds.indexOf(anchor);
    if (firstHit === -1) continue;
    // Reject ambiguous/duplicated anchor sequences inside targetCds
    if (targetCds.indexOf(anchor, firstHit + 1) !== -1) continue;

    const deltaC = firstHit - aStart;
    const newStart = mut.cStart + deltaC;
    const newEnd = mut.cEnd + deltaC;
    if (newStart < 1 || newEnd > targetCds.length) return null;
    if (targetCds.slice(newStart - 1, newEnd) !== refSpan) return null;

    let liftedHgvsC = '';
    if (mut.kind === 'snv') {
      liftedHgvsC = `c.${newStart}${mut.explicitRef}>${mut.altSeq}`;
    } else if (mut.kind === 'del') {
      liftedHgvsC = newStart === newEnd ? `c.${newStart}del` : `c.${newStart}_${newEnd}del`;
    } else if (mut.kind === 'dup') {
      liftedHgvsC = newStart === newEnd ? `c.${newStart}dup` : `c.${newStart}_${newEnd}dup`;
    } else if (mut.kind === 'ins') {
      liftedHgvsC = `c.${newStart}_${newEnd}ins${mut.altSeq}`;
    } else if (mut.kind === 'delins') {
      liftedHgvsC =
        newStart === newEnd
          ? `c.${newStart}delins${mut.altSeq}`
          : `c.${newStart}_${newEnd}delins${mut.altSeq}`;
    }

    if (!liftedHgvsC) return null;
    return { liftedHgvsC, deltaC };
  }

  return null;
}

function mrnaIndexToHgvsPos(pos0: number, cdsStart0: number, cdsEnd0: number): string {
  if (pos0 < cdsStart0) {
    return `-${cdsStart0 - pos0}`;
  }
  if (pos0 < cdsEnd0) {
    return `${pos0 - cdsStart0 + 1}`;
  }
  return `*${pos0 - cdsEnd0 + 1}`;
}

function liftCodingVariantToTargetMrna(
  sourceCds: string,
  targetCds: string,
  targetMrna: string,
  normalizedHgvs: string
): { liftedHgvsC: string; region: '5_prime_utr' | 'cds' | '3_prime_utr' | 'boundary' } | null {
  const mut = parseCodingMutationForCds(normalizedHgvs);
  if (!mut) return null;
  if (mut.cEnd > sourceCds.length || mut.cStart < 1) return null;

  // Locate the exact unique CDS span inside the full spliced target mRNA
  const cdsStart0 = targetMrna.indexOf(targetCds);
  if (cdsStart0 === -1) return null;
  if (targetMrna.indexOf(targetCds, cdsStart0 + 1) !== -1) return null;
  const cdsEnd0 = cdsStart0 + targetCds.length;

  const refStart0 = mut.cStart - 1;
  const refEnd0 = mut.cEnd; // exclusive
  const refSpan = sourceCds.slice(refStart0, refEnd0);
  if (!refSpan) return null;

  // Build candidate anchor windows: symmetric flanking first, then one-sided right/left anchors
  // (critical when a historical N-/C-terminal variant sits within 24 bp of the 5' TSS or 3' end of targetMrna).
  const anchorWindows: Array<[number, number]> = [];
  for (const flank of [24, 42, 65]) {
    let aStart = Math.max(0, refStart0 - flank);
    let aEnd = Math.min(sourceCds.length, refEnd0 + flank);
    if (aEnd - aStart < 30) {
      if (aStart === 0) aEnd = Math.min(sourceCds.length, aStart + 36);
      else if (aEnd === sourceCds.length) aStart = Math.max(0, aEnd - 36);
    }
    anchorWindows.push([aStart, aEnd]);
  }
  for (const flank of [30, 48, 72]) {
    // Right-anchored (variant at/near 5' start of targetMrna)
    anchorWindows.push([refStart0, Math.min(sourceCds.length, refEnd0 + flank)]);
    // Left-anchored (variant at/near 3' end of targetMrna)
    anchorWindows.push([Math.max(0, refStart0 - flank), refEnd0]);
  }

  for (const [aStart, aEnd] of anchorWindows) {
    const anchor = sourceCds.slice(aStart, aEnd);
    if (anchor.length < 24) continue;

    const firstHit = targetMrna.indexOf(anchor);
    if (firstHit === -1) continue;
    if (targetMrna.indexOf(anchor, firstHit + 1) !== -1) continue;

    const targetStart0 = firstHit + (refStart0 - aStart);
    const targetEnd0 = targetStart0 + refSpan.length;
    if (targetStart0 < 0 || targetEnd0 > targetMrna.length) return null;
    if (targetMrna.slice(targetStart0, targetEnd0) !== refSpan) return null;

    const startStr = mrnaIndexToHgvsPos(targetStart0, cdsStart0, cdsEnd0);
    const endStr = mrnaIndexToHgvsPos(targetEnd0 - 1, cdsStart0, cdsEnd0);

    let liftedHgvsC = '';
    if (mut.kind === 'snv') {
      liftedHgvsC = `c.${startStr}${mut.explicitRef}>${mut.altSeq}`;
    } else if (mut.kind === 'del') {
      liftedHgvsC = startStr === endStr ? `c.${startStr}del` : `c.${startStr}_${endStr}del`;
    } else if (mut.kind === 'dup') {
      liftedHgvsC = startStr === endStr ? `c.${startStr}dup` : `c.${startStr}_${endStr}dup`;
    } else if (mut.kind === 'ins') {
      liftedHgvsC = `c.${startStr}_${endStr}ins${mut.altSeq}`;
    } else if (mut.kind === 'delins') {
      liftedHgvsC =
        startStr === endStr
          ? `c.${startStr}delins${mut.altSeq}`
          : `c.${startStr}_${endStr}delins${mut.altSeq}`;
    }
    if (!liftedHgvsC) return null;

    const lastIdx0 = targetEnd0 - 1;
    const region =
      lastIdx0 < cdsStart0
        ? '5_prime_utr'
        : targetStart0 >= cdsEnd0
          ? '3_prime_utr'
          : targetStart0 >= cdsStart0 && lastIdx0 < cdsEnd0
            ? 'cds'
            : 'boundary';

    return { liftedHgvsC, region };
  }

  return null;
}

function rewriteIntronicHgvsAnchor(
  normalizedHgvs: string,
  oldAnchorPos: number,
  newAnchorPos: number,
  sign: '+' | '-'
): string | null {
  const clean = normalizedHgvs.trim();
  const delta = newAnchorPos - oldAnchorPos;
  const escapedSign = sign === '+' ? '\\+' : '-';

  // 1) Pure intronic range: c.294+1_294+4delGTAA -> c.141+1_141+4delGTAA
  const pureRangeRe = new RegExp(`^c\\.${oldAnchorPos}${escapedSign}(\\d+)_${oldAnchorPos}${escapedSign}(\\d+)(.*)$`, 'i');
  const pureRange = clean.match(pureRangeRe);
  if (pureRange) {
    return `c.${newAnchorPos}${sign}${pureRange[1]}_${newAnchorPos}${sign}${pureRange[2]}${pureRange[3]}`;
  }

  // 2) Exon-to-intron junction spanning range: c.290_294+2del -> c.137_141+2del
  const exonToIntronRe = new RegExp(`^c\\.(\\d+)_${oldAnchorPos}${escapedSign}(\\d+)(.*)$`, 'i');
  const exonToIntron = clean.match(exonToIntronRe);
  if (exonToIntron) {
    const shiftedExonStart = Number.parseInt(exonToIntron[1], 10) + delta;
    if (!Number.isFinite(shiftedExonStart) || shiftedExonStart < 1) return null;
    return `c.${shiftedExonStart}_${newAnchorPos}${sign}${exonToIntron[2]}${exonToIntron[3]}`;
  }

  // 3) Intron-to-exon junction spanning range: c.295-2_298del -> c.142-2_145del
  const intronToExonRe = new RegExp(`^c\\.${oldAnchorPos}${escapedSign}(\\d+)_(\\d+)(.*)$`, 'i');
  const intronToExon = clean.match(intronToExonRe);
  if (intronToExon) {
    const shiftedExonEnd = Number.parseInt(intronToExon[2], 10) + delta;
    if (!Number.isFinite(shiftedExonEnd) || shiftedExonEnd < 1) return null;
    return `c.${newAnchorPos}${sign}${intronToExon[1]}_${shiftedExonEnd}${intronToExon[3]}`;
  }

  // 4) Single intronic site: c.294+1G>A, c.294+2dupT, c.294+1del -> c.141+1G>A
  const singleSiteRe = new RegExp(`^c\\.${oldAnchorPos}${escapedSign}(\\d+)(.*)$`, 'i');
  const singleSite = clean.match(singleSiteRe);
  if (singleSite) {
    return `c.${newAnchorPos}${sign}${singleSite[1]}${singleSite[2]}`;
  }

  return null;
}

// Generic historical intronic (c.XXXX±P) exon-boundary liftover when an earlier RefSeq version had a shifted ATG/CDS.
// Verifies BOTH (1) unique >=20bp (or >=12bp exon 1) exon-edge CDS sequence match between historical and current RefSeq
// AND (2) exact genomic reference nucleotide at the lifted exon boundary + strict Ensembl VEP GRCh38 confirmation.
async function resolveHistoricalIntronicRefSeqViaCds(params: {
  gene: string;
  catalog: GeneTranscriptCatalog;
  normalizedHgvs: string;
  intronicAnchor: IntronicAnchor;
  explicitHistoricalTx?: string;
  delayMs: number;
  useNcbiApiKey?: boolean;
  requestApiKey?: string;
}): Promise<{
  resolvedTranscript: string;
  transcriptSource: TranscriptSource;
  liftedHgvsC: string;
  historicalTranscript: string;
  note: string;
  vepCoords: VepGenomicResolution;
} | null> {
  const {
    gene,
    catalog,
    normalizedHgvs,
    intronicAnchor,
    explicitHistoricalTx,
    delayMs,
    useNcbiApiKey = false,
    requestApiKey,
  } = params;

  await populateNcbiRefseqsForGene(catalog, delayMs, useNcbiApiKey, requestApiKey);

  // Build prioritized current targets that have Ensembl exon-CDS boundary geometry
  const targets: Array<{
    acc: string;
    base: string;
    version: number;
    source: TranscriptSource;
    geom: TranscriptGeometry;
  }> = [];
  const seenBases = new Set<string>();
  const addTarget = (acc: string | undefined, source: TranscriptSource) => {
    const clean = (acc || '').trim().replace(/^nm_/i, 'NM_');
    if (!/^NM_\d+\.\d+$/i.test(clean)) return;
    const { base, version } = parseTranscriptVersion(clean);
    if (!base || seenBases.has(base)) return;
    const enstBase = catalog.refseqToEnstBase[base];
    const geom = enstBase ? catalog.geometryByEnstBase[enstBase] : undefined;
    if (!geom || geom.boundaries.length === 0) return;
    seenBases.add(base);
    targets.push({ acc: clean.toUpperCase(), base, version, source, geom });
  };

  if (explicitHistoricalTx) {
    const { base: expBase } = parseTranscriptVersion(explicitHistoricalTx);
    const sameBaseCurrent = [
      catalog.maneSelect,
      ...catalog.manePlusClinical,
      catalog.canonicalRefseq,
      ...catalog.ncbiRefseqs,
      ...catalog.nonCanonicalRefseqs,
    ].find((acc) => acc && parseTranscriptVersion(acc).base === expBase);
    if (sameBaseCurrent) {
      addTarget(sameBaseCurrent, scoreTranscriptCandidate(sameBaseCurrent, catalog).source);
    }
  }
  addTarget(catalog.maneSelect, 'MANE Select (Ensembl)');
  for (const mpc of catalog.manePlusClinical) addTarget(mpc, 'MANE Plus Clinical');
  addTarget(catalog.canonicalRefseq, 'Canónico (Ensembl/RefSeq)');
  for (const ncbiNm of catalog.ncbiRefseqs) {
    if (targets.length >= 5) break;
    addTarget(ncbiNm, scoreTranscriptCandidate(ncbiNm, catalog).source);
  }

  if (targets.length === 0) return null;

  // Build historical candidates list
  const histCandidates: Array<{ acc: string; base: string; version: number; isPrimary: boolean }> = [];
  if (explicitHistoricalTx) {
    const cleanExp = explicitHistoricalTx.trim().replace(/^nm_/i, 'NM_').toUpperCase();
    const { base, version } = parseTranscriptVersion(cleanExp);
    histCandidates.push({ acc: cleanExp, base, version, isPrimary: true });
  } else {
    for (const t of targets) {
      const isPrimary =
        t.source === 'MANE Select (Ensembl)' ||
        t.source === 'MANE Plus Clinical' ||
        t.source === 'Canónico (Ensembl/RefSeq)';
      const maxPrior = isPrimary ? 12 : 6;
      for (let v = t.version - 1; v >= Math.max(1, t.version - maxPrior); v--) {
        histCandidates.push({ acc: `${t.base}.${v}`, base: t.base, version: v, isPrimary });
      }
    }
  }

  if (histCandidates.length === 0) return null;

  const evalPass = async (passHists: typeof histCandidates) => {
    if (passHists.length === 0) return null;
    const toFetch = Array.from(
      new Set([...targets.map((t) => t.acc), ...passHists.map((h) => h.acc)])
    );
    const cdsMap = await fetchNcbiRefSeqCdsBatch(toFetch, delayMs, useNcbiApiKey, requestApiKey);
    if (cdsMap.size === 0) return null;

    const orderedHists = [...passHists].sort((a, b) => {
      const sA = scoreTranscriptCandidate(a.acc, catalog).score;
      const sB = scoreTranscriptCandidate(b.acc, catalog).score;
      return sB - sA;
    });

    for (const hist of orderedHists) {
      const oldCds = cdsMap.get(hist.acc);
      if (!oldCds || intronicAnchor.anchorPos < 1 || intronicAnchor.anchorPos > oldCds.length) {
        continue;
      }

      const sameBaseTarget = targets.find((t) => t.base === hist.base);
      const targetOrder = [
        ...(sameBaseTarget ? [sameBaseTarget] : []),
        ...targets.filter((t) => t.base !== hist.base),
      ];

      for (const target of targetOrder) {
        if (target.acc === hist.acc) continue;
        const targetCds = cdsMap.get(target.acc);
        if (!targetCds) continue;

        for (const b of target.geom.boundaries) {
          let newAnchorPos = 0;
          if (intronicAnchor.sign === '+') {
            if (!b.hasDonorAfter) continue;
            if (b.cdsEnd === intronicAnchor.anchorPos && target.base === hist.base) continue;
            const edgeLen = Math.min(28, b.cdsEnd);
            const minEdgeLen = b.cdsStart === 1 ? 12 : 20;
            if (edgeLen < minEdgeLen || intronicAnchor.anchorPos < edgeLen) continue;
            const edgeSeq = targetCds.slice(b.cdsEnd - edgeLen, b.cdsEnd);
            if (!edgeSeq || edgeSeq.length < minEdgeLen) continue;
            const oldEdge = oldCds.slice(intronicAnchor.anchorPos - edgeLen, intronicAnchor.anchorPos);
            if (oldEdge !== edgeSeq) continue;
            // Require strict uniqueness of the exon-edge sequence in both historical and current CDS
            if (oldCds.indexOf(edgeSeq) !== oldCds.lastIndexOf(edgeSeq)) continue;
            if (targetCds.indexOf(edgeSeq) !== targetCds.lastIndexOf(edgeSeq)) continue;
            newAnchorPos = b.cdsEnd;
          } else {
            if (!b.hasAcceptorBefore) continue;
            if (b.cdsStart === intronicAnchor.anchorPos && target.base === hist.base) continue;
            const availTarget = targetCds.length - (b.cdsStart - 1);
            const edgeLen = Math.min(28, availTarget);
            const minEdgeLen = b.cdsEnd === targetCds.length ? 12 : 20;
            if (edgeLen < minEdgeLen || intronicAnchor.anchorPos - 1 + edgeLen > oldCds.length) continue;
            const edgeSeq = targetCds.slice(b.cdsStart - 1, b.cdsStart - 1 + edgeLen);
            if (!edgeSeq || edgeSeq.length < minEdgeLen) continue;
            const oldEdge = oldCds.slice(intronicAnchor.anchorPos - 1, intronicAnchor.anchorPos - 1 + edgeLen);
            if (oldEdge !== edgeSeq) continue;
            if (oldCds.indexOf(edgeSeq) !== oldCds.lastIndexOf(edgeSeq)) continue;
            if (targetCds.indexOf(edgeSeq) !== targetCds.lastIndexOf(edgeSeq)) continue;
            newAnchorPos = b.cdsStart;
          }

          // Strictly verify the intronic genomic reference nucleotide at the lifted exon boundary
          if (intronicAnchor.refAllele && catalog.chromosome) {
            const reg = computeIntronicGenomicRegion(catalog.chromosome, b, intronicAnchor);
            if (!reg) continue;
            const seqMap = await fetchGenomicRegionSequences([reg], 'GRCh38');
            const observedRef = (seqMap[reg] || '').toUpperCase();
            if (!observedRef || observedRef !== intronicAnchor.refAllele.toUpperCase()) {
              continue;
            }
          }

          const liftedHgvsC = rewriteIntronicHgvsAnchor(
            normalizedHgvs,
            intronicAnchor.anchorPos,
            newAnchorPos,
            intronicAnchor.sign
          );
          if (!liftedHgvsC) continue;

          const vepCheck = await resolveWithEnsemblVep(gene, target.acc, liftedHgvsC, {
            genomeBuild: 'GRCh38',
            strictTranscript: true,
          });
          if (!vepCheck) continue;

          return {
            resolvedTranscript: target.acc,
            transcriptSource: target.source,
            liftedHgvsC,
            historicalTranscript: hist.acc,
            note: `Historical RefSeq intronic exon boundary verified and lifted: ${hist.acc}:${normalizedHgvs} → ${target.acc}:${liftedHgvsC}.`,
            vepCoords: vepCheck,
          };
        }
      }
    }

    return null;
  };

  if (explicitHistoricalTx) {
    return evalPass(histCandidates);
  }

  // Pass 1: MANE Select / MANE Plus Clinical / Canonical (fast single batch down to .1)
  const primaryPass = await evalPass(histCandidates.filter((h) => h.isPrimary));
  if (primaryPass) return primaryPass;

  // Pass 2: Secondary RefSeq isoforms (only if Pass 1 had no match)
  return evalPass(histCandidates.filter((h) => !h.isPrimary));
}

// Stage 2C generic rescue: batch-fetch historical RefSeq CDS sequences (and NCBI RefSeq isoforms absent from Ensembl VEP),
// verify exact reference base + translated HGVS.p in memory, and lift uniquely onto the current RefSeq transcript CDS
// (or full spliced mRNA when a historical N-/C-terminal coding segment shifted into 5' UTR or 3' UTR).
async function resolveHistoricalRefSeqViaCdsSweep(params: {
  gene: string;
  catalog: GeneTranscriptCatalog;
  normalizedHgvs: string;
  inputProteinChange?: string; // omitted in 2-col ref-nucleotide-only mode
  delayMs: number;
  useNcbiApiKey?: boolean;
  requestApiKey?: string;
}): Promise<{
  resolvedTranscript: string;
  transcriptSource: TranscriptSource;
  liftedHgvsC: string;
  historicalTranscript: string;
  matchedProteinChange?: string;
  note: string;
  vepCoords: VepGenomicResolution | null;
} | null> {
  const { gene, catalog, normalizedHgvs, inputProteinChange, delayMs, useNcbiApiKey = false, requestApiKey } = params;
  const parsedMut = parseCodingMutationForCds(normalizedHgvs);
  if (!parsedMut) return null;
  // In 2-col mode (no HGVS.p), only sweep historical RefSeqs when an explicit ref nucleotide exists
  if (!inputProteinChange && !parsedMut.explicitRef) return null;

  await populateNcbiRefseqsForGene(catalog, delayMs, useNcbiApiKey, requestApiKey);

  // Build prioritized list of unique RefSeq bases: MANE Select -> MANE Plus Clinical -> Canonical -> NCBI RefSeqs -> Non-canonical
  const prioritizedCurrent: Array<{
    acc: string;
    base: string;
    version: number;
    source: TranscriptSource;
    isPrimary: boolean;
  }> = [];
  const seenBases = new Set<string>();
  const addCurrent = (acc: string | undefined, source: TranscriptSource, isPrimary: boolean) => {
    const clean = (acc || '').trim().replace(/^nm_/i, 'NM_');
    if (!/^NM_\d+\.\d+$/i.test(clean)) return;
    const { base, version } = parseTranscriptVersion(clean);
    if (!base || seenBases.has(base)) return;
    seenBases.add(base);
    prioritizedCurrent.push({ acc: clean, base, version, source, isPrimary });
  };

  addCurrent(catalog.maneSelect, 'MANE Select (Ensembl)', true);
  for (const mpc of catalog.manePlusClinical) addCurrent(mpc, 'MANE Plus Clinical', true);
  addCurrent(catalog.canonicalRefseq, 'Canónico (Ensembl/RefSeq)', true);
  for (const ncbiNm of catalog.ncbiRefseqs) {
    const scored = scoreTranscriptCandidate(ncbiNm, catalog);
    addCurrent(ncbiNm, scored.source, false);
  }
  for (const ncNm of catalog.nonCanonicalRefseqs) {
    addCurrent(ncNm, 'No canónico', false);
  }

  if (prioritizedCurrent.length === 0) return null;

  // Select up to 6 distinct RefSeq bases (always keeping MANE Select, MANE Plus Clinical, Canonical, and top NCBI isoforms)
  const topBases = prioritizedCurrent.slice(0, 6);
  const isMito = catalog.chromosome.toUpperCase() === 'MT';

  type SweepCandidate = {
    acc: string;
    base: string;
    version: number;
    isCurrent: boolean;
    source: TranscriptSource;
  };

  const buildCandidatesForBases = (bases: typeof topBases): SweepCandidate[] => {
    const out: SweepCandidate[] = [];
    for (const item of bases) {
      out.push({
        acc: item.acc.toUpperCase(),
        base: item.base,
        version: item.version,
        isCurrent: true,
        source: item.source,
      });
      // Full historical coverage down to .1 (up to 12 prior versions for MANE/Canonical, up to 6 for secondary isoforms)
      const maxPrior = item.isPrimary ? 12 : 6;
      for (let v = item.version - 1; v >= Math.max(1, item.version - maxPrior); v--) {
        out.push({
          acc: `${item.base}.${v}`,
          base: item.base,
          version: v,
          isCurrent: false,
          source:
            item.source === 'MANE Select (Ensembl)'
              ? 'MANE Select (versión previa)'
              : item.source,
        });
      }
    }
    return out;
  };

  const primaryBases = topBases.filter((b) => b.isPrimary);
  const secondaryBases = topBases.filter((b) => !b.isPrimary);

  // Shared CDS cache across Pass 1 and Pass 2 so current targets fetched in Pass 1 are immediately available in Pass 2
  const sharedCdsMap = new Map<string, string>();

  const runPass = async (passBases: typeof topBases, extraTargetAccs: string[]) => {
    if (passBases.length === 0) return null;
    const candidateAccs = buildCandidatesForBases(passBases);
    const fetchList = Array.from(
      new Set([...candidateAccs.map((c) => c.acc), ...extraTargetAccs.map((a) => a.toUpperCase())])
    );
    const fetched = await fetchNcbiRefSeqCdsBatch(fetchList, delayMs, useNcbiApiKey, requestApiKey);
    for (const [k, v] of fetched.entries()) sharedCdsMap.set(k, v);
    if (sharedCdsMap.size === 0) return null;

    // Evaluate candidates in strict clinical priority:
    // 1) Historical versions of MANE Select / MANE Plus Clinical / Canonical (newest prior first)
    // 2) Current NCBI RefSeq isoforms (e.g. NM_000060.4 absent from Ensembl GRCh38 VEP) and their prior versions
    const orderedCandidates = [...candidateAccs].sort((a, b) => {
      const scoreA = scoreTranscriptCandidate(a.acc, catalog).score + (a.isCurrent ? 0 : 100);
      const scoreB = scoreTranscriptCandidate(b.acc, catalog).score + (b.isCurrent ? 0 : 100);
      return scoreB - scoreA;
    });

    // Build ordered list of current target transcripts for flanking-sequence liftover (MANE Select first!)
    const liftoverTargets = topBases
      .filter((t) => sharedCdsMap.has(t.acc.toUpperCase()))
      .map((t) => ({
        acc: t.acc,
        base: t.base,
        source: t.source,
        cds: sharedCdsMap.get(t.acc.toUpperCase())!,
      }));

    for (const cand of orderedCandidates) {
      const sourceCds = sharedCdsMap.get(cand.acc);
      if (!sourceCds) continue;

      const sim = simulateCodingVariantOnCds(sourceCds, normalizedHgvs, isMito);
      if (!sim) continue;

      if (inputProteinChange) {
        if (!proteinChangesMatch(sim.hgvsP, inputProteinChange)) {
          continue;
        }
      } else if (!sim.refVerified) {
        continue;
      }

      // Found a strictly verified RefSeq CDS match! Now lift uniquely onto a current RefSeq transcript
      // (preferring same-base current version or MANE Select) so Ensembl VEP, ClinVar, and Franklin all map accurately.
      const sameBaseCurrent = liftoverTargets.find((t) => t.base === cand.base);
      const targetOrder = [
        ...(sameBaseCurrent ? [sameBaseCurrent] : []),
        ...liftoverTargets.filter((t) => t.base !== cand.base),
      ];

      // Attempt 1: CDS-to-CDS unique flanking-sequence liftover
      for (const target of targetOrder) {
        const lifted = liftCodingVariantBetweenCds(sourceCds, target.cds, normalizedHgvs);
        if (!lifted) continue;

        const liftedSim = simulateCodingVariantOnCds(target.cds, lifted.liftedHgvsC, isMito);
        if (!liftedSim) continue;

        // Resolve exact genomic coordinates via Ensembl VEP on the current target transcript
        const vepCheck = await resolveWithEnsemblVep(gene, target.acc, lifted.liftedHgvsC, {
          genomeBuild: 'GRCh38',
          strictTranscript: true,
        });
        if (!vepCheck) continue;

        const liftedLabel =
          target.acc.toUpperCase() === cand.acc.toUpperCase() && lifted.liftedHgvsC === normalizedHgvs
            ? `${target.acc}:${lifted.liftedHgvsC}`
            : `${cand.acc}:${normalizedHgvs} (${sim.hgvsP}) → ${target.acc}:${lifted.liftedHgvsC} (${liftedSim.hgvsP})`;

        return {
          resolvedTranscript: target.acc,
          transcriptSource: target.source,
          liftedHgvsC: lifted.liftedHgvsC,
          historicalTranscript: cand.acc,
          matchedProteinChange: normalizeProteinChange(liftedSim.hgvsP),
          note: `Historical RefSeq CDS verified and lifted by unique flanking sequence: ${liftedLabel}.`,
          vepCoords: vepCheck,
        };
      }

      // Attempt 2: Full spliced mRNA UTR liftover fallback (rescues variants whose historical N-/C-terminal coding
      // segment moved into 5' UTR c.-N or 3' UTR c.*N in the current RefSeq transcript).
      const mrnaMap = await fetchNcbiRefSeqMrnaBatch(
        targetOrder.map((t) => t.acc),
        delayMs,
        useNcbiApiKey,
        requestApiKey
      );
      for (const target of targetOrder) {
        const targetMrna = mrnaMap.get(target.acc.toUpperCase());
        if (!targetMrna) continue;
        const liftedUtr = liftCodingVariantToTargetMrna(sourceCds, target.cds, targetMrna, normalizedHgvs);
        if (!liftedUtr) continue;

        const vepCheck = await resolveWithEnsemblVep(gene, target.acc, liftedUtr.liftedHgvsC, {
          genomeBuild: 'GRCh38',
          strictTranscript: true,
        });
        if (!vepCheck) continue;

        const regionTag =
          liftedUtr.region === '5_prime_utr'
            ? "5' UTR"
            : liftedUtr.region === '3_prime_utr'
              ? "3' UTR"
              : 'spliced mRNA';
        return {
          resolvedTranscript: target.acc,
          transcriptSource: target.source,
          liftedHgvsC: liftedUtr.liftedHgvsC,
          historicalTranscript: cand.acc,
          matchedProteinChange: `${regionTag} (lifted from ${cand.acc} ${normalizeProteinChange(sim.hgvsP)})`,
          note: `Historical RefSeq CDS verified (${cand.acc}:${normalizedHgvs}, ${sim.hgvsP}) and lifted via full spliced mRNA to ${regionTag} on ${target.acc}:${liftedUtr.liftedHgvsC}.`,
          vepCoords: vepCheck,
        };
      }
    }

    return null;
  };

  // Pass 1 (fast): MANE Select / MANE Plus Clinical / Canonical across ALL prior versions down to .1
  const pass1 = await runPass(primaryBases, []);
  if (pass1) return pass1;

  // Pass 2 (fallback): Secondary NCBI/non-canonical RefSeq isoforms (keeping primary current targets available for liftover)
  return runPass(
    secondaryBases,
    primaryBases.map((b) => b.acc)
  );
}

// Generic liftover for 3-column explicit-transcript mode when the user submits a historical RefSeq version
// (e.g. NM_019026.4:c.292_293del or NM_019026.4:c.294+1G>A) that is absent from Ensembl VEP and renamed in ClinVar.
async function liftExplicitHistoricalTranscriptViaCds(params: {
  gene: string;
  inputTranscript: string;
  normalizedHgvs: string;
  delayMs: number;
  useNcbiApiKey?: boolean;
  requestApiKey?: string;
}): Promise<{
  resolvedTranscript: string;
  transcriptSource: TranscriptSource;
  liftedHgvsC: string;
  note: string;
  vepCoords: VepGenomicResolution;
} | null> {
  const { gene, inputTranscript, normalizedHgvs, delayMs, useNcbiApiKey = false, requestApiKey } = params;
  const cleanTx = inputTranscript.trim().replace(/^nm_/i, 'NM_');
  if (!/^NM_\d+\.\d+$/i.test(cleanTx)) return null;

  const catalog = await getGeneTranscriptCatalog(gene);
  if (catalog.hgncVerifiedInvalid) return null;

  // Intronic explicit historical RefSeq liftover (e.g. NM_019026.4:c.294+1G>A -> NM_019026.6:c.141+1G>A)
  const intronicAnchor = parseIntronicAnchor(normalizedHgvs);
  if (intronicAnchor) {
    const liftedIntronic = await resolveHistoricalIntronicRefSeqViaCds({
      gene,
      catalog,
      normalizedHgvs,
      intronicAnchor,
      explicitHistoricalTx: cleanTx,
      delayMs,
      useNcbiApiKey,
      requestApiKey,
    });
    if (liftedIntronic) {
      return {
        resolvedTranscript: liftedIntronic.resolvedTranscript,
        transcriptSource: liftedIntronic.transcriptSource,
        liftedHgvsC: liftedIntronic.liftedHgvsC,
        note: liftedIntronic.note,
        vepCoords: liftedIntronic.vepCoords,
      };
    }
    return null;
  }

  if (!parseCodingMutationForCds(normalizedHgvs)) return null;
  await populateNcbiRefseqsForGene(catalog, delayMs, useNcbiApiKey, requestApiKey);

  const { base: inputBase } = parseTranscriptVersion(cleanTx);
  const currentTargets: Array<{ acc: string; source: TranscriptSource }> = [];
  const seen = new Set<string>();
  const addTarget = (acc: string | undefined, source: TranscriptSource) => {
    const c = (acc || '').trim().replace(/^nm_/i, 'NM_');
    if (!/^NM_\d+\.\d+$/i.test(c) || c.toUpperCase() === cleanTx.toUpperCase()) return;
    if (seen.has(c.toUpperCase())) return;
    seen.add(c.toUpperCase());
    currentTargets.push({ acc: c, source });
  };

  // Prefer latest version of the exact same NM_ base first, then MANE Select / MANE Plus Clinical / Canonical
  const sameBaseCurrent = [
    catalog.maneSelect,
    ...catalog.manePlusClinical,
    catalog.canonicalRefseq,
    ...catalog.ncbiRefseqs,
    ...catalog.nonCanonicalRefseqs,
  ].find((acc) => acc && parseTranscriptVersion(acc).base === inputBase);

  if (sameBaseCurrent) {
    addTarget(sameBaseCurrent, scoreTranscriptCandidate(sameBaseCurrent, catalog).source);
  }
  addTarget(catalog.maneSelect, 'MANE Select (Ensembl)');
  for (const mpc of catalog.manePlusClinical) addTarget(mpc, 'MANE Plus Clinical');
  addTarget(catalog.canonicalRefseq, 'Canónico (Ensembl/RefSeq)');

  if (currentTargets.length === 0) return null;

  const cdsMap = await fetchNcbiRefSeqCdsBatch(
    [cleanTx, ...currentTargets.map((t) => t.acc)],
    delayMs,
    useNcbiApiKey,
    requestApiKey
  );
  const sourceCds = cdsMap.get(cleanTx.toUpperCase());
  if (!sourceCds) return null;

  const isMito = catalog.chromosome.toUpperCase() === 'MT';
  const sourceSim = simulateCodingVariantOnCds(sourceCds, normalizedHgvs, isMito);
  if (!sourceSim) return null;

  // Attempt 1: CDS-to-CDS unique flanking liftover
  for (const target of currentTargets) {
    const targetCds = cdsMap.get(target.acc.toUpperCase());
    if (!targetCds) continue;
    const lifted = liftCodingVariantBetweenCds(sourceCds, targetCds, normalizedHgvs);
    if (!lifted) continue;
    const vepCheck = await resolveWithEnsemblVep(gene, target.acc, lifted.liftedHgvsC, {
      genomeBuild: 'GRCh38',
      strictTranscript: true,
    });
    if (!vepCheck) continue;
    return {
      resolvedTranscript: target.acc,
      transcriptSource: target.source,
      liftedHgvsC: lifted.liftedHgvsC,
      note: `Historical RefSeq ${cleanTx}:${normalizedHgvs} verified by CDS sequence and lifted to current ${target.acc}:${lifted.liftedHgvsC}.`,
      vepCoords: vepCheck,
    };
  }

  // Attempt 2: Full spliced mRNA UTR liftover fallback (5' UTR c.-N / 3' UTR c.*N)
  const mrnaMap = await fetchNcbiRefSeqMrnaBatch(
    currentTargets.map((t) => t.acc),
    delayMs,
    useNcbiApiKey,
    requestApiKey
  );
  for (const target of currentTargets) {
    const targetCds = cdsMap.get(target.acc.toUpperCase());
    const targetMrna = mrnaMap.get(target.acc.toUpperCase());
    if (!targetCds || !targetMrna) continue;
    const liftedUtr = liftCodingVariantToTargetMrna(sourceCds, targetCds, targetMrna, normalizedHgvs);
    if (!liftedUtr) continue;
    const vepCheck = await resolveWithEnsemblVep(gene, target.acc, liftedUtr.liftedHgvsC, {
      genomeBuild: 'GRCh38',
      strictTranscript: true,
    });
    if (!vepCheck) continue;
    return {
      resolvedTranscript: target.acc,
      transcriptSource: target.source,
      liftedHgvsC: liftedUtr.liftedHgvsC,
      note: `Historical RefSeq ${cleanTx}:${normalizedHgvs} verified by CDS sequence and lifted via full spliced mRNA to ${target.acc}:${liftedUtr.liftedHgvsC}.`,
      vepCoords: vepCheck,
    };
  }

  return null;
}

// Hierarchical transcript resolver for 2-column mode (Gene + HGVS.c):
// Evaluates transcripts strictly in clinical hierarchy (MANE Select -> MANE Plus Clinical -> Canonical -> Non-canonical ->
// retrospective prior MANE Select / NCBI RefSeq) verifying ONLY that the reference nucleotide matches at the indicated c. position
// (and exon boundary + reference nucleotide for intronic c.XXXX±P).
async function resolveTranscriptByRefNucleotide(
  gene: string,
  normalizedHgvs: string,
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<RefNucleotideTranscriptResolution> {
  const catalog = await getGeneTranscriptCatalog(gene);
  if (catalog.hgncVerifiedInvalid) {
    return {
      resolvedTranscript: '',
      transcriptSource: 'No resuelto',
      proteinCheckStatus: 'not_matched',
      proteinCheckNote: catalog.failedReason || `Confirmed invalid HGNC symbol: ${gene}`,
      discardedTranscripts: [],
      vepCoords: null,
      hadTransientError: false,
    };
  }
  const intronicAnchor = parseIntronicAnchor(normalizedHgvs);
  const codingAnchor = intronicAnchor ? null : parseCodingRefAnchor(normalizedHgvs);
  const hadTransientError = Boolean(
    catalog.failedReason && /saturated|rate|network|service|timeout|saturado|red|servicio/i.test(catalog.failedReason)
  );

  const discardedTranscripts: string[] = [];
  const seenDiscarded = new Set<string>();
  const addDiscarded = (acc: string, reason?: string) => {
    let cleanAcc = acc.trim();
    if (!cleanAcc) return;
    if (/^ENST/i.test(cleanAcc)) {
      const mapped = catalog.enstToRefseq[parseTranscriptVersion(cleanAcc).base];
      if (!mapped) return;
      cleanAcc = mapped;
    }
    if (!/^NM_/i.test(cleanAcc)) return;
    const key = cleanAcc.toUpperCase();
    if (seenDiscarded.has(key)) return;
    seenDiscarded.add(key);
    discardedTranscripts.push(reason ? `${cleanAcc} (${reason})` : cleanAcc);
  };

  // Order all coding transcript geometries strictly by clinical hierarchy:
  // 1. MANE Select  2. MANE Plus Clinical  3. Canonical (Ensembl/RefSeq)  4. Non-canonical (longest CDS first)
  const maneSelectBase = catalog.maneSelect ? parseTranscriptVersion(catalog.maneSelect).base : '';
  const manePlusBases = new Set(
    catalog.manePlusClinical.map((m) => parseTranscriptVersion(m).base)
  );
  const canonicalRefBase = catalog.canonicalRefseq
    ? parseTranscriptVersion(catalog.canonicalRefseq).base
    : '';
  const canonicalEnstBase = catalog.canonicalEnst
    ? parseTranscriptVersion(catalog.canonicalEnst).base
    : '';

  const getGeometryRank = (
    geom: TranscriptGeometry
  ): { tier: number; source: TranscriptSource; mappedNm: string } => {
    const enstBase = parseTranscriptVersion(geom.enstId).base;
    const mappedNms = catalog.enstToRefseqs[enstBase] ?? [];
    const primaryNm = mappedNms[0] || catalog.enstToRefseq[enstBase] || '';
    const nmBases = mappedNms.map((nm) => parseTranscriptVersion(nm).base);

    if (maneSelectBase && nmBases.includes(maneSelectBase)) {
      return { tier: 4, source: 'MANE Select (Ensembl)', mappedNm: catalog.maneSelect };
    }
    const mpc = catalog.manePlusClinical.find((m) =>
      nmBases.includes(parseTranscriptVersion(m).base)
    );
    if (mpc) {
      return { tier: 3, source: 'MANE Plus Clinical', mappedNm: mpc };
    }
    if (
      (canonicalRefBase && nmBases.includes(canonicalRefBase)) ||
      (canonicalEnstBase && enstBase === canonicalEnstBase)
    ) {
      return {
        tier: 2,
        source: 'Canónico (Ensembl/RefSeq)',
        mappedNm: catalog.canonicalRefseq || primaryNm,
      };
    }
    return { tier: 1, source: 'No canónico', mappedNm: primaryNm };
  };

  const rankedGeometries = catalog.allCodingGeometries
    .map((geom) => ({ geom, ...getGeometryRank(geom) }))
    .sort((a, b) => {
      if (b.tier !== a.tier) return b.tier - a.tier;
      return b.geom.cdsLength - a.geom.cdsLength;
    });

  // Case 1: Intronic c.XXXX±P -> verify exon boundary + reference nucleotide at XXXX±P across all coding isoforms in 1 batch POST
  if (intronicAnchor && rankedGeometries.length > 0 && catalog.chromosome) {
    const regionByEnst = new Map<string, string>();
    const regionsToFetch: string[] = [];
    for (const item of rankedGeometries) {
      const bMatch = findExonBoundaryMatch(item.geom.boundaries, intronicAnchor);
      if (bMatch && intronicAnchor.refAllele) {
        const reg = computeIntronicGenomicRegion(catalog.chromosome, bMatch, intronicAnchor);
        if (reg) {
          regionByEnst.set(item.geom.enstId, reg);
          regionsToFetch.push(reg);
        }
      }
    }
    const seqByRegion =
      regionsToFetch.length > 0 ? await fetchGenomicRegionSequences(regionsToFetch) : {};

    for (const item of rankedGeometries) {
      const bMatch = findExonBoundaryMatch(item.geom.boundaries, intronicAnchor);
      if (!bMatch) {
        if (item.mappedNm) {
          addDiscarded(
            item.mappedNm,
            `c.${intronicAnchor.anchorPos} is not an exon ${intronicAnchor.sign === '+' ? 'end' : 'start'}`
          );
        }
        continue;
      }

      let observedRef = '';
      if (intronicAnchor.refAllele) {
        const reg = regionByEnst.get(item.geom.enstId);
        observedRef = reg ? seqByRegion[reg] || '' : '';
        if (observedRef && observedRef !== intronicAnchor.refAllele) {
          const nmForDiscard = item.mappedNm || (await ensureRefSeqNm(item.geom.enstId, catalog));
          if (nmForDiscard) {
            addDiscarded(
              nmForDiscard,
              `c.${intronicAnchor.anchorPos}${intronicAnchor.sign}${intronicAnchor.offset}: expected ref ${intronicAnchor.refAllele}, observed ${observedRef}`
            );
          }
          continue;
        }
      }

      const resolvedNm = item.mappedNm || (await ensureRefSeqNm(item.geom.enstId, catalog));
      if (!resolvedNm) continue;

      // Confirm that the mapped RefSeq NM_ itself is concordant with Ensembl VEP (guards against discordant ENST->NM_ xrefs)
      const vepVerified = await resolveWithEnsemblVep(gene, resolvedNm, normalizedHgvs, {
        genomeBuild: 'GRCh38',
        strictTranscript: true,
      });
      if (!vepVerified) {
        addDiscarded(
          resolvedNm,
          `RefSeq ${resolvedNm} discordant with Ensembl exon boundary at ${normalizedHgvs}`
        );
        continue;
      }

      const edgeLabel = intronicAnchor.sign === '+' ? 'exon end' : 'exon start';
      const refConfirmed =
        observedRef && intronicAnchor.refAllele && observedRef === intronicAnchor.refAllele;
      const note = refConfirmed
        ? `Hierarchical mapping (2-col): c.${intronicAnchor.anchorPos} matches ${edgeLabel} (Exon ${bMatch.exonNumber}/${bMatch.totalExons}) and ref c.${intronicAnchor.anchorPos}${intronicAnchor.sign}${intronicAnchor.offset}=${observedRef} verified in ${resolvedNm} (${item.source}).`
        : `Hierarchical mapping (2-col): c.${intronicAnchor.anchorPos} matches ${edgeLabel} (Exon ${bMatch.exonNumber}/${bMatch.totalExons}) in ${resolvedNm} (${item.source}).`;
      const maneWarning =
        item.tier < 4
          ? `No transcript specified: MANE Select failed intronic/ref check; resolved hierarchically to ${item.source} (${resolvedNm}).`
          : `No transcript specified: intronic boundary and ref nucleotide confirmed on latest ${item.source} (${resolvedNm}).`;

      return {
        resolvedTranscript: resolvedNm,
        transcriptSource: item.source,
        proteinCheckStatus: 'matched',
        proteinCheckNote: note,
        maneWarning,
        discardedTranscripts: discardedTranscripts.length > 0 ? discardedTranscripts : undefined,
        hadTransientError,
        vepCoords: vepVerified,
      };
    }
  }

  // Case 2: Exonic coding c.POS... -> verify ONLY that reference nucleotide matches at indicated c. position in 1 batch POST
  if (codingAnchor && rankedGeometries.length > 0 && catalog.chromosome) {
    const regionByEnst = new Map<string, string>();
    const regionsToFetch: string[] = [];

    if (codingAnchor.refAllele) {
      for (const item of rankedGeometries) {
        if (codingAnchor.endPos > item.geom.cdsLength) continue;
        const reg = computeCodingGenomicRegion(
          catalog.chromosome,
          item.geom.boundaries,
          codingAnchor.startPos,
          codingAnchor.endPos
        );
        if (reg) {
          regionByEnst.set(item.geom.enstId, reg);
          regionsToFetch.push(reg);
        }
      }
    }

    const seqByRegion =
      regionsToFetch.length > 0 ? await fetchGenomicRegionSequences(regionsToFetch) : {};

    for (const item of rankedGeometries) {
      if (codingAnchor.endPos > item.geom.cdsLength) {
        if (item.mappedNm) {
          addDiscarded(
            item.mappedNm,
            `c.${codingAnchor.endPos} exceeds CDS (${item.geom.cdsLength} bp)`
          );
        }
        continue;
      }

      if (codingAnchor.refAllele) {
        const reg = regionByEnst.get(item.geom.enstId);
        const observedRef = reg ? seqByRegion[reg] || '' : '';

        if (observedRef) {
          if (observedRef !== codingAnchor.refAllele) {
            const nmForDiscard = item.mappedNm || (await ensureRefSeqNm(item.geom.enstId, catalog));
            if (nmForDiscard) {
              addDiscarded(
                nmForDiscard,
                `c.${codingAnchor.startPos}: expected ref ${codingAnchor.refAllele}, observed ${observedRef}`
              );
            }
            continue;
          }

          const resolvedNm = item.mappedNm || (await ensureRefSeqNm(item.geom.enstId, catalog));
          if (!resolvedNm) continue;

          const posLabel =
            codingAnchor.startPos === codingAnchor.endPos
              ? `c.${codingAnchor.startPos}`
              : `c.${codingAnchor.startPos}_${codingAnchor.endPos}`;
          const note = `Hierarchical mapping (2-col): reference nucleotide ${posLabel}=${observedRef} verified in ${resolvedNm} (${item.source}).`;
          const maneWarning =
            item.tier < 4
              ? `No transcript specified: MANE Select did not match ${codingAnchor.refAllele} at ${posLabel}; selected ${item.source} (${resolvedNm}) hierarchically.`
              : `No transcript specified: ref nucleotide ${posLabel}=${observedRef} verified on latest ${item.source} (${resolvedNm}).`;

          return {
            resolvedTranscript: resolvedNm,
            transcriptSource: item.source,
            proteinCheckStatus: 'matched',
            proteinCheckNote: note,
            maneWarning,
            discardedTranscripts: discardedTranscripts.length > 0 ? discardedTranscripts : undefined,
            hadTransientError,
            vepCoords: null,
          };
        }

        // Multi-exon span or batch sequence unavailable -> verify exact transcript strictly via VEP (GRCh38)
        const candidateNm = item.mappedNm || (await ensureRefSeqNm(item.geom.enstId, catalog));
        if (!candidateNm) continue;
        const vepCheck = await resolveWithEnsemblVep(gene, candidateNm, normalizedHgvs, {
          genomeBuild: 'GRCh38',
          strictTranscript: true,
        });
        if (vepCheck) {
          const note = `Hierarchical mapping (2-col): reference verified via Ensembl VEP in ${candidateNm} (${item.source}).`;
          const maneWarning =
            item.tier < 4
              ? `No transcript specified: MANE Select did not match ref; selected ${item.source} (${candidateNm}) hierarchically.`
              : `No transcript specified: reference nucleotide verified in ${item.source} (${candidateNm}).`;
          return {
            resolvedTranscript: candidateNm,
            transcriptSource: item.source,
            proteinCheckStatus: 'matched',
            proteinCheckNote: note,
            maneWarning,
            discardedTranscripts: discardedTranscripts.length > 0 ? discardedTranscripts : undefined,
            hadTransientError,
            vepCoords: vepCheck,
          };
        }
        addDiscarded(candidateNm, `incompatible ref at ${normalizedHgvs}`);
      } else {
        // HGVS without explicit ref letter (e.g. c.5946del, c.100_101insA): position within CDS bounds
        const resolvedNm = item.mappedNm || (await ensureRefSeqNm(item.geom.enstId, catalog));
        if (!resolvedNm) continue;
        const note = `Hierarchical mapping (2-col): position c.${codingAnchor.startPos} within CDS (${item.geom.cdsLength} bp) in ${resolvedNm} (${item.source}).`;
        const maneWarning =
          item.tier < 4
            ? `No transcript specified: MANE Select did not cover c.${codingAnchor.endPos}; selected ${item.source} (${resolvedNm}) hierarchically.`
            : `No transcript specified: applied latest ${item.source} (${resolvedNm}) with position within CDS.`;
        return {
          resolvedTranscript: resolvedNm,
          transcriptSource: item.source,
          proteinCheckStatus: 'matched',
          proteinCheckNote: note,
          maneWarning,
          discardedTranscripts: discardedTranscripts.length > 0 ? discardedTranscripts : undefined,
          hadTransientError,
          vepCoords: null,
        };
      }
    }
  }

  // Case 3: UTR variants (c.- / c.*), missing Ensembl geometry, or retrospective fallback
  // (prior MANE Select versions + curated NCBI RefSeq transcripts), strictly validated via VEP ref-base check.
  const vepCandidates: Array<{ nm: string; source: TranscriptSource }> = [];
  const seenNm = new Set<string>();
  const pushCandidate = (nm: string, source: TranscriptSource) => {
    const clean = nm.trim();
    if (!clean || !/^NM_\d+/i.test(clean)) return;
    const key = clean.toUpperCase();
    if (seenNm.has(key)) return;
    seenNm.add(key);
    vepCandidates.push({ nm: clean, source });
  };

  if (!intronicAnchor && !codingAnchor) {
    if (catalog.maneSelect) pushCandidate(catalog.maneSelect, 'MANE Select (Ensembl)');
    for (const mpc of catalog.manePlusClinical) pushCandidate(mpc, 'MANE Plus Clinical');
    if (catalog.canonicalRefseq) pushCandidate(catalog.canonicalRefseq, 'Canónico (Ensembl/RefSeq)');
    for (const item of rankedGeometries) {
      if (item.mappedNm) pushCandidate(item.mappedNm, item.source);
    }
  }

  // Retrospective prior versions of MANE Select (up to 3 prior versions)
  if (catalog.maneSelect && /^NM_\d+\.\d+$/i.test(catalog.maneSelect)) {
    const { base: maneBase, version: maneVer } = parseTranscriptVersion(catalog.maneSelect);
    for (let v = maneVer - 1; v >= Math.max(1, maneVer - 3); v--) {
      pushCandidate(`${maneBase}.${v}`, 'MANE Select (versión previa)');
    }
  }

  if (vepCandidates.length > 0) {
    // Probe candidates with bounded concurrency (3) on faster GRCh38 Ensembl REST while evaluating results in strict hierarchical order
    const probed = await mapWithConcurrency(vepCandidates, 3, async (cand) => ({
      cand,
      vep: await resolveWithEnsemblVep(gene, cand.nm, normalizedHgvs, {
        genomeBuild: 'GRCh38',
        strictTranscript: true,
      }),
    }));
    for (const { cand, vep } of probed) {
      if (vep) {
        return {
          resolvedTranscript: cand.nm,
          transcriptSource: cand.source,
          proteinCheckStatus: 'matched',
          proteinCheckNote: `Hierarchical mapping (2-col): reference nucleotide verified in ${cand.nm} (${cand.source}).`,
          maneWarning:
            cand.source === 'MANE Select (Ensembl)'
              ? `No transcript specified: reference nucleotide verified in ${cand.source} (${cand.nm}).`
              : `No transcript specified: resolved hierarchically to ${cand.source} (${cand.nm}) after verifying the reference nucleotide.`,
          discardedTranscripts: discardedTranscripts.length > 0 ? discardedTranscripts : undefined,
          hadTransientError,
          vepCoords: vep,
        };
      }
      addDiscarded(cand.nm, `no ref match at ${normalizedHgvs}`);
    }
  }

  // Last-resort curated NCBI RefSeq transcripts not present in Ensembl geometries
  await populateNcbiRefseqsForGene(catalog, delayMs, useNcbiApiKey, requestApiKey);
  const testedBases = new Set(
    [
      ...rankedGeometries.map((g) => g.mappedNm),
      ...vepCandidates.map((c) => c.nm),
    ]
      .filter(Boolean)
      .map((acc) => parseTranscriptVersion(acc).base)
  );
  const extraNcbi = catalog.ncbiRefseqs.filter(
    (nm) => !testedBases.has(parseTranscriptVersion(nm).base)
  );

  if (extraNcbi.length > 0) {
    const probedExtra = await mapWithConcurrency(extraNcbi, 3, async (nm) => ({
      nm,
      vep: await resolveWithEnsemblVep(gene, nm, normalizedHgvs, {
        genomeBuild: 'GRCh38',
        strictTranscript: true,
      }),
    }));
    for (const { nm, vep } of probedExtra) {
      if (vep) {
        const { source } = scoreTranscriptCandidate(nm, catalog);
        return {
          resolvedTranscript: nm,
          transcriptSource: source,
          proteinCheckStatus: 'matched',
          proteinCheckNote: `Hierarchical mapping (2-col): reference nucleotide verified in NCBI RefSeq transcript ${nm} (${source}).`,
          maneWarning: `No transcript specified: no primary transcript matched the ref nucleotide; resolved to ${nm} (${source}).`,
          discardedTranscripts: discardedTranscripts.length > 0 ? discardedTranscripts : undefined,
          hadTransientError,
          vepCoords: vep,
        };
      }
      addDiscarded(nm, `incompatible ref at ${normalizedHgvs}`);
    }
  }

  // Historical RefSeq CDS sweep fallback (only when an explicit coding reference base failed ALL current transcripts)
  if (codingAnchor?.refAllele) {
    const histRefSweep = await resolveHistoricalRefSeqViaCdsSweep({
      gene,
      catalog,
      normalizedHgvs,
      delayMs,
      useNcbiApiKey,
      requestApiKey,
    });
    if (histRefSweep) {
      const filteredDiscarded = discardedTranscripts.filter(
        (d) => !d.toUpperCase().startsWith(histRefSweep.resolvedTranscript.toUpperCase())
      );
      return {
        resolvedTranscript: histRefSweep.resolvedTranscript,
        transcriptSource: histRefSweep.transcriptSource,
        liftedHgvsC: histRefSweep.liftedHgvsC,
        proteinCheckStatus: 'matched',
        proteinCheckNote: `Hierarchical mapping (2-col): ${histRefSweep.note}`,
        maneWarning: `No current RefSeq matched ${codingAnchor.refAllele} at c.${codingAnchor.startPos}; verified on historical ${histRefSweep.historicalTranscript} and lifted to ${histRefSweep.resolvedTranscript}:${histRefSweep.liftedHgvsC}.`,
        discardedTranscripts: filteredDiscarded.length > 0 ? filteredDiscarded : undefined,
        hadTransientError,
        vepCoords: histRefSweep.vepCoords,
      };
    }
  }

  // Historical RefSeq intronic exon-boundary liftover fallback (when c.XXXX±P failed ALL current transcripts due to shifted ATG)
  if (intronicAnchor) {
    const histIntronic = await resolveHistoricalIntronicRefSeqViaCds({
      gene,
      catalog,
      normalizedHgvs,
      intronicAnchor,
      delayMs,
      useNcbiApiKey,
      requestApiKey,
    });
    if (histIntronic) {
      const filteredDiscarded = discardedTranscripts.filter(
        (d) => !d.toUpperCase().startsWith(histIntronic.resolvedTranscript.toUpperCase())
      );
      return {
        resolvedTranscript: histIntronic.resolvedTranscript,
        transcriptSource: histIntronic.transcriptSource,
        liftedHgvsC: histIntronic.liftedHgvsC,
        proteinCheckStatus: 'matched',
        proteinCheckNote: `Hierarchical mapping (2-col): ${histIntronic.note}`,
        maneWarning: `No current RefSeq matched intronic boundary c.${intronicAnchor.anchorPos}${intronicAnchor.sign}${intronicAnchor.offset}; verified on historical ${histIntronic.historicalTranscript} and lifted to ${histIntronic.resolvedTranscript}:${histIntronic.liftedHgvsC}.`,
        discardedTranscripts: filteredDiscarded.length > 0 ? filteredDiscarded : undefined,
        hadTransientError,
        vepCoords: histIntronic.vepCoords,
      };
    }
  }

  const refDesc = codingAnchor?.refAllele
    ? `reference nucleotide '${codingAnchor.refAllele}' at c.${codingAnchor.startPos}`
    : intronicAnchor?.refAllele
      ? `exon boundary and ref nucleotide '${intronicAnchor.refAllele}' at c.${intronicAnchor.anchorPos}${intronicAnchor.sign}${intronicAnchor.offset}`
      : `reference position of ${normalizedHgvs}`;

  return {
    resolvedTranscript: '',
    transcriptSource: 'No resuelto',
    proteinCheckStatus: 'not_matched',
    proteinCheckNote: `No RefSeq transcript for ${gene} matches ${refDesc}${discardedTranscripts.length > 0 ? ` (${discardedTranscripts.length} transcript(s) discarded)` : ''}.`,
    discardedTranscripts: discardedTranscripts.length > 0 ? discardedTranscripts : undefined,
    hadTransientError,
    vepCoords: null,
  };
}

async function resolveTranscriptByProteinChange(
  gene: string,
  normalizedHgvs: string,
  inputProteinChange: string,
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<ProteinTranscriptResolution> {
  const hgvsStripped = stripDelDupTrailingBases(normalizedHgvs);
  const intronicAnchor = parseIntronicAnchor(normalizedHgvs);
  // Intronic +/- rule: whenever HGVS.c has an intronic +/- offset (c.XXXX-P, c.XXXX+P, c.XXXX_XXXX+P, or UTR intronic c.-12+1),
  // NEVER reject on HGVS.p (accepts blank, p.?, p.0, 1-letter AA, or 3-letter AA); verify c. consistency
  // (exon boundary + reference nucleotide N at XXXX±P for coding introns) across transcripts in hierarchical priority order.
  const isIntronicOffsetMode = intronicAnchor !== null || isAnyIntronicHgvs(normalizedHgvs);
  const isFivePrimeUtrExonic = !isIntronicOffsetMode && /^c\.-\d+(?![+-]\d)/i.test(normalizedHgvs);
  const expectNoProteinChange =
    isIntronicOffsetMode || isNoProteinChangeNotation(inputProteinChange);
  const useExonBoundaryVerification = intronicAnchor !== null;

  // FIRST SAFETY CHECK (before any Ensembl/ClinVar/VEP HTTP call):
  // For coding-region substitutions, verify nucleotide position falls within 3n, 3n-1, or 3n-2 for codon n.
  // Indels/dup/ins/delins and frameshifts bypass this arithmetic filter (BYPASS_ARITHMETIC) and proceed directly to transcript verification.
  const codonMismatch = !expectNoProteinChange
    ? getCodingCodonMismatch(gene, normalizedHgvs, inputProteinChange)
    : null;
  if (codonMismatch) {
    return {
      resolvedTranscript: '',
      transcriptSource: 'No resuelto',
      proteinCheckStatus: 'not_matched',
      failFastCode: 'AMBIGUOUS_TRANSCRIPT',
      discardedTranscripts: [],
      hadTransientError: false,
      proteinCheckNote: 'Mathematical inconsistency between codon and nucleotide (HGVSp vs HGVSc)',
      clinvarMatch: null,
      vepCoords: null,
    };
  }

  const catalog = await getGeneTranscriptCatalog(gene);
  if (catalog.hgncVerifiedInvalid) {
    return {
      resolvedTranscript: '',
      transcriptSource: 'No resuelto',
      proteinCheckStatus: 'not_matched',
      proteinCheckNote: catalog.failedReason || `Confirmed invalid HGNC symbol: ${gene}`,
      discardedTranscripts: [],
      clinvarMatch: null,
      vepCoords: null,
      hadTransientError: false,
    };
  }
  let hadTransientError = Boolean(
    catalog.failedReason && /saturated|rate|network|service|timeout|saturado|red|servicio/i.test(catalog.failedReason)
  );

  // Batch-prefetch exact genomic reference nucleotide(s) at c.XXXX±P for ALL exon-boundary-matching coding transcripts in ONE HTTP call
  let intronicSeqByRegion: Record<string, string> = {};
  if (useExonBoundaryVerification && intronicAnchor && intronicAnchor.refAllele && catalog.chromosome) {
    const regionsToFetch: string[] = [];
    for (const geom of catalog.allCodingGeometries) {
      const bMatch = findExonBoundaryMatch(geom.boundaries, intronicAnchor);
      if (bMatch) {
        const reg = computeIntronicGenomicRegion(catalog.chromosome, bMatch, intronicAnchor);
        if (reg) regionsToFetch.push(reg);
      }
    }
    const uniqueRegions = Array.from(new Set(regionsToFetch));
    if (uniqueRegions.length > 0) {
      intronicSeqByRegion = await fetchGenomicRegionSequences(uniqueRegions, 'GRCh38');
      if (Object.keys(intronicSeqByRegion).length < uniqueRegions.length) {
        hadTransientError = true;
      }
    }
  }

  const checkIntronicConsistencyForGeom = (
    geom: TranscriptGeometry
  ): {
    match: ExonCdsBoundary | null;
    observedRef: string;
    refMatches: boolean | null;
    failReason?: string;
  } => {
    if (!intronicAnchor || geom.boundaries.length === 0) {
      return { match: null, observedRef: '', refMatches: null };
    }
    const bMatch = findExonBoundaryMatch(geom.boundaries, intronicAnchor);
    if (!bMatch) {
      return {
        match: null,
        observedRef: '',
        refMatches: null,
        failReason: `c.${intronicAnchor.anchorPos} is not an exon ${intronicAnchor.sign === '+' ? 'end' : 'start'}`,
      };
    }
    if (intronicAnchor.refAllele && catalog.chromosome) {
      const reg = computeIntronicGenomicRegion(catalog.chromosome, bMatch, intronicAnchor);
      const observedRef = reg ? intronicSeqByRegion[reg] || '' : '';
      if (observedRef) {
        const ok = observedRef === intronicAnchor.refAllele;
        return {
          match: bMatch,
          observedRef,
          refMatches: ok,
          failReason: ok
            ? undefined
            : `c.${intronicAnchor.anchorPos}${intronicAnchor.sign}${intronicAnchor.offset}: expected ref ${intronicAnchor.refAllele}, observed ${observedRef}`,
        };
      }
    }
    return { match: bMatch, observedRef: '', refMatches: null };
  };

  const getExonBoundaryForAcc = (
    acc: string
  ): {
    known: boolean;
    isCurrentVersion: boolean;
    match: ExonCdsBoundary | null;
    observedRef: string;
    refMatches: boolean | null;
    failReason?: string;
  } => {
    if (!intronicAnchor || !acc) {
      return { known: false, isCurrentVersion: false, match: null, observedRef: '', refMatches: null };
    }
    const { base, version } = parseTranscriptVersion(acc);
    let geom = catalog.geometryByEnstBase[base];
    let isCurrentVersion = Boolean(geom);
    if (!geom) {
      const mappedEnst = catalog.refseqToEnstBase[base];
      if (mappedEnst) {
        geom = catalog.geometryByEnstBase[mappedEnst];
        const currentNm =
          (catalog.enstToRefseqs[mappedEnst] ?? []).find(
            (nm) => parseTranscriptVersion(nm).base === base
          ) || catalog.enstToRefseq[mappedEnst];
        const currentVer = currentNm ? parseTranscriptVersion(currentNm).version : 0;
        isCurrentVersion = version === 0 || currentVer === 0 || version === currentVer;
      }
    }
    if (!geom || geom.boundaries.length === 0) {
      return { known: false, isCurrentVersion: false, match: null, observedRef: '', refMatches: null };
    }
    const checked = checkIntronicConsistencyForGeom(geom);
    return {
      known: true,
      isCurrentVersion,
      ...checked,
    };
  };

  const formatExonBoundaryBadge = (
    b: ExonCdsBoundary,
    anchor: IntronicAnchor,
    observedRef?: string
  ): string => {
    const edge = anchor.sign === '+' ? 'exon end' : 'exon start';
    const refTag =
      observedRef && anchor.refAllele && observedRef === anchor.refAllele
        ? ` · c.${anchor.anchorPos}${anchor.sign}${anchor.offset}=${observedRef}`
        : '';
    return `Exon ${b.exonNumber}/${b.totalExons} (${edge}${refTag})`;
  };

  const formatExonBoundaryNote = (
    b: ExonCdsBoundary,
    anchor: IntronicAnchor,
    observedRef?: string
  ): string => {
    const edgeText =
      anchor.sign === '+'
        ? `c.${anchor.anchorPos} matches the end of exon ${b.exonNumber}/${b.totalExons} (donor boundary +${anchor.offset})`
        : `c.${anchor.anchorPos} matches the start of exon ${b.exonNumber}/${b.totalExons} (acceptor boundary -${anchor.offset})`;
    if (observedRef && anchor.refAllele && observedRef === anchor.refAllele) {
      return `${edgeText} and the reference nucleotide at c.${anchor.anchorPos}${anchor.sign}${anchor.offset} is ${observedRef}`;
    }
    return edgeText;
  };

  // Stage 1: Direct ClinVar candidate scan (captures current & historical NM_ versions & protein changes in ClinVar)
  interface RankedClinVarHit {
    variationId: string;
    summary: ClinVarSummaryRecord;
    transcript: string;
    protein: string;
    score: number;
    source: TranscriptSource;
    customNote?: string;
  }

  const matchedHits: RankedClinVarHit[] = [];
  const unmatchedGeneClinvar: Array<{
    variationId: string;
    summary: ClinVarSummaryRecord;
    titleTranscript: string;
    titleProtein: string;
  }> = [];
  const discardedTranscripts: string[] = [];
  const seenDiscardedBases = new Set<string>();
  const addDiscarded = (acc: string, observedProtein?: string) => {
    let cleanAcc = acc.trim();
    if (!cleanAcc) return;
    // Map ENST accessions to RefSeq NM_ whenever possible; only report RefSeq NM_ format (never ENST)
    if (/^ENST/i.test(cleanAcc)) {
      const mapped = catalog.enstToRefseq[parseTranscriptVersion(cleanAcc).base];
      if (!mapped) return;
      cleanAcc = mapped;
    }
    if (!/^NM_/i.test(cleanAcc)) return;

    const key = cleanAcc.toUpperCase();
    if (seenDiscardedBases.has(key)) return;
    seenDiscardedBases.add(key);
    discardedTranscripts.push(observedProtein ? `${cleanAcc} (${observedProtein})` : cleanAcc);
  };

  const approvedGene = catalog.resolvedApprovedSymbol?.trim().toUpperCase() || '';
  const allowedGenes = new Set<string>([gene.toUpperCase()]);
  if (approvedGene) allowedGenes.add(approvedGene);

  try {
    const queryGenes = Array.from(allowedGenes);
    const clauses: string[] = [];
    for (const g of queryGenes) {
      clauses.push(`("${g}"[gene] AND "${normalizedHgvs}")`);
      if (hgvsStripped !== normalizedHgvs) {
        clauses.push(`("${g}"[gene] AND "${hgvsStripped}")`);
      }
    }
    const term = clauses.join(' OR ');
    const searchUrl = `${NCBI_BASE}/esearch.fcgi?db=clinvar&retmode=json&retmax=25&term=${encodeURIComponent(term)}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
    const searchResp = await throttledNcbiFetch(searchUrl, delayMs, useNcbiApiKey, requestApiKey);
    if (searchResp.ok) {
      const searchData = (await searchResp.json()) as { esearchresult?: { idlist?: string[] } };
      const ids = searchData.esearchresult?.idlist ?? [];
      if (ids.length > 0) {
        const summaryUrl = `${NCBI_BASE}/esummary.fcgi?db=clinvar&retmode=json&id=${encodeURIComponent(ids.join(','))}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
        const summaryResp = await throttledNcbiFetch(summaryUrl, delayMs, useNcbiApiKey, requestApiKey);
        if (summaryResp.ok) {
          const summaryData = (await summaryResp.json()) as {
            result?: Record<string, ClinVarSummaryRecord | string[]>;
          };
          const resultMap = summaryData.result ?? {};

          for (const id of ids) {
            const rec = resultMap[id] as ClinVarSummaryRecord | undefined;
            if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
            if (isCompoundOrHaplotypeClinVarRecord(rec)) continue;

            const titleUpper = (rec.title ?? '').toUpperCase();
            const geneMatches =
              !rec.genes?.length ||
              rec.genes.some((g) => g.symbol && allowedGenes.has(g.symbol.toUpperCase())) ||
              queryGenes.some((g) => titleUpper.includes(`(${g})`));
            if (!geneMatches) continue;

            const candStrings: string[] = [];
            if (rec.title) candStrings.push(rec.title);
            for (const vs of rec.variation_set ?? []) {
              if (vs.variation_name) candStrings.push(vs.variation_name);
              if (vs.cdna_change) candStrings.push(vs.cdna_change);
              if (Array.isArray(vs.aliases)) candStrings.push(...vs.aliases);
            }

            const exactCdnaMatched = candStrings.some((s) => matchesExactHgvs(s, normalizedHgvs));
            // ClinVar represents in-frame repeat del/dup in tandem repeat notation (e.g. c.3757AAG[3] for c.3766_3768del)
            const isRepeatNotationCand =
              !exactCdnaMatched &&
              /(?:del|dup)/i.test(normalizedHgvs) &&
              candStrings.some((s) => /:[cn]\.\d+[ACGT]+\[\d+\]/i.test(s));

            const titleTranscript = extractRefSeqFromText(rec.title || candStrings.join(' '));
            const titleProtein =
              extractProteinFromClinVarTitle(rec.title || '') ||
              extractProteinFromClinVarTitle(rec.variation_set?.[0]?.variation_name || '');

            if (!exactCdnaMatched && !isRepeatNotationCand) {
              // Preserve for historical RefSeq/MANE Select VCV XML verification (e.g. TAF1 NM_004606.3, AMPD1 NM_000036.2)
              unmatchedGeneClinvar.push({
                variationId: id,
                summary: rec,
                titleTranscript,
                titleProtein,
              });
              continue;
            }

            const isClinvarNoProteinMatch =
              exactCdnaMatched &&
              (isIntronicOffsetMode ||
                (expectNoProteinChange && (!titleProtein || isNoProteinChangeNotation(titleProtein))));
            const isClinvarProteinMatch =
              !expectNoProteinChange &&
              Boolean(titleProtein) &&
              proteinChangesMatch(titleProtein, inputProteinChange);

            if (isClinvarNoProteinMatch || isClinvarProteinMatch) {
              const acc = titleTranscript || catalog.maneSelect || catalog.canonicalRefseq || '';
              const { score, source } = acc
                ? scoreTranscriptCandidate(acc, catalog)
                : { score: 1000, source: 'ClinVar RefSeq' as TranscriptSource };

              if (isClinvarNoProteinMatch && useExonBoundaryVerification && intronicAnchor) {
                const bCheck = getExonBoundaryForAcc(acc);
                if (
                  bCheck.known &&
                  bCheck.isCurrentVersion &&
                  (!bCheck.match || bCheck.refMatches === false)
                ) {
                  if (acc) {
                    addDiscarded(
                      acc,
                      bCheck.failReason ||
                        `c.${intronicAnchor.anchorPos} is not an exon ${intronicAnchor.sign === '+' ? 'end' : 'start'}`
                    );
                  }
                  continue;
                }
                // If an intronic reference allele was provided and boundary geometry matched,
                // do NOT blindly accept an unverified reference nucleotide when sequence fetch failed transiently;
                // fall through to Stage 2 VEP verification.
                if (
                  intronicAnchor.refAllele &&
                  bCheck.known &&
                  bCheck.isCurrentVersion &&
                  bCheck.match &&
                  bCheck.refMatches === null
                ) {
                  continue;
                }
                const boundaryMatch = bCheck.match;
                matchedHits.push({
                  variationId: id,
                  summary: rec,
                  transcript: acc,
                  protein: boundaryMatch
                    ? formatExonBoundaryBadge(boundaryMatch, intronicAnchor, bCheck.observedRef)
                    : 'Intronic position (+/- · c. verified)',
                  score,
                  source,
                  customNote: boundaryMatch
                    ? `Transcript ${acc} (${source}) verified in ClinVar (no p. check): ${formatExonBoundaryNote(boundaryMatch, intronicAnchor, bCheck.observedRef)}.`
                    : undefined,
                });
              } else {
                matchedHits.push({
                  variationId: id,
                  summary: rec,
                  transcript: acc,
                  protein: isClinvarNoProteinMatch
                    ? titleProtein ||
                      (isFivePrimeUtrExonic
                        ? "5' UTR / no direct protein change (p.0)"
                        : 'No protein change / splicing (p.0)')
                    : titleProtein,
                  score,
                  source,
                });
              }
            } else if (titleTranscript) {
              addDiscarded(titleTranscript, titleProtein || undefined);
            }
          }
        }
      }
    }

    // Stage 1B: Rational retrospective check of historical RefSeq / prior MANE Select versions inside ClinVar VCV XML.
    // Inspects BOTH structured <SimpleAllele><HGVSlist> pairs AND submitter <ClinicalAssertion> historical HGVS expressions
    // (where ClinVar retains prior RefSeq versions after migrating the canonical VCV title), strictly skipping haplotypes.
    if (matchedHits.length === 0 && unmatchedGeneClinvar.length > 0) {
      const inputCoding = parseCodingChangeForOffset(normalizedHgvs);
      for (const cand of unmatchedGeneClinvar.slice(0, 8)) {
        try {
          const vcvUrl = `${NCBI_BASE}/efetch.fcgi?db=clinvar&rettype=vcv&id=${encodeURIComponent(cand.variationId)}&is_variationid&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
          const vcvResp = await throttledNcbiFetch(vcvUrl, delayMs, useNcbiApiKey, requestApiKey);
          if (!vcvResp.ok) continue;
          const rawXml = await vcvResp.text();

          const toObjArray = (val: unknown): Array<Record<string, unknown>> =>
            Array.isArray(val)
              ? (val as Array<Record<string, unknown>>)
              : val && typeof val === 'object'
                ? [val as Record<string, unknown>]
                : [];

          const parsedVcv = xmlParser.parse(rawXml) as Record<string, unknown>;
          const clinvarResult = (parsedVcv['ClinVarResult-Set'] ?? parsedVcv) as Record<string, unknown> | undefined;
          const archiveList = toObjArray(clinvarResult?.VariationArchive);
          const archive = archiveList[0];
          const recordObj = (archive?.ClassifiedRecord ?? archive?.InterpretedRecord ?? archive?.IncludedRecord) as Record<string, unknown> | undefined;

          // Strictly skip haplotype / genotype records with multiple alleles
          if (recordObj?.Haplotype || recordObj?.Genotype) continue;
          const simpleAlleles = toObjArray(recordObj?.SimpleAllele);
          if (simpleAlleles.length !== 1) continue;

          const hgvsListObj = simpleAlleles[0]?.HGVSlist as Record<string, unknown> | undefined;
          const hgvsNodes = toObjArray(hgvsListObj?.HGVS);

          const pairedHistCandidates: Array<{
            acc: string;
            nucExpr: string;
            siblingProtein: string;
            score: number;
            source: TranscriptSource;
          }> = [];
          const seenPairKeys = new Set<string>();

          const pushHistPair = (cleanNucExpr: string, siblingProtein: string) => {
            const acc = cleanNucExpr.split(':')[0];
            const pairKey = `${acc.toUpperCase()}|${siblingProtein.toLowerCase()}`;
            if (seenPairKeys.has(pairKey)) return;
            seenPairKeys.add(pairKey);
            const scored = scoreTranscriptCandidate(acc, catalog);
            pairedHistCandidates.push({
              acc,
              nucExpr: cleanNucExpr,
              siblingProtein,
              score: scored.score,
              source: scored.source,
            });
          };

          for (const node of hgvsNodes) {
            const nucObj = node?.NucleotideExpression as Record<string, unknown> | undefined;
            const rawNucExpr = extractText(nucObj?.Expression).trim();
            if (!rawNucExpr || !/^NM_\d+(?:\.\d+)?:/i.test(rawNucExpr)) continue;
            const cleanNucExpr = rawNucExpr.replace(/^nm_/i, 'NM_');
            if (!matchesExactHgvs(cleanNucExpr, normalizedHgvs)) continue;

            const protObj = node?.ProteinExpression as Record<string, unknown> | undefined;
            const rawProtExpr = extractText(protObj?.Expression).trim();
            const siblingProteinMatch = rawProtExpr.match(/:\s*(p\.\([^)\s]+\)|p\.[^\s]+)/i);
            const siblingProtein = siblingProteinMatch ? siblingProteinMatch[1] : '';

            pushHistPair(cleanNucExpr, siblingProtein);
          }

          // Also scan submitter <ClinicalAssertion> blocks for historical NM_ expressions retained after RefSeq updates
          const assertionListObj = recordObj?.ClinicalAssertionList as Record<string, unknown> | undefined;
          const assertionNodes = toObjArray(assertionListObj?.ClinicalAssertion);
          for (const assertion of assertionNodes) {
            const simpleA = (assertion?.SimpleAllele ??
              (assertion?.Genotype as Record<string, unknown> | undefined)?.SimpleAllele) as unknown;
            const subAlleles = toObjArray(simpleA);
            for (const sa of subAlleles) {
              const attrSet = toObjArray(sa?.AttributeSet);
              const nameText = extractText(sa?.Name);
              const textsToScan: string[] = [];
              if (nameText) textsToScan.push(nameText);
              for (const asItem of attrSet) {
                const attrs = toObjArray(asItem?.Attribute);
                for (const at of attrs) {
                  const t = extractText(at);
                  if (t) textsToScan.push(t);
                }
              }
              for (const txt of textsToScan) {
                const nmMatches = txt.matchAll(/\b(NM_\d+(?:\.\d+)?):(c\.[^\s,;()]+)/gi);
                for (const m of nmMatches) {
                  const cleanNucExpr = `${m[1].replace(/^nm_/i, 'NM_')}:${m[2]}`;
                  if (!matchesExactHgvs(cleanNucExpr, normalizedHgvs)) continue;
                  const inlineP = extractProteinFromClinVarTitle(txt);
                  pushHistPair(cleanNucExpr, inlineP);
                }
              }
            }
          }

          if (pairedHistCandidates.length === 0) continue;
          pairedHistCandidates.sort((a, b) => b.score - a.score);

          // Evaluate each matching historical <HGVS> pair in priority order and accept the first whose protein strictly matches
          let acceptedHist: {
            acc: string;
            source: TranscriptSource;
            score: number;
            matchedP: string;
          } | null = null;

          for (const pair of pairedHistCandidates) {
            let proteinVerified = false;
            let matchedP = inputProteinChange;

            if (isIntronicOffsetMode) {
              proteinVerified = true;
              matchedP = 'Intronic position (+/- · c. verified)';
            } else if (expectNoProteinChange) {
              if (!pair.siblingProtein || isNoProteinChangeNotation(pair.siblingProtein)) {
                if (!cand.titleProtein || isNoProteinChangeNotation(cand.titleProtein)) {
                  proteinVerified = true;
                  matchedP = isFivePrimeUtrExonic
                    ? "5' UTR / no direct protein change (p.0)"
                    : 'No protein change / splicing (p.0)';
                }
              }
            } else if (isSubstitutionCodonConsistent(normalizedHgvs, inputProteinChange)) {
              // 1) Strict sibling <ProteinExpression> inside the exact same <HGVS> node
              if (pair.siblingProtein && proteinChangesMatch(pair.siblingProtein, inputProteinChange)) {
                proteinVerified = true;
                matchedP = normalizeProteinChange(pair.siblingProtein);
              }

              // 2) Rational frame-preserving codon-offset verification against the current RefSeq expression in title
              // e.g. NM_004606.3:c.2380A>G vs NM_004606.5:c.2320A>G (p.Ile774Val): deltaC = +60 -> +20 codons -> p.Ile794Val!
              if (!proteinVerified && !pair.siblingProtein && inputCoding && cand.titleProtein && cand.summary.title) {
                const titleCdnaMatch = cand.summary.title.match(/:(c\.[^\s()]+)/i);
                const titleCoding = titleCdnaMatch
                  ? parseCodingChangeForOffset(titleCdnaMatch[1])
                  : null;
                if (
                  titleCoding &&
                  titleCoding.suffix === inputCoding.suffix &&
                  titleCoding.span === inputCoding.span
                ) {
                  const deltaC = inputCoding.pos - titleCoding.pos;
                  if (deltaC % 3 === 0) {
                    const shiftedP = shiftProteinCodonPosition(cand.titleProtein, deltaC / 3);
                    if (shiftedP && proteinChangesMatch(shiftedP, inputProteinChange)) {
                      proteinVerified = true;
                      matchedP = normalizeProteinChange(inputProteinChange);
                    }
                  }
                }
              }
            }

            if (proteinVerified) {
              acceptedHist = {
                acc: pair.acc,
                source: pair.source,
                score: pair.score,
                matchedP,
              };
              break;
            }
          }

          if (acceptedHist) {
            const currentRefText = cand.titleTranscript
              ? ` (updated in ClinVar to ${cand.titleTranscript}${cand.titleProtein ? ` ${cand.titleProtein}` : ''})`
              : '';
            matchedHits.push({
              variationId: cand.variationId,
              summary: cand.summary,
              transcript: acceptedHist.acc,
              protein: acceptedHist.matchedP,
              score: acceptedHist.score,
              source: acceptedHist.source,
              customNote: expectNoProteinChange
                ? `Historical transcript ${acceptedHist.acc} (${acceptedHist.source}) confirmed in ClinVar with no direct protein change${currentRefText}.`
                : `Historical transcript ${acceptedHist.acc} (${acceptedHist.source}) confirmed in ClinVar with ${acceptedHist.matchedP}${currentRefText}.`,
            });
            break;
          }
        } catch {
          // Continue inspecting next candidate
        }
      }
    }
  } catch {
    // Fault-tolerant: continue to Ensembl VEP verification
  }

  let deferredClinvarHit: RankedClinVarHit | null = null;
  if (matchedHits.length > 0) {
    matchedHits.sort((a, b) => b.score - a.score);
    const best = matchedHits[0];
    if (best.score >= 4000) {
      return {
        resolvedTranscript: best.transcript,
        transcriptSource: best.source,
        matchedProteinChange: best.protein,
        proteinCheckStatus: 'matched',
        proteinCheckNote:
          best.customNote ||
          (expectNoProteinChange
            ? `Transcript ${best.transcript} (${best.source}) confirmed with no direct protein change (${isFivePrimeUtrExonic ? "5' UTR variant" : 'splicing/intronic variant'}).`
            : `Transcript ${best.transcript} (${best.source}) confirmed with protein change ${best.protein}.`),
        clinvarMatch: { variationId: best.variationId, summary: best.summary },
        vepCoords: null,
      };
    }
    // Lower-priority ClinVar hit (e.g. prior MANE Select or non-canonical): check higher-priority Tier 1 transcripts in VEP first!
    deferredClinvarHit = best;
  }

  // Stage 2: Prioritized transcript scan with exon-boundary geometry (for intronic c.X+N / c.X-N) & rational retrospective MANE Select probing:
  // Tier 1: Latest MANE Select -> MANE Plus Clinical -> Canonical RefSeq (plus prior MANE Select versions)
  // Tier 2 (lazy): Boundary-matching coding isoforms (intronic) or non-canonical RefSeq NM_ + NCBI RefSeq supplement
  const seenExactAccs = new Set<string>();
  const seenNonManeBases = new Set<string>();

  interface ProbeCandidate {
    acc: string;
    source: TranscriptSource;
    boundaryMatch?: ExonCdsBoundary | null;
    observedRef?: string;
    refMatches?: boolean | null;
  }

  const buildTierCandidates = (
    target: ProbeCandidate[],
    acc: string,
    source: TranscriptSource,
    uniqueByBase: boolean,
    boundaryMatch?: ExonCdsBoundary | null,
    observedRef?: string,
    refMatches?: boolean | null
  ) => {
    if (!acc) return;
    const clean = acc.trim();
    if (uniqueByBase) {
      const base = parseTranscriptVersion(clean).base;
      if (seenNonManeBases.has(base)) return;
      seenNonManeBases.add(base);
    }
    const key = clean.toUpperCase();
    if (seenExactAccs.has(key)) return;
    seenExactAccs.add(key);
    target.push({ acc: clean, source, boundaryMatch, observedRef, refMatches });
  };

  const tier1CurrentCandidates: ProbeCandidate[] = [];
  const priorManeCandidates: ProbeCandidate[] = [];

  const pushCurrentTier1WithBoundaryFilter = (
    acc: string,
    source: TranscriptSource,
    uniqueByBase: boolean
  ) => {
    if (!acc) return;
    if (useExonBoundaryVerification && intronicAnchor) {
      const bCheck = getExonBoundaryForAcc(acc);
      if (bCheck.known && bCheck.isCurrentVersion && (!bCheck.match || bCheck.refMatches === false)) {
        addDiscarded(
          acc,
          bCheck.failReason ||
            `c.${intronicAnchor.anchorPos} is not an exon ${intronicAnchor.sign === '+' ? 'end' : 'start'}`
        );
        return;
      }
      buildTierCandidates(
        tier1CurrentCandidates,
        acc,
        source,
        uniqueByBase,
        bCheck.match,
        bCheck.observedRef,
        bCheck.refMatches
      );
      return;
    }
    buildTierCandidates(tier1CurrentCandidates, acc, source, uniqueByBase);
  };

  if (catalog.maneSelect) {
    const { base: maneBase, version: maneVer } = parseTranscriptVersion(catalog.maneSelect);
    seenNonManeBases.add(maneBase);
    pushCurrentTier1WithBoundaryFilter(catalog.maneSelect, 'MANE Select (Ensembl)', false);
    // Retrospectively probe up to 4 most recent previous versions of MANE Select (e.g. .4 -> .3 -> .2 -> .1)
    if (maneVer > 1) {
      const minPrevVer = Math.max(1, maneVer - 4);
      for (let v = maneVer - 1; v >= minPrevVer; v--) {
        buildTierCandidates(
          priorManeCandidates,
          `${maneBase}.${v}`,
          'MANE Select (versión previa)',
          false
        );
      }
    }
  }
  for (const mpc of catalog.manePlusClinical) {
    pushCurrentTier1WithBoundaryFilter(mpc, 'MANE Plus Clinical', true);
  }
  if (catalog.canonicalRefseq) {
    pushCurrentTier1WithBoundaryFilter(catalog.canonicalRefseq, 'Canónico (Ensembl/RefSeq)', true);
  }
  if (
    catalog.canonicalEnst &&
    !catalog.enstToRefseq[parseTranscriptVersion(catalog.canonicalEnst).base]
  ) {
    pushCurrentTier1WithBoundaryFilter(catalog.canonicalEnst, 'Canónico (Ensembl/RefSeq)', true);
  }

  // For coding variants, keep prior MANE Select right after latest MANE Select; for intronic c.X±N, try current boundary-matching transcripts first!
  const tier1Candidates: ProbeCandidate[] = useExonBoundaryVerification
    ? [...tier1CurrentCandidates]
    : [
        ...tier1CurrentCandidates.filter((c) => c.source === 'MANE Select (Ensembl)'),
        ...priorManeCandidates,
        ...tier1CurrentCandidates.filter((c) => c.source !== 'MANE Select (Ensembl)'),
      ];

  interface VepHgvsItem {
    seq_region_name?: string;
    start?: number;
    strand?: number;
    allele_string?: string;
    vcf_string?: string;
    most_severe_consequence?: string;
    transcript_consequences?: Array<{
      gene_symbol?: string;
      transcript_id?: string;
      mane_select?: string;
      mane_plus_clinical?: string;
      canonical?: number;
      consequence_terms?: string[];
      impact?: string;
      hgvsc?: string;
      hgvsp?: string;
    }>;
  }

  const probeCandidate = async (cand: ProbeCandidate): Promise<ProteinTranscriptResolution | null> => {
    const isGeneFallback = !cand.acc;
    const query = isGeneFallback ? `${gene}:${normalizedHgvs}` : `${cand.acc}:${normalizedHgvs}`;
    const refseqParam = isGeneFallback || /^N[MR]_/i.test(cand.acc) ? '&refseq=1' : '';
    const url = `${ENSEMBL_BASE}/vep/human/hgvs/${encodeURIComponent(query)}?content-type=application/json&hgvs=1&canonical=1&mane=1&vcf_string=1${refseqParam}`;
    const res = await safeJsonFetchWithStatus<VepHgvsItem[]>(url, 24000, 3);
    if (res.transientError) {
      hadTransientError = true;
      return null;
    }
    const data = res.data;
    if (!Array.isArray(data) || data.length === 0) {
      if (cand.acc && cand.source !== 'MANE Select (versión previa)') {
        addDiscarded(cand.acc);
      }
      return null;
    }

    const hit = data[0];
    const coords = parseVepVcfCoords(hit);
    if (!coords) {
      if (cand.acc && cand.source !== 'MANE Select (versión previa)') {
        addDiscarded(cand.acc);
      }
      return null;
    }
    const tcs = (hit.transcript_consequences ?? []).filter(
      (tc) => !tc.gene_symbol || allowedGenes.has(tc.gene_symbol.toUpperCase())
    );

    const buildVepObj = (
      tc?: NonNullable<VepHgvsItem['transcript_consequences']>[number]
    ): VepGenomicResolution => ({
      chr: coords.chr,
      pos: coords.pos,
      ref: coords.ref,
      alt: coords.alt,
      genomeBuild: 'GRCh38',
      consequence: tc?.consequence_terms?.[0] || hit.most_severe_consequence || 'unknown',
      impact: tc?.impact || 'MODIFIER',
      spliceAiMax: null,
      caddPhred: null,
      alphaMissense: null,
      transcriptUsed: cand.acc || tc?.transcript_id || '',
      geneSymbol: tc?.gene_symbol || approvedGene || gene,
    });

    const candBase = cand.acc ? parseTranscriptVersion(cand.acc).base : '';
    const matchingTc = tcs.find((tc) => {
      const tcIds = [tc.mane_select, tc.mane_plus_clinical, tc.transcript_id].filter(Boolean) as string[];
      const sameTranscript = isGeneFallback
        ? true
        : tcIds.some((id) => parseTranscriptVersion(id).base === candBase);
      const sameCdna = tc.hgvsc ? matchesExactHgvs(tc.hgvsc, normalizedHgvs) : false;
      // When probing a specific candidate transcript, strictly require matching THAT transcript (never cross-match isoform B and label it as isoform A)
      if (!isGeneFallback && !sameTranscript) return false;
      if (isGeneFallback && !sameCdna) return false;

      if (isIntronicOffsetMode) {
        // Guard against Ensembl VEP silently collapsing an invalid intronic offset (e.g. c.223+1G>A on a transcript
        // where c.223 is mid-exon) into an exonic coding variant (c.224G>A, missense_variant).
        if (tc.hgvsc) {
          const afterColon = tc.hgvsc.includes(':') ? tc.hgvsc.split(':').slice(1).join(':') : tc.hgvsc;
          if (!/^c\.[-*]?\d+[+-]\d+/i.test(afterColon) && !/_\d+[+-]\d+/i.test(afterColon)) {
            return false;
          }
        } else {
          const terms = tc.consequence_terms ?? [];
          if (terms.length > 0 && !terms.some((t) => /splice|intron|utr|non_coding/i.test(t))) {
            return false;
          }
        }
        // Intronic +/- position: NEVER reject on HGVS.p (accepts blank, p.?, p.0, 1-letter or 3-letter AA); accept based on transcript + c. consistency
        return true;
      }

      if (expectNoProteinChange) {
        if (!tc.hgvsp || isNoProteinChangeNotation(tc.hgvsp)) {
          return true;
        }
        const terms = tc.consequence_terms ?? [];
        const hasSpliceOrNonCoding = terms.some((t) =>
          /splice|intron|utr|non_coding|upstream|downstream/i.test(t)
        );
        return hasSpliceOrNonCoding;
      }

      if (!tc.hgvsp) return false;
      const pOnly = normalizeProteinChange(tc.hgvsp);
      return proteinChangesMatch(pOnly, inputProteinChange);
    });

    if (matchingTc) {
      const finalAcc =
        (/^NM_/i.test(cand.acc) ? cand.acc.replace(/^nm_/i, 'NM_') : '') ||
        (matchingTc.transcript_id && /^NM_/i.test(matchingTc.transcript_id)
          ? matchingTc.transcript_id.replace(/^nm_/i, 'NM_')
          : '') ||
        (matchingTc.mane_select && /^NM_/i.test(matchingTc.mane_select)
          ? matchingTc.mane_select.replace(/^nm_/i, 'NM_')
          : '') ||
        (matchingTc.mane_plus_clinical && /^NM_/i.test(matchingTc.mane_plus_clinical)
          ? matchingTc.mane_plus_clinical.replace(/^nm_/i, 'NM_')
          : '') ||
        (await ensureRefSeqNm(matchingTc.transcript_id, catalog)) ||
        (await ensureRefSeqNm(cand.acc, catalog)) ||
        '';

      // Double-check exon-boundary + intronic reference nucleotide consistency for intronic c.XXXX±P variants
      let verifiedBoundary = cand.boundaryMatch ?? null;
      let observedRef = cand.observedRef || '';
      if (useExonBoundaryVerification && intronicAnchor) {
        const bCheck = getExonBoundaryForAcc(finalAcc || cand.acc || matchingTc.transcript_id || '');
        if (bCheck.known && bCheck.isCurrentVersion && (!bCheck.match || bCheck.refMatches === false)) {
          if (finalAcc) {
            addDiscarded(
              finalAcc,
              bCheck.failReason ||
                `c.${intronicAnchor.anchorPos} is not an exon ${intronicAnchor.sign === '+' ? 'end' : 'start'}`
            );
          }
          return null;
        }
        if (!verifiedBoundary) verifiedBoundary = bCheck.match;
        if (!observedRef) observedRef = bCheck.observedRef;
      }

      const matchedP = expectNoProteinChange
        ? verifiedBoundary && intronicAnchor
          ? formatExonBoundaryBadge(verifiedBoundary, intronicAnchor, observedRef)
          : isIntronicOffsetMode
            ? 'Intronic position (+/- · c. verified)'
            : isFivePrimeUtrExonic
              ? "5' UTR / no direct protein change (p.0)"
              : 'No protein change / splicing (p.0)'
        : normalizeProteinChange(matchingTc.hgvsp || inputProteinChange);

      // Reconcile transcriptSource with Ensembl VEP's own MANE/canonical metadata so transient catalog misses
      // never mislabel a MANE Select or canonical RefSeq transcript as "No canónico".
      const finalBase = finalAcc ? parseTranscriptVersion(finalAcc).base : '';
      const finalVer = finalAcc ? parseTranscriptVersion(finalAcc).version : 0;
      if (matchingTc.mane_select && /^NM_/i.test(matchingTc.mane_select) && !catalog.maneSelect) {
        catalog.maneSelect = matchingTc.mane_select.replace(/^nm_/i, 'NM_');
      }
      if (matchingTc.mane_plus_clinical && /^NM_/i.test(matchingTc.mane_plus_clinical)) {
        const cleanMpc = matchingTc.mane_plus_clinical.replace(/^nm_/i, 'NM_');
        if (!catalog.manePlusClinical.some((m) => parseTranscriptVersion(m).base === parseTranscriptVersion(cleanMpc).base)) {
          catalog.manePlusClinical.push(cleanMpc);
        }
      }
      let scored = scoreTranscriptCandidate(finalAcc || cand.acc, catalog);
      if (finalBase && matchingTc.mane_select && parseTranscriptVersion(matchingTc.mane_select).base === finalBase) {
        const maneVer = parseTranscriptVersion(matchingTc.mane_select).version;
        scored =
          finalVer >= maneVer || finalVer === 0
            ? { score: 4000 + finalVer, source: 'MANE Select (Ensembl)' }
            : { score: 3500 + finalVer, source: 'MANE Select (versión previa)' };
      } else if (
        finalBase &&
        matchingTc.mane_plus_clinical &&
        parseTranscriptVersion(matchingTc.mane_plus_clinical).base === finalBase
      ) {
        scored = { score: 3000 + finalVer, source: 'MANE Plus Clinical' };
      } else if (scored.source === 'No canónico' && matchingTc.canonical === 1) {
        scored = { score: 2000 + finalVer, source: 'Canónico (Ensembl/RefSeq)' };
      }

      const vepObj = buildVepObj(matchingTc);
      vepObj.transcriptUsed = finalAcc;
      const defaultNoProteinTag = isFivePrimeUtrExonic ? "5' UTR" : 'splicing/intronic';

      return {
        resolvedTranscript: finalAcc,
        transcriptSource: scored.source,
        matchedProteinChange: matchedP,
        proteinCheckStatus: 'matched',
        proteinCheckNote: expectNoProteinChange
          ? verifiedBoundary && intronicAnchor
            ? finalAcc
              ? `Transcript ${finalAcc} (${scored.source}) verified (no p. check): ${formatExonBoundaryNote(verifiedBoundary, intronicAnchor, observedRef)} (confirmed in genomic sequence and Ensembl VEP).`
              : `Intronic position verified (no p. check): ${formatExonBoundaryNote(verifiedBoundary, intronicAnchor, observedRef)} (confirmed in Ensembl VEP).`
            : finalAcc
              ? `Transcript ${finalAcc} (${scored.source}) verified via Ensembl VEP with no direct protein change (${matchingTc.consequence_terms?.[0] || defaultNoProteinTag}).`
              : `Variant with no direct protein change verified via Ensembl VEP (${matchingTc.consequence_terms?.[0] || defaultNoProteinTag}).`
          : finalAcc
            ? `Transcript ${finalAcc} (${scored.source}) verified via Ensembl VEP with ${matchedP}.`
            : `Protein change ${matchedP} verified via Ensembl VEP (no associated NM_ identifier).`,
        clinvarMatch: null,
        vepCoords: vepObj,
      };
    }

    // Record this evaluated transcript as non-matching in RefSeq NM_ format (with its observed protein change if available)
    const ownTc = tcs.find((tc) => {
      const tcIds = [tc.mane_select, tc.mane_plus_clinical, tc.transcript_id].filter(Boolean) as string[];
      return tcIds.some((id) => parseTranscriptVersion(id).base === candBase);
    });
    const observedP = ownTc?.hgvsp ? normalizeProteinChange(ownTc.hgvsp) : undefined;
    const nmAcc =
      (/^NM_/i.test(cand.acc) ? cand.acc.replace(/^nm_/i, 'NM_') : '') ||
      (ownTc?.transcript_id && /^NM_/i.test(ownTc.transcript_id)
        ? ownTc.transcript_id.replace(/^nm_/i, 'NM_')
        : '') ||
      (ownTc?.mane_select && /^NM_/i.test(ownTc.mane_select) ? ownTc.mane_select : '') ||
      (ownTc?.mane_plus_clinical && /^NM_/i.test(ownTc.mane_plus_clinical)
        ? ownTc.mane_plus_clinical
        : '') ||
      (await ensureRefSeqNm(ownTc?.transcript_id || cand.acc, catalog)) ||
      '';
    if (nmAcc) {
      addDiscarded(nmAcc, observedP);
    }
    return null;
  };

  if (tier1Candidates.length === 0 && !useExonBoundaryVerification) {
    // Gene lookup timed out or returned no MANE/canonical list: probe gene-level RefSeq VEP directly
    const directMatch = await probeCandidate({ acc: '', source: 'MANE Select (Ensembl)' });
    if (directMatch) return directMatch;
  }

  // Helper: if intronic Check A (exon boundary) + Check B (exact genomic ref base N at XXXX±P) ALREADY passed
  // on a current RefSeq NM_ transcript AND VEP failed only due to a transient timeout/rate-limit (NEVER when VEP
  // cleanly rejected a discordant Ensembl ENST->NM_ xref), allow direct genomic match fallback.
  const buildDirectGenomicIntronicMatch = (cand: ProbeCandidate): ProteinTranscriptResolution | null => {
    if (!hadTransientError) return null;
    if (!useExonBoundaryVerification || !intronicAnchor || !cand.boundaryMatch) return null;
    if (intronicAnchor.refAllele && cand.refMatches !== true) return null;
    if (!/^NM_/i.test(cand.acc)) return null;
    const cleanAcc = cand.acc.replace(/^nm_/i, 'NM_');
    const scored = scoreTranscriptCandidate(cleanAcc, catalog);
    return {
      resolvedTranscript: cleanAcc,
      transcriptSource: scored.source,
      matchedProteinChange: formatExonBoundaryBadge(cand.boundaryMatch, intronicAnchor, cand.observedRef),
      proteinCheckStatus: 'matched',
      proteinCheckNote: `Transcript ${cleanAcc} (${scored.source}) verified by direct intronic consistency (no p. check): ${formatExonBoundaryNote(cand.boundaryMatch, intronicAnchor, cand.observedRef)}.`,
      clinvarMatch: null,
      vepCoords: null,
    };
  };

  for (const cand of tier1Candidates) {
    if (
      deferredClinvarHit &&
      scoreTranscriptCandidate(cand.acc, catalog).score <= deferredClinvarHit.score
    ) {
      continue;
    }
    const match = await probeCandidate(cand);
    if (match) return match;
    // If VEP failed transiently or rejected RefSeq version despite confirmed genomic exon-boundary + ref-base match, return direct verified match
    const directGenomic = buildDirectGenomicIntronicMatch(cand);
    if (directGenomic) return directGenomic;
  }

  // If ClinVar already matched a lower-priority transcript (e.g. prior MANE Select like TAF1 NM_004606.3 / AMPD1 NM_000036.2, or non-canonical)
  // and no higher-priority Tier 1 transcript matched, return that verified ClinVar hit now.
  if (deferredClinvarHit) {
    return {
      resolvedTranscript: deferredClinvarHit.transcript,
      transcriptSource: deferredClinvarHit.source,
      matchedProteinChange: deferredClinvarHit.protein,
      proteinCheckStatus: 'matched',
      proteinCheckNote:
        deferredClinvarHit.customNote ||
        (expectNoProteinChange
          ? `Transcript ${deferredClinvarHit.transcript} (${deferredClinvarHit.source}) confirmed with no direct protein change (${isFivePrimeUtrExonic ? "5' UTR variant" : 'splicing/intronic variant'}).`
          : `Transcript ${deferredClinvarHit.transcript} (${deferredClinvarHit.source}) confirmed with protein change ${deferredClinvarHit.protein}.`),
      clinvarMatch: {
        variationId: deferredClinvarHit.variationId,
        summary: deferredClinvarHit.summary,
      },
      vepCoords: null,
    };
  }

  // Tier 2A (intronic exon-boundary + genomic reference nucleotide fast path):
  // Scan ALL protein-coding transcripts of the gene in memory for BOTH:
  // (A) exact exon boundary (c.XXXX+P -> exon cdsEnd === XXXX; c.XXXX-P -> exon cdsStart === XXXX)
  // (B) exact reference nucleotide N at genomic position XXXX±P (from our single batched Ensembl sequence lookup)
  if (useExonBoundaryVerification && intronicAnchor) {
    const boundaryCheckedGeoms = catalog.allCodingGeometries
      .map((geom) => ({
        geom,
        check: checkIntronicConsistencyForGeom(geom),
      }))
      .filter((x) => x.check.match !== null);

    // Separate fully consistent transcripts (Check A + Check B passed) from ref-mismatch discards
    const consistentGeoms = boundaryCheckedGeoms
      .filter((x) => x.check.refMatches !== false)
      .sort((a, b) => Number(b.geom.isCanonical) - Number(a.geom.isCanonical) || b.geom.cdsLength - a.geom.cdsLength);

    // Record any exon-boundary-matching transcripts that failed the reference nucleotide N check
    for (const bad of boundaryCheckedGeoms.filter((x) => x.check.refMatches === false).slice(0, 6)) {
      const mappedNm = catalog.enstToRefseq[bad.geom.enstBase];
      if (mappedNm) {
        addDiscarded(mappedNm, bad.check.failReason);
      }
    }

    const resolvedBoundaryGroups = await mapWithConcurrency(consistentGeoms, 3, async (item) => {
      const nms =
        catalog.enstToRefseqs[item.geom.enstBase]?.length > 0
          ? catalog.enstToRefseqs[item.geom.enstBase]
          : await fetchRefSeqListForEnst(item.geom.enstBase);
      return { item, nms };
    });

    const boundaryCandidates: ProbeCandidate[] = [];
    for (const { item, nms } of resolvedBoundaryGroups) {
      if (nms.length > 0) {
        registerEnstRefseqMapping(catalog, item.geom.enstBase, nms);
        for (const nm of nms) {
          const scored = scoreTranscriptCandidate(nm, catalog);
          buildTierCandidates(
            boundaryCandidates,
            nm,
            scored.source,
            true,
            item.check.match,
            item.check.observedRef,
            item.check.refMatches
          );
        }
      }
    }

    // Strictly sort consistent transcripts in hierarchical priority order (MANE Select -> MANE Plus Clinical -> Canonical -> Non-canonical)
    boundaryCandidates.sort(
      (a, b) => scoreTranscriptCandidate(b.acc, catalog).score - scoreTranscriptCandidate(a.acc, catalog).score
    );
    for (const cand of boundaryCandidates) {
      const match = await probeCandidate(cand);
      if (match) return match;
      const directGenomic = buildDirectGenomicIntronicMatch(cand);
      if (directGenomic) return directGenomic;
    }

    // Fallback to retrospective prior MANE Select versions if no current transcript passed Check A + Check B
    for (const cand of priorManeCandidates) {
      const match = await probeCandidate(cand);
      if (match) return match;
    }
  } else if (catalog.nonCanonicalEnsts.length > 0) {
    // Tier 2 (coding/general): Pre-filter by minimum required CDS length before resolving xrefs (bounded concurrency)
    const codingPosMatch = normalizedHgvs.match(/^c\.(\d+)/i);
    const codingPos = codingPosMatch ? Number.parseInt(codingPosMatch[1], 10) : 0;
    const protPosMatch = inputProteinChange.match(/(\d+)/);
    const protMinCdna = protPosMatch ? (Number.parseInt(protPosMatch[1], 10) - 1) * 3 + 1 : 0;
    const minCdsLength = Math.max(codingPos, protMinCdna);

    await populateNonCanonicalRefseqs(catalog, {
      minCdsLength,
    });

    const tier2Candidates: ProbeCandidate[] = [];
    const sortedNonCanonical = [...catalog.nonCanonicalRefseqs]
      .filter((acc) => {
        if (minCdsLength <= 0) return true;
        const geom = catalog.geometryByEnstBase[catalog.refseqToEnstBase[parseTranscriptVersion(acc).base] || ''];
        return !geom || geom.cdsLength >= minCdsLength;
      })
      .sort((a, b) => {
        const geomA = catalog.geometryByEnstBase[catalog.refseqToEnstBase[parseTranscriptVersion(a).base] || ''];
        const geomB = catalog.geometryByEnstBase[catalog.refseqToEnstBase[parseTranscriptVersion(b).base] || ''];
        const fitsA = minCdsLength > 0 && geomA ? (geomA.cdsLength >= minCdsLength ? 1 : 0) : 1;
        const fitsB = minCdsLength > 0 && geomB ? (geomB.cdsLength >= minCdsLength ? 1 : 0) : 1;
        if (fitsB !== fitsA) return fitsB - fitsA;
        return (geomB?.cdsLength ?? 0) - (geomA?.cdsLength ?? 0);
      });

    for (const ncNm of sortedNonCanonical) {
      buildTierCandidates(tier2Candidates, ncNm, 'No canónico', true);
    }
    for (const cand of tier2Candidates) {
      const match = await probeCandidate(cand);
      if (match) return match;
    }
  }

  // Tier 2B (NCBI RefSeq nuccore supplement): evaluate all curated RefSeq NM_ transcripts not yet tested
  await populateNcbiRefseqsForGene(catalog, delayMs, useNcbiApiKey, requestApiKey);
  if (catalog.ncbiRefseqs.length > 0) {
    const ncbiCandidates: ProbeCandidate[] = [];
    for (const nm of catalog.ncbiRefseqs) {
      if (useExonBoundaryVerification && intronicAnchor) {
        const bCheck = getExonBoundaryForAcc(nm);
        if (bCheck.known && bCheck.isCurrentVersion && (!bCheck.match || bCheck.refMatches === false)) {
          addDiscarded(
            nm,
            bCheck.failReason ||
              `c.${intronicAnchor.anchorPos} is not an exon ${intronicAnchor.sign === '+' ? 'end' : 'start'}`
          );
          continue;
        }
        const scored = scoreTranscriptCandidate(nm, catalog);
        buildTierCandidates(
          ncbiCandidates,
          nm,
          scored.source,
          true,
          bCheck.match,
          bCheck.observedRef,
          bCheck.refMatches
        );
      } else {
        const scored = scoreTranscriptCandidate(nm, catalog);
        buildTierCandidates(ncbiCandidates, nm, scored.source, true);
      }
    }
    for (const cand of ncbiCandidates) {
      const match = await probeCandidate(cand);
      if (match) return match;
      const directGenomic = buildDirectGenomicIntronicMatch(cand);
      if (directGenomic) return directGenomic;
    }
  }

  // Stage 2C: Historical RefSeq CDS batch sweep & unique flanking-sequence liftover (via NCBI nuccore).
  // Rescues coding variants reported on prior RefSeq versions with shifted CDS starts (including segments moved into
  // 5'/3' UTR via full spliced mRNA) OR on valid NCBI RefSeq isoforms absent from Ensembl VEP, while strictly enforcing
  // reference-nucleotide + translated HGVS.p match (zero false mappings).
  if (!useExonBoundaryVerification && !expectNoProteinChange && inputProteinChange) {
    const histSweep = await resolveHistoricalRefSeqViaCdsSweep({
      gene,
      catalog,
      normalizedHgvs,
      inputProteinChange,
      delayMs,
      useNcbiApiKey,
      requestApiKey,
    });
    if (histSweep) {
      const filteredDiscarded = discardedTranscripts.filter(
        (d) => !d.toUpperCase().startsWith(histSweep.resolvedTranscript.toUpperCase())
      );
      return {
        resolvedTranscript: histSweep.resolvedTranscript,
        transcriptSource: histSweep.transcriptSource,
        liftedHgvsC: histSweep.liftedHgvsC,
        matchedProteinChange: histSweep.matchedProteinChange,
        proteinCheckStatus: 'matched',
        proteinCheckNote: histSweep.note,
        discardedTranscripts: filteredDiscarded.length > 0 ? filteredDiscarded : undefined,
        hadTransientError,
        clinvarMatch: null,
        vepCoords: histSweep.vepCoords,
      };
    }
  }

  // Stage 2C (intronic): Historical RefSeq exon-boundary liftover for c.XXXX±P variants when ATG/CDS shifted
  // between historical and current RefSeq versions (strictly verified by unique exon-edge CDS sequence + genomic ref + VEP).
  if (useExonBoundaryVerification && intronicAnchor) {
    const histIntronic = await resolveHistoricalIntronicRefSeqViaCds({
      gene,
      catalog,
      normalizedHgvs,
      intronicAnchor,
      delayMs,
      useNcbiApiKey,
      requestApiKey,
    });
    if (histIntronic) {
      const filteredDiscarded = discardedTranscripts.filter(
        (d) => !d.toUpperCase().startsWith(histIntronic.resolvedTranscript.toUpperCase())
      );
      return {
        resolvedTranscript: histIntronic.resolvedTranscript,
        transcriptSource: histIntronic.transcriptSource,
        liftedHgvsC: histIntronic.liftedHgvsC,
        proteinCheckStatus: 'matched',
        proteinCheckNote: histIntronic.note,
        discardedTranscripts: filteredDiscarded.length > 0 ? filteredDiscarded : undefined,
        hadTransientError,
        clinvarMatch: null,
        vepCoords: histIntronic.vepCoords,
      };
    }
  }

  // Stage 3: No transcript matched — never select a mismatched transcript
  const mismatchSubject =
    useExonBoundaryVerification && intronicAnchor
      ? `intronic consistency of ${normalizedHgvs} (c.${intronicAnchor.anchorPos} as exon ${intronicAnchor.sign === '+' ? 'end' : 'start'}${intronicAnchor.refAllele ? ` and ref nucleotide ${intronicAnchor.refAllele} at ${intronicAnchor.sign}${intronicAnchor.offset}` : ''})`
      : inputProteinChange;
  const failFastCode: 'UNRESOLVED_TIMEOUT' | 'AMBIGUOUS_TRANSCRIPT' | undefined = hadTransientError
    ? 'UNRESOLVED_TIMEOUT'
    : discardedTranscripts.length > 0
      ? 'AMBIGUOUS_TRANSCRIPT'
      : undefined;
  const failFastPrefix = failFastCode ? `${failFastCode}: ` : '';

  return {
    resolvedTranscript: '',
    transcriptSource: 'No resuelto',
    proteinCheckStatus: 'not_matched',
    failFastCode,
    discardedTranscripts,
    hadTransientError,
    proteinCheckNote:
      discardedTranscripts.length > 0
        ? `${failFastPrefix}No transcript matches ${mismatchSubject}. Non-matching transcripts: ${discardedTranscripts.join(', ')}.`
        : hadTransientError
          ? `${failFastPrefix}Could not fully verify ${mismatchSubject} for ${gene} due to Ensembl rate limiting or timeout; please retry this variant.`
          : `${failFastPrefix}No RefSeq (NM_) transcript matches ${mismatchSubject} for ${gene}.`,
    clinvarMatch: null,
    vepCoords: null,
  };
}

function normalizeClinvarVariationId(raw?: string): string {
  const clean = (raw || '').trim();
  if (!clean) return '';
  const urlMatch = clean.match(/clinvar\/variation\/(\d+)/i);
  if (urlMatch) return String(Number.parseInt(urlMatch[1], 10));
  const vcvMatch = clean.match(/^VCV0*(\d+)(?:\.\d+)?$/i);
  if (vcvMatch) return String(Number.parseInt(vcvMatch[1], 10));
  if (/^\d{1,12}$/.test(clean)) {
    const num = Number.parseInt(clean, 10);
    return Number.isFinite(num) && num > 0 ? String(num) : '';
  }
  return '';
}

function normalizeGenomicCoords(
  rawChrom?: string,
  rawPos?: string,
  rawRef?: string,
  rawAlt?: string
): { chr: string; pos: number; ref: string; alt: string } | null {
  const chrRaw = (rawChrom || '').trim().replace(/^chr/i, '').toUpperCase();
  const chr = chrRaw === 'M' ? 'MT' : chrRaw;
  if (!/^(?:[1-9]|1[0-9]|2[0-2]|X|Y|MT)$/.test(chr)) return null;
  const posStr = (rawPos || '').trim().replace(/,/g, '');
  if (!/^\d{1,10}$/.test(posStr)) return null;
  const pos = Number.parseInt(posStr, 10);
  if (!Number.isFinite(pos) || pos <= 0 || pos > 300_000_000) return null;
  const ref = (rawRef || '').trim().toUpperCase();
  const alt = (rawAlt || '').trim().toUpperCase();
  if (!/^[ACGTN]{1,5000}$/.test(ref) || !/^[ACGTN]{1,5000}$/.test(alt) || ref === alt) return null;
  return { chr, pos, ref, alt };
}

function normalizeChromosomeTag(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().replace(/^chr/i, '').toUpperCase();
  const normalized = clean === 'M' ? 'MT' : clean;
  return /^(?:[1-9]|1[0-9]|2[0-2]|X|Y|MT)$/.test(normalized) ? normalized : undefined;
}

function buildGenomicCacheKey(
  genomeBuild: GenomeBuild,
  chr: string,
  pos: number,
  ref: string,
  alt: string
): string {
  if (ref.length + alt.length <= 140) {
    return `v28|${genomeBuild}|4col_genomic|${chr}|${pos}|${ref}|${alt}`;
  }
  const digest = crypto.createHash('sha256').update(`${ref}|${alt}`).digest('hex').slice(0, 16);
  return `v28|${genomeBuild}|4col_genomic|${chr}|${pos}|sha:${digest}`;
}

function formatFallbackGenomicHgvs(pos: number, ref: string, alt: string): string {
  if (ref.length + alt.length <= 80) {
    return `g.${pos}${ref}>${alt}`;
  }
  if (alt.length > ref.length && alt.startsWith(ref)) {
    return `g.${pos}_${pos + 1}ins(${alt.length - ref.length}bp)`;
  }
  if (ref.length > alt.length && ref.startsWith(alt)) {
    return `g.${pos + alt.length}_${pos + ref.length - 1}del(${ref.length - alt.length}bp)`;
  }
  const rShort = ref.length > 16 ? `${ref.slice(0, 12)}…(${ref.length}bp)` : ref;
  const aShort = alt.length > 16 ? `${alt.slice(0, 12)}…(${alt.length}bp)` : alt;
  return `g.${pos}${rShort}>${aShort}`;
}

function trimVcfToMinimalInterval(
  pos: number,
  ref: string,
  alt: string
): { start: number; stop: number; delSeq: string; insSeq: string } {
  let r = ref.toUpperCase();
  let a = alt.toUpperCase();
  let p = pos;
  while (r.length > 0 && a.length > 0 && r[r.length - 1] === a[a.length - 1]) {
    r = r.slice(0, -1);
    a = a.slice(0, -1);
  }
  while (r.length > 0 && a.length > 0 && r[0] === a[0]) {
    r = r.slice(1);
    a = a.slice(1);
    p += 1;
  }
  const stop = r.length > 0 ? p + r.length - 1 : p;
  return { start: p, stop, delSeq: r, insSeq: a };
}

async function fetchClinVarByVariationId(
  variationId: string,
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<{ variationId: string; summary: ClinVarSummaryRecord } | null> {
  const summaryUrl = `${NCBI_BASE}/esummary.fcgi?db=clinvar&retmode=json&id=${encodeURIComponent(variationId)}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
  const resp = await throttledNcbiFetch(summaryUrl, delayMs, useNcbiApiKey, requestApiKey);
  if (!resp.ok) return null;
  const data = (await resp.json()) as {
    result?: Record<string, ClinVarSummaryRecord | string[]>;
  };
  const rec = data.result?.[variationId] as ClinVarSummaryRecord | undefined;
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  if (!rec.title && !rec.accession && !rec.germline_classification && !rec.variation_set?.length) {
    return null;
  }
  return { variationId, summary: rec };
}

interface GenomicVepMappedResult {
  vep: VepGenomicResolution;
  gene: string;
  transcript: string;
  transcriptSource: TranscriptSource;
  hgvsc: string;
  isNearIntronic: boolean;
}

interface GenomicVepItem {
  input?: string;
  seq_region_name?: string;
  start?: number;
  end?: number;
  strand?: number;
  allele_string?: string;
  vcf_string?: string;
  most_severe_consequence?: string;
  transcript_consequences?: Array<{
    gene_symbol?: string;
    transcript_id?: string;
    biotype?: string;
    mane_select?: string;
    mane_plus_clinical?: string;
    canonical?: number;
    consequence_terms?: string[];
    impact?: string;
    hgvsc?: string;
    hgvsp?: string;
    cadd_phred?: number;
    alphamissense?: { am_pathogenicity?: number };
    spliceai?: {
      DS_AG?: number;
      DS_AL?: number;
      DS_DG?: number;
      DS_DL?: number;
    };
  }>;
}

const vepRegionMemCache = new Map<string, { data: GenomicVepMappedResult; fetchedAt: number }>();

function makeVepRegionCacheKey(
  genomeBuild: GenomeBuild,
  chr: string,
  pos: number,
  ref: string,
  alt: string
): string {
  return `${genomeBuild}|${chr.replace(/^chr/i, '').toUpperCase()}|${pos}|${ref.toUpperCase()}|${alt.toUpperCase()}`;
}

async function parseGenomicVepHit(
  hit: GenomicVepItem,
  chr: string,
  pos: number,
  ref: string,
  alt: string,
  genomeBuild: GenomeBuild
): Promise<GenomicVepMappedResult> {
  const tcs = hit.transcript_consequences ?? [];

  // Rank transcript consequences strictly: MANE Select -> MANE Plus Clinical -> Canonical NM_ -> Protein-coding NM_ -> Canonical -> First
  const rankTc = (tc: NonNullable<GenomicVepItem['transcript_consequences']>[number]): number => {
    let score = 0;
    if (tc.mane_select && /^NM_/i.test(tc.mane_select)) score += 5000;
    else if (tc.mane_plus_clinical && /^NM_/i.test(tc.mane_plus_clinical)) score += 4000;
    if (tc.canonical === 1) score += 2000;
    if (tc.transcript_id && /^NM_/i.test(tc.transcript_id)) score += 800;
    if (tc.biotype === 'protein_coding') score += 400;
    if (tc.hgvsc) score += 100;
    return score;
  };

  const sortedTcs = [...tcs].sort((a, b) => rankTc(b) - rankTc(a));
  const bestTc = sortedTcs[0];

  const gene = bestTc?.gene_symbol?.trim().toUpperCase() || `chr${chr}`;
  let transcript = '';
  let transcriptSource: TranscriptSource = 'No resuelto';
  if (bestTc?.mane_select && /^NM_/i.test(bestTc.mane_select)) {
    transcript = bestTc.mane_select.replace(/^nm_/i, 'NM_');
    transcriptSource = 'MANE Select (Ensembl)';
  } else if (bestTc?.mane_plus_clinical && /^NM_/i.test(bestTc.mane_plus_clinical)) {
    transcript = bestTc.mane_plus_clinical.replace(/^nm_/i, 'NM_');
    transcriptSource = 'MANE Plus Clinical';
  } else if (bestTc?.transcript_id && /^NM_/i.test(bestTc.transcript_id)) {
    transcript = bestTc.transcript_id.replace(/^nm_/i, 'NM_');
    transcriptSource = bestTc.canonical === 1 ? 'Canónico (Ensembl/RefSeq)' : 'No canónico';
  } else if (bestTc?.transcript_id) {
    const converted = await ensureRefSeqNm(bestTc.transcript_id);
    if (converted) {
      transcript = converted;
      transcriptSource = bestTc.canonical === 1 ? 'Canónico (Ensembl/RefSeq)' : 'No canónico';
    }
  }

  let hgvsc = '';
  if (bestTc?.hgvsc) {
    const colon = bestTc.hgvsc.indexOf(':');
    hgvsc = colon >= 0 ? bestTc.hgvsc.slice(colon + 1).trim() : bestTc.hgvsc.trim();
  }
  const normalizedHgvsInfo = hgvsc
    ? normalizeHgvs(hgvsc)
    : { normalized: formatFallbackGenomicHgvs(pos, ref, alt), isNearIntronic: false };
  const consequence = bestTc?.consequence_terms?.[0] || hit.most_severe_consequence || 'unknown';
  const isNearIntronic =
    normalizedHgvsInfo.isNearIntronic ||
    (bestTc?.consequence_terms ?? []).some((t) => /splice|intron/i.test(t));

  const vep: VepGenomicResolution = {
    chr,
    pos,
    ref,
    alt,
    genomeBuild,
    consequence,
    impact: bestTc?.impact || 'MODIFIER',
    spliceAiMax: null,
    caddPhred: typeof bestTc?.cadd_phred === 'number' ? bestTc.cadd_phred : null,
    alphaMissense:
      typeof bestTc?.alphamissense?.am_pathogenicity === 'number'
        ? bestTc.alphamissense.am_pathogenicity
        : null,
    transcriptUsed: transcript,
    geneSymbol: gene,
  };

  return {
    vep,
    gene,
    transcript,
    transcriptSource,
    hgvsc: normalizedHgvsInfo.normalized,
    isNearIntronic,
  };
}

// Batch-prefetch up to 30 genomic coordinates in a single Ensembl POST /vep/human/region call (Ensembl cap: 200).
// Populates vepRegionMemCache so subsequent /api/annotate calls resolve VEP in 0 ms without extra HTTP calls.
export async function prefetchGenomicWithEnsemblVepBatch(
  variants: Array<{ chrom: string; pos: string | number; ref: string; alt: string }>,
  genomeBuild: GenomeBuild,
  cacheScopeId?: string,
  bypassCache = false
): Promise<{ requested: number; prefetched: number; skippedCached: number }> {
  const scopedCache = getScopedVariantCache(cacheScopeId ?? resolveCacheScopeId());
  const ensemblHost = genomeBuild === 'GRCh37' ? ENSEMBL_GRCH37_BASE : ENSEMBL_BASE;
  const maneParam = genomeBuild === 'GRCh38' ? '&mane=1' : '';
  const url = `${ensemblHost}/vep/human/region?hgvs=1&canonical=1${maneParam}&refseq=1&vcf_string=1`;

  const toQuery: Array<{ chr: string; pos: number; ref: string; alt: string; vcfLine: string; memKey: string }> = [];
  const seenKeys = new Set<string>();
  let skippedCached = 0;

  for (const raw of variants) {
    const parsed = normalizeGenomicCoords(raw.chrom, String(raw.pos), raw.ref, raw.alt);
    if (!parsed) continue;
    const fullCacheKey = buildGenomicCacheKey(genomeBuild, parsed.chr, parsed.pos, parsed.ref, parsed.alt);
    if (!bypassCache && scopedCache.get(fullCacheKey)) {
      skippedCached += 1;
      continue;
    }
    const memKey = makeVepRegionCacheKey(genomeBuild, parsed.chr, parsed.pos, parsed.ref, parsed.alt);
    if (seenKeys.has(memKey)) continue;
    seenKeys.add(memKey);
    const existingMem = vepRegionMemCache.get(memKey);
    if (existingMem && Date.now() - existingMem.fetchedAt < VEP_MEM_CACHE_TTL_MS) {
      skippedCached += 1;
      continue;
    }
    toQuery.push({
      ...parsed,
      vcfLine: `${parsed.chr} ${parsed.pos} . ${parsed.ref} ${parsed.alt} . . .`,
      memKey,
    });
  }

  // Batch-verify REF alleles against the selected assembly first so wrong-assembly / wrong-REF rows
  // are cached in genomicRegionSeqCache and skipped before wasting VEP POST calls.
  const refCheckMap = toQuery.length > 0 ? await verifyGenomicRefAlleles(toQuery, genomeBuild) : new Map();
  const validToQuery = toQuery.filter((item) => {
    const check = refCheckMap.get(`${item.chr}|${item.pos}|${item.ref}`);
    return !check || check.ok;
  });

  let prefetched = 0;
  // Send chunks of 30 variants per POST (conservative size for low latency, far below Ensembl's 200-variant limit)
  const chunkSize = genomeBuild === 'GRCh37' ? 20 : 30;
  for (let offset = 0; offset < validToQuery.length; offset += chunkSize) {
    const batchStage: QueryStage =
      genomeBuild === 'GRCh37' ? 'ensembl_vep_batch_grch37' : 'ensembl_vep_batch_grch38';
    emitQueryStage(batchStage);
    const chunk = validToQuery.slice(offset, offset + chunkSize);
    const res = await safeEnsemblPostJson<GenomicVepItem[]>(
      url,
      { variants: chunk.map((c) => c.vcfLine) },
      36000,
      3,
      batchStage
    );
    const data = res.data;
    if (!Array.isArray(data) || data.length === 0) continue;

    const byInput = new Map<string, (typeof chunk)[number]>();
    for (const item of chunk) {
      byInput.set(item.vcfLine, item);
    }

    for (let i = 0; i < data.length; i++) {
      const hit = data[i];
      const matchedItem = (hit.input ? byInput.get(hit.input.trim()) : undefined) ?? (data.length === chunk.length ? chunk[i] : undefined);
      if (!matchedItem) continue;
      const mapped = await parseGenomicVepHit(
        hit,
        matchedItem.chr,
        matchedItem.pos,
        matchedItem.ref,
        matchedItem.alt,
        genomeBuild
      );
      setBoundedMapEntry(vepRegionMemCache, matchedItem.memKey, { data: mapped, fetchedAt: Date.now() }, 3000);
      prefetched += 1;
    }
  }

  return { requested: toQuery.length, prefetched, skippedCached };
}

async function resolveGenomicWithEnsemblVep(
  chr: string,
  pos: number,
  ref: string,
  alt: string,
  genomeBuild: GenomeBuild
): Promise<GenomicVepMappedResult | null> {
  const memKey = makeVepRegionCacheKey(genomeBuild, chr, pos, ref, alt);
  const cached = vepRegionMemCache.get(memKey);
  if (cached && Date.now() - cached.fetchedAt < VEP_MEM_CACHE_TTL_MS) {
    return cached.data;
  }

  const ensemblHost = genomeBuild === 'GRCh37' ? ENSEMBL_GRCH37_BASE : ENSEMBL_BASE;
  const maneParam = genomeBuild === 'GRCh38' ? '&mane=1' : '';
  const url = `${ensemblHost}/vep/human/region?hgvs=1&canonical=1${maneParam}&refseq=1&vcf_string=1`;

  const res = await safeEnsemblPostJson<GenomicVepItem[]>(
    url,
    { variants: [`${chr} ${pos} . ${ref} ${alt} . . .`] },
    24000,
    3
  );
  const data = res.data;
  if (!Array.isArray(data) || data.length === 0) return null;

  const mapped = await parseGenomicVepHit(data[0], chr, pos, ref, alt, genomeBuild);
  setBoundedMapEntry(vepRegionMemCache, memKey, { data: mapped, fetchedAt: Date.now() }, 3000);
  return mapped;
}

async function searchClinVarByGenomicCoords(
  chr: string,
  pos: number,
  ref: string,
  alt: string,
  genomeBuild: GenomeBuild,
  vepMeta: { gene: string; transcript: string; hgvsc: string } | null,
  delayMs: number,
  useNcbiApiKey = false,
  requestApiKey?: string
): Promise<{ variationId: string; summary: ClinVarSummaryRecord } | null> {
  // Official ClinVar Entrez position tags: [chrpos] for GRCh38 (supports both exact & range start:end), [chrpos37] for GRCh37
  const posField = genomeBuild === 'GRCh37' ? 'chrpos37' : 'chrpos';
  const minimal = trimVcfToMinimalInterval(pos, ref, alt);
  const isSingleSnv = minimal.delSeq.length === 1 && minimal.insSeq.length === 1;
  let term = '';
  let retmax = 25;
  if (!isSingleSnv) {
    // Repeat/homopolymer indels may be left- or right-aligned relative to ClinVar's variation_loc anchor.
    // Query a bounded local repeat-shift window and enforce strict SPDI repeat-span + motif identity below.
    const pad = Math.min(60, Math.max(20, Math.abs(ref.length - alt.length) + 15));
    const rangeStart = Math.max(1, Math.min(pos, minimal.start) - pad);
    const rangeEnd = Math.max(pos, minimal.stop) + pad;
    term = `"${chr}"[chr] AND ${rangeStart}:${rangeEnd}[${posField}]`;
    retmax = 100;
  } else {
    const posQueries = new Set<string>([`("${chr}"[chr] AND ${pos}[${posField}])`]);
    if (minimal.start !== pos) {
      posQueries.add(`("${chr}"[chr] AND ${minimal.start}[${posField}])`);
    }
    term = Array.from(posQueries).join(' OR ');
  }

  const syntheticVepCoords: VepGenomicResolution = {
    chr,
    pos,
    ref,
    alt,
    genomeBuild,
    consequence: '',
    impact: '',
    spliceAiMax: null,
    caddPhred: null,
    alphaMissense: null,
    transcriptUsed: vepMeta?.transcript || '',
    geneSymbol: vepMeta?.gene || '',
  };

  try {
    const searchUrl = `${NCBI_BASE}/esearch.fcgi?db=clinvar&retmode=json&retmax=${retmax}&term=${encodeURIComponent(term)}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
    const searchResp = await throttledNcbiFetch(searchUrl, delayMs, useNcbiApiKey, requestApiKey);
    if (searchResp.ok) {
      const searchData = (await searchResp.json()) as { esearchresult?: { idlist?: string[] } };
      const ids = searchData.esearchresult?.idlist ?? [];
      if (ids.length > 0) {
        const summaryUrl = `${NCBI_BASE}/esummary.fcgi?db=clinvar&retmode=json&id=${encodeURIComponent(ids.join(','))}&tool=SNVReClass&email=bioinformatics@snvreclass.local`;
        const summaryResp = await throttledNcbiFetch(summaryUrl, delayMs, useNcbiApiKey, requestApiKey);
        if (summaryResp.ok) {
          const summaryData = (await summaryResp.json()) as {
            result?: Record<string, ClinVarSummaryRecord | string[]>;
          };
          const resultMap = summaryData.result ?? {};

          for (const id of ids) {
            const rec = resultMap[id] as ClinVarSummaryRecord | undefined;
            if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
            if (isCompoundOrHaplotypeClinVarRecord(rec)) continue;

            // Primary strict check: exact SPDI / variation_loc / repeat-tract motif concordance (handles 5'-vs-3' shifted indels!)
            if (matchesClinVarGenomicVepAllele(rec, syntheticVepCoords)) {
              return { variationId: id, summary: rec };
            }

            const vsList = rec.variation_set ?? [];
            const candStrings: string[] = [];
            if (rec.title) candStrings.push(rec.title);
            for (const vs of vsList) {
              if (vs.variation_name) candStrings.push(vs.variation_name);
              if (vs.cdna_change) candStrings.push(vs.cdna_change);
              if (Array.isArray(vs.aliases)) candStrings.push(...vs.aliases);
            }

            // Secondary check: matching assembly location + exact HGVS.c or genomic SNV expression
            const matchingLoc = vsList
              .flatMap((vs) => vs.variation_loc ?? [])
              .find((loc) => {
                if (loc.assembly_name !== genomeBuild) return false;
                if ((loc.chr || '').replace(/^chr/i, '').toUpperCase() !== chr) return false;
                const s = Number.parseInt(loc.start || '', 10);
                const e = Number.parseInt(loc.stop || '', 10);
                if (!Number.isFinite(s)) return false;
                if (isSingleSnv) return s === pos && (!Number.isFinite(e) || e === pos);
                return s === minimal.start || s === pos;
              });

            if (matchingLoc && vepMeta?.hgvsc && /^c\./i.test(vepMeta.hgvsc)) {
              const geneMatches =
                !rec.genes?.length ||
                rec.genes.some((g) => g.symbol?.toUpperCase() === vepMeta.gene) ||
                (rec.title ?? '').toUpperCase().includes(`(${vepMeta.gene})`);
              if (geneMatches && candStrings.some((s) => matchesExactHgvs(s, vepMeta.hgvsc))) {
                return { variationId: id, summary: rec };
              }
            }

            if (matchingLoc && isSingleSnv) {
              const gExpr = `g.${pos}${ref}>${alt}`;
              if (candStrings.some((s) => matchesExactHgvs(s, gExpr))) {
                return { variationId: id, summary: rec };
              }
            }
          }
        }
      }
    }
  } catch {
    // Fall through to VEP-HGVS fallback below
  }

  // Fallback: if VEP resolved exact gene + transcript + c. notation (e.g. 3'-shifted repeat indel), search ClinVar by HGVS.c
  if (vepMeta?.gene && vepMeta?.hgvsc && /^c\./i.test(vepMeta.hgvsc)) {
    try {
      return await searchClinVarId(
        vepMeta.gene,
        vepMeta.transcript,
        vepMeta.hgvsc,
        delayMs,
        null,
        useNcbiApiKey,
        requestApiKey
      );
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Pure cache-only lookup (ZERO external HTTP calls).
 * Used by the bounded 3-row lookahead pipeline to resolve already-cached rows
 * immediately ahead of the online worker frontier without touching external APIs.
 */
export function lookupVariantCacheOnly(params: {
  gene: string;
  hgvs: string;
  transcript?: string;
  proteinChange?: string;
  clinvarId?: string;
  chrom?: string;
  pos?: string;
  ref?: string;
  alt?: string;
  mode: InputMode;
  genomeBuild?: GenomeBuild;
  cacheScopeId?: string;
}): VariantAnnotationResult | null {
  const startMs = Date.now();
  const scopedCache = getScopedVariantCache(
    params.cacheScopeId || resolveCacheScopeId('127.0.0.1', 'default-session')
  );
  const genomeBuild: GenomeBuild = params.genomeBuild === 'GRCh38' ? 'GRCh38' : 'GRCh37';

  let cacheKey = '';
  if (params.mode === '1col_clinvar') {
    const cleanId = normalizeClinvarVariationId(params.clinvarId || params.hgvs || params.gene);
    if (!cleanId) return null;
    cacheKey = `v28|ANY|1col_clinvar|${cleanId}`;
  } else if (params.mode === '4col_genomic') {
    const parsedCoords = normalizeGenomicCoords(params.chrom, params.pos, params.ref, params.alt);
    if (!parsedCoords) return null;
    cacheKey = buildGenomicCacheKey(genomeBuild, parsedCoords.chr, parsedCoords.pos, parsedCoords.ref, parsedCoords.alt);
  } else {
    if (!isValidHgncSymbol(params.gene || '') || !isValidHgvsSyntax(params.hgvs || '')) {
      return null;
    }
    const gene = normalizeGene(params.gene || '');
    const inputTranscript = normalizeTranscript(params.transcript);
    const inputProteinChange = normalizeProteinChange(params.proteinChange);
    const norm = normalizeHgvs(params.hgvs || '');
    const normalizedHgvs = norm.normalized;
    const isThreePrimeUtr = isThreePrimeUtrHgvs(normalizedHgvs);
    const isIntronicKey = parseIntronicAnchor(normalizedHgvs) !== null || isAnyIntronicHgvs(normalizedHgvs);
    const canonicalProtKey = canonicalizeProteinForCacheKey(params.proteinChange);
    const thirdKeyPart =
      params.mode === '3col_transcript'
        ? inputTranscript || 'MANE'
        : params.mode === '3col_protein'
          ? isThreePrimeUtr
            ? '3_PRIME_UTR'
            : isIntronicKey
              ? 'INTRONIC_C_ONLY'
              : canonicalProtKey || 'MANE'
          : 'HIER_REF';
    cacheKey = `v28|${genomeBuild}|${params.mode}|${gene}|${normalizedHgvs}|${thirdKeyPart}`;

    let cached = scopedCache.get(cacheKey);
    if (!cached && params.mode === '3col_protein' && !isThreePrimeUtr && !isIntronicKey && inputProteinChange && inputProteinChange !== canonicalProtKey) {
      const legacyKey = `v28|${genomeBuild}|${params.mode}|${gene}|${normalizedHgvs}|${inputProteinChange}`;
      cached = scopedCache.get(legacyKey);
    }
    if (!cached) return null;
    return {
      ...cached,
      fromCache: true,
      latencyMs: Date.now() - startMs,
    };
  }

  const cached = scopedCache.get(cacheKey);
  if (!cached) return null;
  return {
    ...cached,
    fromCache: true,
    latencyMs: Date.now() - startMs,
  };
}

export async function annotateVariant(params: {
  gene: string;
  hgvs: string;
  transcript?: string;
  proteinChange?: string;
  clinvarId?: string;
  chrom?: string;
  pos?: string;
  ref?: string;
  alt?: string;
  mode: InputMode;
  genomeBuild?: GenomeBuild;
  bypassCache?: boolean;
  delayMs?: number;
  useNcbiApiKey?: boolean;
  ncbiApiKey?: string;
  cacheScopeId?: string;
}): Promise<VariantAnnotationResult> {
  const startMs = Date.now();
  const scopedCache = getScopedVariantCache(
    params.cacheScopeId || resolveCacheScopeId('127.0.0.1', 'default-session')
  );
  const genomeBuild: GenomeBuild = params.genomeBuild === 'GRCh38' ? 'GRCh38' : 'GRCh37';
  const useNcbiApiKey = params.useNcbiApiKey === true;
  const requestApiKey = useNcbiApiKey ? params.ncbiApiKey?.trim() : undefined;
  const delayMs = useNcbiApiKey ? 120 : Math.max(350, Math.min(Number(params.delayMs) || 450, 5000));

  let gene = normalizeGene(params.gene || '');
  const inputTranscript = normalizeTranscript(params.transcript);
  const inputProteinChange = normalizeProteinChange(params.proteinChange);
  let normalizedHgvs = '';
  let isNearIntronic = false;
  let cacheKey = '';
  let inputHgvsDisplay = params.hgvs || '';

  let queryTranscript = inputTranscript;
  let resolvedTranscript = /^NM_/i.test(inputTranscript)
    ? inputTranscript.replace(/^nm_/i, 'NM_')
    : '';
  let transcriptSource: TranscriptSource = inputTranscript ? 'Usuario' : 'No resuelto';
  let maneWarning: string | undefined;
  let matchedProteinChange: string | undefined;
  let proteinCheckStatus: ProteinCheckStatus = 'not_applicable';
  let proteinCheckNote: string | undefined;
  let validationState: VariantValidationState | undefined;
  let failFastCode: 'UNRESOLVED_TIMEOUT' | 'AMBIGUOUS_TRANSCRIPT' | undefined;
  let discardedTranscripts: string[] | undefined;
  let clinvarMatch: { variationId: string; summary: ClinVarSummaryRecord } | null = null;
  let vepCoords: VepGenomicResolution | null = null;
  let vepAttempted = false;
  let liftedHgvsForLookup = '';

  // ---------------------------------------------------------------------------
  // Mode 1col_clinvar: Direct lookup by ClinVar Variation ID / VCV (assembly-independent)
  // ---------------------------------------------------------------------------
  if (params.mode === '1col_clinvar') {
    const cleanId = normalizeClinvarVariationId(params.clinvarId || params.hgvs || params.gene);
    inputHgvsDisplay = (params.clinvarId || params.hgvs || '').trim();
    if (!cleanId) {
      return {
        cacheKey: `invalid|clinvar|${inputHgvsDisplay}`,
        gene: 'ClinVar',
        inputHgvs: inputHgvsDisplay,
        normalizedHgvs: '',
        isNearIntronic: false,
        inputTranscript: '',
        resolvedTranscript: '',
        transcriptSource: 'No resuelto',
        foundInClinVar: false,
        category: 'not_found',
        verdictLabelEs: 'ClinVar ID inexistente',
        verdictRawEn: 'Non-existent ClinVar ID',
        verdictDate: '',
        reviewStatusEn: '',
        reviewStrengthLabel: '',
        reviewStars: 0,
        sourceLabel: '',
        fromCache: false,
        cachedAt: new Date().toISOString(),
        latencyMs: Date.now() - startMs,
      };
    }

    cacheKey = `v28|ANY|1col_clinvar|${cleanId}`;
    if (!params.bypassCache) {
      const cached = scopedCache.get(cacheKey);
      if (cached) {
        return { ...cached, fromCache: true, latencyMs: Date.now() - startMs };
      }
    }

    clinvarMatch = await fetchClinVarByVariationId(cleanId, delayMs, useNcbiApiKey, requestApiKey);
    if (!clinvarMatch) {
      return {
        cacheKey,
        gene: `ClinVar:${cleanId}`,
        inputHgvs: inputHgvsDisplay || cleanId,
        normalizedHgvs: `ID ${cleanId}`,
        isNearIntronic: false,
        inputTranscript: '',
        resolvedTranscript: '',
        transcriptSource: 'No resuelto',
        proteinCheckNote: `ClinVar Variation ID ${cleanId} record was not found in NCBI.`,
        foundInClinVar: false,
        category: 'not_found',
        verdictLabelEs: 'ClinVar ID inexistente',
        verdictRawEn: 'Non-existent ClinVar ID',
        verdictDate: '',
        reviewStatusEn: '',
        reviewStrengthLabel: '',
        reviewStars: 0,
        sourceLabel: '',
        fromCache: false,
        cachedAt: new Date().toISOString(),
        latencyMs: Date.now() - startMs,
      };
    }

    const rec = clinvarMatch.summary;
    const title = rec.title || rec.variation_set?.[0]?.variation_name || '';
    const geneFromTitle = title.match(/\(([A-Za-z0-9-@]+)\)/)?.[1] || '';
    gene = (rec.genes?.[0]?.symbol || geneFromTitle || `ClinVar:${cleanId}`).toUpperCase();
    const extractedTx = extractRefSeqFromText(title);
    if (extractedTx) {
      resolvedTranscript = extractedTx;
      transcriptSource = 'ClinVar RefSeq';
    }
    const cdnaMatch = title.match(/:([cnmg]\.[^\s()]+)/i);
    const rawCdna = cdnaMatch?.[1] || rec.variation_set?.[0]?.cdna_change || '';
    if (rawCdna) {
      const norm = normalizeHgvs(rawCdna);
      normalizedHgvs = norm.normalized;
      isNearIntronic = norm.isNearIntronic;
    } else {
      normalizedHgvs = rec.accession || `ID ${cleanId}`;
    }
    vepAttempted = true;
  } else if (params.mode === '4col_genomic') {
    // ---------------------------------------------------------------------------
    // Mode 4col_genomic: Assembly-dependent genomic coordinates (Chr + Pos + Ref + Alt)
    // ---------------------------------------------------------------------------
    const parsedCoords = normalizeGenomicCoords(params.chrom, params.pos, params.ref, params.alt);
    const buildSuffix = genomeBuild === 'GRCh37' ? 'hg19' : 'hg38';
    const coordLabel = parsedCoords
      ? `chr${parsedCoords.chr}-${parsedCoords.pos}-${parsedCoords.ref}-${parsedCoords.alt} (${buildSuffix})`
      : `${params.chrom || ''}:${params.pos || ''}:${params.ref || ''}>${params.alt || ''}`;
    inputHgvsDisplay = coordLabel;

    if (!parsedCoords) {
      return {
        cacheKey: `invalid|genomic|${coordLabel}`,
        gene: params.chrom ? `chr${params.chrom.replace(/^chr/i, '')}` : 'Genomic',
        inputHgvs: coordLabel,
        normalizedHgvs: '',
        isNearIntronic: false,
        inputTranscript: '',
        resolvedTranscript: '',
        transcriptSource: 'No resuelto',
        foundInClinVar: false,
        category: 'not_found',
        verdictLabelEs: 'Coordenada cromosómica inexistente',
        verdictRawEn: 'Non-existent chromosomal coordinate',
        verdictDate: '',
        reviewStatusEn: '',
        reviewStrengthLabel: '',
        reviewStars: 0,
        sourceLabel: '',
        fromCache: false,
        cachedAt: new Date().toISOString(),
        latencyMs: Date.now() - startMs,
      };
    }

    cacheKey = buildGenomicCacheKey(genomeBuild, parsedCoords.chr, parsedCoords.pos, parsedCoords.ref, parsedCoords.alt);
    if (!params.bypassCache) {
      const cached = scopedCache.get(cacheKey);
      if (cached) {
        return { ...cached, fromCache: true, latencyMs: Date.now() - startMs };
      }
    }

    // Step 0: Verify user's REF allele against the actual reference sequence of the selected genome build (GRCh37 or GRCh38).
    // Prevents silent wrong-assembly misclassification when hg38 coordinates are submitted under hg19 (or vice versa).
    const refCheckMap = await verifyGenomicRefAlleles([parsedCoords], genomeBuild);
    const refCheck = refCheckMap.get(`${parsedCoords.chr}|${parsedCoords.pos}|${parsedCoords.ref}`);
    if (refCheck && !refCheck.ok) {
      const mismatchResult: VariantAnnotationResult = {
        cacheKey,
        gene: `chr${parsedCoords.chr}`,
        chromosome: normalizeChromosomeTag(parsedCoords.chr),
        inputHgvs: coordLabel,
        normalizedHgvs: formatFallbackGenomicHgvs(parsedCoords.pos, parsedCoords.ref, parsedCoords.alt),
        isNearIntronic: false,
        inputTranscript: '',
        resolvedTranscript: '',
        transcriptSource: 'No resuelto',
        proteinCheckNote: `REF allele mismatch on ${genomeBuild} (${buildSuffix}) at chr${parsedCoords.chr}:${parsedCoords.pos}: provided REF=${parsedCoords.ref}, genomic reference=${refCheck.observedRef}. Verify the selected genome build (hg19/GRCh37 vs hg38/GRCh38) and REF/ALT alleles.`,
        foundInClinVar: false,
        category: 'not_found',
        verdictLabelEs: 'Alelo REF incompatible con el genoma',
        verdictRawEn: 'REF allele mismatch for selected genome build',
        verdictDate: '',
        reviewStatusEn: '',
        reviewStrengthLabel: '',
        reviewStars: 0,
        sourceLabel: '',
        fromCache: false,
        cachedAt: new Date().toISOString(),
        latencyMs: Date.now() - startMs,
      };
      scopedCache.set(cacheKey, mismatchResult);
      return mismatchResult;
    }

    // Step 1: Map VCF coordinates in exact selected assembly (GRCh37 or GRCh38) via Ensembl VEP (uses batch-prefetched memory cache when available)
    const vepGenomic = await resolveGenomicWithEnsemblVep(
      parsedCoords.chr,
      parsedCoords.pos,
      parsedCoords.ref,
      parsedCoords.alt,
      genomeBuild
    );

    if (vepGenomic) {
      vepCoords = vepGenomic.vep;
      gene = vepGenomic.gene;
      resolvedTranscript = vepGenomic.transcript;
      transcriptSource = vepGenomic.transcriptSource;
      normalizedHgvs = vepGenomic.hgvsc;
      isNearIntronic = vepGenomic.isNearIntronic;
    } else {
      gene = `chr${parsedCoords.chr}`;
      normalizedHgvs = formatFallbackGenomicHgvs(parsedCoords.pos, parsedCoords.ref, parsedCoords.alt);
    }

    // Step 2: Search ClinVar directly by assembly-specific genomic coordinates (+ strict allele match)
    clinvarMatch = await searchClinVarByGenomicCoords(
      parsedCoords.chr,
      parsedCoords.pos,
      parsedCoords.ref,
      parsedCoords.alt,
      genomeBuild,
      vepGenomic
        ? { gene: vepGenomic.gene, transcript: vepGenomic.transcript, hgvsc: vepGenomic.hgvsc }
        : null,
      delayMs,
      useNcbiApiKey,
      requestApiKey
    );

    if (clinvarMatch) {
      const rec = clinvarMatch.summary;
      const title = rec.title || rec.variation_set?.[0]?.variation_name || '';
      const geneFromTitle = title.match(/\(([A-Za-z0-9-@]+)\)/)?.[1] || '';
      if (!gene || /^chr/i.test(gene)) {
        if (rec.genes?.[0]?.symbol || geneFromTitle) {
          gene = (rec.genes?.[0]?.symbol || geneFromTitle).toUpperCase();
        }
      }
      const clinvarNm = extractRefSeqFromText(title);
      const clinvarCdnaMatch = title.match(/:([cnmg]\.[^\s()]+)/i);
      const clinvarRawCdna = clinvarCdnaMatch?.[1] || rec.variation_set?.[0]?.cdna_change || '';
      if (clinvarNm && (!resolvedTranscript || transcriptSource !== 'MANE Select (Ensembl)')) {
        resolvedTranscript = clinvarNm;
        transcriptSource = 'ClinVar RefSeq';
        if (clinvarRawCdna) {
          const normCv = normalizeHgvs(clinvarRawCdna);
          normalizedHgvs = normCv.normalized;
          isNearIntronic = normCv.isNearIntronic;
        }
      } else if ((!normalizedHgvs || /^g\./i.test(normalizedHgvs)) && clinvarRawCdna) {
        const normCv = normalizeHgvs(clinvarRawCdna);
        normalizedHgvs = normCv.normalized;
        isNearIntronic = normCv.isNearIntronic;
      }
    }

    // No redundant second VEP predictor call needed: Franklin API computes ACMG criteria directly from genomic coordinates
    vepAttempted = true;
  } else {
    // ---------------------------------------------------------------------------
    // Standard HGVS.c modes: 3col_transcript, 3col_protein, 2col_mane
    // ---------------------------------------------------------------------------
    const validGene = isValidHgncSymbol(params.gene);
    const validHgvs = isValidHgvsSyntax(params.hgvs);
    if (!validGene || !validHgvs) {
      const errEs = !validGene ? 'Símbolo HGNC no válido' : 'Sintaxis HGVS no válida';
      const errEn = !validGene ? 'Invalid HGNC symbol' : 'Invalid HGVS syntax';
      return {
        cacheKey: `invalid|${gene}|${params.hgvs.trim()}`,
        gene,
        inputHgvs: params.hgvs,
        normalizedHgvs: '',
        isNearIntronic: false,
        inputTranscript,
        inputProteinChange: inputProteinChange || undefined,
        resolvedTranscript: '',
        transcriptSource: 'No resuelto',
        foundInClinVar: false,
        category: 'not_found',
        verdictLabelEs: errEs,
        verdictRawEn: errEn,
        verdictDate: '',
        reviewStatusEn: '',
        reviewStrengthLabel: '',
        reviewStars: 0,
        sourceLabel: '',
        fromCache: false,
        cachedAt: new Date().toISOString(),
        latencyMs: Date.now() - startMs,
      };
    }

    const norm = normalizeHgvs(params.hgvs);
    normalizedHgvs = norm.normalized;
    isNearIntronic = norm.isNearIntronic;
    const isThreePrimeUtr = isThreePrimeUtrHgvs(normalizedHgvs);

    if (isThreePrimeUtr) {
      validationState = '3_PRIME_UTR';
    } else if (
      params.mode === '3col_protein' &&
      shouldBypassArithmeticCodonCheck(normalizedHgvs, inputProteinChange)
    ) {
      validationState = 'BYPASS_ARITHMETIC';
    }

    const isIntronicKey = parseIntronicAnchor(normalizedHgvs) !== null || isAnyIntronicHgvs(normalizedHgvs);
    const canonicalProtKey = canonicalizeProteinForCacheKey(params.proteinChange);
    const thirdKeyPart =
      params.mode === '3col_transcript'
        ? inputTranscript || 'MANE'
        : params.mode === '3col_protein'
          ? isThreePrimeUtr
            ? '3_PRIME_UTR'
            : isIntronicKey
              ? 'INTRONIC_C_ONLY'
              : canonicalProtKey || 'MANE'
          : 'HIER_REF';
    cacheKey = `v28|${genomeBuild}|${params.mode}|${gene}|${normalizedHgvs}|${thirdKeyPart}`;

    if (!params.bypassCache) {
      let cached = scopedCache.get(cacheKey);
      if (!cached && params.mode === '3col_protein' && !isThreePrimeUtr && !isIntronicKey && inputProteinChange && inputProteinChange !== canonicalProtKey) {
        const legacyKey = `v28|${genomeBuild}|${params.mode}|${gene}|${normalizedHgvs}|${inputProteinChange}`;
        cached = scopedCache.get(legacyKey);
      }
      if (cached) {
        return {
          ...cached,
          fromCache: true,
          latencyMs: Date.now() - startMs,
        };
      }
    }

    if (params.mode === '3col_transcript' && inputTranscript && /^ENST/i.test(inputTranscript)) {
      const convertedNm = await ensureRefSeqNm(inputTranscript);
      if (convertedNm) {
        resolvedTranscript = convertedNm;
        queryTranscript = convertedNm;
      }
    }
  }

  const isThreePrimeUtrMode =
    params.mode === '3col_protein' && isThreePrimeUtrHgvs(normalizedHgvs);
  const isMissingProteinFallbackMode =
    params.mode === '3col_protein' &&
    !isThreePrimeUtrMode &&
    !inputProteinChange &&
    parseIntronicAnchor(normalizedHgvs) === null &&
    !isAnyIntronicHgvs(normalizedHgvs);

  if (
    params.mode === '3col_protein' &&
    !isThreePrimeUtrMode &&
    (inputProteinChange || parseIntronicAnchor(normalizedHgvs) !== null || isAnyIntronicHgvs(normalizedHgvs))
  ) {
    let protRes = await resolveTranscriptByProteinChange(
      gene,
      normalizedHgvs,
      inputProteinChange || 'p.0',
      delayMs,
      useNcbiApiKey,
      requestApiKey
    );
    // Automatically repeat full transcript resolution once when a transient timeout / rate-limit occurs
    if (
      protRes.proteinCheckStatus === 'not_matched' &&
      (protRes.failFastCode === 'UNRESOLVED_TIMEOUT' || protRes.hadTransientError)
    ) {
      await sleep(2000);
      protRes = await resolveTranscriptByProteinChange(
        gene,
        normalizedHgvs,
        inputProteinChange || 'p.0',
        delayMs,
        useNcbiApiKey,
        requestApiKey
      );
    }
    resolvedTranscript = protRes.resolvedTranscript;
    transcriptSource = protRes.transcriptSource;
    if (protRes.liftedHgvsC) liftedHgvsForLookup = protRes.liftedHgvsC;
    matchedProteinChange = protRes.matchedProteinChange;
    proteinCheckStatus = protRes.proteinCheckStatus;
    proteinCheckNote = protRes.proteinCheckNote;
    failFastCode = protRes.failFastCode;
    discardedTranscripts = protRes.discardedTranscripts;
    clinvarMatch = protRes.clinvarMatch;
    vepCoords = protRes.vepCoords;

    // If no transcript matched HGVS.p, do NOT pick any transcript and do NOT emit any ClinVar/Franklin verdict
    if (protRes.proteinCheckStatus === 'not_matched') {
      const elapsedMs = Date.now() - startMs;
      console.info(
        `[annotate] ${gene} ${normalizedHgvs} (${params.mode}) -> not_matched${failFastCode ? ` [${failFastCode}]` : ''} in ${elapsedMs}ms`
      );
      const isUnknownHgnc = (protRes.proteinCheckNote || '').includes(
        'Confirmed invalid HGNC symbol'
      );
      const isTimeoutFailure =
        protRes.failFastCode === 'UNRESOLVED_TIMEOUT' || protRes.hadTransientError;
      const isCodingProteinCheck =
        Boolean(inputProteinChange) && parseIntronicAnchor(normalizedHgvs) === null;
      const noMatchErrEs = isTimeoutFailure
        ? 'Tiempo de espera agotado (reintentar)'
        : isUnknownHgnc
          ? 'Símbolo HGNC no válido'
          : isCodingProteinCheck
            ? 'Sin coincidencia proteica'
            : 'Sin coincidencia en tránscrito';
      const noMatchErrEn = isTimeoutFailure
        ? 'Request timed out (retry)'
        : isUnknownHgnc
          ? 'Invalid HGNC symbol'
          : isCodingProteinCheck
            ? 'No protein match'
            : 'No transcript match';
      const noMatchResult: VariantAnnotationResult = {
        cacheKey,
        gene,
        inputHgvs: params.hgvs,
        normalizedHgvs,
        isNearIntronic,
        inputTranscript,
        inputProteinChange: inputProteinChange || undefined,
        resolvedTranscript: '',
        transcriptSource: 'No resuelto',
        proteinCheckStatus: 'not_matched',
        proteinCheckNote: protRes.proteinCheckNote,
        validationState,
        failFastCode: protRes.failFastCode,
        discardedTranscripts: protRes.discardedTranscripts,
        foundInClinVar: false,
        category: 'not_found',
        verdictLabelEs: noMatchErrEs,
        verdictRawEn: noMatchErrEn,
        verdictDate: '',
        reviewStatusEn: '',
        reviewStrengthLabel: '',
        reviewStars: 0,
        sourceLabel: '',
        fromCache: false,
        cachedAt: new Date().toISOString(),
        latencyMs: elapsedMs,
      };
      // Never poison cache when a transient network/429 error or timeout prevented checking transcripts
      if (!protRes.hadTransientError && protRes.failFastCode !== 'UNRESOLVED_TIMEOUT') {
        scopedCache.set(cacheKey, noMatchResult);
      }
      return noMatchResult;
    }
  } else if (params.mode === '2col_mane' || isThreePrimeUtrMode || isMissingProteinFallbackMode) {
    if (isThreePrimeUtrMode) {
      validationState = '3_PRIME_UTR';
    }
    let refRes = await resolveTranscriptByRefNucleotide(
      gene,
      normalizedHgvs,
      delayMs,
      useNcbiApiKey,
      requestApiKey
    );
    // Automatically repeat full reference-nucleotide resolution once on transient timeout / rate-limit
    if (refRes.proteinCheckStatus === 'not_matched' && refRes.hadTransientError) {
      await sleep(2000);
      refRes = await resolveTranscriptByRefNucleotide(
        gene,
        normalizedHgvs,
        delayMs,
        useNcbiApiKey,
        requestApiKey
      );
    }
    resolvedTranscript = refRes.resolvedTranscript;
    transcriptSource = refRes.transcriptSource;
    if (refRes.liftedHgvsC) liftedHgvsForLookup = refRes.liftedHgvsC;
    proteinCheckStatus = refRes.proteinCheckStatus;
    proteinCheckNote = isThreePrimeUtrMode
      ? refRes.proteinCheckNote
        ? `3' UTR (3_PRIME_UTR): ${refRes.proteinCheckNote}`
        : `3' UTR (3_PRIME_UTR): reference nucleotide verified in ${refRes.resolvedTranscript || gene}.`
      : isMissingProteinFallbackMode
        ? refRes.proteinCheckNote
          ? `HGVS.p empty (reference-nucleotide fallback): ${refRes.proteinCheckNote}`
          : `HGVS.p empty: reference nucleotide verified in ${refRes.resolvedTranscript || gene}.`
        : refRes.proteinCheckNote;
    maneWarning = isMissingProteinFallbackMode
      ? `HGVS.p was empty for this non-intronic row; transcript ${refRes.resolvedTranscript || gene} was inferred by reference nucleotide only (higher isoform ambiguity risk).`
      : refRes.maneWarning;
    discardedTranscripts = refRes.discardedTranscripts;
    if (refRes.vepCoords) {
      vepCoords = refRes.vepCoords;
    }

    if (refRes.proteinCheckStatus === 'not_matched') {
      const elapsedMs = Date.now() - startMs;
      console.info(
        `[annotate] ${gene} ${normalizedHgvs} (${isThreePrimeUtrMode ? '3_PRIME_UTR' : '2col_mane'}) -> ref_not_matched in ${elapsedMs}ms`
      );
      const isUnknownHgncRef = (proteinCheckNote || '').includes(
        'Confirmed invalid HGNC symbol'
      );
      const isTimeoutRef = Boolean(refRes.hadTransientError);
      const noMatchResult: VariantAnnotationResult = {
        cacheKey,
        gene,
        inputHgvs: params.hgvs,
        normalizedHgvs,
        isNearIntronic,
        inputTranscript,
        inputProteinChange: isThreePrimeUtrMode ? inputProteinChange || undefined : undefined,
        resolvedTranscript: '',
        transcriptSource: 'No resuelto',
        proteinCheckStatus: 'not_matched',
        proteinCheckNote,
        validationState,
        failFastCode: isTimeoutRef ? 'UNRESOLVED_TIMEOUT' : undefined,
        discardedTranscripts: refRes.discardedTranscripts,
        foundInClinVar: false,
        category: 'not_found',
        verdictLabelEs: isTimeoutRef
          ? 'Tiempo de espera agotado (reintentar)'
          : isUnknownHgncRef
            ? 'Símbolo HGNC no válido'
            : 'Sin coincidencia de nucleótido ref',
        verdictRawEn: isTimeoutRef
          ? 'Request timed out (retry)'
          : isUnknownHgncRef
            ? 'Invalid HGNC symbol'
            : 'No reference nucleotide match',
        verdictDate: '',
        reviewStatusEn: '',
        reviewStrengthLabel: '',
        reviewStars: 0,
        sourceLabel: '',
        fromCache: false,
        cachedAt: new Date().toISOString(),
        latencyMs: elapsedMs,
      };
      if (!refRes.hadTransientError) {
        scopedCache.set(cacheKey, noMatchResult);
      }
      return noMatchResult;
    }
  } else if (params.mode === '3col_transcript' && !inputTranscript) {
    const mane = await resolveManeSelectTranscript(gene);
    if (mane.transcript) {
      resolvedTranscript = mane.transcript;
      transcriptSource = mane.source;
      maneWarning = `No transcript specified: applied latest ${mane.source} (${mane.transcript}). Risk of discrepancy if the source used a non-canonical transcript or an earlier version.`;
    } else {
      const reasonTxt = mane.failedReason ? ` (${mane.failedReason})` : '';
      maneWarning = `MANE Select unavailable or failed for ${gene}${reasonTxt}. Execution continued searching directly by gene and HGVS.`;
    }
  }

  // Step 2: Search ClinVar (intronic-safe exact matching; never crashes batch if a query fails)
  let searchTranscript = resolvedTranscript || queryTranscript;
  let effectiveHgvsForLookup = liftedHgvsForLookup || normalizedHgvs;
  const approvedGeneSymbol =
    geneCatalogCache.get(gene)?.data?.resolvedApprovedSymbol?.trim().toUpperCase() || undefined;
  if (!clinvarMatch && params.mode !== '1col_clinvar' && params.mode !== '4col_genomic') {
    try {
      clinvarMatch = await searchClinVarId(
        gene,
        searchTranscript,
        effectiveHgvsForLookup,
        delayMs,
        vepCoords,
        useNcbiApiKey,
        requestApiKey,
        false,
        approvedGeneSymbol
      );
    } catch {
      clinvarMatch = null;
    }
  }

  let vepCoordsBuild: GenomeBuild = vepCoords?.genomeBuild ?? genomeBuild;

  // If not found by HGVS directly (e.g. transcript version changed or intronic offset shifted), resolve GRCh38 via VEP and retry ClinVar
  if (!clinvarMatch && !vepCoords) {
    vepAttempted = true;
    try {
      vepCoords = await resolveWithEnsemblVep(gene, searchTranscript, effectiveHgvsForLookup, {
        genomeBuild: 'GRCh38',
        strictTranscript: Boolean(searchTranscript || params.mode === '2col_mane'),
      });
      if (vepCoords) vepCoordsBuild = vepCoords.genomeBuild;
      // In 3-column explicit-transcript mode, if a historical RefSeq version (e.g. NM_019026.4) failed direct ClinVar & VEP,
      // verify its CDS sequence in NCBI nuccore and lift uniquely onto the current RefSeq transcript.
      if (
        !vepCoords &&
        params.mode === '3col_transcript' &&
        inputTranscript &&
        /^NM_\d+\.\d+$/i.test(inputTranscript)
      ) {
        const liftedExplicit = await liftExplicitHistoricalTranscriptViaCds({
          gene,
          inputTranscript,
          normalizedHgvs,
          delayMs,
          useNcbiApiKey,
          requestApiKey,
        });
        if (liftedExplicit) {
          vepCoords = liftedExplicit.vepCoords;
          vepCoordsBuild = liftedExplicit.vepCoords.genomeBuild;
          resolvedTranscript = liftedExplicit.resolvedTranscript;
          searchTranscript = liftedExplicit.resolvedTranscript;
          transcriptSource = liftedExplicit.transcriptSource;
          effectiveHgvsForLookup = liftedExplicit.liftedHgvsC;
          liftedHgvsForLookup = liftedExplicit.liftedHgvsC;
          proteinCheckNote = liftedExplicit.note;
        }
      }
      // In 2-column mode, if resolved transcript failed to map in VEP/ClinVar, retrospectively try up to 3 prior versions
      if (
        !vepCoords &&
        (params.mode === '2col_mane' || !inputTranscript) &&
        resolvedTranscript &&
        /^NM_\d+\.\d+$/i.test(resolvedTranscript)
      ) {
        const { base: maneBase, version: maneVer } = parseTranscriptVersion(resolvedTranscript);
        if (maneVer > 1) {
          const minPrevVer = Math.max(1, maneVer - 3);
          for (let v = maneVer - 1; v >= minPrevVer; v--) {
            const prevMane = `${maneBase}.${v}`;
            const prevVep = await resolveWithEnsemblVep(gene, prevMane, effectiveHgvsForLookup, {
              genomeBuild: 'GRCh38',
              strictTranscript: true,
            });
            if (prevVep) {
              vepCoords = prevVep;
              vepCoordsBuild = prevVep.genomeBuild;
              resolvedTranscript = prevMane;
              transcriptSource = 'MANE Select (versión previa)';
              maneWarning = `Did not match the latest MANE Select; resolved retrospectively on previous version (${prevMane}).`;
              break;
            }
            const prevClinvar = await searchClinVarId(
              gene,
              prevMane,
              effectiveHgvsForLookup,
              delayMs,
              null,
              useNcbiApiKey,
              requestApiKey,
              false,
              approvedGeneSymbol
            );
            if (prevClinvar) {
              clinvarMatch = prevClinvar;
              resolvedTranscript = prevMane;
              transcriptSource = 'MANE Select (versión previa)';
              maneWarning = `Did not match the latest MANE Select; resolved retrospectively on previous version (${prevMane}).`;
              break;
            }
          }
        }
      }
      if (!clinvarMatch && vepCoords) {
        clinvarMatch = await searchClinVarId(
          gene,
          vepCoords.transcriptUsed || searchTranscript,
          effectiveHgvsForLookup,
          delayMs,
          vepCoords,
          useNcbiApiKey,
          requestApiKey,
          !liftedHgvsForLookup,
          approvedGeneSymbol
        );
      }
    } catch {
      vepCoords = null;
    }
  }

  interface ClinVarFranklinFallback {
    reason: 'not_provided' | 'zero_stars';
    variationId: string;
    accession: string;
    verdictEn: string;
    verdictEs: string;
    reviewStatusEn: string;
    coordsHg19?: string;
    coordsHg38?: string;
    fallbackResult: VariantAnnotationResult;
  }
  let clinvarFallback: ClinVarFranklinFallback | null = null;
  let clinvarCoords38Seed: VepGenomicResolution | null = null;

  if (clinvarMatch) {
    const vcv = await fetchClinVarVcvXml(
      clinvarMatch.variationId,
      clinvarMatch.summary,
      delayMs,
      useNcbiApiKey,
      requestApiKey
    );
    const { category, labelEs } = classifyVerdictEn(vcv.verdictEn);
    const { stars, labelEs: reviewStrengthLabel } = mapReviewStatus(vcv.reviewStatusEn);

    // Ensure resolvedTranscript is always in RefSeq NM_ format (never ENST)
    if (!resolvedTranscript || !/^NM_/i.test(resolvedTranscript)) {
      const fromVcv = extractRefSeqFromText(vcv.variationName || clinvarMatch.summary.title || '');
      const fromVep =
        vepCoords?.transcriptUsed && /^NM_/i.test(vepCoords.transcriptUsed)
          ? vepCoords.transcriptUsed
          : '';
      const converted = resolvedTranscript ? await ensureRefSeqNm(resolvedTranscript) : '';
      const nmFinal = fromVcv || converted || fromVep;
      if (nmFinal) {
        resolvedTranscript = nmFinal;
        if (transcriptSource === 'No resuelto') transcriptSource = 'ClinVar RefSeq';
      } else {
        resolvedTranscript = '';
      }
    }

    let conflictSummaryText: string | undefined;
    if (category === 'conflicting' && vcv.submissions.length > 0) {
      // Match ClinVar's own aggregate rule: tally criteria-provided submissions when present so
      // 0-star "no assertion criteria provided" records (e.g. legacy OMIM) do not distort the conflict count.
      const criteriaSubs = vcv.submissions.filter(
        (s) => s.hasAssertionCriteria === true || (s.hasAssertionCriteria !== false && Boolean(s.reviewCriteria))
      );
      const countedSubs = criteriaSubs.length > 0 ? criteriaSubs : vcv.submissions;
      const excludedNoCriteriaCount = criteriaSubs.length > 0 ? vcv.submissions.length - criteriaSubs.length : 0;

      let benignCount = 0;
      let likelyBenignCount = 0;
      let vusCount = 0;
      let likelyPathogenicCount = 0;
      let pathogenicCount = 0;
      let otherCount = 0;

      for (const s of countedSubs) {
        const subCat = classifyVerdictEn(s.verdict).category;
        if (subCat === 'benign') benignCount += 1;
        else if (subCat === 'likely_benign') likelyBenignCount += 1;
        else if (subCat === 'vus' && /uncertain|vus/i.test(s.verdict)) vusCount += 1;
        else if (subCat === 'likely_pathogenic') likelyPathogenicCount += 1;
        else if (subCat === 'pathogenic') pathogenicCount += 1;
        else otherCount += 1;
      }

      const otherSuffix = otherCount > 0 ? ` | Other/Risk/Drug: ${otherCount}` : '';
      const excludedSuffix =
        excludedNoCriteriaCount > 0 ? ` (${excludedNoCriteriaCount} no-criteria excluded)` : '';
      conflictSummaryText = `Benign: ${benignCount} | Likely benign: ${likelyBenignCount} | VUS: ${vusCount} | Likely pathogenic: ${likelyPathogenicCount} | Pathogenic: ${pathogenicCount}${otherSuffix}${excludedSuffix}`;
    }

    let coordsHg19 = vcv.coordsHg19;
    let coordsHg38 = vcv.coordsHg38;
    if (vepCoords) {
      const vepFormatted = formatGenomicCoordinate(vepCoords.chr, vepCoords.pos, vepCoords.ref, vepCoords.alt);
      if (vepCoords.genomeBuild === 'GRCh37' && vepFormatted && (!coordsHg19 || !parseFormattedVcfCoord(coordsHg19))) {
        coordsHg19 = vepFormatted;
      } else if (vepCoords.genomeBuild === 'GRCh38' && vepFormatted && (!coordsHg38 || !parseFormattedVcfCoord(coordsHg38))) {
        coordsHg38 = vepFormatted;
      }
    }
    if (params.mode === '4col_genomic') {
      const inputCoord = formatGenomicCoordinate(params.chrom, params.pos, params.ref, params.alt);
      if (genomeBuild === 'GRCh37' && inputCoord && (!coordsHg19 || !parseFormattedVcfCoord(coordsHg19))) {
        coordsHg19 = inputCoord;
      } else if (genomeBuild === 'GRCh38' && inputCoord && (!coordsHg38 || !parseFormattedVcfCoord(coordsHg38))) {
        coordsHg38 = inputCoord;
      }
    }
    // If one assembly coordinate is still missing in ClinVar, lift over cleanly from the other assembly
    if (!coordsHg19 && coordsHg38) {
      const parsed38 = parseFormattedVcfCoord(coordsHg38);
      if (parsed38) {
        const lifted37 = await liftoverVepCoords(
          {
            ...parsed38,
            genomeBuild: 'GRCh38',
            consequence: '',
            impact: '',
            spliceAiMax: null,
            caddPhred: null,
            alphaMissense: null,
            transcriptUsed: resolvedTranscript,
            geneSymbol: gene,
          },
          'GRCh37'
        );
        if (lifted37) {
          coordsHg19 = formatGenomicCoordinate(lifted37.chr, lifted37.pos, lifted37.ref, lifted37.alt);
        }
      }
    } else if (!coordsHg38 && coordsHg19) {
      const parsed37 = parseFormattedVcfCoord(coordsHg19);
      if (parsed37) {
        const lifted38 = await liftoverVepCoords(
          {
            ...parsed37,
            genomeBuild: 'GRCh37',
            consequence: '',
            impact: '',
            spliceAiMax: null,
            caddPhred: null,
            alphaMissense: null,
            transcriptUsed: resolvedTranscript,
            geneSymbol: gene,
          },
          'GRCh38'
        );
        if (lifted38) {
          coordsHg38 = formatGenomicCoordinate(lifted38.chr, lifted38.pos, lifted38.ref, lifted38.alt);
        }
      }
    }

    const resolvedChromosome = normalizeChromosomeTag(
      vepCoords?.chr ||
        clinvarMatch.summary.variation_set?.[0]?.variation_loc?.find((l) => l.chr)?.chr ||
        params.chrom ||
        geneCatalogCache.get(gene)?.data?.chromosome
    );

    const result: VariantAnnotationResult = {
      cacheKey,
      gene,
      chromosome: resolvedChromosome,
      coordsHg19,
      coordsHg38,
      inputHgvs: inputHgvsDisplay,
      normalizedHgvs: liftedHgvsForLookup || normalizedHgvs,
      isNearIntronic,
      inputTranscript,
      inputProteinChange: inputProteinChange || undefined,
      resolvedTranscript,
      transcriptSource,
      matchedProteinChange,
      proteinCheckStatus,
      proteinCheckNote,
      validationState,
      discardedTranscripts,
      maneWarning,
      foundInClinVar: true,
      category,
      verdictLabelEs: labelEs,
      verdictRawEn: vcv.verdictEn,
      verdictDate: vcv.verdictDate || 'No disponible',
      reviewStatusEn: vcv.reviewStatusEn,
      reviewStrengthLabel,
      reviewStars: stars,
      sourceLabel: `ClinVar (${vcv.accession})`,
      sourceUrl: `https://www.ncbi.nlm.nih.gov/clinvar/variation/${encodeURIComponent(clinvarMatch.variationId)}/`,
      clinvarVariationId: clinvarMatch.variationId,
      clinvarAccession: vcv.accession,
      vusSummary: vcv.vusSummary,
      conflictingSubmissions: category === 'conflicting' ? vcv.submissions : undefined,
      conflictSummaryText,
      fromCache: false,
      cachedAt: new Date().toISOString(),
      latencyMs: Date.now() - startMs,
    };

    const verdictLower = (vcv.verdictEn || '').trim().toLowerCase();
    const isClinVarNotProvided =
      !verdictLower ||
      verdictLower === 'no disponible' ||
      verdictLower === 'not provided' ||
      verdictLower.includes('no classification provided') ||
      verdictLower.includes('no classification for the single variant') ||
      verdictLower.includes('no interpretation for the single variant') ||
      verdictLower.includes('no assertion provided');

    if (isClinVarNotProvided || stars === 0) {
      clinvarFallback = {
        reason: isClinVarNotProvided ? 'not_provided' : 'zero_stars',
        variationId: clinvarMatch.variationId,
        accession: vcv.accession,
        verdictEn: vcv.verdictEn,
        verdictEs: labelEs,
        reviewStatusEn: vcv.reviewStatusEn,
        coordsHg19,
        coordsHg38,
        fallbackResult: result,
      };
      // Seed genomic coordinates from ClinVar XML when VEP hasn't been queried yet so Franklin can run immediately
      const parsed37 = parseFormattedVcfCoord(coordsHg19);
      const parsed38 = parseFormattedVcfCoord(coordsHg38);
      if (parsed38) {
        clinvarCoords38Seed = {
          ...parsed38,
          genomeBuild: 'GRCh38',
          consequence: vepCoords?.consequence || '',
          impact: vepCoords?.impact || '',
          spliceAiMax: null,
          caddPhred: null,
          alphaMissense: null,
          transcriptUsed: resolvedTranscript,
          geneSymbol: gene,
        };
      }
      if (!vepCoords) {
        const preferred =
          genomeBuild === 'GRCh37'
            ? parsed37
              ? { coord: parsed37, build: 'GRCh37' as GenomeBuild }
              : parsed38
                ? { coord: parsed38, build: 'GRCh38' as GenomeBuild }
                : null
            : parsed38
              ? { coord: parsed38, build: 'GRCh38' as GenomeBuild }
              : parsed37
                ? { coord: parsed37, build: 'GRCh37' as GenomeBuild }
                : null;
        if (preferred) {
          vepCoords = {
            ...preferred.coord,
            genomeBuild: preferred.build,
            consequence: '',
            impact: '',
            spliceAiMax: null,
            caddPhred: null,
            alphaMissense: null,
            transcriptUsed: resolvedTranscript,
            geneSymbol: gene,
          };
          vepCoordsBuild = preferred.build;
        }
      }
    } else {
      scopedCache.set(cacheKey, result);
      console.info(
        `[annotate] ${gene} ${normalizedHgvs} (${params.mode}) -> ClinVar [${result.resolvedTranscript || '-'}] in ${result.latencyMs}ms`
      );
      return result;
    }
  }

  // Step 3: Not in ClinVar (or ClinVar Not provided / 0 stars) -> Resolve real genomic coordinates via Ensembl VEP and query Franklin API directly.
  // NEVER calculate a local/homemade ACMG weighting; import Franklin's own weighted classification and criteria.
  // Preserve verified GRCh38 coordinates whenever available so we can liftover to GRCh37 (for newer transcripts absent in GRCh37)
  // or fall back cleanly to GRCh38 without ever mixing GRCh38 coordinates with an hg19 label.
  let attemptedLiftTo37 = false;
  let grch38Backup: VepGenomicResolution | null =
    (vepCoords && vepCoordsBuild === 'GRCh38' ? vepCoords : null) ?? clinvarCoords38Seed;

  if (!vepAttempted && !vepCoords) {
    vepCoords = await resolveWithEnsemblVep(gene, searchTranscript, effectiveHgvsForLookup, {
      genomeBuild,
      strictTranscript: Boolean(resolvedTranscript || params.mode === '2col_mane'),
    });
    if (vepCoords) {
      vepCoordsBuild = vepCoords.genomeBuild;
      if (vepCoords.genomeBuild === 'GRCh38') grch38Backup = vepCoords;
    } else if (genomeBuild === 'GRCh37') {
      // Newer RefSeq isoforms (e.g. NM_001407...) may only exist on GRCh38 VEP:
      // resolve on GRCh38 first, then attempt official reference-verified GRCh38 -> GRCh37 liftover.
      const resolved38 = await resolveWithEnsemblVep(gene, searchTranscript, effectiveHgvsForLookup, {
        genomeBuild: 'GRCh38',
        strictTranscript: Boolean(resolvedTranscript || params.mode === '2col_mane'),
      });
      if (resolved38) {
        grch38Backup = resolved38;
        attemptedLiftTo37 = true;
        const lifted37 = await liftoverGrch38ToGrch37(resolved38);
        vepCoords = lifted37 ?? resolved38;
        vepCoordsBuild = vepCoords.genomeBuild;
      }
    }
  } else if (params.mode !== '4col_genomic' && vepCoords && vepCoordsBuild !== genomeBuild) {
    if (vepCoordsBuild === 'GRCh38') {
      grch38Backup = vepCoords;
    }
    let remapped = await resolveWithEnsemblVep(
      gene,
      resolvedTranscript || searchTranscript,
      effectiveHgvsForLookup,
      {
        genomeBuild,
        strictTranscript: Boolean(resolvedTranscript || params.mode === '2col_mane'),
      }
    );
    // If GRCh37 VEP cannot map a newer RefSeq transcript (or failed transiently), use official Ensembl GRCh38 -> GRCh37 liftover
    // with GRCh37 reference-nucleotide verification so we obtain real, exact hg19 coordinates for that exact isoform!
    if (!remapped && genomeBuild === 'GRCh37' && grch38Backup) {
      attemptedLiftTo37 = true;
      remapped = await liftoverGrch38ToGrch37(grch38Backup);
    }
    if (remapped) {
      vepCoordsBuild = remapped.genomeBuild;
      vepCoords = {
        ...vepCoords,
        chr: remapped.chr,
        pos: remapped.pos,
        ref: remapped.ref,
        alt: remapped.alt,
        genomeBuild: remapped.genomeBuild,
        consequence: remapped.consequence || vepCoords.consequence,
      };
      if (remapped.genomeBuild === 'GRCh38') {
        grch38Backup = vepCoords;
      }
    }
  }

  if (!vepCoords) {
    if (clinvarFallback) {
      // Preserve the ClinVar 0-star / Not provided entry rather than downgrading it to not_found when genomic mapping fails
      const preserved = {
        ...clinvarFallback.fallbackResult,
        latencyMs: Date.now() - startMs,
      };
      scopedCache.set(cacheKey, preserved);
      return preserved;
    }
    let notFoundEs = 'Variante no mapeable en Ensembl/ClinVar';
    let notFoundEn = 'Variant unmappable in Ensembl/ClinVar';
    if (params.mode === '4col_genomic') {
      notFoundEs = 'Coordenada cromosómica inexistente';
      notFoundEn = 'Non-existent chromosomal coordinate';
    } else {
      let unknownHgnc =
        (maneWarning || '').includes('Confirmed invalid HGNC symbol') ||
        (proteinCheckNote || '').includes('Confirmed invalid HGNC symbol');
      if (!unknownHgnc && params.mode === '3col_transcript' && gene) {
        try {
          const hgncVerify = await verifyAndResolveHgncGene(gene);
          if (hgncVerify.status === 'invalid') {
            unknownHgnc = true;
          }
        } catch {
          // ignore transient check failure
        }
      }
      if (unknownHgnc) {
        notFoundEs = 'Símbolo HGNC no válido';
        notFoundEn = 'Invalid HGNC symbol';
      } else if (params.mode === '3col_transcript') {
        notFoundEs = 'Variante o tránscrito no encontrado';
        notFoundEn = 'Variant or transcript not found';
      }
    }
    return {
      cacheKey,
      gene,
      inputHgvs: inputHgvsDisplay,
      normalizedHgvs,
      isNearIntronic,
      inputTranscript,
      inputProteinChange: inputProteinChange || undefined,
      resolvedTranscript: resolvedTranscript || '',
      transcriptSource: resolvedTranscript ? transcriptSource : 'No resuelto',
      proteinCheckStatus,
      proteinCheckNote,
      validationState,
      discardedTranscripts,
      maneWarning,
      foundInClinVar: false,
      category: 'not_found',
      verdictLabelEs: notFoundEs,
      verdictRawEn: notFoundEn,
      verdictDate: '',
      reviewStatusEn: '',
      reviewStrengthLabel: '',
      reviewStars: 0,
      sourceLabel: '',
      fromCache: false,
      cachedAt: new Date().toISOString(),
      latencyMs: Date.now() - startMs,
    };
  }

  const finalFranklinNm =
    (/^NM_/i.test(resolvedTranscript) ? resolvedTranscript : '') ||
    (vepCoords.transcriptUsed && /^NM_/i.test(vepCoords.transcriptUsed)
      ? vepCoords.transcriptUsed
      : '') ||
    (await ensureRefSeqNm(resolvedTranscript || vepCoords.transcriptUsed)) ||
    '';

  let franklinResult = await fetchFranklinClassification(
    gene,
    finalFranklinNm,
    effectiveHgvsForLookup,
    vepCoords,
    vepCoords.genomeBuild,
    approvedGeneSymbol
  );

  // If Franklin on GRCh37 (hg19) failed OR returned a non-neutral score/classification with 0 formal MET ACMG criteria
  // (known Franklin hg19 API inconsistency where e.g. PM2 stays UNMET on hg19 despite all sub-rules met, while MET on hg38),
  // retry once with verified GRCh38 (hg38) coordinates and adopt hg38 when it succeeds / recovers MET criteria.
  const hasFranklinDirectionMismatch = (res: FranklinAcmgResult): boolean => {
    if (!res.available || res.franklinScore === null || res.franklinScore === undefined) return false;
    if (res.franklinScore < 0 && !res.criteria.some((c) => c.direction === 'Benigno')) return true;
    if (res.franklinScore > 0 && !res.criteria.some((c) => c.direction === 'Patogénico')) return true;
    return false;
  };

  const franklinHasCriteriaAnomaly =
    franklinResult.available &&
    ((franklinResult.criteria.length === 0 &&
      ((franklinResult.franklinScore !== null && franklinResult.franklinScore !== 0) ||
        Boolean(
          franklinResult.franklinRawClassification &&
            franklinResult.franklinRawClassification.toLowerCase() !== 'uncertain'
        ))) ||
      hasFranklinDirectionMismatch(franklinResult));

  if (
    vepCoords.genomeBuild === 'GRCh37' &&
    ((!franklinResult.available && params.mode !== '4col_genomic') || franklinHasCriteriaAnomaly)
  ) {
    const vep38 =
      grch38Backup ||
      (params.mode === '4col_genomic'
        ? await liftoverVepCoords(vepCoords, 'GRCh38')
        : await resolveWithEnsemblVep(gene, finalFranklinNm || searchTranscript, effectiveHgvsForLookup, {
            genomeBuild: 'GRCh38',
            strictTranscript: Boolean(resolvedTranscript || searchTranscript || params.mode === '2col_mane'),
          }));
    if (vep38) {
      grch38Backup = vep38;
      const retry38 = await fetchFranklinClassification(
        gene,
        finalFranklinNm,
        effectiveHgvsForLookup,
        vep38,
        'GRCh38',
        approvedGeneSymbol
      );
      const retryFixesMismatch =
        hasFranklinDirectionMismatch(franklinResult) && !hasFranklinDirectionMismatch(retry38);
      if (
        retry38.available &&
        (!franklinResult.available ||
          retry38.criteria.length > franklinResult.criteria.length ||
          retryFixesMismatch)
      ) {
        franklinResult = retry38;
      }
    }
  }

  // Ensure BOTH hg19 (GRCh37) and hg38 (GRCh38) genomic coordinates are populated in the output
  let coords37Vep: VepGenomicResolution | null =
    vepCoords.genomeBuild === 'GRCh37' ? vepCoords : null;
  let coords38Vep: VepGenomicResolution | null =
    grch38Backup ?? (vepCoords.genomeBuild === 'GRCh38' ? vepCoords : null);

  if (coords37Vep && !coords38Vep) {
    coords38Vep = await liftoverVepCoords(coords37Vep, 'GRCh38');
  } else if (coords38Vep && !coords37Vep && !attemptedLiftTo37) {
    coords37Vep = await liftoverVepCoords(coords38Vep, 'GRCh37');
  }

  const franklinCoordsHg19 = coords37Vep
    ? formatGenomicCoordinate(coords37Vep.chr, coords37Vep.pos, coords37Vep.ref, coords37Vep.alt)
    : undefined;
  const franklinCoordsHg38 = coords38Vep
    ? formatGenomicCoordinate(coords38Vep.chr, coords38Vep.pos, coords38Vep.ref, coords38Vep.alt)
    : undefined;

  const resolvedFranklinChromosome = normalizeChromosomeTag(
    vepCoords?.chr ||
      params.chrom ||
      geneCatalogCache.get(gene)?.data?.chromosome
  );

  if (clinvarFallback) {
    const cleanFranklinSummary = franklinResult.summaryText.replace(/^Not found in ClinVar\.?\s*/i, '');
    const clinvarReasonPrefix =
      clinvarFallback.reason === 'not_provided'
        ? `ClinVar (${clinvarFallback.accession}) has no classification provided (${clinvarFallback.verdictEn || 'Not provided'}). Evaluated with Franklin — `
        : `ClinVar (${clinvarFallback.accession}) has 0/4 review stars (${clinvarFallback.verdictEn || 'Unclassified'}; ${clinvarFallback.reviewStatusEn || 'no assertion criteria provided'}). Evaluated with Franklin — `;
    franklinResult = {
      ...franklinResult,
      summaryText: `${clinvarReasonPrefix}${cleanFranklinSummary}`,
    };
  }

  const franklinPrefixEs = clinvarFallback
    ? clinvarFallback.reason === 'not_provided'
      ? 'ClinVar (Not provided)'
      : 'ClinVar (0★)'
    : 'No en ClinVar';
  const franklinPrefixEn = clinvarFallback
    ? clinvarFallback.reason === 'not_provided'
      ? 'ClinVar (Not provided)'
      : `ClinVar (0 stars: ${clinvarFallback.verdictEn || 'Unclassified'})`
    : 'Not in ClinVar';

  const result: VariantAnnotationResult = {
    cacheKey,
    gene,
    chromosome: resolvedFranklinChromosome,
    coordsHg19: franklinCoordsHg19 || clinvarFallback?.coordsHg19,
    coordsHg38: franklinCoordsHg38 || clinvarFallback?.coordsHg38,
    inputHgvs: inputHgvsDisplay,
    normalizedHgvs: liftedHgvsForLookup || normalizedHgvs,
    isNearIntronic,
    inputTranscript,
    inputProteinChange: inputProteinChange || undefined,
    resolvedTranscript: finalFranklinNm || franklinResult.franklinTranscript || '',
    transcriptSource,
    matchedProteinChange,
    proteinCheckStatus,
    proteinCheckNote,
    validationState,
    discardedTranscripts,
    maneWarning,
    foundInClinVar: Boolean(clinvarFallback),
    clinvarVariationId: clinvarFallback?.variationId,
    clinvarAccession: clinvarFallback?.accession,
    category: 'franklin',
    verdictLabelEs: franklinResult.available
      ? clinvarFallback
        ? `${franklinPrefixEs} → ${franklinResult.classification}`
        : `${franklinPrefixEs} — ${franklinResult.classification}`
      : `${franklinPrefixEs} — Sin respuesta de Franklin`,
    verdictRawEn: franklinResult.available
      ? `${franklinPrefixEn} (${franklinResult.classificationEn})`
      : `${franklinPrefixEn} (Franklin unavailable)`,
    verdictDate: new Date().toISOString().slice(0, 10),
    reviewStatusEn: clinvarFallback
      ? `Franklin API (ClinVar: ${clinvarFallback.reviewStatusEn || '0 stars'})`
      : 'Franklin API',
    reviewStrengthLabel:
      franklinResult.available && franklinResult.franklinScore !== null && franklinResult.franklinScore !== undefined
        ? `Franklin score: ${franklinResult.franklinScore}`
        : franklinResult.available
          ? 'Franklin'
          : '',
    reviewStars: 0,
    sourceLabel: clinvarFallback
      ? `Franklin (ClinVar ${clinvarFallback.reason === 'not_provided' ? 'Not provided' : '0★'})`
      : 'Franklin',
    sourceUrl: franklinResult.franklinUrl,
    franklinResult,
    fromCache: false,
    cachedAt: new Date().toISOString(),
    latencyMs: Date.now() - startMs,
  };

  if (franklinResult.available) {
    scopedCache.set(cacheKey, result);
  }
  console.info(
    `[annotate] ${gene} ${normalizedHgvs} (${params.mode}) -> Franklin${clinvarFallback ? ` [from ClinVar ${clinvarFallback.reason}]` : ''} [${result.resolvedTranscript || '-'}] (${franklinResult.available ? franklinResult.classificationEn : 'unavailable'}) in ${result.latencyMs}ms`
  );
  return result;
}
