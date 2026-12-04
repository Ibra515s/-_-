import { h, icon, openModal, fmtDate } from '../dom.js';

export const announcementImageUrl = (a) => (a?.has_image ? `/api/announcements/${a.id}/image?v=${a.image_version || 0}` : null);

export function openAnnouncementModal(a, { onDismiss, preview = false } = {}) {
  const imgUrl = announcementImageUrl(a);
  const dateText = a.start_date || a.end_date
    ? (a.start_date && a.end_date ? `${fmtDate(a.start_date)} ← ${fmtDate(a.end_date)}`
      : a.start_date ? `يبدأ ${fmtDate(a.start_date)}` : `حتى ${fmtDate(a.end_date)}`)
    : null;

  const body = h('div', { class: 'stack ann-modal-body' },
    preview ? h('div', { class: 'badge badge-warn' }, 'معاينة كما تظهر للمشترك') : null,
    imgUrl ? h('div', { class: 'ann-modal-img-wrap' },
      h('img', { class: 'ann-modal-img', src: imgUrl, alt: a.title })) : null,
    dateText ? h('div', { class: 'muted small num' }, icon('cal'), ' ', dateText) : null,
    a.body ? h('div', { class: 'ann-text' }, a.body) : null);

  let dismissed = false;
  const finish = () => {
    if (dismissed) return;
    dismissed = true;
    onDismiss?.();
  };

  let modalRef;
  const actions = [];
  if (a.link_url) {
    actions.push(h('a', {
      class: 'btn btn-primary',
      href: a.link_url,
      target: '_blank',
      rel: 'noopener noreferrer',
      onclick: () => { finish(); },
    }, icon('link'), a.link_label || 'عرض التفاصيل'));
  }
  actions.push(h('button', {
    class: a.link_url ? 'btn' : 'btn btn-primary',
    onclick: () => modalRef.close(),
  }, 'حسنًا'));

  modalRef = openModal({
    title: a.title,
    body,
    actions,
    onClose: finish,
  });
  return modalRef;
}
