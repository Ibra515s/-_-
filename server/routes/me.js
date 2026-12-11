const express = require('express');
const QRCode = require('qrcode');
const { C, getSetting, today, isDup } = require('../db');
const { addDays, weekdayAr, fmtDMY, publicBase, cardUrl, nowIso, HttpError } = require('../util');
const A = require('../auth');
const LB = require('../services/leaderboard');
const Push = require('../services/push');

const router = express.Router();
router.use('/me', A.requireParticipant);

const qrSvg = (text) => QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 4, color: { dark: '#000000', light: '#ffffff' } });

function leaderboardInfo(lb) {
  if (!lb) return null;
  return {
    id: lb.id, name: lb.name, status: LB.lbStatus(lb), visible: !!lb.is_visible, finalized: !!lb.finalized_at,
    start_date: lb.start_date, end_date: lb.end_date, points_per_attendance: lb.attendance_points,
  };
}

router.get('/me/profile', async (req, res) => {
  const p = req.auth.user;
  const { active, archived } = await LB.participantLeaderboards(p.id);
  const lb = await LB.currentLeaderboard();
  const st = await LB.participantStanding(lb, p.id);
  const curSummary = lb ? active.find((b) => b.id === lb.id) : null;
  const todayPts = curSummary?.me?.today_points || active.find((b) => b.me.today_points)?.me.today_points || 0;
  res.json({
    public_id: p.public_id, full_name: p.full_name, age: p.age,
    points: st.points, today_points: todayPts, rank: st.rank, total_participants: st.total, leaderboard: leaderboardInfo(lb),
    leaderboards: { active, archived },
  });
});

// نفس رمز البطاقة المطبوعة تمامًا (رابط الموقع + المعرف)
router.get('/me/qr.svg', async (req, res) => {
  res.type('image/svg+xml').set('Cache-Control', 'private, max-age=3600').send(await qrSvg(cardUrl(publicBase(req), req.auth.user.public_id)));
});

router.get('/me/history', async (req, res) => {
  const p = req.auth.user;
  const day = today();
  let start = getSetting('campaign_start');
  const floor = addDays(day, -399);
  if (start < floor) start = floor;
  const rows = await C.attendance.find({ participant_id: p.id, status: 'present' }, { projection: { attendance_date: 1 } }).toArray();
  const present = new Set(rows.map((r) => r.attendance_date));
  const days = [];
  for (let d = start; d <= day; d = addDays(d, 1)) {
    days.push({ date: d, label: fmtDMY(d), weekday: weekdayAr(d), status: present.has(d) ? 'present' : 'absent' });
  }
  res.json({ today: day, campaign_start: start, present_count: days.filter((d) => d.status === 'present').length, days });
});

router.get('/me/leaderboard', async (req, res) => {
  const p = req.auth.user;
  const { raw, active, archived } = await LB.participantLeaderboards(p.id);

  let lb = null;
  if (req.query.id !== undefined && req.query.id !== '') {
    const reqId = Number(req.query.id);
    if (!Number.isInteger(reqId)) throw new HttpError(404, 'not_found', 'لوحة الصدارة غير موجودة.');
    lb = raw.find((b) => b.id === reqId) || null;
    if (!lb) {
      const cur = await LB.currentLeaderboard();
      if (cur && cur.id === reqId) lb = cur;
    }
    if (!lb) throw new HttpError(404, 'not_found', 'لوحة الصدارة غير متاحة.');
  } else {
    lb = await LB.currentLeaderboard();
  }

  if (!lb) {
    return res.json({ leaderboard: null, visible: false, entries: [], active, archived });
  }
  const st = await LB.participantStanding(lb, p.id);
  const curSummary = active.find((b) => b.id === lb.id);
  // إن كانت اللوحة مخفية لا تُرسل قائمة الآخرين إطلاقًا
  const entries = lb.is_visible ? await LB.publicEntries(lb, p.id, 100) : [];
  res.json({
    leaderboard: leaderboardInfo(lb),
    visible: !!lb.is_visible,
    me: { points: st.points, today_points: curSummary?.me?.today_points || 0, rank: st.rank, total: st.total },
    entries,
    active,
    archived,
  });
});

router.get('/me/announcements', async (req, res) => {
  const p = req.auth.user;
  const day = today();
  const rows = await C.announcements.find({
    is_active: true,
    $and: [
      { $or: [{ start_date: null }, { start_date: { $lte: day } }] },
      { $or: [{ end_date: null }, { end_date: { $gte: day } }] },
    ],
  }, { projection: { image_b64: 0 } }).sort({ _id: -1 }).toArray();

  if (!rows.length) return res.json({ rows: [] });
  const views = await C.announcement_views.find(
    { participant_id: p.id, announcement_id: { $in: rows.map((r) => r._id) } },
    { projection: { announcement_id: 1, popup_version: 1 } }
  ).toArray();
  const seenSet = new Set(views.map((v) => `${v.announcement_id}:${v.popup_version}`));

  res.json({
    rows: rows.map((a) => {
      const pv = a.popup_version || 1;
      return {
        id: a._id,
        title: a.title,
        body: a.body || '',
        link_url: a.link_url || null,
        link_label: a.link_label || null,
        has_image: !!a.image_type,
        image_version: a.image_version || 0,
        start_date: a.start_date || null,
        end_date: a.end_date || null,
        popup_version: pv,
        seen: seenSet.has(`${a._id}:${pv}`),
        created_at: a.created_at,
      };
    }),
  });
});

router.post('/me/announcements/:id/seen', async (req, res) => {
  const nid = Number(req.params.id);
  if (!Number.isInteger(nid)) throw new HttpError(404, 'not_found', 'الإعلان غير موجود.');
  const a = await C.announcements.findOne({ _id: nid }, { projection: { popup_version: 1 } });
  if (!a) throw new HttpError(404, 'not_found', 'الإعلان غير موجود.');
  const pv = a.popup_version || 1;
  try {
    await C.announcement_views.insertOne({
      participant_id: req.auth.user.id,
      announcement_id: a._id,
      popup_version: pv,
      seen_at: nowIso(),
    });
  } catch (e) {
    if (!isDup(e)) throw e;
  }
  res.json({ ok: true });
});

router.get('/me/push/config', async (req, res) => {
  const [publicKey, count] = await Promise.all([
    Push.getPublicKey(),
    C.push_subscriptions.countDocuments({ participant_id: req.auth.user.id }),
  ]);
  res.json({ enabled: true, publicKey, subscribed_count: count });
});

router.post('/me/push/subscribe', async (req, res) => {
  const r = await Push.saveSubscription(req.auth.user.id, req.body?.subscription, req.get('user-agent') || '');
  res.json(r);
});

router.post('/me/push/unsubscribe', async (req, res) => {
  const r = await Push.removeSubscription(req.auth.user.id, req.body?.endpoint);
  res.json(r);
});

module.exports = { router, qrSvg };
