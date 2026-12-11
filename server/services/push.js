const webpush = require('web-push');
const { C, getSetting } = require('../db');
const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = require('../config');
const { HttpError, nowIso, cleanText } = require('../util');

let cachedVapid = null;
let cachedDb = null;
let customSender = null;

/** للاختبارات الآلية فقط: استبدال دالة الإرسال الفعلية */
function setSenderForTests(fn) {
  customSender = typeof fn === 'function' ? fn : null;
}

/**
 * يجلب مفاتيح VAPID من متغيرات البيئة، وإن لم تكن مضبوطة يولّدها مرة واحدة
 * ويحفظها تلقائيًا في قاعدة البيانات (تعمل مباشرة على Vercel بدون إعداد يدوي).
 */
async function getVapidConfig() {
  if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
    return { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY, subject: VAPID_SUBJECT };
  }
  if (cachedVapid && cachedDb === C.db) return cachedVapid;

  const generated = webpush.generateVAPIDKeys();
  const doc = await C.settings.findOneAndUpdate(
    { _id: 'vapid_keys' },
    { $setOnInsert: { value: JSON.stringify(generated) } },
    { upsert: true, returnDocument: 'after' }
  );
  const parsed = JSON.parse(doc.value);
  cachedVapid = { publicKey: parsed.publicKey, privateKey: parsed.privateKey, subject: VAPID_SUBJECT };
  cachedDb = C.db;
  return cachedVapid;
}

async function getPublicKey() {
  return (await getVapidConfig()).publicKey;
}

function validateSubscription(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new HttpError(400, 'invalid_subscription', 'بيانات اشتراك الإشعارات غير صحيحة.');
  }
  const endpoint = String(raw.endpoint ?? '').trim();
  if (!endpoint || endpoint.length > 2048) {
    throw new HttpError(400, 'invalid_subscription', 'عنوان اشتراك الإشعارات غير صالح.');
  }
  let u;
  try { u = new URL(endpoint); } catch {
    throw new HttpError(400, 'invalid_subscription', 'عنوان اشتراك الإشعارات غير صالح.');
  }
  if (u.protocol !== 'https:') {
    throw new HttpError(400, 'invalid_subscription', 'عنوان اشتراك الإشعارات يجب أن يكون HTTPS.');
  }
  const p256dh = String(raw.keys?.p256dh ?? '').trim();
  const auth = String(raw.keys?.auth ?? '').trim();
  const b64re = /^[A-Za-z0-9+/_=-]+$/;
  if (p256dh.length < 20 || p256dh.length > 200 || !b64re.test(p256dh) ||
      auth.length < 10 || auth.length > 100 || !b64re.test(auth)) {
    throw new HttpError(400, 'invalid_subscription', 'مفاتيح تشفير الإشعارات غير صالحة.');
  }
  return { endpoint, keys: { p256dh, auth } };
}

async function saveSubscription(participantId, rawSub, userAgent = '') {
  const sub = validateSubscription(rawSub);
  const now = nowIso();
  const ua = cleanText(userAgent, 200);
  await C.push_subscriptions.updateOne(
    { endpoint: sub.endpoint },
    {
      $set: { participant_id: participantId, keys: sub.keys, user_agent: ua, updated_at: now },
      $setOnInsert: { created_at: now },
    },
    { upsert: true }
  );
  return { ok: true };
}

async function removeSubscription(participantId, endpoint) {
  const ep = String(endpoint ?? '').trim();
  if (!ep) return { ok: true };
  await C.push_subscriptions.deleteOne({ participant_id: participantId, endpoint: ep });
  return { ok: true };
}

async function activeParticipantIds() {
  const rows = await C.participants.find({ status: 'active' }, { projection: { _id: 1 } }).toArray();
  return rows.map((r) => r._id);
}

async function countSubscribers() {
  const activeIds = await activeParticipantIds();
  if (!activeIds.length) return { devices: 0, participants: 0 };
  const subs = await C.push_subscriptions.find(
    { participant_id: { $in: activeIds } },
    { projection: { participant_id: 1 } }
  ).toArray();
  const uniq = new Set(subs.map((s) => s.participant_id));
  return { devices: subs.length, participants: uniq.size };
}

async function sendAnnouncementPush(announcement) {
  const activeIds = await activeParticipantIds();
  if (!activeIds.length) return { total: 0, sent: 0, failed: 0, removed: 0 };

  const subs = await C.push_subscriptions.find(
    { participant_id: { $in: activeIds } },
    { projection: { endpoint: 1, keys: 1 } }
  ).toArray();
  if (!subs.length) return { total: 0, sent: 0, failed: 0, removed: 0 };

  const vapid = await getVapidConfig();
  const annId = announcement._id ?? announcement.id;
  const fallbackBody = getSetting('campaign_name') || getSetting('mosque_name') || 'إعلان جديد في الحملة';
  const rawBody = String(announcement.body || '').replace(/\s+/g, ' ').trim();
  const body = rawBody ? (rawBody.length > 220 ? `${rawBody.slice(0, 217)}…` : rawBody) : fallbackBody;

  const payload = JSON.stringify({
    type: 'announcement',
    id: annId,
    title: announcement.title,
    body,
    tag: `ann-${annId}`,
    url: '/#/me',
    link_url: announcement.link_url || null,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
  });

  const opts = {
    vapidDetails: {
      subject: vapid.subject,
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
    },
    TTL: 86400,
    urgency: 'high',
  };

  const sendFn = customSender || ((sub, data, o) => webpush.sendNotification(sub, data, o));

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = [];
  const BATCH_SIZE = 25;

  for (let i = 0; i < subs.length; i += BATCH_SIZE) {
    const chunk = subs.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(
      chunk.map((s) => sendFn({ endpoint: s.endpoint, keys: s.keys }, payload, opts))
    );
    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') {
        sent++;
      } else {
        failed++;
        const code = res.reason?.statusCode;
        if (code === 404 || code === 410) {
          expiredEndpoints.push(chunk[idx].endpoint);
        }
      }
    });
  }

  if (expiredEndpoints.length) {
    await C.push_subscriptions.deleteMany({ endpoint: { $in: expiredEndpoints } });
  }

  if (sent > 0) {
    await C.announcements.updateOne(
      { _id: annId },
      { $set: { last_pushed_at: nowIso(), last_push_sent: sent }, $inc: { push_count: 1 } }
    );
  }

  return { total: subs.length, sent, failed, removed: expiredEndpoints.length };
}

module.exports = {
  getVapidConfig,
  getPublicKey,
  saveSubscription,
  removeSubscription,
  countSubscribers,
  sendAnnouncementPush,
  setSenderForTests,
};
