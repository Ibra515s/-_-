const { C, getSetting, today, logAction, withId, isDup } = require('../db');
const { displayName, nowIso, dateInTz } = require('../util');

const lbStatus = (lb, day = today()) =>
  day < lb.start_date ? 'upcoming' : day > lb.end_date ? 'ended' : 'active';

/**
 * مزامنة نقاط الحضور للوحة صدارة غير مثبتة:
 * تمنح نقاط جميع سجلات الحضور ("present") الواقعة ضمن [start_date, end_date]
 * التي لم تُمنح نقاطها بعد في هذه اللوحة (آمنة عند التكرار بفضل الفهرس الفريد).
 * عند rebuild=true تُعاد مواءمة نقاط الحضور مع المدة/القيمة الجديدة دون المساس بالتعديلات اليدوية.
 */
async function syncLeaderboardPoints(lb, { staffId = null, rebuild = false } = {}) {
  if (!lb || lb.finalized_at) return { awarded: 0, total_points: 0 };
  const lbId = lb._id ?? lb.id;

  if (rebuild) {
    await C.points_transactions.deleteMany({ leaderboard_id: lbId, kind: { $in: ['attendance', 'reversal'] } });
  }
  if (!lb.is_enabled || !lb.attendance_points) return { awarded: 0, total_points: 0 };

  const atts = await C.attendance.find(
    { status: 'present', attendance_date: { $gte: lb.start_date, $lte: lb.end_date } },
    { projection: { _id: 1, participant_id: 1, revision: 1, recorded_by: 1 } }
  ).toArray();
  if (!atts.length) return { awarded: 0, total_points: 0 };

  let have = new Set();
  if (!rebuild) {
    const existing = await C.points_transactions.find(
      { leaderboard_id: lbId, kind: 'attendance' },
      { projection: { related_attendance_id: 1, event_key: 1 } }
    ).toArray();
    have = new Set(existing.map((e) => `${String(e.related_attendance_id)}:${e.event_key}`));
  }

  const now = nowIso();
  const docs = [];
  for (const a of atts) {
    const rev = a.revision ?? 1;
    const event_key = `award:${rev}`;
    if (have.has(`${String(a._id)}:${event_key}`)) continue;
    docs.push({
      participant_id: a.participant_id,
      leaderboard_id: lbId,
      points: lb.attendance_points,
      kind: 'attendance',
      reason: 'تسجيل حضور صلاة الفجر',
      related_attendance_id: a._id,
      event_key,
      created_by: staffId ?? a.recorded_by ?? null,
      created_at: now,
    });
  }
  if (!docs.length) return { awarded: 0, total_points: 0 };

  let inserted = 0;
  try {
    const r = await C.points_transactions.insertMany(docs, { ordered: false });
    inserted = r.insertedCount;
  } catch (e) {
    if (!e.writeErrors && !isDup(e)) throw e;
    const nonDup = (e.writeErrors || []).find((w) => w.code !== 11000);
    if (nonDup) throw e;
    inserted = e.result?.insertedCount ?? e.insertedCount ?? 0;
  }
  return { awarded: inserted, total_points: inserted * lb.attendance_points };
}

/** مزامنة جميع اللوحات المفعّلة غير المثبتة (آمنة وسريعة عند التكرار) */
async function syncEnabledLeaderboards() {
  const boards = await C.leaderboards.find({ is_enabled: true, finalized_at: null, attendance_points: { $ne: 0 } }).toArray();
  let awarded = 0;
  for (const lb of boards) {
    const r = await syncLeaderboardPoints(lb);
    awarded += r.awarded;
  }
  return { boards: boards.length, awarded };
}

/** اللوحة "الحالية": النشطة، وإلا آخر منتهية، وإلا أقرب قادمة */
async function currentLeaderboard({ includeDisabled = false } = {}) {
  const day = today();
  const all = (await C.leaderboards.find(includeDisabled ? {} : { is_enabled: true }).toArray()).map(withId);
  const by = (st) => all.filter((l) => lbStatus(l, day) === st);
  const active = by('active').sort((a, b) => b.start_date.localeCompare(a.start_date) || b.id - a.id);
  if (active.length) return active[0];
  const ended = by('ended').sort((a, b) => b.end_date.localeCompare(a.end_date) || b.id - a.id);
  if (ended.length) return ended[0];
  return by('upcoming').sort((a, b) => a.start_date.localeCompare(b.start_date))[0] || null;
}

/** جميع لوحات الصدارة المتاحة للمشارك: النشطة الحالية + المنتهية المؤرشفة التي شارك فيها */
async function participantLeaderboards(participantId) {
  await finalizeDue();
  const day = today();
  const all = (await C.leaderboards.find({ is_enabled: true }).toArray()).map(withId);
  const active = all.filter((l) => lbStatus(l, day) === 'active')
    .sort((a, b) => b.start_date.localeCompare(a.start_date) || b.id - a.id);
  const endedAll = all.filter((l) => lbStatus(l, day) === 'ended')
    .sort((a, b) => b.end_date.localeCompare(a.end_date) || b.id - a.id);

  let archived = [];
  if (endedAll.length) {
    const endedIds = endedAll.map((l) => l.id);
    const [resRows, txIds] = await Promise.all([
      C.leaderboard_results.find({ participant_id: participantId, leaderboard_id: { $in: endedIds } }, { projection: { leaderboard_id: 1 } }).toArray(),
      C.points_transactions.distinct('leaderboard_id', { participant_id: participantId, leaderboard_id: { $in: endedIds } }),
    ]);
    const participated = new Set([...resRows.map((r) => r.leaderboard_id), ...txIds]);
    archived = endedAll.filter((l) => participated.has(l.id));
  }

  // حساب النقاط المكتسبة اليوم في كل لوحة نشطة (من حضور اليوم + أي تعديل يدوي اليوم)
  const todayPts = new Map();
  if (active.length) {
    const activeIds = active.map((l) => l.id);
    const tz = getSetting('timezone');
    const attToday = await C.attendance.findOne(
      { participant_id: participantId, attendance_date: day },
      { projection: { _id: 1 } }
    );
    const orConds = [{ kind: 'adjustment' }];
    if (attToday) orConds.push({ related_attendance_id: attToday._id });
    const txs = await C.points_transactions.find(
      { participant_id: participantId, leaderboard_id: { $in: activeIds }, $or: orConds },
      { projection: { leaderboard_id: 1, points: 1, kind: 1, related_attendance_id: 1, created_at: 1 } }
    ).toArray();
    for (const tx of txs) {
      const isAttToday = attToday && tx.related_attendance_id && String(tx.related_attendance_id) === String(attToday._id);
      const isAdjToday = tx.kind === 'adjustment' && tx.created_at && dateInTz(new Date(tx.created_at), tz) === day;
      if (isAttToday || isAdjToday) {
        todayPts.set(tx.leaderboard_id, (todayPts.get(tx.leaderboard_id) || 0) + tx.points);
      }
    }
  }

  const combined = [...active, ...archived];
  const summaries = await Promise.all(combined.map(async (lb) => {
    const st = await participantStanding(lb, participantId);
    const status = lbStatus(lb, day);
    return {
      id: lb.id,
      name: lb.name,
      status,
      visible: !!lb.is_visible,
      finalized: !!lb.finalized_at,
      start_date: lb.start_date,
      end_date: lb.end_date,
      points_per_attendance: lb.attendance_points,
      me: {
        points: st.points,
        rank: st.rank,
        total: st.total,
        today_points: status === 'active' ? (todayPts.get(lb.id) || 0) : 0,
      },
    };
  }));
  return {
    raw: combined,
    boards: summaries,
    active: summaries.filter((b) => b.status === 'active'),
    archived: summaries.filter((b) => b.status === 'ended'),
  };
}

function rankRows(rows) {
  rows.sort((a, b) => b.points - a.points || (a.full_name || '').localeCompare(b.full_name || '', 'ar'));
  let prevPts = null, prevRank = 0;
  rows.forEach((r, i) => {
    if (r.points !== prevPts) { prevRank = i + 1; prevPts = r.points; }
    r.rank = prevRank;
  });
  return rows;
}

async function liveStandings(lbId) {
  const [sums, people] = await Promise.all([
    C.points_transactions.aggregate([{ $match: { leaderboard_id: lbId } }, { $group: { _id: '$participant_id', s: { $sum: '$points' } } }]).toArray(),
    C.participants.find({ status: 'active' }, { projection: { full_name: 1 } }).toArray(),
  ]);
  const m = new Map(sums.map((r) => [r._id, r.s]));
  return rankRows(people.map((p) => ({ participant_id: p._id, full_name: p.full_name, points: m.get(p._id) || 0 })));
}

/** الترتيب الكامل (حي، أو من اللقطة المثبتة إن كانت اللوحة منتهية ومثبتة) */
async function standings(lb) {
  if (lb.finalized_at) {
    return C.leaderboard_results.find({ leaderboard_id: lb.id }, { projection: { _id: 0 } }).sort({ rank: 1, full_name: 1 }).toArray();
  }
  return liveStandings(lb.id);
}

async function participantStanding(lb, participantId) {
  if (!lb) return { points: 0, rank: null, total: 0 };
  const rows = await standings(lb);
  const me = rows.find((r) => r.participant_id === participantId);
  if (me) return { points: me.points, rank: me.rank, total: rows.length };
  const agg = await C.points_transactions.aggregate([{ $match: { participant_id: participantId, leaderboard_id: lb.id } }, { $group: { _id: null, s: { $sum: '$points' } } }]).toArray();
  return { points: agg[0]?.s || 0, rank: null, total: rows.length };
}

async function publicEntries(lb, meId, limit = 100) {
  const mode = getSetting('leaderboard_names');
  const rows = await standings(lb);
  return rows.slice(0, limit).map((r) => ({ rank: r.rank, name: displayName(r.full_name, mode), points: r.points, me: r.participant_id === meId }));
}

/** تثبيت النتائج النهائية للوحات المنتهية (آمن عند التكرار) */
async function finalizeDue() {
  const day = today();
  const due = (await C.leaderboards.find({ finalized_at: null, end_date: { $lt: day } }).toArray()).map(withId);
  for (const lb of due) {
    // التأكد من احتساب جميع سجلات الحضور المسجلة ضمن المدة قبل تثبيت النتائج
    if (lb.is_enabled && lb.attendance_points) await syncLeaderboardPoints(lb);
    const rows = await liveStandings(lb.id);
    if (rows.length) {
      await C.leaderboard_results.bulkWrite(rows.map((r) => ({
        updateOne: { filter: { leaderboard_id: lb.id, participant_id: r.participant_id },
          update: { $set: { full_name: r.full_name, points: r.points, rank: r.rank } }, upsert: true },
      })));
    }
    const claim = await C.leaderboards.updateOne({ _id: lb.id, finalized_at: null }, { $set: { finalized_at: nowIso() } });
    if (claim.modifiedCount) await logAction(null, 'leaderboard_finalized', `leaderboard:${lb.id}`, { name: lb.name, participants: rows.length });
  }
}

module.exports = {
  lbStatus, currentLeaderboard, participantLeaderboards,
  syncLeaderboardPoints, syncEnabledLeaderboards,
  standings, participantStanding, publicEntries, finalizeDue,
};
