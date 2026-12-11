import { h, icon, field, openModal, confirmDialog, toast, errorBox, spinner, empty, switchEl, fmtDate, fmtDateTime } from '../../dom.js';
import * as api from '../../api.js';
import { pageHead } from './shared.js';
import { openAnnouncementModal, announcementImageUrl } from '../announcementModal.js';

const ANN_STATUS = {
  active: ['نشط الآن', 'badge-ok'],
  upcoming: ['مجدول', 'badge-warn'],
  ended: ['منتهي', ''],
  inactive: ['موقوف', 'badge-danger'],
};

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

function dateRangeLabel(a) {
  if (a.start_date && a.end_date) return `${fmtDate(a.start_date)} ← ${fmtDate(a.end_date)}`;
  if (a.start_date) return `من ${fmtDate(a.start_date)}`;
  if (a.end_date) return `حتى ${fmtDate(a.end_date)}`;
  return 'عرض مفتوح (بدون تاريخ انتهاء)';
}

export default async function view() {
  const box = h('div', { class: 'stack' });
  const pushBadge = h('span', { class: 'badge badge-ok num hidden' });
  let pushStats = { devices: 0, participants: 0 };

  function updatePushBadge() {
    pushBadge.replaceChildren(icon('bell'), ` مفعّلو الإشعارات: ${pushStats.participants} مشترك (${pushStats.devices} جهاز)`);
    pushBadge.classList.remove('hidden');
  }

  async function load() {
    box.replaceChildren(spinner());
    try {
      const d = await api.get('/admin/announcements');
      pushStats = d.push_stats || { devices: 0, participants: 0 };
      updatePushBadge();
      box.replaceChildren(...(d.rows.length
        ? d.rows.map(card)
        : [empty('لا توجد إعلانات بعد. اضغط «إنشاء إعلان جديد» لنشر أول إعلان للمشتركين.')]));
    } catch (e) {
      box.replaceChildren(errorBox(e.message));
    }
  }

  async function sendPushNow(a) {
    if (!pushStats.devices) {
      toast('لا يوجد مشتركون مفعّلون لإشعارات الجوال حاليًا.', 'err');
      return;
    }
    const ok = await confirmDialog({
      title: 'إرسال إشعار فوري للجوال',
      message: `سيصل إشعار فوري بعنوان «${a.title}» مع نغمة التنبيه إلى ${pushStats.devices} جهاز (${pushStats.participants} مشترك).`,
      confirmText: 'إرسال الإشعار الآن',
    });
    if (!ok) return;
    try {
      const r = await api.post(`/admin/announcements/${a.id}/push`);
      if (r.sent > 0) {
        toast(`تم إرسال الإشعار بنجاح إلى ${r.sent} جهاز.${r.failed ? ` (تعذّر ${r.failed})` : ''}`, 'ok');
      } else {
        toast('لم يصل الإشعار لأي جهاز. قد تكون الاشتراكات منتهية.', 'err');
      }
      load();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function toggleActive(a, val, input) {
    try {
      await api.patch(`/admin/announcements/${a.id}`, { is_active: val });
      toast(val ? 'تم تفعيل الإعلان.' : 'تم إيقاف الإعلان.', 'ok');
      load();
    } catch (e) {
      input.checked = !val;
      toast(e.message, 'err');
    }
  }

  async function republish(a) {
    const ok = await confirmDialog({
      title: 'إعادة إظهار النافذة للمشتركين',
      message: 'ستظهر النافذة المنبثقة لهذا الإعلان مرة واحدة مجددًا للمشتركين الذين شاهدوها سابقًا.',
      confirmText: 'إعادة الإظهار',
    });
    if (!ok) return;
    try {
      await api.patch(`/admin/announcements/${a.id}`, { republish_popup: true });
      toast('تمت إعادة جدولة ظهور النافذة المنبثقة.', 'ok');
      load();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function remove(a) {
    const ok = await confirmDialog({
      title: 'حذف الإعلان',
      message: `هل تريد حذف الإعلان «${a.title}» نهائيًا؟`,
      confirmText: 'حذف',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/admin/announcements/${a.id}`);
      toast('تم حذف الإعلان.', 'ok');
      load();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  function card(a) {
    const [stLabel, stCls] = ANN_STATUS[a.status] || ['—', ''];
    const imgUrl = announcementImageUrl(a);
    return h('section', { class: 'card' },
      h('div', { class: 'ann-admin-row' },
        imgUrl ? h('button', {
          class: 'ann-thumb-btn',
          'aria-label': 'معاينة صورة الإعلان',
          onclick: () => openAnnouncementModal(a, { preview: true }),
        }, h('img', { class: 'ann-thumb', src: imgUrl, alt: a.title })) : null,
        h('div', { class: 'grow stack-sm', style: { minWidth: 0 } },
          h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'flex-start' } },
            h('div', null,
              h('h2', { style: { marginBottom: '4px' } }, a.title),
              h('div', { class: 'muted small num' }, dateRangeLabel(a))),
            h('div', { class: 'row' },
              h('span', { class: `badge ${stCls}` }, stLabel),
              h('span', { class: 'badge num' }, `شاهده ${a.views_count || 0}`),
              a.push_count ? h('span', { class: 'badge badge-gold num', title: a.last_pushed_at ? `آخر إرسال: ${fmtDateTime(a.last_pushed_at)}` : '' },
                icon('bell'), ` أُرسل (${a.last_push_sent})`) : null)),
          a.body ? h('p', { class: 'ann-excerpt' }, a.body) : null,
          a.link_url ? h('div', { class: 'small' },
            h('a', { href: a.link_url, target: '_blank', rel: 'noopener noreferrer', class: 'row', style: { gap: '6px', display: 'inline-flex' } },
              icon('link'), a.link_label || a.link_url)) : null)),
      h('div', { class: 'spacer' }),
      h('div', { class: 'row', style: { justifyContent: 'space-between' } },
        switchEl('مفعّل', a.is_active, (v, i) => toggleActive(a, v, i)),
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-sm', title: 'إرسال إشعار جوال فوري للمشتركين', onclick: () => sendPushNow(a) }, icon('bell'), 'إرسال إشعار'),
          h('button', { class: 'btn btn-sm', onclick: () => openAnnouncementModal(a, { preview: true }) }, icon('eye'), 'معاينة'),
          h('button', { class: 'btn btn-sm', onclick: () => formModal(a) }, icon('edit'), 'تعديل'),
          h('button', { class: 'btn btn-sm', title: 'إعادة إظهار النافذة المنبثقة للجميع مرة أخرى', onclick: () => republish(a) }, icon('refresh'), 'إعادة إظهار'),
          h('button', { class: 'btn btn-sm btn-danger', onclick: () => remove(a) }, icon('trash'), 'حذف'))));
  }

  function formModal(a) {
    const title = h('input', { class: 'input', value: a?.title || '', maxlength: 120, required: true, placeholder: 'مثال: حفل تكريم الفائزين' });
    const body = h('textarea', { class: 'input', rows: 4, maxlength: 1500, placeholder: 'تفاصيل الحدث، الموعد، والمكان (اختياري)...' }, a?.body || '');
    const linkUrl = h('input', { class: 'input ltr', type: 'url', value: a?.link_url || '', maxlength: 500, placeholder: 'https://...' });
    const linkLabel = h('input', { class: 'input', value: a?.link_label || '', maxlength: 50, placeholder: 'مثال: التسجيل في الحدث (اختياري)' });
    const startDate = h('input', { class: 'input', type: 'date', value: a?.start_date || '' });
    const endDate = h('input', { class: 'input', type: 'date', value: a?.end_date || '' });
    const activeChk = h('input', { type: 'checkbox', checked: a ? !!a.is_active : true });
    const sendPushChk = !a ? h('input', { type: 'checkbox', checked: pushStats.devices > 0 }) : null;
    const sendPushWrap = !a
      ? h('div', { class: 'stack-sm', style: { gap: '4px' } },
        h('label', { class: 'switch' }, sendPushChk, h('span', null, 'إرسال إشعار فوري لجوالات المشتركين عند النشر')),
        h('span', { class: 'hint' }, pushStats.devices > 0
          ? `سيصل الإشعار فورًا مع نغمة التنبيه إلى ${pushStats.devices} جهاز (${pushStats.participants} مشترك).`
          : 'لا توجد أجهزة مفعّلة للإشعارات حاليًا؛ يمكنك إرساله لاحقًا من زر «إرسال إشعار».'))
      : null;
    if (sendPushChk) {
      activeChk.addEventListener('change', () => {
        if (!activeChk.checked) sendPushChk.checked = false;
        sendPushChk.disabled = !activeChk.checked;
      });
    }
    const err = h('div');

    // إدارة الصورة داخل النموذج
    let pendingFile = null;
    let removeExistingImage = false;
    let objectUrl = null;
    const existingUrl = announcementImageUrl(a);

    const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'hidden' });
    const previewBox = h('div', { class: 'ann-upload-preview' });
    const removeImgBtn = h('button', {
      type: 'button',
      class: 'btn btn-sm btn-danger hidden',
      onclick: () => {
        pendingFile = null;
        if (existingUrl) removeExistingImage = true;
        fileInput.value = '';
        renderImgPreview();
      },
    }, icon('trash'), 'إزالة الصورة');

    function revokeObjUrl() {
      if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
    }

    function renderImgPreview() {
      revokeObjUrl();
      let src = null;
      if (pendingFile) {
        objectUrl = URL.createObjectURL(pendingFile);
        src = objectUrl;
      } else if (existingUrl && !removeExistingImage) {
        src = existingUrl;
      }
      if (src) {
        previewBox.replaceChildren(h('img', { src, alt: 'معاينة صورة الإعلان' }));
        removeImgBtn.classList.remove('hidden');
      } else {
        previewBox.replaceChildren(h('span', { class: 'muted small' }, 'لا توجد صورة مرفقة'));
        removeImgBtn.classList.add('hidden');
      }
    }

    fileInput.addEventListener('change', () => {
      err.replaceChildren();
      const f = fileInput.files[0];
      if (!f) return;
      if (!ALLOWED_TYPES.includes(f.type)) {
        err.append(errorBox('نوع الصورة غير مدعوم. اختر PNG أو JPG أو WebP.'));
        fileInput.value = '';
        return;
      }
      if (f.size > MAX_IMAGE_BYTES) {
        err.append(errorBox('حجم الصورة أكبر من 2 ميغابايت.'));
        fileInput.value = '';
        return;
      }
      pendingFile = f;
      removeExistingImage = false;
      renderImgPreview();
    });
    renderImgPreview();

    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, a ? 'حفظ التعديلات' : 'نشر الإعلان');
    const m = openModal({
      title: a ? 'تعديل الإعلان' : 'إنشاء إعلان جديد',
      wide: true,
      onClose: revokeObjUrl,
      body: h('div', { class: 'stack' },
        field('عنوان الإعلان', title),
        field('نص الإعلان / التفاصيل', body, 'اختياري. يظهر في البطاقة والنافذة المنبثقة.'),
        h('div', { class: 'field' },
          h('label', null, 'صورة الإعلان (اختياري)'),
          h('div', { class: 'row', style: { alignItems: 'center' } },
            previewBox,
            h('div', { class: 'stack-sm' },
              h('div', { class: 'row' },
                h('button', { type: 'button', class: 'btn btn-sm', onclick: () => fileInput.click() }, icon('image'), 'اختيار صورة'),
                removeImgBtn),
              h('span', { class: 'hint' }, 'PNG أو JPG أو WebP — الحد الأقصى 2 ميغابايت.'))),
          fileInput),
        h('div', { class: 'grid2' },
          field('رابط الحدث (اختياري)', linkUrl, 'يفتح في تبويب جديد عند الضغط عليه.'),
          field('نص زر الرابط (اختياري)', linkLabel, 'الافتراضي: «عرض التفاصيل».')),
        h('div', { class: 'grid2' },
          field('تاريخ بداية العرض (اختياري)', startDate, 'اتركه فارغًا للبدء فورًا.'),
          field('تاريخ نهاية العرض (اختياري)', endDate, 'اتركه فارغًا للاستمرار حتى إيقافه.')),
        h('label', { class: 'switch' }, activeChk, h('span', null, 'تفعيل الإعلان وظهوره للمشتركين')),
        sendPushWrap,
        err),
      actions: [
        saveBtn,
        h('button', { class: 'btn', onclick: () => m.close() }, 'إلغاء'),
      ],
    });

    saveBtn.addEventListener('click', async () => {
      err.replaceChildren();
      const payload = {
        title: title.value,
        body: body.value,
        link_url: linkUrl.value,
        link_label: linkLabel.value,
        start_date: startDate.value || null,
        end_date: endDate.value || null,
        is_active: activeChk.checked,
      };
      saveBtn.disabled = true;
      const oldText = saveBtn.textContent;
      saveBtn.textContent = 'جارٍ الحفظ…';
      try {
        const saved = a
          ? await api.patch(`/admin/announcements/${a.id}`, payload)
          : await api.post('/admin/announcements', payload);

        if (pendingFile) {
          await api.api(`/admin/announcements/${saved.id}/image`, {
            method: 'PUT',
            rawBody: pendingFile,
            contentType: pendingFile.type,
          });
        } else if (a && removeExistingImage) {
          await api.del(`/admin/announcements/${saved.id}/image`);
        }

        let pushMsg = '';
        if (!a && sendPushChk?.checked && activeChk.checked && pushStats.devices > 0) {
          try {
            const pr = await api.post(`/admin/announcements/${saved.id}/push`);
            pushMsg = pr.sent > 0 ? ` وأُرسل الإشعار إلى ${pr.sent} جهاز.` : '';
          } catch { /* الإعلان حُفظ بالفعل */ }
        }

        m.close();
        toast((a ? 'تم تحديث الإعلان.' : 'تم إنشاء الإعلان بنجاح.') + pushMsg, 'ok');
        load();
      } catch (ex) {
        err.append(errorBox(ex.message));
        saveBtn.disabled = false;
        saveBtn.textContent = oldText;
      }
    });
  }

  const el = h('div', null,
    pageHead('الإعلانات', pushBadge, h('button', { class: 'btn btn-primary', onclick: () => formModal(null) }, icon('plus'), 'إنشاء إعلان جديد')),
    h('p', { class: 'hint', style: { margin: '0 0 14px' } }, 'تظهر الإعلانات النشطة للمشتركين في بطاقة أعلى صفحتهم وتُعرض النافذة المنبثقة مرة واحدة، كما يمكنك إرسال إشعار فوري لجوالات المشتركين المفعّلين للإشعارات.'),
    box);
  await load();
  return { el };
}
