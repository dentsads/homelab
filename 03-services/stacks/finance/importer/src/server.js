'use strict';

const path = require('node:path');
const Fastify = require('fastify');
const cookie = require('@fastify/cookie');
const formbody = require('@fastify/formbody');
const multipart = require('@fastify/multipart');
const fastifyStatic = require('@fastify/static');

const { APP_ROOT } = require('./config');
const { createSession, verifySession, verifyLogin, createLoginLimiter } = require('./auth');
const { parseUploadedFiles, buildPreview, importFiles, resolveFileAccount } = require('./import-service');
const { safeEqual } = require('./util');

const SESSION_COOKIE = 'budget_import_session';

function createPreviewStore(ttlMs, logger) {
  const store = new Map();
  const MAX_ENTRIES = 20;

  function prune() {
    const now = Date.now();
    for (const [key, value] of store) {
      if (now - value.createdAt > ttlMs) store.delete(key);
    }
    while (store.size >= MAX_ENTRIES) {
      const oldest = store.keys().next().value;
      if (!oldest) break;
      store.delete(oldest);
    }
  }

  const timer = setInterval(prune, 5 * 60 * 1000);
  timer.unref?.();

  return {
    set(id, value) {
      prune();
      store.set(id, value);
    },
    get(id) {
      prune();
      const entry = store.get(id);
      if (!entry) return null;
      if (Date.now() - entry.createdAt > ttlMs) {
        store.delete(id);
        return null;
      }
      return entry;
    },
    delete(id) {
      store.delete(id);
    },
    close() {
      clearInterval(timer);
      store.clear();
    },
    logger,
  };
}

function publicPreview(preview) {
  return {
    accounts: preview.accounts,
    files: preview.files.map(({ newRows, ...rest }) => rest),
  };
}

async function buildServer({ config, db, actual, logger }) {
  const app = Fastify({
    logger: false,
    trustProxy: true,
    bodyLimit: 1024 * 1024,
    requestTimeout: 120_000,
  });

  const limiter = createLoginLimiter();
  const previews = createPreviewStore(config.previewTtlMs, logger);
  let importInProgress = false;

  await app.register(cookie);
  await app.register(formbody);
  await app.register(multipart, {
    limits: {
      fileSize: config.maxUploadBytes,
      files: config.maxUploadFiles,
      fields: 10,
      parts: config.maxUploadFiles + 10,
    },
  });
  await app.register(fastifyStatic, {
    root: path.join(APP_ROOT, 'public'),
    prefix: '/',
    index: ['index.html'],
    dotfiles: 'deny',
    serveDotFiles: false,
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'",
    );
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  function getSession(req) {
    return verifySession(config, req.cookies?.[SESSION_COOKIE]);
  }

  async function requireAuth(req, reply) {
    const session = getSession(req);
    if (!session) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const token = req.headers['x-csrf-token'];
      if (!token || !safeEqual(token, session.csrf)) {
        return reply.code(403).send({ error: 'invalid_csrf' });
      }
    }
    req.session = session;
    return undefined;
  }

  app.get('/healthz', async () => {
    const status = actual.status();
    return {
      ok: true,
      actual: { ready: status.ready },
      db: db.stats(),
    };
  });

  app.get('/api/session', async (req) => {
    const session = getSession(req);
    if (!session) return { authenticated: false };
    return { authenticated: true, csrf: session.csrf, expiresAt: session.exp };
  });

  app.post('/api/login', async (req, reply) => {
    const ip = req.ip || 'unknown';
    if (!limiter.allowed(ip)) {
      return reply.code(429).send({ error: 'too_many_attempts' });
    }

    const password = req.body && req.body.password;
    if (!password || !verifyLogin(config, password)) {
      limiter.fail(ip);
      return reply.code(401).send({ error: 'invalid_password' });
    }

    limiter.succeed(ip);
    const session = createSession(config);
    reply.setCookie(SESSION_COOKIE, session.token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: config.cookieSecure,
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    return { ok: true, csrf: session.csrf, expiresAt: session.exp };
  });

  app.post('/api/logout', { preHandler: requireAuth }, async (req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/accounts', { preHandler: requireAuth }, async () => {
    try {
      await actual.sync();
    } catch (err) {
      logger.warn('Account refresh sync failed', { error: err.message });
    }
    const accounts = await actual.getAccounts(true);
    return {
      accounts: accounts
        .filter((account) => !account.closed)
        .map((account) => ({ id: account.id, name: account.name })),
    };
  });

  app.get('/api/history', { preHandler: requireAuth }, async (req) => {
    const requested = Number(req.query.limit);
    const limit = Number.isFinite(requested)
      ? Math.min(Math.max(Math.trunc(requested), 1), 200)
      : 50;
    return { history: db.getHistory(limit) };
  });

  app.post('/api/preview', { preHandler: requireAuth }, async (req, reply) => {
    const uploaded = [];
    let totalBytes = 0;
    try {
      for await (const part of req.parts()) {
        if (part.type !== 'file') continue;
        if (!part.filename) {
          part.file.resume();
          continue;
        }
        const buffer = await part.toBuffer();
        if (part.file.truncated) {
          return reply.code(413).send({ error: 'file_too_large' });
        }
        totalBytes += buffer.length;
        if (totalBytes > config.maxTotalUploadBytes) {
          return reply.code(413).send({ error: 'upload_limit_exceeded' });
        }
        uploaded.push({ fileName: part.filename, buffer });
      }
    } catch (err) {
      if (err.code === 'FST_REQ_FILE_TOO_LARGE' || err.code === 'FST_FILES_LIMIT') {
        return reply.code(413).send({ error: 'upload_limit_exceeded' });
      }
      throw err;
    }

    if (!uploaded.length) {
      return reply.code(400).send({ error: 'no_files' });
    }

    const files = parseUploadedFiles(uploaded, config.profile, config.security.hmacPepper);
    for (const file of files) {
      if (!file.error) file.accountId = resolveFileAccount(file, db);
    }

    let preview;
    try {
      preview = await buildPreview({
        files,
        db,
        actual,
        pepper: config.security.hmacPepper,
        profile: config.profile,
      });
    } catch (err) {
      logger.warn('Preview failed', { error: err.message });
      return reply.code(503).send({ error: 'actual_unavailable', detail: err.message });
    }

    const previewId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    previews.set(previewId, { createdAt: Date.now(), files });

    logger.info('Previewed upload', {
      previewId,
      files: files.length,
      newRows: preview.files.reduce((sum, file) => sum + (file.newCount || 0), 0),
    });

    return { previewId, ...publicPreview(preview) };
  });

  app.post('/api/preview/remap', { preHandler: requireAuth }, async (req, reply) => {
    const { previewId, mappings } = req.body || {};
    const entry = previews.get(previewId);
    if (!entry) return reply.code(404).send({ error: 'preview_expired' });

    if (mappings && typeof mappings === 'object') {
      for (const [ibanFp, accountId] of Object.entries(mappings)) {
        if (ibanFp && accountId) db.setAccountMap(ibanFp, accountId);
      }
    }

    for (const file of entry.files) {
      if (file.error) continue;
      const mapped = mappings && file.ibanFp ? mappings[file.ibanFp] : null;
      file.accountId = mapped || file.accountId || resolveFileAccount(file, db);
    }

    let preview;
    try {
      preview = await buildPreview({
        files: entry.files,
        db,
        actual,
        pepper: config.security.hmacPepper,
        profile: config.profile,
      });
    } catch (err) {
      logger.warn('Remap preview failed', { error: err.message });
      return reply.code(503).send({ error: 'actual_unavailable', detail: err.message });
    }

    return { previewId, ...publicPreview(preview) };
  });

  app.post('/api/import', { preHandler: requireAuth }, async (req, reply) => {
    if (importInProgress) {
      return reply.code(409).send({ error: 'import_in_progress' });
    }

    const { previewId, mappings } = req.body || {};
    const entry = previews.get(previewId);
    if (!entry) return reply.code(404).send({ error: 'preview_expired' });

    importInProgress = true;
    try {
      const result = await importFiles({
        files: entry.files,
        db,
        actual,
        pepper: config.security.hmacPepper,
        profile: config.profile,
        mappings: mappings && typeof mappings === 'object' ? mappings : undefined,
      });
      previews.delete(previewId);
      logger.info('Import completed', {
        previewId,
        results: result.results.map((item) => ({
          fileId: item.fileId,
          status: item.status,
          added: item.added,
          alreadyPresent: item.alreadyPresent,
          error: item.error ? 'error' : undefined,
        })),
      });
      return result;
    } catch (err) {
      logger.error('Import failed', { error: err.message });
      return reply.code(503).send({ error: 'import_failed', detail: err.message });
    } finally {
      importInProgress = false;
    }
  });

  app.setErrorHandler((err, req, reply) => {
    const status = Number(err.statusCode) || 500;
    if (status >= 500) {
      logger.error('Request failed', {
        method: req.method,
        url: req.url,
        error: err.message,
      });
    }
    if (reply.sent) return;
    if (status === 403) {
      return reply.code(404).send({ error: 'not_found' });
    }
    if (status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'bad_request' });
    }
    return reply.code(500).send({ error: 'internal_error' });
  });

  app.addHook('onClose', async () => {
    previews.close();
  });

  return app;
}

module.exports = { buildServer };
