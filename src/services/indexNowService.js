const INDEXNOW_KEY_RE = /^[A-Za-z0-9-]{8,128}$/;

export function normalizeIndexNowKey(raw) {
  const s = String(raw || '').trim();
  return INDEXNOW_KEY_RE.test(s) ? s : '';
}

export function buildIndexNowPayload({ baseUrl, key, urlList = [] }) {
  const safeKey = normalizeIndexNowKey(key);
  if (!safeKey) return null;
  const origin = String(baseUrl || 'https://vrap.mpro.site').replace(/\/+$/, '');
  const u = new URL(origin);
  const normalizedUrls = (Array.isArray(urlList) ? urlList : [])
    .map((item) => {
      const s = String(item || '').trim();
      if (!s) return '';
      if (s.startsWith('http://') || s.startsWith('https://')) {
        try {
          const parsed = new URL(s);
          return parsed.host === u.host ? parsed.href : '';
        } catch {
          return '';
        }
      }
      return `${origin}${s.startsWith('/') ? s : `/${s}`}`;
    })
    .filter(Boolean);
  if (!normalizedUrls.length) return null;

  return {
    host: u.host,
    key: safeKey,
    keyLocation: `${origin}/${safeKey}.txt`,
    urlList: [...new Set(normalizedUrls)],
  };
}

export async function pingIndexNow({
  baseUrl = 'https://vrap.mpro.site',
  key,
  urls = [],
  fetchImpl = globalThis.fetch,
}) {
  const payload = buildIndexNowPayload({ baseUrl, key, urlList: urls });
  if (!payload) return { ok: false, reason: 'invalid_key_or_empty_urls', status: 0 };
  if (typeof fetchImpl !== 'function') return { ok: false, reason: 'fetch_unavailable', status: 0 };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetchImpl('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      submitted: payload.urlList.length,
    };
  } catch (err) {
    return { ok: false, status: 0, reason: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}
