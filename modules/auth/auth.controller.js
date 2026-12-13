import { AUTH_COOKIE_NAME } from '../../middleware/authenticate.js';
import { sendSuccess } from '../../utils/response.js';
import * as authService from './auth.service.js';

function setSessionCookie(req, res, token) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${8 * 60 * 60}`,
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${AUTH_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function getSetupStatus(_req, res, next) {
  try {
    return sendSuccess(res, authService.getSetupStatus());
  } catch (err) {
    return next(err);
  }
}

export function setupPlatform(req, res, next) {
  try {
    const result = authService.setupInitialSuperAdmin(req.body, req.ip);
    setSessionCookie(req, res, result.token);
    return sendSuccess(res, result, 'Platform initialized successfully', 201);
  } catch (err) {
    return next(err);
  }
}

export function superAdminLogin(req, res, next) {
  try {
    const result = authService.loginSuperAdmin(req.body, req.ip);
    setSessionCookie(req, res, result.token);
    return sendSuccess(res, result, 'Signed in as Super Admin');
  } catch (err) {
    return next(err);
  }
}

export function firmLogin(req, res, next) {
  try {
    const result = authService.loginFirmUser(req.body, req.ip);
    setSessionCookie(req, res, result.token);
    return sendSuccess(res, result, 'Signed in successfully');
  } catch (err) {
    return next(err);
  }
}

export function getMe(req, res, next) {
  try {
    const result = authService.getAuthenticatedProfile(req.auth);
    return sendSuccess(res, result);
  } catch (err) {
    return next(err);
  }
}

export function changePassword(req, res, next) {
  try {
    const result = authService.changePassword(req.auth, req.body, req.ip);
    return sendSuccess(res, result, 'Password updated successfully');
  } catch (err) {
    return next(err);
  }
}

export function logout(req, res, next) {
  try {
    const result = authService.logoutSession(req.auth, req.ip);
    clearSessionCookie(req, res);
    return sendSuccess(res, result, 'Signed out successfully');
  } catch (err) {
    return next(err);
  }
}
