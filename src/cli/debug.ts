import pc from 'picocolors';

let _enabled: boolean | undefined;

function isEnabled(): boolean {
  if (_enabled !== undefined) return _enabled;
  const raw = (process.env.LOCIN_DEBUG ?? '').trim().toLowerCase();
  _enabled = raw === '1' || raw === 'true' || raw === 'yes';
  return _enabled;
}

export function enableDebug(force = true) {
  _enabled = force;
}

export function isDebugEnabled(): boolean {
  return isEnabled();
}

/**
 * Stderr-only structured debug log. Always safe to call: silent unless
 * LOCIN_DEBUG=1 (or enableDebug() was invoked). Goes to stderr so it never
 * pollutes JSON stdout output.
 *
 * Convention: scope is a short tag like "deep-scan" or "entitlement" so
 * filtering with `grep` is easy.
 */
export function debugLog(scope: string, message: string, meta?: Record<string, unknown>) {
  if (!isEnabled()) return;
  const ts = new Date().toISOString();
  const tag = pc.dim(`[${ts}] [${scope}]`);
  const body = meta ? `${message} ${safeStringify(meta)}` : message;
  process.stderr.write(`${tag} ${body}\n`);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, (_key, val) =>
      typeof val === 'string' && val.length > 200 ? `${val.slice(0, 200)}…` : val,
    );
  } catch {
    return String(value);
  }
}
