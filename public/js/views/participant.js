import { h, icon, spinner, empty, errorBox, toast, MONTHS_AR, fmtDate } from '../dom.js';
import * as api from '../api.js';
import { openAnnouncementModal, announcementImageUrl } from './announcementModal.js';
import { getPushState, subscribePush, isPromptDismissed, dismissPrompt } from '../push.js';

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

function leaderboardCard(initialData) {
  const active = initialData.active || [];
  const archived = initialData.archived || [];
  const hasAny = active.length > 0 || archived.length > 0 || !!initialData.leaderboard;
  if (!hasAny) return null;

  const cache = new Map();
  if (initialData.leaderboard) cache.set(initialData.leaderboard.id, initialData);

  let mode = active.length > 0 ? 'active' : archived.length > 0 ? 'archived' : 'fallback';
  let selectedId = mode === 'active'
    ? active[0].id
    : mode === 'archived'
      ? archived[0].id
      : initialData.leaderboard?.id;
  let loadSeq = 0;

  const modeTabs = h('div', { class: 'lb-seg', role: 'tablist', 'aria-label': 'تصنيف لوحات الصدارة' });
  const boardPicker = h('div', { class: 'lb-select-wrap hidden' });
  const content = h('div', { class: 'lb-body' });
  const section = h('section', { class: 'card lb-card', 'aria-label': 'لوحات الصدارة' },
    h('div', { class: 'lb-head' },
      h('h2', { class: 'lb-title' }, h('span', { class: 'lb-title-ic' }, icon('trophy')), 'لوحات الصدارة'),
      modeTabs),
    boardPicker,
    content);

  function renderModeTabs() {
    modeTabs.replaceChildren();
    if (!archived.length || !active.length) {
      modeTabs.classList.toggle('hidden', !archived.length);
      if (archived.length && !active.length) {
        modeTabs.classList.add('lb-seg-static');
        modeTabs.append(h('span', { class: 'badge badge-gold' }, icon('archive'), `الأرشيف (${archived.length})`));
      }
      return;
    }
    modeTabs.classList.remove('hidden', 'lb-seg-static');
    modeTabs.append(
      h('button', {
        type: 'button',
        class: `lb-seg-btn${mode === 'active' ? ' is-active' : ''}`,
        role: 'tab',
        'aria-selected': mode === 'active' ? 'true' : 'false',
        onclick: () => {
          if (mode === 'active') return;
          mode = 'active';
          selectedId = active[0].id;
          refresh();
        },
      }, 'الحالية', h('span', { class: 'lb-seg-count num' }, active.length)),
      h('button', {
        type: 'button',
        class: `lb-seg-btn is-archive${mode === 'archived' ? ' is-active' : ''}`,
        role: 'tab',
        'aria-selected': mode === 'archived' ? 'true' : 'false',
        onclick: () => {
          if (mode === 'archived') return;
          mode = 'archived';
          selectedId = archived[0].id;
          refresh();
        },
      }, icon('archive'), 'الأرشيف', h('span', { class: 'lb-seg-count num' }, archived.length)));
  }

  function renderBoardPicker() {
    const list = mode === 'active' ? active : mode === 'archived' ? archived : [];
    const showSelect = list.length > 1;
    boardPicker.classList.toggle('hidden', !showSelect);
    boardPicker.classList.toggle('is-archive', mode === 'archived');
    if (!showSelect) { boardPicker.replaceChildren(); return; }

    const selId = 'lb-select-' + Math.random().toString(36).slice(2, 7);
    const select = h('select', {
      id: selId,
      class: 'input lb-select',
      'aria-label': mode === 'archived' ? 'اختر لوحة من الأرشيف' : 'اختر لوحة الصدارة',
      onchange: (e) => {
        const nextId = Number(e.target.value);
        if (!Number.isInteger(nextId) || nextId === selectedId) return;
        selectedId = nextId;
        refresh();
      },
    }, list.map((b) => h('option', { value: String(b.id), selected: b.id === selectedId }, b.name)));
    select.value = String(selectedId);

    boardPicker.replaceChildren(
      h('label', { class: 'lb-select-label', for: selId }, mode === 'archived' ? 'اللوحة المؤرشفة:' : 'اللوحة:'),
      select);
  }

  function drawBoardData(d) {
    const lb = d.leaderboard;
    if (!lb) { content.replaceChildren(empty('لا توجد لوحة صدارة متاحة.')); return; }
    const isEnded = lb.status === 'ended';
    const myRank = d.me?.rank ? `#${d.me.rank}` : '—';
    const myPts = d.me?.points ?? 0;

    const hero = h('div', { class: `lb-hero${isEnded ? ' is-ended' : ''}` },
      h('div', { class: 'lb-hero-main' },
        h('div', { class: 'lb-hero-top' },
          h('h3', { class: 'lb-hero-name' }, lb.name),
          h('span', { class: `badge ${isEnded ? 'badge-gold' : 'badge-ok'}` },
            h('i', { class: 'dot' }), isEnded ? 'نتائج نهائية' : 'نشطة الآن')),
        h('div', { class: 'lb-hero-dates num' },
          icon('cal'),
          `${fmtDate(lb.start_date)} ← ${fmtDate(lb.end_date)}`,
          h('span', { class: 'lb-sep' }, '·'),
          `${lb.points_per_attendance} نقاط لكل حضور`)),
      h('div', { class: 'lb-hero-stats' },
        h('div', { class: 'lb-hero-stat' },
          h('b', { class: 'num' }, myRank),
          h('span', null, isEnded ? 'مركزك النهائي' : 'ترتيبك')),
        h('div', { class: 'lb-hero-stat is-pts' },
          h('b', { class: 'num' }, myPts),
          h('span', null, !isEnded && d.me?.today_points ? `نقطة (${d.me.today_points > 0 ? '+' : ''}${d.me.today_points} اليوم)` : 'نقطة'))));

    if (!d.visible) {
      content.replaceChildren(
        hero,
        h('div', { class: 'lb-hidden-note' }, 'تم إخفاء قائمة الترتيب من المشرف؛ تظهر لك نقاطك وترتيبك فقط.'));
      return;
    }

    let shown = 10;
    const listEl = h('div', { class: 'lb-list' });
    const more = h('button', { type: 'button', class: 'btn btn-block lb-more-btn', onclick: () => { shown += 20; drawRows(); } }, 'عرض المزيد');
    function drawRows() {
      listEl.replaceChildren(...d.entries.slice(0, shown).map((e) =>
        h('div', { class: `lb-row${e.me ? ' me' : ''}${e.rank <= 3 ? ' top' + e.rank : ''}` },
          h('span', { class: `rank ${e.rank <= 3 ? 'r' + e.rank : ''}` }, e.rank),
          h('span', { class: 'lb-name' }, e.name, e.me ? h('span', { class: 'badge badge-ok lb-me-tag' }, 'أنت') : null),
          h('span', { class: 'pts' }, `${e.points} نقطة`))));
      more.classList.toggle('hidden', shown >= d.entries.length);
    }
    drawRows();
    const mineInList = d.entries.some((e) => e.me);
    content.replaceChildren(...[
      hero,
      d.entries.length ? listEl : empty('لا توجد نقاط مسجلة بعد.'),
      !mineInList && d.me?.rank ? h('p', { class: 'muted small center', style: { margin: '4px 0 0' } }, `ترتيبك في هذه اللوحة: #${d.me.rank} (${d.me.points} نقطة)`) : null,
      more,
    ].filter(Boolean));
  }

  async function refresh() {
    renderModeTabs();
    renderBoardPicker();
    if (!selectedId) { content.replaceChildren(empty('لا توجد لوحة صدارة متاحة.')); return; }
    if (cache.has(selectedId)) {
      drawBoardData(cache.get(selectedId));
      return;
    }
    const seq = ++loadSeq;
    content.replaceChildren(spinner());
    try {
      const data = await api.get(`/me/leaderboard?id=${selectedId}`);
      cache.set(selectedId, data);
      if (seq === loadSeq) drawBoardData(data);
    } catch (e) {
      if (seq === loadSeq) content.replaceChildren(errorBox(e.message));
    }
  }

  refresh();
  return section;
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
      h('button', { class: 'tab', role: 'tab', 'aria-selected': k === current ? 'true' : 'false', onclick: () => { current = k; draw(); } }, label(k))));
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

function pushPromptSlot() {
  const slot = h('div', { class: 'hidden' });
  if (isPromptDismissed()) return slot;

  getPushState().then((st) => {
    if (st.status === 'prompt') {
      const btn = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, icon('bell'), 'تفعيل الإشعارات');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await subscribePush();
          toast('تم تفعيل إشعارات الجوال بنجاح! ستصلك إعلانات الحملة فورًا.', 'ok');
          slot.remove();
        } catch (ex) {
          toast(ex.message, 'err');
          btn.disabled = false;
        }
      });
      const closeBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm push-bar-close',
        'aria-label': 'إخفاء لاحقًا',
        onclick: () => { dismissPrompt(7); slot.remove(); },
      }, icon('x'));

      slot.replaceChildren(
        h('div', { class: 'push-bar' },
          h('div', { class: 'push-bar-main' },
            h('span', { class: 'push-bar-ic', 'aria-hidden': 'true' }, icon('bell')),
            h('div', { class: 'push-bar-text' },
              h('strong', null, 'فعّل إشعارات الجوال'),
              h('span', null, 'لتصلك إعلانات وأحداث الحملة فور نشرها مع نغمة التنبيه.'))),
          h('div', { class: 'push-bar-actions' }, btn, closeBtn)));
      slot.classList.remove('hidden');
    } else if (st.status === 'ios_install_needed') {
      const closeBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm push-bar-close',
        'aria-label': 'إخفاء',
        onclick: () => { dismissPrompt(7); slot.remove(); },
      }, icon('x'));
      slot.replaceChildren(
        h('div', { class: 'push-bar is-ios' },
          h('div', { class: 'push-bar-main' },
            h('span', { class: 'push-bar-ic', 'aria-hidden': 'true' }, icon('bell')),
            h('div', { class: 'push-bar-text' },
              h('strong', null, 'تفعيل الإشعارات على الآيفون'),
              h('span', null, 'اضغط زر المشاركة في Safari ثم «إضافة إلى الشاشة الرئيسية»، وافتح التطبيق من أيقونته لتفعيل الإشعارات.'))),
          closeBtn));
      slot.classList.remove('hidden');
    }
  }).catch(() => {});

  return slot;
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
    pushPromptSlot(),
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
