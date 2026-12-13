import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { getMasterDb } from '../config/database.js';
import { unauthorized } from '../utils/errors.js';

export const AUTH_COOKIE_NAME = 'bimaledger_session';

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function isMutatingMethod(method) {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method).toUpperCase());
}

function verifyCsrfForCookieAuth(req) {
  const requestedWith = req.headers['x-requested-with'];
  if (requestedWith === 'XMLHttpRequest') {
    return true;
  }
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function authenticate(req, _res, next) {
  try {
    let token = null;
    let authSource = null;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
      authSource = 'bearer';
    } else {
      const cookies = parseCookies(req.headers.cookie);
      if (cookies[AUTH_COOKIE_NAME]) {
        token = cookies[AUTH_COOKIE_NAME];
        authSource = 'cookie';
      }
    }

    if (!token) {
      return next(unauthorized('Authentication token is required'));
    }

    if (authSource === 'cookie' && isMutatingMethod(req.method) && !verifyCsrfForCookieAuth(req)) {
      return next(unauthorized('CSRF validation failed for cookie-authenticated request'));
    }

    let payload;
    try {
      payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
    } catch {
      return next(unauthorized('Invalid or expired authentication token'));
    }

    if (!payload || !payload.sub || !payload.type || !payload.jti) {
      return next(unauthorized('Malformed authentication token'));
    }

    const masterDb = getMasterDb();
    const revoked = masterDb.prepare('SELECT jti FROM revoked_tokens WHERE jti = ?').get(payload.jti);
    if (revoked) {
      return next(unauthorized('Session has been logged out'));
    }

    req.auth = {
      type: payload.type,
      sub: Number(payload.sub),
      email: payload.email,
      role: payload.role,
      firmId: payload.type === 'tenant_user' ? Number(payload.firmId) : null,
      jti: payload.jti,
      exp: payload.exp,
    };

    return next();
  } catch (err) {
    return next(err);
  }
}
