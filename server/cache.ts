import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { VariantAnnotationResult } from '../src/types.ts';

interface CacheRecord {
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

// Persistent TTL: at least 24 hours within the same session + IP
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_HOURS = 24;
const SESSION_ID_REGEX = /^[A-Za-z0-9_-]{8,64}$/;
const SCOPE_ID_REGEX = /^[a-f0-9]{32}$/;

// In production deployments (e.g. Cloud Run), keep runtime cache isolated in os.tmpdir()
// so published builds never inherit workspace development cache files.
const CACHE_ROOT_DIR =
  process.env.NODE_ENV === 'production'
    ? path.resolve(os.tmpdir(), 'clinvar_germline_remapper_cache')
    : path.resolve(process.cwd(), '.cache');
const SCOPES_DIR = path.resolve(CACHE_ROOT_DIR, 'scopes');

function normalizeClientIp(rawIp?: string): string {
  const clean = (rawIp || '').split(',')[0].trim().toLowerCase();
  if (!clean) return 'unknown-ip';
  return clean.startsWith('::ffff:') ? clean.slice(7) : clean;
}

/**
 * Derives a strict SHA-256 cache namespace from BOTH the caller's normalized IP
 * and browser session ID. Because the IP is always bound into the hash, there is
 * zero leakage across IPs even if two clients supplied the same session header.
 */
export function resolveCacheScopeId(clientIp?: string, rawSessionId?: string): string {
  const ip = normalizeClientIp(clientIp);
  const cleanSession =
    typeof rawSessionId === 'string' && SESSION_ID_REGEX.test(rawSessionId.trim())
      ? rawSessionId.trim()
      : 'default-session';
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
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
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
    this.persist();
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
}

const activeScopeCaches = new Map<string, { cache: ScopedVariantCache; lastAccessed: number }>();
const MAX_IN_MEMORY_SCOPES = 150;

export function getScopedVariantCache(scopeId: string): ScopedVariantCache {
  const existing = activeScopeCaches.get(scopeId);
  if (existing) {
    existing.lastAccessed = Date.now();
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
