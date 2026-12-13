import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import type { GenomeBuild, InputMode } from './src/types.ts';
import { annotateVariant } from './server/bioinformatics.ts';
import {
  getScopedVariantCache,
  pruneStaleScopeFiles,
  resolveCacheScopeId,
} from './server/cache.ts';
import { R_INSTALL_PACKAGES_SCRIPT, R_SHINY_APP_SCRIPT } from './server/rScriptTemplate.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GENE_REGEX = /^[A-Za-z0-9\-_@.]{1,32}$/;
const HGVS_REGEX = /^[A-Za-z0-9._:+\-*?>()=\u2212\u2013\u2014\s]{1,120}$/;
const TRANSCRIPT_REGEX = /^[A-Za-z0-9._-]{0,40}$/;
const PROTEIN_REGEX = /^[A-Za-z0-9._:+\-*?=()\s]{0,80}$/;
const NCBI_API_KEY_REGEX = /^[A-Za-z0-9_-]{8,80}$/;

const CHROM_REGEX = /^(?:chr)?(?:[1-9]|1[0-9]|2[0-2]|X|Y|M|MT)$/i;
const POS_REGEX = /^\d{1,10}$/;
const ALLELE_REGEX = /^[ACGTNacgtn]{1,200}$/;
const CLINVAR_ID_REGEX = /^(?:(?:VCV)?0*\d{1,12}(?:\.\d{1,4})?|https?:\/\/[^\s]*clinvar\/variation\/\d+\/?)$/i;

function getRequestCacheScopeId(req: express.Request): string {
  const xff = req.header('x-forwarded-for');
  const rawIp = xff ? xff.split(',')[0].trim() : req.ip || req.socket.remoteAddress || '';
  const sessionHeader = req.header('x-session-id');
  return resolveCacheScopeId(rawIp, sessionHeader);
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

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
      };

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
        res.status(400).json({ error: 'Formato de NCBI API Key inválido.' });
        return;
      }

      const delayMs = useNcbiApiKey
        ? 120
        : typeof body.delayMs === 'number' && Number.isFinite(body.delayMs)
          ? Math.max(350, Math.min(body.delayMs, 5000))
          : 450;

      if (mode === '1col_clinvar') {
        if (!clinvarId || !CLINVAR_ID_REGEX.test(clinvarId)) {
          res.status(400).json({ error: 'ClinVar ID inválido o vacío (usa Variation ID numérico o VCV...).' });
          return;
        }
      } else if (mode === '4col_genomic') {
        if (!chrom || !CHROM_REGEX.test(chrom)) {
          res.status(400).json({ error: 'Cromosoma inválido (usa 1-22, X, Y o MT).' });
          return;
        }
        if (!pos || !POS_REGEX.test(pos) || Number.parseInt(pos, 10) <= 0) {
          res.status(400).json({ error: 'Posición genómica inválida (debe ser un entero positivo).' });
          return;
        }
        if (!ref || !ALLELE_REGEX.test(ref) || !alt || !ALLELE_REGEX.test(alt)) {
          res.status(400).json({ error: 'Alelos Ref/Alt inválidos (usa bases A/C/G/T).' });
          return;
        }
        if (ref.toUpperCase() === alt.toUpperCase()) {
          res.status(400).json({ error: 'Los alelos Ref y Alt no pueden ser idénticos.' });
          return;
        }
      } else {
        if (!gene || !GENE_REGEX.test(gene)) {
          res.status(400).json({ error: 'Símbolo de gen HGNC inválido o vacío.' });
          return;
        }
        if (!hgvs || !HGVS_REGEX.test(hgvs)) {
          res.status(400).json({ error: 'Notación HGVS.c inválida o vacía.' });
          return;
        }
        if (transcript && !TRANSCRIPT_REGEX.test(transcript)) {
          res.status(400).json({ error: 'Identificador de tránscrito inválido.' });
          return;
        }
        if (proteinChange && !PROTEIN_REGEX.test(proteinChange)) {
          res.status(400).json({ error: 'Notación de cambio proteico HGVS.p inválida.' });
          return;
        }
      }

      const cacheScopeId = getRequestCacheScopeId(req);

      const result = await annotateVariant({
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

      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error interno al consultar ClinVar/Franklin.';
      res.status(500).json({ error: message });
    }
  });

  // Inspect caller's isolated IP + session cache (24h persistent)
  app.get('/api/cache', (req, res) => {
    const cache = getScopedVariantCache(getRequestCacheScopeId(req));
    res.json(cache.getStats());
  });

  // Delete single entry from caller's isolated cache
  app.delete('/api/cache/entry', (req, res) => {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (!key || key.length > 200) {
      res.status(400).json({ error: 'Clave de caché inválida.' });
      return;
    }
    const cache = getScopedVariantCache(getRequestCacheScopeId(req));
    const deleted = cache.delete(key);
    res.json({ deleted, stats: cache.getStats() });
  });

  // Clear caller's isolated cache only
  app.delete('/api/cache', (req, res) => {
    const cache = getScopedVariantCache(getRequestCacheScopeId(req));
    cache.clear();
    res.json({ cleared: true, stats: cache.getStats() });
  });

  // Return downloadable R Shiny scripts
  app.get('/api/r-script', (_req, res) => {
    res.json({
      appR: R_SHINY_APP_SCRIPT,
      installR: R_INSTALL_PACKAGES_SCRIPT,
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClinVar Germline Re-Mapper listening on http://localhost:${PORT}`);
  });
}

startServer();
