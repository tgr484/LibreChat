const http = require('http');
const https = require('https');
const express = require('express');
const jwt = require('jsonwebtoken');
const { logger } = require('@librechat/data-schemas');
const { getAppConfig } = require('~/server/services/Config');
const { requireJwtAuth, checkBan } = require('~/server/middleware');

/** Browser-facing prefix of the proxied AvanceReportService (АО-1) SPA. */
const AVANCE_PATH_PREFIX = '/avance-app';
const AVANCE_COOKIE_NAME = 'lc_avance_proxy';
const AVANCE_AUDIENCE = 'avance-proxy';
const AVANCE_SESSION_TTL = '8h';
const AVANCE_SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;
/** Long enough for ZIP downloads and document uploads through the proxy. */
const UPSTREAM_TIMEOUT_MS = 300000;

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const sessionCookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: AVANCE_PATH_PREFIX,
  maxAge: AVANCE_SESSION_MAX_AGE_MS,
};

const router = express.Router();

/**
 * Bootstrap for the `/avance-app` iframe: issues the scoped proxy cookie for
 * the authenticated LibreChat user. The client calls this (Bearer) before
 * rendering the iframe; the proxy then trusts only this cookie.
 * @route GET /api/avance/session
 */
router.get('/session', requireJwtAuth, checkBan, (req, res) => {
  const userId = req.user?.id ?? req.user?._id?.toString?.();
  if (!userId) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const token = jwt.sign({ sub: userId, aud: AVANCE_AUDIENCE }, process.env.JWT_SECRET, {
    expiresIn: AVANCE_SESSION_TTL,
  });
  res.cookie(AVANCE_COOKIE_NAME, token, sessionCookieOptions);
  return res.status(200).json({ ok: true });
});

const warnedMessages = new Set();

/** Config resolves per call; an unchanged misconfiguration must not spam the log. */
function warnOnce(message) {
  if (!warnedMessages.has(message)) {
    warnedMessages.add(message);
    logger.warn(`[avance] ${message}`);
  }
}

let cachedUpstream;

/**
 * Resolves the upstream target from the `avance` custom-config block. The
 * address is config-only — never derived from the request (no SSRF).
 * @returns {Promise<{transport: typeof http | typeof https, host: string, port: number} | undefined>}
 */
async function resolveUpstream() {
  let avance;
  try {
    const appConfig = await getAppConfig({ baseOnly: true });
    avance = appConfig?.avance;
  } catch (err) {
    logger.error('[avance] Failed to load custom config:', err);
    return undefined;
  }
  if (!avance || avance.enabled !== true || !avance.baseURL) {
    return undefined;
  }
  const publicOrigin = avance.publicOrigin;
  if (
    cachedUpstream &&
    cachedUpstream.baseURL === avance.baseURL &&
    cachedUpstream.publicOrigin === publicOrigin
  ) {
    return cachedUpstream.target;
  }

  let url;
  try {
    url = new URL(avance.baseURL);
  } catch {
    warnOnce(`avance.baseURL is not a valid URL: ${avance.baseURL}`);
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    warnOnce(`avance.baseURL must be http(s), got ${url.protocol}`);
    return undefined;
  }
  if (url.username || url.password) {
    warnOnce('avance.baseURL must not carry credentials');
    return undefined;
  }

  const target = {
    transport: url.protocol === 'https:' ? https : http,
    host: url.hostname,
    port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
    publicOrigin: avance.publicOrigin || undefined,
  };
  cachedUpstream = { baseURL: avance.baseURL, publicOrigin, target };
  return target;
}

/**
 * ao1 ships `Content-Security-Policy: ... frame-ancestors 'none'`, which would
 * block the SPA even in this same-origin iframe. Swap only that directive to
 * `'self'` (the proxy serves ao1 under the LibreChat origin) and leave the rest
 * of the policy untouched.
 * @param {string} csp
 * @returns {string}
 */
function relaxFrameAncestors(csp) {
  const directives = csp.split(';');
  let changed = false;
  const out = directives.map((directive) => {
    if (/^\s*frame-ancestors\b/i.test(directive)) {
      changed = true;
      return " frame-ancestors 'self'";
    }
    return directive;
  });
  return changed ? out.join(';') : csp;
}

/**
 * Transparent streaming proxy for `/avance-app/*` → the ao1 container, built
 * on Node's `http` module (no extra dependency). Streams both directions
 * unbuffered (multipart uploads, binary ZIP downloads).
 *
 * Mount BEFORE the global `express.json()/urlencoded()` body parsers so the
 * request body is never consumed, and after `cookieParser()` so `req.cookies`
 * is available. The `/avance-app` prefix is stripped before forwarding, so the
 * upstream sees `/`, `/static/...`, `/api/...`, `/report/<id>`.
 *
 * Identity: the verified cookie's `sub` is injected as `X-Authenticated-User`
 * (the same value LibreChat substitutes for `{{LIBRECHAT_USER_ID}}` in MCP);
 * inbound `x-authenticated-user`/`x-avance-*` headers are stripped (anti-spoof).
 */
function createAvanceProxyMiddleware() {
  return async function avanceProxy(req, res, next) {
    if (req.path !== AVANCE_PATH_PREFIX && !req.path.startsWith(`${AVANCE_PATH_PREFIX}/`)) {
      return next();
    }

    let userId;
    try {
      const token = req.cookies?.[AVANCE_COOKIE_NAME];
      if (!token) {
        throw new Error('missing session cookie');
      }
      const payload = jwt.verify(token, process.env.JWT_SECRET, { audience: AVANCE_AUDIENCE });
      userId = payload.sub;
    } catch {
      return res.status(401).json({ error: 'unauthorized' });
    }

    const upstream = await resolveUpstream();
    if (!upstream) {
      return res.status(404).json({ error: 'not_found' });
    }

    let upstreamPath = req.url;
    if (upstreamPath === AVANCE_PATH_PREFIX) {
      upstreamPath = '/';
    } else if (upstreamPath.startsWith(`${AVANCE_PATH_PREFIX}/`)) {
      upstreamPath = upstreamPath.slice(AVANCE_PATH_PREFIX.length);
    }

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      const lower = name.toLowerCase();
      if (
        HOP_BY_HOP_HEADERS.has(lower) ||
        lower === 'x-authenticated-user' ||
        lower.startsWith('x-avance-')
      ) {
        continue;
      }
      headers[name] = value;
    }
    headers['x-authenticated-user'] = userId;
    headers.host = `${upstream.host}:${upstream.port}`;
    /** ao1's CSRF guard matches Origin against its PUBLIC_BASE_URL origin; when
     *  configured, present that origin so writes pass however LibreChat is reached. */
    if (upstream.publicOrigin) {
      headers.origin = upstream.publicOrigin;
      headers.referer = `${upstream.publicOrigin}${upstreamPath}`;
    }

    const proxyReq = upstream.transport.request(
      {
        host: upstream.host,
        port: upstream.port,
        path: upstreamPath,
        method: req.method,
        headers,
        timeout: UPSTREAM_TIMEOUT_MS,
      },
      (proxyRes) => {
        const responseHeaders = {};
        for (const [name, value] of Object.entries(proxyRes.headers)) {
          const lower = name.toLowerCase();
          if (HOP_BY_HOP_HEADERS.has(lower)) {
            continue;
          }
          // The SPA is embedded same-origin through this proxy, so framing must
          // not be blocked by the upstream's own clickjacking headers.
          if (lower === 'x-frame-options') {
            continue;
          }
          if (lower === 'content-security-policy' && typeof value === 'string') {
            responseHeaders[name] = relaxFrameAncestors(value);
            continue;
          }
          responseHeaders[name] = value;
        }
        res.writeHead(proxyRes.statusCode ?? 502, responseHeaders);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error(`upstream timed out after ${UPSTREAM_TIMEOUT_MS}ms`));
    });
    proxyReq.on('error', (err) => {
      logger.warn(`[avance] upstream error for ${req.method} ${upstreamPath}: ${err.message}`);
      if (!res.headersSent) {
        return res.status(502).json({ error: 'bad_gateway' });
      }
      res.destroy(err);
    });

    /** Client aborted (iframe reload/closed tab) — drop the upstream socket. */
    res.on('close', () => {
      if (!res.writableEnded && !proxyReq.destroyed) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  };
}

module.exports = router;
module.exports.createAvanceProxyMiddleware = createAvanceProxyMiddleware;
module.exports.AVANCE_PATH_PREFIX = AVANCE_PATH_PREFIX;
module.exports.AVANCE_COOKIE_NAME = AVANCE_COOKIE_NAME;
