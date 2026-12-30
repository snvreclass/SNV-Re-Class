import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import type { GenomeBuild, InputMode, QueryStage } from './src/types.ts';
import {
  annotateVariant,
  lookupVariantCacheOnly,
  MAX_VARIANT_EXTERNAL_MS,
  prefetchGenomicWithEnsemblVepBatch,
  runWithQueryStageTracker,
  VariantTimeoutError,
} from './server/bioinformatics.ts';
import {
  getScopedVariantCache,
  pruneStaleScopeFiles,
  resolveCacheScopeId,
  resolveLegacyIpSessionScopeId,
  type CacheImportMode,
} from './server/cache.ts';
import { R_INSTALL_PACKAGES_SCRIPT, R_SHINY_APP_SCRIPT } from './server/rScriptTemplate.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GENE_REGEX = /^[A-Za-z0-9\-_@.]{1,32}$/;
const HGVS_REGEX = /^[A-Za-z0-9._:+\-*?>()=\u2212\u2013\u2014\s]{1,120}$/;
const TRANSCRIPT_REGEX = /^[A-Za-z0-9._-]{0,40}$/;
const PROTEIN_REGEX = /^[A-Za-z0-9._:+\-*?=()\[\]/>~,\u2212\u2013\u2014\s]{0,200}$/;
const NCBI_API_KEY_REGEX = /^[A-Za-z0-9_-]{8,80}$/;

const CHROM_REGEX = /^(?:chr)?(?:[1-9]|1[0-9]|2[0-2]|X|Y|M|MT)$/i;
const POS_REGEX = /^\d{1,10}$/;
const ALLELE_REGEX = /^[ACGTNacgtn]{1,5000}$/;
const CLINVAR_ID_REGEX = /^(?:(?:VCV)?0*\d{1,12}(?:\.\d{1,4})?|https?:\/\/[^\s]*clinvar\/variation\/\d+\/?)$/i;
const ROW_ID_REGEX = /^[A-Za-z0-9._-]{1,80}$/;

// Ephemeral session-isolated map of active external API stage per in-flight row (auto-pruned after 10 min)
const liveStagesByScope = new Map<string, Map<string, { stage: QueryStage; updatedAt: number }>>();
const LIVE_STAGE_TTL_MS = 10 * 60 * 1000;

function setLiveStage(scopeId: string, rowId: string, stage: QueryStage): void {
  if (!rowId) return;
  let scopeMap = liveStagesByScope.get(scopeId);
  if (!scopeMap) {
    scopeMap = new Map();
    liveStagesByScope.set(scopeId, scopeMap);
  }
  scopeMap.set(rowId, { stage, updatedAt: Date.now() });
}

function clearLiveStage(scopeId: string, rowId: string): void {
  if (!rowId) return;
  const scopeMap = liveStagesByScope.get(scopeId);
  if (!scopeMap) return;
  scopeMap.delete(rowId);
  if (scopeMap.size === 0) {
    liveStagesByScope.delete(scopeId);
  }
}

function getLiveStages(scopeId: string): Record<string, QueryStage> {
  const scopeMap = liveStagesByScope.get(scopeId);
  if (!scopeMap) return {};
  const now = Date.now();
  const stages: Record<string, QueryStage> = {};
  for (const [rowId, entry] of scopeMap.entries()) {
    if (now - entry.updatedAt > LIVE_STAGE_TTL_MS) {
      scopeMap.delete(rowId);
    } else {
      stages[rowId] = entry.stage;
    }
  }
  if (scopeMap.size === 0) {
    liveStagesByScope.delete(scopeId);
  }
  return stages;
}

function getRequestCacheScope(req: express.Request): {
  scopeId: string;
  legacyScopeId: string | null;
} {
  const xff = req.header('x-forwarded-for');
  const rawIp = xff ? xff.split(',')[0].trim() : req.ip || req.socket.remoteAddress || '';
  const sessionHeader = req.header('x-session-id');
  const scopeId = resolveCacheScopeId(rawIp, sessionHeader);
  const legacyScopeId = resolveLegacyIpSessionScopeId(rawIp, sessionHeader);
  // Ensure one-time migration from legacy IP+session scope file if present
  if (legacyScopeId && legacyScopeId !== scopeId) {
    getScopedVariantCache(scopeId, legacyScopeId);
  }
  return { scopeId, legacyScopeId };
}

function getRequestCacheScopeId(req: express.Request): string {
  return getRequestCacheScope(req).scopeId;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', 1);
  const defaultJsonParser = express.json({ limit: '1mb' });
  const cacheImportJsonParser = express.json({ limit: '25mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/cache/import') {
      cacheImportJsonParser(req, res, next);
    } else {
      defaultJsonParser(req, res, next);
    }
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  // Clean up expired (>48h) isolated scope cache files on startup and every 6 hours
  pruneStaleScopeFiles();
  setInterval(pruneStaleScopeFiles, 6 * 60 * 60 * 1000).unref();

  // Non-sensitive runtime configuration capabilities
  app.get('/api/config', (_req, res) => {
    res.json({
      hasServerNcbiApiKey: Boolean(process.env.NCBI_API_KEY?.trim()),
    });
  });

  // Annotate a single variant (real NCBI ClinVar + Ensembl MANE/VEP + Franklin/ACMG + IP/session 24h cache)
  app.post('/api/annotate', async (req, res) => {
    try {
      const body = req.body as {
        gene?: unknown;
        hgvs?: unknown;
        transcript?: unknown;
        proteinChange?: unknown;
        clinvarId?: unknown;
        chrom?: unknown;
        pos?: unknown;
        ref?: unknown;
        alt?: unknown;
        mode?: unknown;
        genomeBuild?: unknown;
        bypassCache?: unknown;
        delayMs?: unknown;
        useNcbiApiKey?: unknown;
        rowId?: unknown;
      };

      const rawRowId = typeof body.rowId === 'string' ? body.rowId.trim() : '';
      const rowId = rawRowId && ROW_ID_REGEX.test(rawRowId) ? rawRowId : '';
      const gene = typeof body.gene === 'string' ? body.gene.trim() : '';
      const hgvs = typeof body.hgvs === 'string' ? body.hgvs.trim() : '';
      const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
      const proteinChange = typeof body.proteinChange === 'string' ? body.proteinChange.trim() : '';
      const clinvarId = typeof body.clinvarId === 'string' ? body.clinvarId.trim() : '';
      const chrom = typeof body.chrom === 'string' ? body.chrom.trim() : '';
      const pos = typeof body.pos === 'string' ? body.pos.trim() : typeof body.pos === 'number' ? String(body.pos) : '';
      const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
      const alt = typeof body.alt === 'string' ? body.alt.trim() : '';
      const mode: InputMode =
        body.mode === '2col_mane'
          ? '2col_mane'
          : body.mode === '3col_protein'
            ? '3col_protein'
            : body.mode === '1col_clinvar'
              ? '1col_clinvar'
              : body.mode === '4col_genomic'
                ? '4col_genomic'
                : '3col_transcript';
      const genomeBuild: GenomeBuild = body.genomeBuild === 'GRCh38' ? 'GRCh38' : 'GRCh37';
      const bypassCache = body.bypassCache === true;
      const useNcbiApiKey = body.useNcbiApiKey === true;
      const rawHeaderKey = req.header('x-ncbi-api-key');
      const transientNcbiApiKey =
        useNcbiApiKey && typeof rawHeaderKey === 'string' ? rawHeaderKey.trim() : '';

      if (transientNcbiApiKey && !NCBI_API_KEY_REGEX.test(transientNcbiApiKey)) {
        res.status(400).json({ error: 'Invalid NCBI API key format.' });
        return;
      }

      const delayMs = useNcbiApiKey
        ? 120
        : typeof body.delayMs === 'number' && Number.isFinite(body.delayMs)
          ? Math.max(350, Math.min(body.delayMs, 5000))
          : 450;

      if (mode === '1col_clinvar') {
        if (!clinvarId || !CLINVAR_ID_REGEX.test(clinvarId)) {
          res.status(400).json({ error: 'Invalid or empty ClinVar ID (use a numeric Variation ID or VCV...).' });
          return;
        }
      } else if (mode === '4col_genomic') {
        if (!chrom || !CHROM_REGEX.test(chrom)) {
          res.status(400).json({ error: 'Invalid chromosome (use 1-22, X, Y, or MT).' });
          return;
        }
        if (!pos || !POS_REGEX.test(pos) || Number.parseInt(pos, 10) <= 0) {
          res.status(400).json({ error: 'Invalid genomic position (must be a positive integer).' });
          return;
        }
        if (!ref || !ALLELE_REGEX.test(ref) || !alt || !ALLELE_REGEX.test(alt)) {
          res.status(400).json({ error: 'Invalid Ref/Alt alleles (use A/C/G/T bases).' });
          return;
        }
        if (ref.toUpperCase() === alt.toUpperCase()) {
          res.status(400).json({ error: 'Ref and Alt alleles cannot be identical.' });
          return;
        }
      } else {
        if (!gene || !GENE_REGEX.test(gene)) {
          res.status(400).json({ error: 'Invalid or empty HGNC gene symbol.' });
          return;
        }
        if (!hgvs || !HGVS_REGEX.test(hgvs)) {
          res.status(400).json({ error: 'Invalid or empty HGVS.c notation.' });
          return;
        }
        if (transcript && !TRANSCRIPT_REGEX.test(transcript)) {
          res.status(400).json({ error: 'Invalid transcript identifier.' });
          return;
        }
        const isIntronicOrUtrHgvs =
          /(?:^|[cn]\.)(?:\*?-?\d+[+~-]\d+|\*\d+|-\d+|[^_]+_\*?-?\d+[+~-]\d+)/i.test(
            hgvs.replace(/\s+/g, '')
          );
        if (proteinChange && !isIntronicOrUtrHgvs && !PROTEIN_REGEX.test(proteinChange)) {
          res.status(400).json({ error: 'Invalid HGVS.p protein change notation.' });
          return;
        }
      }

      const cacheScopeId = getRequestCacheScopeId(req);

      const runAnnotate = () =>
        annotateVariant({
          gene,
          hgvs,
          transcript: mode === '3col_transcript' ? transcript : '',
          proteinChange: mode === '3col_protein' ? proteinChange : '',
          clinvarId: mode === '1col_clinvar' ? clinvarId : undefined,
          chrom: mode === '4col_genomic' ? chrom : undefined,
          pos: mode === '4col_genomic' ? pos : undefined,
          ref: mode === '4col_genomic' ? ref : undefined,
          alt: mode === '4col_genomic' ? alt : undefined,
          mode,
          genomeBuild,
          bypassCache,
          delayMs,
          useNcbiApiKey,
          ncbiApiKey: transientNcbiApiKey || undefined,
          cacheScopeId,
        });

      req.setTimeout(MAX_VARIANT_EXTERNAL_MS + 30_000);
      res.setTimeout(MAX_VARIANT_EXTERNAL_MS + 30_000);
      const abortController = new AbortController();
      const onClientDisconnect = () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      };
      res.on('close', onClientDisconnect);

      let hardTimer: ReturnType<typeof setTimeout> | null = null;
      const hardTimeoutPromise = new Promise<never>((_resolve, reject) => {
        hardTimer = setTimeout(() => {
          abortController.abort();
          reject(new VariantTimeoutError());
        }, MAX_VARIANT_EXTERNAL_MS);
      });

      const runWithContext = () =>
        runWithQueryStageTracker(
          (stage) => {
            if (rowId) setLiveStage(cacheScopeId, rowId, stage);
          },
          runAnnotate,
          { timeoutMs: MAX_VARIANT_EXTERNAL_MS, signal: abortController.signal }
        );

      let result;
      if (rowId) {
        setLiveStage(cacheScopeId, rowId, 'cache');
      }
      try {
        result = await Promise.race([runWithContext(), hardTimeoutPromise]);
      } finally {
        if (hardTimer) clearTimeout(hardTimer);
        res.off('close', onClientDisconnect);
        if (rowId) clearLiveStage(cacheScopeId, rowId);
      }

      if (!res.writableEnded) {
        res.json(result);
      }
    } catch (err) {
      if (res.writableEnded) return;
      if (err instanceof VariantTimeoutError) {
        res.status(504).json({
          error: 'EXCESSIVE_TIMEOUT',
          message: err.message,
        });
        return;
      }
      const message = err instanceof Error ? err.message : 'Internal error while querying ClinVar/Franklin.';
      res.status(500).json({ error: message });
    }
  });

  // Fast cache-only lookup (ZERO external HTTP calls) for bounded 3-row lookahead
  app.post('/api/annotate/cache-only', (req, res) => {
    try {
      const body = req.body as {
        gene?: unknown;
        hgvs?: unknown;
        transcript?: unknown;
        proteinChange?: unknown;
        clinvarId?: unknown;
        chrom?: unknown;
        pos?: unknown;
        ref?: unknown;
        alt?: unknown;
        mode?: unknown;
        genomeBuild?: unknown;
      };

      const gene = typeof body.gene === 'string' ? body.gene.trim() : '';
      const hgvs = typeof body.hgvs === 'string' ? body.hgvs.trim() : '';
      const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
      const proteinChange = typeof body.proteinChange === 'string' ? body.proteinChange.trim() : '';
      const clinvarId = typeof body.clinvarId === 'string' ? body.clinvarId.trim() : '';
      const chrom = typeof body.chrom === 'string' ? body.chrom.trim() : '';
      const pos =
        typeof body.pos === 'string'
          ? body.pos.trim()
          : typeof body.pos === 'number'
            ? String(body.pos)
            : '';
      const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
      const alt = typeof body.alt === 'string' ? body.alt.trim() : '';
      const mode: InputMode =
        body.mode === '2col_mane'
          ? '2col_mane'
          : body.mode === '3col_protein'
            ? '3col_protein'
            : body.mode === '1col_clinvar'
              ? '1col_clinvar'
              : body.mode === '4col_genomic'
                ? '4col_genomic'
                : '3col_transcript';
      const genomeBuild: GenomeBuild = body.genomeBuild === 'GRCh38' ? 'GRCh38' : 'GRCh37';
      const cacheScopeId = getRequestCacheScopeId(req);

      const cached = lookupVariantCacheOnly({
        gene,
        hgvs,
        transcript: mode === '3col_transcript' ? transcript : '',
        proteinChange: mode === '3col_protein' ? proteinChange : '',
        clinvarId: mode === '1col_clinvar' ? clinvarId : undefined,
        chrom: mode === '4col_genomic' ? chrom : undefined,
        pos: mode === '4col_genomic' ? pos : undefined,
        ref: mode === '4col_genomic' ? ref : undefined,
        alt: mode === '4col_genomic' ? alt : undefined,
        mode,
        genomeBuild,
        cacheScopeId,
      });

      res.setHeader('Cache-Control', 'no-store');
      if (cached) {
        res.json({ hit: true, result: cached });
      } else {
        res.json({ hit: false });
      }
    } catch {
      res.json({ hit: false });
    }
  });

  // Live session-isolated status of which external repository each in-flight row is currently querying
  app.get('/api/annotate/status', (req, res) => {
    const cacheScopeId = getRequestCacheScopeId(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ stages: getLiveStages(cacheScopeId) });
  });

  // Batch-prefetch genomic coordinates via Ensembl POST /vep/human/region (capped at 50 items/request)
  app.post('/api/vep-prefetch', async (req, res) => {
    try {
      const body = req.body as {
        genomeBuild?: unknown;
        bypassCache?: unknown;
        variants?: unknown;
      };
      const genomeBuild: GenomeBuild = body.genomeBuild === 'GRCh38' ? 'GRCh38' : 'GRCh37';
      const bypassCache = body.bypassCache === true;

      if (!Array.isArray(body.variants) || body.variants.length === 0) {
        res.status(400).json({ error: 'variants must be a non-empty array.' });
        return;
      }
      if (body.variants.length > 50) {
        res.status(400).json({ error: 'Maximum 50 variants allowed per VEP prefetch request.' });
        return;
      }

      const validVariants: Array<{ chrom: string; pos: string; ref: string; alt: string }> = [];
      for (const item of body.variants) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const chrom = typeof rec.chrom === 'string' ? rec.chrom.trim() : '';
        const pos =
          typeof rec.pos === 'string'
            ? rec.pos.trim()
            : typeof rec.pos === 'number' && Number.isFinite(rec.pos)
              ? String(rec.pos)
              : '';
        const ref = typeof rec.ref === 'string' ? rec.ref.trim() : '';
        const alt = typeof rec.alt === 'string' ? rec.alt.trim() : '';
        if (
          !CHROM_REGEX.test(chrom) ||
          !POS_REGEX.test(pos) ||
          Number.parseInt(pos, 10) <= 0 ||
          !ALLELE_REGEX.test(ref) ||
          !ALLELE_REGEX.test(alt) ||
          ref.toUpperCase() === alt.toUpperCase()
        ) {
          continue;
        }
        validVariants.push({ chrom, pos, ref, alt });
      }

      if (validVariants.length === 0) {
        res.json({ requested: 0, prefetched: 0, skippedCached: 0 });
        return;
      }

      const cacheScopeId = getRequestCacheScopeId(req);
      const prefetchRowKey = '__batch_prefetch__';
      setLiveStage(
        cacheScopeId,
        prefetchRowKey,
        genomeBuild === 'GRCh37' ? 'ensembl_vep_batch_grch37' : 'ensembl_vep_batch_grch38'
      );
      try {
        const summary = await runWithQueryStageTracker(
          (stage) => setLiveStage(cacheScopeId, prefetchRowKey, stage),
          () =>
            prefetchGenomicWithEnsemblVepBatch(
              validVariants,
              genomeBuild,
              cacheScopeId,
              bypassCache
            )
        );
        res.json(summary);
      } finally {
        clearLiveStage(cacheScopeId, prefetchRowKey);
      }
    } catch {
      // Prefetch is strictly a best-effort optimization; never fail the user's batch
      res.json({ requested: 0, prefetched: 0, skippedCached: 0 });
    }
  });

  // Inspect caller's isolated session cache (24h persistent)
  app.get('/api/cache', (req, res) => {
    const { scopeId, legacyScopeId } = getRequestCacheScope(req);
    const cache = getScopedVariantCache(scopeId, legacyScopeId);
    res.setHeader('Cache-Control', 'no-store');
    res.json(cache.getStats());
  });

  // Delete single entry from caller's isolated cache
  app.delete('/api/cache/entry', (req, res) => {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (!key || key.length > 250) {
      res.status(400).json({ error: 'Invalid cache key.' });
      return;
    }
    const { scopeId, legacyScopeId } = getRequestCacheScope(req);
    const cache = getScopedVariantCache(scopeId, legacyScopeId);
    const deleted = cache.delete(key);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ deleted, stats: cache.getStats() });
  });

  // Export caller's entire isolated cache as JSON with date-stamped filename
  app.get('/api/cache/export', (req, res) => {
    const { scopeId, legacyScopeId } = getRequestCacheScope(req);
    const cache = getScopedVariantCache(scopeId, legacyScopeId);
    const snapshot = cache.exportSnapshot();
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="snv_reclass_cache_${dateStamp}.json"`
    );
    res.send(JSON.stringify(snapshot, null, 2));
  });

  // Validate and merge (default, non-destructive + deduplicated) or replace a cache JSON into caller's cache
  app.post('/api/cache/import', (req, res) => {
    const { scopeId, legacyScopeId } = getRequestCacheScope(req);
    const cache = getScopedVariantCache(scopeId, legacyScopeId);
    const body = req.body as Record<string, unknown> | null;
    const rawMode =
      typeof req.query.mode === 'string'
        ? req.query.mode
        : body && typeof body === 'object' && typeof body.mode === 'string'
          ? body.mode
          : 'merge';
    const mode: CacheImportMode = rawMode === 'replace' ? 'replace' : 'merge';
    const snapshotPayload =
      body && typeof body === 'object' && 'payload' in body && body.payload && typeof body.payload === 'object'
        ? body.payload
        : body;

    const result = cache.importSnapshot(snapshotPayload, mode);
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok) {
      res.status(400).json({ error: result.error || 'Invalid cache file.' });
      return;
    }
    res.json({
      ...result,
      stats: cache.getStats(),
    });
  });

  // Clear caller's isolated cache only
  app.delete('/api/cache', (req, res) => {
    const { scopeId, legacyScopeId } = getRequestCacheScope(req);
    const cache = getScopedVariantCache(scopeId, legacyScopeId);
    cache.clear();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ cleared: true, stats: cache.getStats() });
  });

  // Return downloadable R Shiny scripts
  app.get('/api/r-script', (_req, res) => {
    res.json({
      appR: R_SHINY_APP_SCRIPT,
      installR: R_INSTALL_PACKAGES_SCRIPT,
    });
  });

  // Explicitly serve root SEO & search-engine verification files in both dev and production
  const rootStaticFiles: Record<string, string> = {
    '/BingSiteAuth.xml': 'application/xml; charset=utf-8',
    '/sitemap.xml': 'application/xml; charset=utf-8',
    '/robots.txt': 'text/plain; charset=utf-8',
  };
  for (const [routePath, contentType] of Object.entries(rootStaticFiles)) {
    const fileName = routePath.slice(1);
    app.get(routePath, (_req, res, next) => {
      const candidates = [
        path.resolve(__dirname, 'dist', fileName),
        path.resolve(__dirname, 'public', fileName),
      ];
      const existing = candidates.find((p) => fs.existsSync(p));
      if (!existing) {
        next();
        return;
      }
      res.setHeader('Content-Type', contentType);
      res.sendFile(existing);
    });
  }

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      '/assets',
      express.static(path.resolve(distPath, 'assets'), {
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(express.static(distPath, { maxAge: '1h' }));
    app.get(['/', '/index.html'], (_req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
    app.get('*', (_req, res) => {
      res.status(404).type('text/plain; charset=utf-8').send('Not found');
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`SNV Re-Class listening on http://localhost:${PORT}`);
  });
  // Allow up to 10 min per variant (+1 min buffer) before Node's HTTP server times out long-running external lookups
  httpServer.requestTimeout = MAX_VARIANT_EXTERNAL_MS + 60_000;
  httpServer.headersTimeout = Math.max(httpServer.headersTimeout, 65_000);
}

startServer();
