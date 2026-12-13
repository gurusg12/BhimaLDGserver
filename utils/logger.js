const SENSITIVE_KEYS = new Set([
  'password',
  'currentPassword',
  'newPassword',
  'password_hash',
  'token',
  'authorization',
  'jwt',
  'secret',
  'cookie',
]);

export function redactSensitive(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase()) || key.toLowerCase().includes('password') || key.toLowerCase().includes('secret')) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitive(val);
      }
    }
    return out;
  }
  return value;
}

export const logger = {
  info(message, meta) {
    if (process.env.NODE_ENV === 'test') return;
    console.log(`[INFO] ${new Date().toISOString()} ${message}`, meta ? JSON.stringify(redactSensitive(meta)) : '');
  },
  warn(message, meta) {
    if (process.env.NODE_ENV === 'test') return;
    console.warn(`[WARN] ${new Date().toISOString()} ${message}`, meta ? JSON.stringify(redactSensitive(meta)) : '');
  },
  error(message, meta) {
    console.error(`[ERROR] ${new Date().toISOString()} ${message}`, meta ? JSON.stringify(redactSensitive(meta)) : '');
  },
};
