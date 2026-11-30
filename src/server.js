import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase } from './db/schema.js';
import { createApiRouter } from './routes/api.js';
import { createPagesRouter, createDiscoveryRouter } from './routes/pages.js';
import { createMcpHttpRouter } from './mcp/server.js';
import { emergencyMiddleware } from './services/emergencyService.js';
import { createContactBurstLimiter, createRateLimiter } from './services/formSpamShield.js';
import { getPublicTrackingConfig, getTrackingCspOrigins } from './services/trackingConfig.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

/**
 * Build the hardened Express application for VRAP Transit.
 */
export function createApp(db, opts = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const trackingConfig = opts.trackingConfig || getPublicTrackingConfig(opts.env || process.env);
  const trackingCsp = getTrackingCspOrigins(trackingConfig);

  app.use(
    helmet({
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", ...trackingCsp.scriptSrc],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https://tiles.openfreemap.org', 'https://www.vrap.lt', ...trackingCsp.imgSrc],
          connectSrc: ["'self'", 'https://tiles.openfreemap.org', 'https://get.data.gov.lt', ...trackingCsp.connectSrc],
          workerSrc: ["'self'", 'blob:'],
          mediaSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );

  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    next();
  });

  app.use(compression());

  // Mount MCP 2.0 before global body-parser & emergencyMiddleware so Host/Origin checks run pre-parse
  // and set_emergency_mode remains reachable during readonly/maintenance recovery.
  app.use('/mcp', createMcpHttpRouter(db, opts));

  app.use(express.json({ limit: '512kb' }));

  const staticOpts = { maxAge: '7d', dotfiles: 'ignore', index: false };
  const crossOriginStaticHeaders = (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Access-Control-Allow-Origin', '*');
    next();
  };
  app.use('/assets', crossOriginStaticHeaders, express.static(path.join(PUBLIC_DIR, 'assets'), staticOpts));
  app.use('/vendor', express.static(path.join(PUBLIC_DIR, 'vendor'), staticOpts));
  app.use('/media', crossOriginStaticHeaders, express.static(path.join(PUBLIC_DIR, 'media'), staticOpts));
  // CSS/JS: the HTML links them as ?v=<content hash> (see views/layout.js assetUrl). A hashed URL can never
  // change content, so it is immutable; a bare URL (old cached HTML, bookmarks) must always revalidate so a
  // phone can never keep stale styling for days again.
  const versionedAssetCache = express.static(path.join(PUBLIC_DIR, 'css'), { ...staticOpts, maxAge: '365d', immutable: true });
  const versionedJsCache = express.static(path.join(PUBLIC_DIR, 'js'), { ...staticOpts, maxAge: '365d', immutable: true });
  const revalidateCss = express.static(path.join(PUBLIC_DIR, 'css'), { ...staticOpts, maxAge: 0, cacheControl: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') });
  const revalidateJs = express.static(path.join(PUBLIC_DIR, 'js'), { ...staticOpts, maxAge: 0, cacheControl: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') });
  const isVersionedAsset = (req) => /^[0-9a-f]{6,64}$/i.test(String(req.query.v || ''));
  app.use('/css', (req, res, next) => (isVersionedAsset(req) ? versionedAssetCache : revalidateCss)(req, res, next));
  app.use('/js', (req, res, next) => (isVersionedAsset(req) ? versionedJsCache : revalidateJs)(req, res, next));
  app.get('/sw.js', (_req, res) => {
    return res.sendFile('sw.js', {
      root: PUBLIC_DIR,
      cacheControl: false,
      dotfiles: 'ignore',
      headers: {
        'Cache-Control': 'no-cache',
        'Service-Worker-Allowed': '/',
      },
    });
  });
  app.get('/offline.html', (_req, res) => {
    return res.sendFile('offline.html', {
      root: PUBLIC_DIR,
      cacheControl: false,
      dotfiles: 'ignore',
      headers: {
        'Cache-Control': 'no-cache',
      },
    });
  });

  app.use(emergencyMiddleware(db));

  const sharedLostFoundLimiter = opts.lostFoundLimiter || createRateLimiter(opts.lostFoundRateLimit || { windowMs: 600_000, max: 15 });
  const sharedContactLimiter = opts.contactLimiter || createContactBurstLimiter(opts.contactRateLimit || { windowMs: 3_600_000, max: 3 });
  const routeOpts = {
    ...opts,
    trackingConfig,
    lostFoundLimiter: sharedLostFoundLimiter,
    contactLimiter: sharedContactLimiter,
  };

  app.use('/api', createApiRouter(db, routeOpts));
  app.use('/', createDiscoveryRouter(db, routeOpts));
  app.use('/', createPagesRouter(db, routeOpts));

  // Clean 404 handler (no path reflection or stack traces)
  app.use((req, res) => {
    const wantsJson =
      req.path.startsWith('/api') ||
      req.path.startsWith('/mcp') ||
      String(req.headers.accept || '').includes('application/json');
    if (wantsJson) {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    return res.status(404).type('text/plain; charset=utf-8').send('404 Not Found');
  });

  // Clean terminal error handler (never leaks stack traces)
  app.use((err, req, res, _next) => {
    const status =
      err?.status === 413 || err?.type === 'entity.too.large'
        ? 413
        : err?.status === 400 || err instanceof SyntaxError
          ? 400
          : Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
            ? err.statusCode
            : 500;

    if (status >= 500) {
      console.error('[vrap-server] unhandled error:', err?.message || err);
    }

    if (res.headersSent) {
      return res.end();
    }

    const wantsJson =
      req.path.startsWith('/api') ||
      req.path.startsWith('/mcp') ||
      String(req.headers.accept || '').includes('application/json');

    const errorCode =
      status === 413 ? 'payload_too_large' : status === 400 ? 'bad_request' : 'internal_error';

    if (wantsJson) {
      return res.status(status).json({ ok: false, error: errorCode });
    }
    return res.status(status).type('text/plain; charset=utf-8').send(`${status} ${errorCode}`);
  });

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number.parseInt(process.env.PORT || '8792', 10);
  const host = process.env.HOST || '127.0.0.1';
  const db = openDatabase(process.env.VRAP_DB_PATH);
  const app = createApp(db);

  const httpServer = app.listen(port, host, () => {
    console.log(`[vrap-transit] listening on http://${host}:${port}`);
  });

  const shutdown = () => {
    httpServer.close(() => {
      try {
        db.close();
      } catch {}
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
