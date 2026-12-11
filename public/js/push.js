import * as api from './api.js';

const DISMISS_KEY = 'fajr_push_prompt_dismissed_until';
const SYNC_KEY = 'fajr_push_synced_ep';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function isIos() {
  const ua = navigator.userAgent || '';
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

export function isPushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function isPromptDismissed() {
  try {
    const until = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return Date.now() < until;
  } catch { return false; }
}

export function dismissPrompt(days = 7) {
  try { localStorage.setItem(DISMISS_KEY, String(Date.now() + days * 86400 * 1000)); } catch { /* */ }
}

async function getRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  let reg = await navigator.serviceWorker.getRegistration();
  if (!reg) {
    try { reg = await navigator.serviceWorker.register('/sw.js'); } catch { return null; }
  }
  try {
    return await navigator.serviceWorker.ready;
  } catch {
    return reg;
  }
}

/**
 * يفحص حالة إشعارات الجوال على هذا الجهاز، وإن كان الجهاز مشتركًا مسبقًا
 * يتأكد من تزامن اشتراكه مع السيرفر بصمت.
 */
export async function getPushState() {
  if (isIos() && !isStandalone()) {
    return { status: 'ios_install_needed' };
  }
  if (!isPushSupported()) {
    return { status: 'unsupported' };
  }
  if (Notification.permission === 'denied') {
    return { status: 'denied' };
  }
  const reg = await getRegistration();
  if (!reg?.pushManager) return { status: 'unsupported' };

  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    // مزامنة الاشتراك مع السيرفر مرة واحدة في الجلسة لضمان ربطه بالحساب الحالي
    try {
      if (sessionStorage.getItem(SYNC_KEY) !== sub.endpoint) {
        await api.post('/me/push/subscribe', { subscription: sub.toJSON() });
        sessionStorage.setItem(SYNC_KEY, sub.endpoint);
      }
    } catch { /* صامت */ }
    return { status: 'subscribed', subscription: sub };
  }
  return { status: 'prompt' };
}

/** تفعيل إشعارات الجوال (يجب استدعاؤها من حدث نقر المستخدم) */
export async function subscribePush() {
  if (isIos() && !isStandalone()) {
    throw new Error('على الآيفون يجب أولًا إضافة الموقع إلى الشاشة الرئيسية من Safari ثم فتحه منها.');
  }
  if (!isPushSupported()) {
    throw new Error('المتصفح الحالي لا يدعم إشعارات الجوال.');
  }

  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error(perm === 'denied'
      ? 'تم حظر الإشعارات من المتصفح. يمكنك السماح بها من إعدادات الموقع في المتصفح.'
      : 'لم يتم منح إذن الإشعارات.');
  }

  const cfg = await api.get('/me/push/config');
  if (!cfg?.publicKey) throw new Error('خدمة الإشعارات غير مهيّأة حاليًا.');

  const reg = await getRegistration();
  if (!reg?.pushManager) throw new Error('تعذّر تجهيز عامل الخدمة للإشعارات.');

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
    });
  }

  await api.post('/me/push/subscribe', { subscription: sub.toJSON() });
  try { sessionStorage.setItem(SYNC_KEY, sub.endpoint); } catch { /* */ }
  return { ok: true, subscription: sub };
}

/** إيقاف إشعارات الجوال على هذا الجهاز */
export async function unsubscribePush() {
  const reg = await getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (sub) {
    try { await api.post('/me/push/unsubscribe', { endpoint: sub.endpoint }); } catch { /* */ }
    try { await sub.unsubscribe(); } catch { /* */ }
  }
  try { sessionStorage.removeItem(SYNC_KEY); } catch { /* */ }
  return { ok: true };
}

/** فك ربط هذا الجهاز من الخادم عند تسجيل الخروج (حماية خصوصية الأجهزة المشتركة) */
export async function detachPushOnLogout() {
  try {
    if (!isPushSupported()) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) await api.post('/me/push/unsubscribe', { endpoint: sub.endpoint });
    sessionStorage.removeItem(SYNC_KEY);
  } catch { /* صامت */ }
}
