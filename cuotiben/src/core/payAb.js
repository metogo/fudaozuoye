import { apiBase, tutorHome } from './host.js';

const AB_STORAGE_KEY = 'fdzy-pay-ab-v1';

export function resolveNotebookAbVariant() {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = (params.get('pay_ab') || '').trim().toLowerCase();
    if (raw === '1' || raw === 'pay' || raw === 'b') {
      sessionStorage.setItem(AB_STORAGE_KEY, 'pay');
      return 'pay';
    }
    if (raw === '0' || raw === 'legacy' || raw === 'a') {
      sessionStorage.setItem(AB_STORAGE_KEY, 'legacy');
      return 'legacy';
    }
    const stored = (sessionStorage.getItem(AB_STORAGE_KEY) || '').trim().toLowerCase();
    if (stored === 'legacy') return 'legacy';
    if (stored === 'pay') return 'pay';
  } catch {
    // Ignore storage errors
  }
  return 'pay';
}

export function isWechatEnv() {
  return typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent || '');
}

export function withAbQuery(url, variant, extraParams = {}) {
  const [base, hash = ''] = url.split('#', 2);
  const [path, query = ''] = base.split('?', 2);
  const params = new URLSearchParams(query);
  if (variant === 'legacy') params.set('pay_ab', '0');
  else params.delete('pay_ab');
  for (const [k, v] of Object.entries(extraParams)) {
    if (v) params.set(k, v);
  }
  const qs = params.toString();
  return `${path}${qs ? '?' + qs : ''}${hash ? '#' + hash : ''}`;
}

export function tutorHomeUrl(variant) {
  return withAbQuery(tutorHome, variant);
}

export function tutorPaywallUrl() {
  return withAbQuery(tutorHome, 'pay', { pay_resume: 'paywall' });
}

export function wechatLoginUrl(action = 'none') {
  const params = new URLSearchParams({ ab: 'pay', source: 'notebook' });
  if (action && action !== 'none') params.set('action', action);
  return `${apiBase}/auth/wechat/start?${params.toString()}`;
}

export async function fetchAuthMe() {
  try {
    const res = await fetch(`${apiBase}/auth/me?_t=${Date.now()}`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
