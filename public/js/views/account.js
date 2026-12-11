import { h, icon, field, openModal, toast, errorBox, spinner } from '../dom.js';
import * as api from '../api.js';
import { state, refreshMe, navigate, logout, logoMark, homeFor } from '../app.js';
import { getPushState, subscribePush, unsubscribePush } from '../push.js';

function buildForm(onDone, { forced = false } = {}) {
  const minLen = state.me.type === 'staff' ? 8 : 6;
  const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', required: true });
  const n1 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true });
  const n2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true });
  const err = h('div');
  const submit = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'حفظ كلمة المرور');
  const form = h('form', { class: 'stack', novalidate: true },
    forced ? h('p', { class: 'muted', style: { margin: 0 } }, 'لأمان حسابك، اختر كلمة مرور جديدة قبل المتابعة.') : null,
    field(forced ? 'كلمة المرور الحالية (المؤقتة)' : 'كلمة المرور الحالية', cur),
    field('كلمة المرور الجديدة', n1, `لا تقل عن ${minLen} أحرف`),
    field('تأكيد كلمة المرور الجديدة', n2), err, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.replaceChildren();
    if (n1.value !== n2.value) { err.append(errorBox('تأكيد كلمة المرور غير مطابق.')); return; }
    submit.disabled = true;
    try {
      await api.post('/auth/change-password', { current_password: cur.value, new_password: n1.value });
      toast('تم تغيير كلمة المرور.', 'ok');
      await onDone();
    } catch (ex) { err.append(errorBox(ex.message)); } finally { submit.disabled = false; }
  });
  return form;
}

function pushSettingsBox() {
  if (state.me?.type !== 'participant') return null;
  const box = h('div', { class: 'push-account-box' }, spinner());

  async function draw() {
    const st = await getPushState().catch(() => ({ status: 'unsupported' }));
    if (st.status === 'subscribed') {
      const btn = h('button', { type: 'button', class: 'btn btn-sm' }, icon('bellOff'), 'إيقاف الإشعارات');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try { await unsubscribePush(); toast('تم إيقاف الإشعارات على هذا الجهاز.', 'ok'); draw(); }
        catch (ex) { toast(ex.message, 'err'); btn.disabled = false; }
      });
      box.replaceChildren(
        h('div', { class: 'row', style: { justifyContent: 'space-between' } },
          h('div', { class: 'stack-sm', style: { gap: '2px' } },
            h('strong', null, 'إشعارات الجوال'),
            h('span', { class: 'badge badge-ok' }, icon('bell'), 'مفعّلة على هذا الجهاز')),
          btn));
    } else if (st.status === 'prompt') {
      const btn = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, icon('bell'), 'تفعيل الإشعارات');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try { await subscribePush(); toast('تم تفعيل إشعارات الجوال بنجاح.', 'ok'); draw(); }
        catch (ex) { toast(ex.message, 'err'); draw(); }
      });
      box.replaceChildren(
        h('div', { class: 'row', style: { justifyContent: 'space-between' } },
          h('div', { class: 'stack-sm', style: { gap: '2px' } },
            h('strong', null, 'إشعارات الجوال'),
            h('span', { class: 'muted small' }, 'استلم إعلانات الحملة فورًا مع نغمة التنبيه.')),
          btn));
    } else if (st.status === 'denied') {
      box.replaceChildren(
        h('div', { class: 'stack-sm', style: { gap: '4px' } },
          h('strong', null, 'إشعارات الجوال'),
          h('span', { class: 'hint' }, 'الإشعارات محظورة من إعدادات المتصفح. لتفعيلها اسمح بالإشعارات لهذا الموقع من إعدادات المتصفح ثم أعد المحاولة.')));
    } else if (st.status === 'ios_install_needed') {
      box.replaceChildren(
        h('div', { class: 'stack-sm', style: { gap: '4px' } },
          h('strong', null, 'إشعارات الجوال (آيفون)'),
          h('span', { class: 'hint' }, 'اضغط زر المشاركة في Safari ثم اختر «إضافة إلى الشاشة الرئيسية»، وبعد فتح التطبيق من الأيقونة يمكنك تفعيل الإشعارات هنا.')));
    } else {
      box.replaceChildren(
        h('div', { class: 'stack-sm', style: { gap: '4px' } },
          h('strong', null, 'إشعارات الجوال'),
          h('span', { class: 'hint' }, 'المتصفح الحالي لا يدعم إشعارات الويب الفورية.')));
    }
  }
  draw();
  return box;
}

export function changePasswordModal() {
  let m;
  const form = buildForm(() => m.close());
  const pushBox = pushSettingsBox();
  m = openModal({
    title: 'إعدادات الحساب',
    body: h('div', { class: 'stack' },
      pushBox,
      pushBox ? h('hr', { class: 'sep-line' }) : null,
      h('h3', { style: { margin: 0 } }, 'تغيير كلمة المرور'),
      form),
  });
}
export const accountModal = changePasswordModal;

export function forcedChangePassword() {
  const form = buildForm(async () => { await refreshMe(); navigate(homeFor(state.me)); }, { forced: true });
  return h('div', { class: 'auth-wrap' }, h('div', { class: 'auth-card' },
    h('div', { class: 'brand' }, logoMark('logo-img'), h('div', { class: 'mosque' }, state.info.mosqueName)),
    h('div', { class: 'card' }, h('h1', { style: { marginBottom: '12px' } }, 'تغيير كلمة المرور'), form,
      h('div', { class: 'spacer' }), h('button', { class: 'btn btn-ghost btn-block', onclick: logout }, 'خروج'))));
}
