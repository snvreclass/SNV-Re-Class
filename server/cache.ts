import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { VariantAnnotationResult, VerdictCategory } from '../src/types.ts';

export interface CacheRecord {
  key: string;
  result: VariantAnnotationResult;
  cachedAt: string;
  expiresAt: number;
}

interface CacheFileSchema {
  version: number;
  hits: number;
  misses: number;
  updatedAt: number;
  records: Record<string, CacheRecord>;
}

export interface CacheExportPayload {
  format: 'snv-reclass-cache';
  schemaVersion: number;
  exportedAt: string;
  totalEntries: number;
  records: Record<string, CacheRecord>;
}

export type CacheImportMode = 'merge' | 'replace';

export interface CacheImportResult {
  ok: boolean;
  mode: CacheImportMode;
  added: number;
  updated: number;
  duplicates: number;
  imported: number;
  skipped: number;
  totalEntries: number;
  error?: string;
}

const VALID_VERDICT_CATEGORIES = new Set<VerdictCategory>([
  'pathogenic',
  'likely_pathogenic',
  'benign',
  'likely_benign',
  'vus',
  'conflicting',
  'other',
  'franklin',
  'not_found',
  'error',
]);

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_IMPORT_RECORDS = 25000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

// Persistent TTL: at least 24 hours within the same session + IP
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_HOURS = 24;
const SESSION_ID_REGEX = /^[A-Za-z0-9_-]{8,64}$/;
const SCOPE_ID_REGEX = /^[a-f0-9]{32}$/;

// In production deployments (e.g. Cloud Run), keep runtime cache isolated in os.tmpdir()
// so published builds never inherit workspace development cache files.
const CACHE_ROOT_DIR =
  process.env.NODE_ENV === 'production'
    ? path.resolve(os.tmpdir(), 'snv_reclass_cache')
    : path.resolve(process.cwd(), '.cache');
const SCOPES_DIR = path.resolve(CACHE_ROOT_DIR, 'scopes');

function normalizeClientIp(rawIp?: string): string {
  const clean = (rawIp || '').split(',')[0].trim().toLowerCase();
  if (!clean) return 'unknown-ip';
  return clean.startsWith('::ffff:') ? clean.slice(7) : clean;
}

/**
 * Derives a stable SHA-256 cache namespace from the caller's high-entropy browser
 * session ID (128-bit UUID) so proxy/NAT/IPv4-IPv6 rotation never splits or orphans
 * a user's active cache mid-batch. Falls back to normalized IP when no session ID
 * header is present.
 */
export function resolveCacheScopeId(clientIp?: string, rawSessionId?: string): string {
  const cleanSession =
    typeof rawSessionId === 'string' && SESSION_ID_REGEX.test(rawSessionId.trim())
      ? rawSessionId.trim()
      : '';
  if (cleanSession) {
    return crypto.createHash('sha256').update(`session|${cleanSession}`).digest('hex').slice(0, 32);
  }
  const ip = normalizeClientIp(clientIp);
  return crypto.createHash('sha256').update(`${ip}|default-session`).digest('hex').slice(0, 32);
}

/**
 * Computes the legacy IP+session scope hash so existing sessions migrate seamlessly
 * to session-only scoping without losing already-cached variants.
 */
export function resolveLegacyIpSessionScopeId(clientIp?: string, rawSessionId?: string): string | null {
  const cleanSession =
    typeof rawSessionId === 'string' && SESSION_ID_REGEX.test(rawSessionId.trim())
      ? rawSessionId.trim()
      : '';
  if (!cleanSession) return null;
  const ip = normalizeClientIp(clientIp);
  return crypto.createHash('sha256').update(`${ip}|${cleanSession}`).digest('hex').slice(0, 32);
}

export class ScopedVariantCache {
  private readonly filePath: string;
  private data: CacheFileSchema = {
    version: 2,
    hits: 0,
    misses: 0,
    updatedAt: Date.now(),
    records: {},
  };

  constructor(scopeId: string) {
    if (!SCOPE_ID_REGEX.test(scopeId)) {
      throw new Error('Invalid cache scope identifier');
    }
    const candidate = path.resolve(SCOPES_DIR, `${scopeId}.json`);
    // Strict path confinement check
    if (!candidate.startsWith(SCOPES_DIR + path.sep)) {
      throw new Error('Invalid cache path configuration');
    }
    this.filePath = candidate;
    this.load();
  }

  private pruneExpired(): boolean {
    const now = Date.now();
    let changed = false;
    for (const [k, rec] of Object.entries(this.data.records)) {
      const expiresAt =
        typeof rec.expiresAt === 'number'
          ? rec.expiresAt
          : (Date.parse(rec.cachedAt) || 0) + CACHE_TTL_MS;
      if (!Number.isFinite(expiresAt) || now > expiresAt) {
        delete this.data.records[k];
        changed = true;
      }
    }
    return changed;
  }

  private load() {
    try {
      if (!fs.existsSync(SCOPES_DIR)) {
        fs.mkdirSync(SCOPES_DIR, { recursive: true });
      }
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<CacheFileSchema>;
        if (parsed && typeof parsed === 'object' && parsed.records && typeof parsed.records === 'object') {
          this.data = {
            version: 2,
            hits: typeof parsed.hits === 'number' ? parsed.hits : 0,
            misses: typeof parsed.misses === 'number' ? parsed.misses : 0,
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
            records: parsed.records,
          };
          if (this.pruneExpired()) {
            this.persist();
          }
        }
      }
    } catch {
      this.data = { version: 2, hits: 0, misses: 0, updatedAt: Date.now(), records: {} };
    }
  }

  private persist() {
    try {
      if (!fs.existsSync(SCOPES_DIR)) {
        fs.mkdirSync(SCOPES_DIR, { recursive: true });
      }
      this.data.updatedAt = Date.now();
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      // Ignore write failures in read-only environments; keep in-memory cache working
    }
  }

  get(key: string): VariantAnnotationResult | null {
    const rec = this.data.records[key];
    if (!rec) {
      this.data.misses += 1;
      return null;
    }
    const expiresAt =
      typeof rec.expiresAt === 'number'
        ? rec.expiresAt
        : (Date.parse(rec.cachedAt) || 0) + CACHE_TTL_MS;
    if (Date.now() > expiresAt) {
      delete this.data.records[key];
      this.data.misses += 1;
      this.persist();
      return null;
    }
    this.data.hits += 1;
    return {
      ...rec.result,
      fromCache: true,
      cachedAt: rec.cachedAt,
    };
  }

  set(key: string, result: VariantAnnotationResult) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    this.data.records[key] = {
      key,
      result: { ...result, cachedAt: nowIso },
      cachedAt: nowIso,
      expiresAt: nowMs + CACHE_TTL_MS,
    };
    this.persist();
  }

  delete(key: string): boolean {
    if (this.data.records[key]) {
      delete this.data.records[key];
      this.persist();
      return true;
    }
    return false;
  }

  clear() {
    this.data = { version: 2, hits: 0, misses: 0, updatedAt: Date.now(), records: {} };
    this.persist();
  }

  getStats() {
    if (this.pruneExpired()) {
      this.persist();
    }
    let fileSizeBytes = 0;
    try {
      if (fs.existsSync(this.filePath)) {
        fileSizeBytes = fs.statSync(this.filePath).size;
      }
    } catch {
      fileSizeBytes = 0;
    }
    const entries = Object.values(this.data.records)
      .map((rec) => ({
        key: rec.key,
        gene: rec.result.gene,
        hgvs: rec.result.normalizedHgvs,
        transcript: rec.result.resolvedTranscript || rec.result.inputTranscript || '—',
        verdictLabelEs: rec.result.verdictLabelEs,
        category: rec.result.category,
        cachedAt: rec.cachedAt,
      }))
      .sort((a, b) => (a.cachedAt < b.cachedAt ? 1 : -1));

    return {
      totalEntries: entries.length,
      hits: this.data.hits,
      misses: this.data.misses,
      fileSizeBytes,
      ttlHours: CACHE_TTL_HOURS,
      entries,
    };
  }

  exportSnapshot(): CacheExportPayload {
    if (this.pruneExpired()) {
      this.persist();
    }
    const recordsCopy: Record<string, CacheRecord> = {};
    for (const [k, rec] of Object.entries(this.data.records)) {
      if (FORBIDDEN_OBJECT_KEYS.has(k)) continue;
      recordsCopy[k] = rec;
    }
    return {
      format: 'snv-reclass-cache',
      schemaVersion: this.data.version,
      exportedAt: new Date().toISOString(),
      totalEntries: Object.keys(recordsCopy).length,
      records: recordsCopy,
    };
  }

  importSnapshot(rawPayload: unknown, mode: CacheImportMode = 'merge'): CacheImportResult {
    const currentTotal = Object.keys(this.data.records).length;
    if (!isPlainObject(rawPayload)) {
      return {
        ok: false,
        mode,
        added: 0,
        updated: 0,
        duplicates: 0,
        imported: 0,
        skipped: 0,
        totalEntries: currentTotal,
        error: 'Invalid JSON file: expected an SNV Re-Class cache object.',
      };
    }

    const isEnvelope =
      rawPayload.format === 'snv-reclass-cache' && isPlainObject(rawPayload.records);
    const isRawSchema =
      typeof rawPayload.version === 'number' && isPlainObject(rawPayload.records);

    if (!isEnvelope && !isRawSchema) {
      return {
        ok: false,
        mode,
        added: 0,
        updated: 0,
        duplicates: 0,
        imported: 0,
        skipped: 0,
        totalEntries: currentTotal,
        error: 'Invalid cache file format: missing SNV Re-Class cache header or records map.',
      };
    }

    const incomingEntries = Object.entries(rawPayload.records as Record<string, unknown>);
    if (incomingEntries.length > MAX_IMPORT_RECORDS) {
      return {
        ok: false,
        mode,
        added: 0,
        updated: 0,
        duplicates: 0,
        imported: 0,
        skipped: 0,
        totalEntries: currentTotal,
        error: `Cache file exceeds the maximum allowed limit of ${MAX_IMPORT_RECORDS} entries.`,
      };
    }

    this.pruneExpired();

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const validatedIncoming: Array<{ key: string; record: CacheRecord }> = [];
    let skipped = 0;

    for (const [rawKey, rawRec] of incomingEntries) {
      if (
        !rawKey ||
        rawKey.length > 500 ||
        FORBIDDEN_OBJECT_KEYS.has(rawKey) ||
        /[\x00-\x1f\x7f]/.test(rawKey)
      ) {
        skipped += 1;
        continue;
      }

      if (!isPlainObject(rawRec) || !isPlainObject(rawRec.result)) {
        skipped += 1;
        continue;
      }

      const resObj = rawRec.result as Record<string, unknown>;
      const category = resObj.category;
      if (
        typeof resObj.gene !== 'string' ||
        resObj.gene.length > 64 ||
        typeof resObj.normalizedHgvs !== 'string' ||
        resObj.normalizedHgvs.length > 500 ||
        typeof resObj.verdictLabelEs !== 'string' ||
        resObj.verdictLabelEs.length > 240 ||
        typeof resObj.foundInClinVar !== 'boolean' ||
        typeof category !== 'string' ||
        !VALID_VERDICT_CATEGORIES.has(category as VerdictCategory)
      ) {
        skipped += 1;
        continue;
      }

      const sanitizedResult = { ...(resObj as unknown as VariantAnnotationResult) };
      sanitizedResult.cacheKey = rawKey;
      sanitizedResult.sourceUrl = sanitizeHttpsUrl(resObj.sourceUrl);
      if (isPlainObject(resObj.franklinResult)) {
        sanitizedResult.franklinResult = {
          ...(resObj.franklinResult as unknown as NonNullable<VariantAnnotationResult['franklinResult']>),
          franklinUrl: sanitizeHttpsUrl(resObj.franklinResult.franklinUrl) || '',
        };
      }

      const cachedAtRaw = typeof rawRec.cachedAt === 'string' ? rawRec.cachedAt : '';
      const cachedAt = Number.isFinite(Date.parse(cachedAtRaw)) ? cachedAtRaw : nowIso;
      sanitizedResult.cachedAt = cachedAt;

      validatedIncoming.push({
        key: rawKey,
        record: {
          key: rawKey,
          result: sanitizedResult,
          cachedAt,
          expiresAt: nowMs + CACHE_TTL_MS,
        },
      });
    }

    if (validatedIncoming.length === 0) {
      return {
        ok: false,
        mode,
        added: 0,
        updated: 0,
        duplicates: 0,
        imported: 0,
        skipped,
        totalEntries: Object.keys(this.data.records).length,
        error: 'No valid cache entries were found in the uploaded JSON file.',
      };
    }

    let added = 0;
    let duplicates = 0;

    if (mode === 'replace') {
      const nextRecords: Record<string, CacheRecord> = {};
      for (const item of validatedIncoming) {
        if (Object.prototype.hasOwnProperty.call(nextRecords, item.key)) {
          duplicates += 1;
          continue;
        }
        nextRecords[item.key] = item.record;
        added += 1;
      }
      this.data.records = nextRecords;
      this.data.hits = 0;
      this.data.misses = 0;
    } else {
      // Non-destructive merge: keep ALL existing unique entries untouched, deduplicate by key, add new unique variants
      for (const item of validatedIncoming) {
        if (Object.prototype.hasOwnProperty.call(this.data.records, item.key)) {
          duplicates += 1;
          continue;
        }
        this.data.records[item.key] = item.record;
        added += 1;
      }
    }

    if (added > 0 || mode === 'replace') {
      this.persist();
    }

    return {
      ok: true,
      mode,
      added,
      updated: 0,
      duplicates,
      imported: added,
      skipped,
      totalEntries: Object.keys(this.data.records).length,
    };
  }

  /**
   * One-time non-destructive migration of records from a legacy IP+session scope file.
   */
  migrateFromLegacyScope(legacyScopeId: string): void {
    if (!SCOPE_ID_REGEX.test(legacyScopeId)) return;
    const legacyPath = path.resolve(SCOPES_DIR, `${legacyScopeId}.json`);
    if (!legacyPath.startsWith(SCOPES_DIR + path.sep) || legacyPath === this.filePath) return;
    if (!fs.existsSync(legacyPath)) return;

    try {
      const raw = fs.readFileSync(legacyPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<CacheFileSchema>;
      if (parsed && isPlainObject(parsed.records)) {
        const now = Date.now();
        let changed = false;
        for (const [k, rec] of Object.entries(parsed.records as Record<string, CacheRecord>)) {
          if (FORBIDDEN_OBJECT_KEYS.has(k) || !rec || !rec.result) continue;
          const expiresAt =
            typeof rec.expiresAt === 'number'
              ? rec.expiresAt
              : (Date.parse(rec.cachedAt) || 0) + CACHE_TTL_MS;
          if (!Number.isFinite(expiresAt) || now > expiresAt) continue;
          if (!Object.prototype.hasOwnProperty.call(this.data.records, k)) {
            this.data.records[k] = rec;
            changed = true;
          }
        }
        if (changed) {
          this.persist();
        }
      }
      fs.unlinkSync(legacyPath);
    } catch {
      // Ignore migration errors on malformed legacy files
    }
  }
}

const activeScopeCaches = new Map<string, { cache: ScopedVariantCache; lastAccessed: number }>();
const MAX_IN_MEMORY_SCOPES = 150;

export function getScopedVariantCache(scopeId: string, legacyScopeId?: string | null): ScopedVariantCache {
  const existing = activeScopeCaches.get(scopeId);
  if (existing) {
    existing.lastAccessed = Date.now();
    if (legacyScopeId && legacyScopeId !== scopeId) {
      existing.cache.migrateFromLegacyScope(legacyScopeId);
    }
    return existing.cache;
  }

  // Evict least-recently-used in-memory handles (disk files remain persistent for 24h)
  if (activeScopeCaches.size >= MAX_IN_MEMORY_SCOPES) {
    let oldestKey = '';
    let oldestTime = Infinity;
    for (const [k, v] of activeScopeCaches.entries()) {
      if (v.lastAccessed < oldestTime) {
        oldestTime = v.lastAccessed;
        oldestKey = k;
      }
    }
    if (oldestKey) activeScopeCaches.delete(oldestKey);
  }

  const cache = new ScopedVariantCache(scopeId);
  if (legacyScopeId && legacyScopeId !== scopeId) {
    cache.migrateFromLegacyScope(legacyScopeId);
  }
  activeScopeCaches.set(scopeId, { cache, lastAccessed: Date.now() });
  return cache;
}

// Periodically clean up abandoned scope files older than 48h on disk
export function pruneStaleScopeFiles(): void {
  try {
    if (!fs.existsSync(SCOPES_DIR)) return;
    const cutoff = Date.now() - CACHE_TTL_MS * 2;
    for (const file of fs.readdirSync(SCOPES_DIR)) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.resolve(SCOPES_DIR, file);
      if (!fullPath.startsWith(SCOPES_DIR + path.sep)) continue;
      const st = fs.statSync(fullPath);
      if (st.mtimeMs < cutoff) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}
