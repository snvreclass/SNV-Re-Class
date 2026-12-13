const SESSION_STORAGE_KEY = 'snv_reclass_session_id_v1';
const SESSION_CREATED_KEY = 'snv_reclass_session_created_v1';

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
}

/**
 * Returns a persistent per-browser session identifier stored in localStorage.
 * Combined server-side with the caller's normalized IP address (SHA-256) so
 * cached results persist across reloads for >= 24h within the same session+IP
 * without any possibility of cross-IP leakage.
 */
export function getOrCreateClientSessionId(): string {
  try {
    const existing = localStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) {
      if (!localStorage.getItem(SESSION_CREATED_KEY)) {
        localStorage.setItem(SESSION_CREATED_KEY, String(Date.now()));
      }
      return existing;
    }
    const created = generateSessionId();
    localStorage.setItem(SESSION_STORAGE_KEY, created);
    localStorage.setItem(SESSION_CREATED_KEY, String(Date.now()));
    return created;
  } catch {
    return generateSessionId();
  }
}

export function getClientSessionHeaders(): Record<string, string> {
  return {
    'X-Session-Id': getOrCreateClientSessionId(),
  };
}
