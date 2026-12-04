import { h, icon, spinner, empty, errorBox, MONTHS_AR } from '../dom.js';
import * as api from '../api.js';
import { openAnnouncementModal, announcementImageUrl } from './announcementModal.js';

function qrOverlay(src, pid) {
  const el = h('div', { class: 'qr-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'رمز QR' },
    h('img', { src, alt: `رمز QR للحساب ${pid}` }),
    h('div', { class: 'pid ltr' }, pid),
    h('button', { class: 'btn btn-lg', onclick: close }, icon('x'), 'إغلاق'));
  function close() { el.remove(); document.removeEventListener('keydown', onKey); }
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  document.body.append(el);
}

function profileCard(p) {
  const src = '/api/me/qr.svg';
  const rank = p.rank ? `#${p.rank}` : '—';
  return h('section', { class: 'card', 'aria-label': 'الملف الشخصي' },
    h('div', { class: 'profile' },
      // QR على اليمين (أول عنصر في RTL)
      h('button', { class: 'qr-box', onclick: () => qrOverlay(src, p.public_id), 'aria-label': 'تكبير رمز QR' },
        h('img', { src, alt: `رمز QR للحساب ${p.public_id}` }), h('span', { class: 'qr-hint' }, 'اضغط للتكبير')),
      h('div', { class: 'stack-sm' },
        h('div', { class: 'pid ltr', style: { textAlign: 'inherit' } }, p.public_id),
        h('div', { class: 'pname' }, p.full_name),
        h('div', { class: 'muted' }, `العمر: ${p.age} سنة`),
        h('div', { class: 'kv' },
          h('div', { class: 'pill' }, h('b', { class: 'num' }, rank), h('span', null, 'ترتيبك')),
          h('div', { class: 'pill gold' }, h('b', { class: 'num' }, p.points), h('span', null, 'نقاطك'))),
        p.leaderboard ? h('div', { class: 'hint' }, `حسب: ${p.leaderboard.name}`) : h('div', { class: 'hint' }, 'لا توجد لوحة صدارة مفعّلة حاليًا.'))));
}

function leaderboardCard(lbData) {
  if (!lbData.leaderboard || !lbData.visible) return null;
  let shown = 10;
  const list = h('div', { class: 'lb-list' });
  const more = h('button', { class: 'btn btn-block', onclick: () => { shown += 20; draw(); } }, 'عرض المزيد');
  function draw() {
    list.replaceChildren(...lbData.entries.slice(0, shown).map((e) =>
      h('div', { class: `lb-row ${e.me ? 'me' : ''} ${e.rank === 1 ? 'top1' : ''}` },
        h('span', { class: `rank ${e.rank <= 3 ? 'r' + e.rank : ''}` }, e.rank),
        h('span', null, e.name, e.me ? h('span', { class: 'badge badge-ok', style: { marginInlineStart: '8px' } }, 'أنت') : null),
        h('span', { class: 'pts' }, `${e.points} نقطة`))));
    more.classList.toggle('hidden', shown >= lbData.entries.length);
  }
  draw();
  const mineInList = lbData.entries.some((e) => e.me);
  return h('section', { class: 'card', 'aria-label': 'لوحة الصدارة' },
    h('h2', null, icon('trophy'), ' ', lbData.leaderboard.name),
    lbData.entries.length ? list : empty('لا توجد نقاط مسجلة بعد.'),
    !mineInList && lbData.me?.rank ? h('p', { class: 'muted small' }, `ترتيبك الحالي: ${lbData.me.rank} (${lbData.me.points} نقطة)`) : null,
    h('div', { class: 'spacer' }), more);
}

function historyCard(hist) {
  // تجميع بحسب الشهر
  const byMonth = new Map();
  for (const d of hist.days) {
    const key = d.date.slice(0, 7);
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(d);
  }
  const keys = [...byMonth.keys()];
  let current = keys[keys.length - 1];
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div');
  const label = (k) => { const [y, m] = k.split('-'); return `${MONTHS_AR[Number(m) - 1]} ${y}`; };

  function draw() {
    tabs.replaceChildren(...keys.slice().reverse().map((k) =>
      h('button', { class: 'tab', role: 'tab', 'aria-selected': k === current, onclick: () => { current = k; draw(); } }, label(k))));
    const days = byMonth.get(current);
    const rows = days.map((d) => h('tr', { class: d.date === hist.today ? 'today' : '' },
      h('td', { 'data-label': 'اليوم' }, d.weekday),
      h('td', { class: 'num', 'data-label': 'التاريخ' }, d.label),
      h('td', { 'data-label': 'الحالة' }, h('span', { class: `status-chip ${d.status === 'present' ? 'att-present' : 'att-absent'}` }, d.status === 'present' ? 'حاضر' : 'غير مسجل'))));
    body.replaceChildren(h('div', { class: 'table-wrap' },
      h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', null, 'اليوم'), h('th', null, 'التاريخ'), h('th', null, 'الحالة'))),
        h('tbody', null, rows))));
  }
  draw();
  return h('section', { class: 'card', 'aria-label': 'سجل الحضور' },
    h('div', { class: 'row', style: { justifyContent: 'space-between', marginBottom: '10px' } },
      h('h2', { style: { margin: 0 } }, 'سجل حضور صلاة الفجر'),
      h('span', { class: 'badge badge-ok num' }, `حضرت ${hist.present_count} يومًا`)),
    tabs, body);
}

function seenKey(a) {
  return `fajr_ann_seen_${a.id}_v${a.popup_version || 1}`;
}

function isLocallySeen(a) {
  try { return localStorage.getItem(seenKey(a)) === '1'; } catch { return false; }
}

function markSeen(a) {
  try { localStorage.setItem(seenKey(a), '1'); } catch { /* */ }
  api.post(`/me/announcements/${a.id}/seen`).catch(() => {});
}

function announcementBanner(a) {
  const imgUrl = announcementImageUrl(a);
  return h('section', { class: 'card ann-banner', 'aria-label': `إعلان: ${a.title}` },
    h('div', { class: 'ann-banner-in' },
      imgUrl ? h('button', {
        class: 'ann-banner-thumb',
        'aria-label': `عرض تفاصيل ${a.title}`,
        onclick: () => openAnnouncementModal(a),
      }, h('img', { src: imgUrl, alt: a.title })) : null,
      h('div', { class: 'grow stack-sm', style: { minWidth: 0 } },
        h('div', { class: 'row', style: { gap: '8px' } },
          h('span', { class: 'badge badge-ok' }, icon('megaphone'), ' إعلان'),
          h('h3', { class: 'ann-banner-title' }, a.title)),
        a.body ? h('p', { class: 'ann-excerpt' }, a.body) : null,
        h('div', { class: 'row' },
          a.link_url ? h('a', {
            class: 'btn btn-primary btn-sm',
            href: a.link_url,
            target: '_blank',
            rel: 'noopener noreferrer',
          }, icon('link'), a.link_label || 'عرض التفاصيل') : null,
          h('button', { class: 'btn btn-sm', onclick: () => openAnnouncementModal(a) }, icon('eye'), 'عرض الإعلان')))));
}

export default async function view() {
  const el = h('div', { class: 'stack' }, spinner());
  const [profile, lb, hist, anns] = await Promise.all([
    api.get('/me/profile'),
    api.get('/me/leaderboard'),
    api.get('/me/history'),
    api.get('/me/announcements').catch(() => ({ rows: [] })),
  ]);
  const list = anns?.rows || [];
  el.replaceChildren(...[
    ...list.map(announcementBanner),
    profileCard(profile),
    leaderboardCard(lb),
    historyCard(hist),
  ].filter(Boolean));

  // عرض النافذة المنبثقة مرة واحدة فقط لأحدث إعلان لم يشاهده المشترك بعد
  let activeModal = null;
  const unseen = list.find((a) => !a.seen && !isLocallySeen(a));
  if (unseen) {
    activeModal = openAnnouncementModal(unseen, { onDismiss: () => markSeen(unseen) });
  }

  return {
    el,
    onLeave: () => { activeModal?.close(); activeModal = null; },
  };
}
