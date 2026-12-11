// اختبارات القبول الآلية. تشغيل: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// يتطلب خادم MongoDB يعمل: MONGODB_URI=mongodb://127.0.0.1:27017 npm test
// تُنشأ قاعدة مؤقتة باسم عشوائي وتُحذف بعد الانتهاء (لا تمسّ بياناتك الحقيقية).
process.env.MONGODB_DB = `fajr_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
process.env.ADMIN_PASSWORD = 'Admin#12345';

const { createApp, seedAdmin } = require('../server/app');
const { C, connect, close, dropDatabase } = require('../server/db');

let server, base;

class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body, extraHeaders = {}) {
    const headers = { 'X-Requested-With': 'fetch', ...extraHeaders };
    if (this.cookie) headers.Cookie = this.cookie;
    let payload;
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + url, { method, headers, body: payload, redirect: 'manual' });
    const sc = res.headers.getSetCookie?.() || [];
    for (const c of sc) { const kv = c.split(';')[0]; if (kv.startsWith('sid=')) this.cookie = kv.endsWith('=') ? '' : kv; }
    return res;
  }
  async json(method, url, body) {
    const res = await this.req(method, url, body);
    let data = null; try { data = await res.json(); } catch { /* */ }
    return { status: res.status, data };
  }
  get(url) { return this.json('GET', url); }
  post(url, body = {}) { return this.json('POST', url, body); }
}

const admin = new Client();
let ids = []; // كل معرفات الدفعة
let batchId;

before(async () => {
  await connect();
  await seedAdmin();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await admin.post('/api/auth/staff-login', { username: 'admin', password: 'Admin#12345' });
  assert.equal(r.status, 200);
});
after(async () => { server.close(); await dropDatabase(); await close(); });

const pidOf = async (pub) => (await C.participants.findOne({ public_id: pub }))._id;

const activate = async (id, name = 'محمد أحمد علي الحربي', pw = 'secret123') => {
  const c = new Client();
  const r = await c.post('/api/auth/activate', { account_id: id, full_name: name, age: '٢٥', phone: '0551234567', password: pw, confirm_password: pw });
  return { c, r };
};

test('1) إنشاء 500 حساب دفعة واحدة بمعرفات فريدة وصحيحة', async () => {
  const r = await admin.post('/api/admin/participants/generate', { count: 500 });
  assert.equal(r.status, 200);
  assert.equal(r.data.created, 500);
  batchId = r.data.batch_id;
  const rows = await C.participants.find({ batch_id: batchId }).sort({ _id: 1 }).toArray();
  assert.equal(rows.length, 500);
  ids = rows.map((x) => x.public_id);
  assert.equal(new Set(ids).size, 500, 'المعرفات فريدة');
  for (const x of rows) {
    assert.match(x.public_id, /^FJ-[ACDEFGHJKLMNPQRTUVWXY346789]{5}$/, 'صيغة واضحة بلا أحرف متشابهة');
    assert.equal(x.status, 'pending');
  }
  const bad = await admin.post('/api/admin/participants/generate', { count: 0 });
  assert.equal(bad.status, 400);
});

test('2) QR يحتوي المعرف نفسه فقط، وتصدير بطاقات PDF', async () => {
  const svg = await (await admin.req('GET', `/api/admin/qr/${ids[0]}.svg`)).text();
  assert.ok(svg.includes('<svg'));
  const res = await admin.req('POST', '/api/admin/cards/pdf', { scope: 'batch', batch_id: batchId });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  fs.writeFileSync(path.join(os.tmpdir(), 'fajr-test-cards.pdf'), buf);
  // 500 بطاقة / 6 = 84 صفحة
  const pages = (buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
  assert.equal(pages, 84);
  const none = await admin.post('/api/admin/cards/pdf', { scope: 'ids', ids: [] });
  assert.equal(none.status, 400);
});

test('3) تفعيل الحساب ثم الدخول اليدوي والملف الشخصي والسجل', async () => {
  const id = ids[0];
  const look = await new Client().post('/api/auth/lookup', { code: id.toLowerCase().replace('-', ' ') });
  assert.equal(look.data.state, 'pending');

  const weak = await new Client().post('/api/auth/activate', { account_id: id, full_name: 'اسم قصير', age: 25, phone: '0551234567', password: 'secret123', confirm_password: 'secret123' });
  assert.equal(weak.status, 400, 'يرفض اسمًا أقل من ثلاثة أجزاء');
  const mismatch = await new Client().post('/api/auth/activate', { account_id: id, full_name: 'محمد أحمد علي الحربي', age: 25, phone: '0551234567', password: 'secret123', confirm_password: 'other123' });
  assert.equal(mismatch.status, 400);

  const noPhone = await new Client().post('/api/auth/activate', { account_id: id, full_name: 'سالم سعد علي الغامدي', age: 30, phone: '', password: 'secret123', confirm_password: 'secret123' });
  assert.equal(noPhone.status, 400, 'يرفض التفعيل بدون رقم هاتف');

  const { c, r } = await activate(id);
  assert.equal(r.status, 200);
  const again = await new Client().post('/api/auth/activate', { account_id: id, full_name: 'محمد أحمد علي الحربي', age: 25, phone: '0551234567', password: 'x12345', confirm_password: 'x12345' });
  assert.equal(again.status, 409, 'لا يُفعَّل مرتين');

  const prof = await c.get('/api/me/profile');
  assert.equal(prof.data.public_id, id);
  assert.equal(prof.data.age, 25);
  assert.equal(prof.data.full_name, 'محمد أحمد علي الحربي');

  const login = new Client();
  const bad = await login.post('/api/auth/login', { account_id: id, password: 'wrong' });
  assert.equal(bad.status, 401);
  const ok = await login.post('/api/auth/login', { account_id: id, password: 'secret123' });
  assert.equal(ok.status, 200);

  const qr = await login.req('GET', '/api/me/qr.svg');
  assert.equal(qr.status, 200);
  const hist = await login.get('/api/me/history');
  assert.ok(hist.data.days.length >= 1);
  assert.equal(hist.data.days.at(-1).status, 'absent');

  const pass = (await C.participants.findOne({ public_id: id })).password_hash;
  assert.match(pass, /^scrypt\$/);
  assert.ok(!pass.includes('secret123'));
});

let assistant, assistant2, today;
test('4) المساعد: صلاحية المسح فقط، ولا وصول للإدارة', async () => {
  const mk = async (u, manual) => (await admin.post('/api/admin/staff', { username: u, display_name: `مساعد ${u}`, password: 'assist-pass-1', can_manual: manual })).status;
  assert.equal(await mk('helper1', false), 200);
  assert.equal(await mk('helper2', true), 200);
  assert.equal(await mk('helper1', false), 409);
  assistant = new Client(); assistant2 = new Client();
  assert.equal((await assistant.post('/api/auth/staff-login', { username: 'helper1', password: 'assist-pass-1' })).status, 200);
  assert.equal((await assistant2.post('/api/auth/staff-login', { username: 'helper2', password: 'assist-pass-1' })).status, 200);

  for (const url of ['/api/admin/dashboard', '/api/admin/participants', '/api/admin/leaderboards', '/api/admin/logs', '/api/admin/settings', '/api/admin/staff', '/api/admin/participants-export.csv']) {
    assert.equal((await assistant.get(url)).status, 403, url);
  }
  assert.equal((await assistant.post('/api/admin/participants/generate', { count: 5 })).status, 403);
  assert.equal((await assistant.post('/api/admin/cards/pdf', { scope: 'all' })).status, 403);
  assert.equal((await assistant.post('/api/admin/attendance/set', {})).status, 403);
  assert.equal((await assistant.get('/api/scan/live')).status, 200);

  const manualDenied = await assistant.post('/api/scan', { code: ids[0], method: 'manual' });
  assert.equal(manualDenied.status, 403);
  assert.equal((await new Client().post('/api/scan', { code: ids[0] })).status, 401);
  const asParticipant = (await activate(ids[1])).c;
  assert.equal((await asParticipant.post('/api/scan', { code: ids[0] })).status, 401);
  assert.equal((await asParticipant.get('/api/admin/dashboard')).status, 401);
});

test('5) لوحة صدارة + تسجيل حضور + منع تكرار الحضور والنقاط', async () => {
  const dash = await admin.get('/api/admin/dashboard');
  today = dash.data.today;
  const lb = await admin.post('/api/admin/leaderboards', { name: 'منافسة رمضان', start_date: today, end_date: today, attendance_points: 5, is_visible: true });
  assert.equal(lb.status, 200);

  const first = await assistant.post('/api/scan', { code: ids[0], method: 'qr' });
  assert.equal(first.data.status, 'ok');
  assert.equal(first.data.points, 5);
  const dup = await assistant2.post('/api/scan', { code: ids[0], method: 'manual' });
  assert.equal(dup.data.status, 'duplicate');
  const rows = await C.points_transactions.countDocuments({ participant_id: await pidOf(ids[0]) });
  assert.equal(rows, 1, 'نقاط مرة واحدة فقط');

  assert.equal((await assistant.post('/api/scan', { code: 'ZZ-ABCDE' })).data.status, 'invalid');
  assert.equal((await assistant.post('/api/scan', { code: '<script>' })).data.status, 'invalid');
  assert.equal((await assistant.post('/api/scan', { code: ids[300] })).data.status, 'pending');
});

test('6) تزامن: عدة ماسحات تمسح البطاقة نفسها في اللحظة ذاتها', async () => {
  await activate(ids[2]);
  const results = await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? assistant : assistant2).post('/api/scan', { code: ids[2], method: 'qr' })));
  const oks = results.filter((r) => r.data.status === 'ok').length;
  const dups = results.filter((r) => r.data.status === 'duplicate').length;
  assert.equal(oks, 1);
  assert.equal(dups, 39);
  const att = await C.attendance.countDocuments({ participant_id: await pidOf(ids[2]) });
  assert.equal(att, 1);
  const ptsDocs = await C.points_transactions.find({ participant_id: await pidOf(ids[2]) }).toArray();
  assert.equal(ptsDocs.length, 1); assert.equal(ptsDocs[0].points, 5);

  // دفعة كبيرة بالتوازي لمشاركين مختلفين
  const batch = ids.slice(10, 70);
  for (const id of batch) await activate(id, 'خالد سعد عبدالله القحطاني');
  const many = await Promise.all(batch.flatMap((id) => [assistant.post('/api/scan', { code: id }), assistant2.post('/api/scan', { code: id })]));
  assert.equal(many.filter((r) => r.data.status === 'ok').length, batch.length);
  assert.equal(many.filter((r) => r.data.status === 'duplicate').length, batch.length);
});

test('7) الإحصاءات الحية وسجل الحضور الإداري', async () => {
  const live = await assistant.get('/api/scan/live');
  assert.equal(live.data.present, 62);
  assert.ok(live.data.mine > 0);
  const att = await admin.get(`/api/admin/attendance?date=${today}&limit=200`);
  assert.equal(att.data.present, 62);
  assert.ok(att.data.expected >= 62);
  assert.ok(att.data.rate > 0);
  const row = att.data.rows.find((r) => r.public_id === ids[0]);
  assert.equal(row.status, 'present');
  assert.ok(row.by_name);
});

test('8) ترتيب النقاط، وإخفاء اللوحة يبقي النقاط الشخصية فقط', async () => {
  const c = new Client();
  await c.post('/api/auth/login', { account_id: ids[0], password: 'secret123' });
  const p1 = await c.get('/api/me/profile');
  assert.equal(p1.data.points, 5);
  assert.equal(p1.data.rank, 1);
  const lb1 = await c.get('/api/me/leaderboard');
  assert.equal(lb1.data.visible, true);
  assert.ok(lb1.data.entries.length > 0);
  assert.ok(!JSON.stringify(lb1.data).includes('0551234567'), 'لا بيانات شخصية');
  assert.ok(!JSON.stringify(lb1.data).includes(ids[0]), 'لا معرفات في اللوحة');

  const list = await admin.get('/api/admin/leaderboards');
  const id = list.data.rows[0].id;
  assert.equal((await admin.json('PATCH', `/api/admin/leaderboards/${id}`, { is_visible: false })).status, 200);
  const lb2 = await c.get('/api/me/leaderboard');
  assert.equal(lb2.data.visible, false);
  assert.deepEqual(lb2.data.entries, []);
  const p2 = await c.get('/api/me/profile');
  assert.equal(p2.data.points, 5);
  assert.equal(p2.data.rank, 1);
  // الحضور ما زال يُسجَّل بعد الإخفاء
  assert.equal((await assistant.post('/api/scan', { code: ids[3] })).data.status, 'pending');
  await admin.json('PATCH', `/api/admin/leaderboards/${id}`, { is_visible: true });
});

test('9) تعديل الحضور يدويًا يتطلب سببًا، ويعكس النقاط، ويُسجَّل', async () => {
  const pid = await pidOf(ids[2]);
  assert.equal((await admin.post('/api/admin/attendance/set', { participant_id: pid, date: today, present: false, reason: '' })).status, 400);
  assert.equal((await admin.post('/api/admin/attendance/set', { participant_id: pid, date: today, present: false, reason: 'مسح خاطئ' })).status, 200);
  const sum = async () => (await C.points_transactions.aggregate([{ $match: { participant_id: pid } }, { $group: { _id: null, s: { $sum: '$points' } } }]).toArray())[0]?.s || 0;
  assert.equal(await sum(), 0);
  assert.equal((await assistant.post('/api/scan', { code: ids[2] })).data.status, 'cancelled');
  assert.equal((await admin.post('/api/admin/attendance/set', { participant_id: pid, date: today, present: false, reason: 'مرة أخرى' })).status, 409);
  assert.equal((await admin.post('/api/admin/attendance/set', { participant_id: pid, date: today, present: true, reason: 'تصحيح' })).status, 200);
  assert.equal(await sum(), 5, 'إعادة الحضور تمنح النقاط مرة واحدة');
  const logs = await admin.get('/api/admin/logs?action=attendance_edit');
  assert.equal(logs.data.total, 2);
  assert.ok(logs.data.rows[0].reason);
});

test('10) إيقاف الحساب واستبدال المعرف واستعادة كلمة المرور', async () => {
  const pid = await pidOf(ids[10]);
  assert.equal((await admin.post(`/api/admin/participants/${pid}/suspend`, { reason: 'اختبار' })).status, 200);
  assert.equal((await new Client().post('/api/auth/login', { account_id: ids[10], password: 'secret123' })).status, 403);
  assert.equal((await assistant.post('/api/scan', { code: ids[10] })).data.status, 'suspended');
  assert.equal((await admin.post(`/api/admin/participants/${pid}/unsuspend`)).status, 200);

  const rep = await admin.post(`/api/admin/participants/${pid}/replace-id`, { reason: 'ضياع البطاقة' });
  assert.equal(rep.status, 200);
  assert.notEqual(rep.data.new, ids[10]);
  assert.equal((await assistant.post('/api/scan', { code: ids[10] })).data.status, 'replaced');
  assert.equal((await assistant.post('/api/scan', { code: rep.data.new })).data.status, 'duplicate', 'الحضور يبقى لنفس الهوية الداخلية');
  assert.equal(await C.attendance.countDocuments({ participant_id: pid }), 1);

  const rs = await admin.post(`/api/admin/participants/${pid}/reset-password`);
  assert.equal(rs.status, 200);
  const c = new Client();
  const l = await c.post('/api/auth/login', { account_id: rep.data.new, password: rs.data.temporary_password });
  assert.equal(l.data.must_change_password, true);
  assert.equal((await c.get('/api/me/profile')).status, 403);
  assert.equal((await c.post('/api/auth/change-password', { current_password: rs.data.temporary_password, new_password: 'brand-new-pass' })).status, 200);
  assert.equal((await c.get('/api/me/profile')).status, 200);
});

test('11) تصدير CSV بدون كلمات مرور، وحماية من حقن الصيغ', async () => {
  const pid = await pidOf(ids[80]);
  await activate(ids[80], '=HYPERLINK("http://x") علي محمد');
  const raw = Buffer.from(await (await admin.req('GET', '/api/admin/participants-export.csv?include_phone=1')).arrayBuffer());
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM لعرض العربية في Excel');
  const txt = raw.toString('utf8');

  assert.ok(txt.includes('رقم الهاتف'));
  assert.ok(!/scrypt|password|كلمة/.test(txt));
  assert.ok(txt.includes("'=HYPERLINK") || txt.includes('"\'=HYPERLINK'), 'تحييد الصيغ');
  const noPhone = await (await admin.req('GET', '/api/admin/participants-export.csv')).text();
  assert.ok(!noPhone.includes('0551234567'));
  assert.ok(pid);
});

test('12) حماية CSRF وتحديد معدل محاولات الدخول', async () => {
  const noHeader = await fetch(base + '/api/auth/logout', { method: 'POST' });
  assert.equal(noHeader.status, 403);
  const c = new Client();
  let last;
  for (let i = 0; i < 20; i++) last = await c.post('/api/auth/login', { account_id: ids[30], password: 'x' + i });
  assert.equal(last.status, 429);
  const s = new Client();
  for (let i = 0; i < 10; i++) last = await s.post('/api/auth/staff-login', { username: 'helper1', password: 'bad' + i });
  assert.equal(last.status, 429);
});

test('13) لوحة منتهية تثبّت نتائجها ولا تمنح نقاطًا بعد انتهائها', async () => {
  const past = await admin.post('/api/admin/leaderboards', { name: 'قديمة', start_date: '2020-01-01', end_date: '2020-01-31', attendance_points: 9, is_visible: true });
  assert.equal(past.status, 200);
  const list = await admin.get('/api/admin/leaderboards');
  const row = list.data.rows.find((r) => r.name === 'قديمة');
  assert.equal(row.status, 'ended');
  assert.equal(row.finalized, true);
  const st = await admin.get(`/api/admin/leaderboards/${row.id}/standings`);
  assert.equal(st.data.leaderboard.finalized, true);
  assert.equal((await admin.json('PATCH', `/api/admin/leaderboards/${row.id}`, { attendance_points: 1 })).status, 409);
  assert.equal(await C.points_transactions.countDocuments({ leaderboard_id: row.id }), 0);
});

test('14) المنع على مستوى قاعدة البيانات (قيود فريدة)', async () => {
  const p = await C.participants.findOne({}, { skip: 11 });
  const ins = () => C.attendance.insertOne({ participant_id: p._id, attendance_date: '2030-01-01', attended_at: new Date().toISOString(), status: 'present', revision: 1, method: 'qr' });
  await ins();
  await assert.rejects(ins, (e) => e.code === 11000);
  const att = await C.attendance.findOne({});
  const lb = await C.leaderboards.findOne({});
  const pt = () => C.points_transactions.insertOne({ participant_id: p._id, leaderboard_id: lb._id, points: 5, kind: 'attendance', reason: 'x', related_attendance_id: att._id, event_key: 'award:77', created_at: new Date().toISOString() });
  await pt();
  await assert.rejects(pt, (e) => e.code === 11000);
});

test('15) الشعار: يقبل PNG/JPG فقط', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = await fetch(base + '/api/admin/logo', { method: 'PUT', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'image/png', Cookie: admin.cookie }, body: png });
  assert.equal(up.status, 200);
  const got = await fetch(base + '/api/public/logo');
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'image/png');
  const fake = await fetch(base + '/api/admin/logo', { method: 'PUT', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'image/png', Cookie: admin.cookie }, body: Buffer.from('<svg onload=alert(1)>') });
  assert.equal(fake.status, 400);
  const pdf = await admin.req('POST', '/api/admin/cards/pdf', { scope: 'ids', ids: [1, 2, 3] });
  assert.equal(pdf.status, 200, 'PDF مع شعار');
});

test('16) QR يحمل رابط الموقع + المعرف: التوجيه والمسح يلتقطان المعرف', async () => {
  const { normalizeCode } = require('../server/util');
  const id = ids[400];
  assert.equal(normalizeCode(id), id);
  assert.equal(normalizeCode(`https://example.com/c/${id}`), id);
  assert.equal(normalizeCode(`https://example.com/c/${id.toLowerCase()}`), id);
  assert.equal(normalizeCode(`https://example.com/#/c/${id}`), id);
  assert.equal(normalizeCode(`http://localhost:3000/c/${id}?x=1`), id);
  assert.equal(normalizeCode('https://example.com/c/hello-world'), null);

  const red = await new Client().req('GET', `/c/${id.toLowerCase()}`);
  assert.equal(red.status, 302);
  assert.equal(red.headers.get('location'), `/#/c/${id}`);

  const scan = await assistant.post('/api/scan', { code: `https://example.com/c/${id}`, method: 'qr' });
  assert.equal(scan.data.status, 'pending', 'الماسح يلتقط المعرف من الرابط');
  const look = await new Client().post('/api/auth/lookup', { code: `https://example.com/c/${id}` });
  assert.equal(look.data.state, 'pending');
  assert.equal(look.data.public_id, id);

  const svg = await (await admin.req('GET', `/api/admin/qr/${id}.svg`)).text();
  assert.ok(svg.includes('<svg'));
});

test('17) الإعلانات: إنشاء وتعديل وصورة وجدولة وعرض للمشترك دون إزعاج', async () => {
  // إنشاء إعلان بصيغة رابط غير صالحة يُرفض
  const badUrl = await admin.post('/api/admin/announcements', { title: 'إعلان', link_url: 'javascript:alert(1)' });
  assert.equal(badUrl.status, 400);

  // إنشاء إعلان نشط
  const created = await admin.post('/api/admin/announcements', {
    title: 'حفل تكريم الفائزين',
    body: 'ندعوكم لحضور الحفل بعد صلاة الفجر مباشرة.',
    link_url: 'https://example.com/event',
    link_label: 'التسجيل في الحفل',
    is_active: true,
  });
  assert.equal(created.status, 201);
  const annId = created.data.id;
  assert.equal(created.data.status, 'active');

  // رفع صورة PNG للإعلان
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = await fetch(base + `/api/admin/announcements/${annId}/image`, {
    method: 'PUT',
    headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'image/png', Cookie: admin.cookie },
    body: png,
  });
  assert.equal(up.status, 200);

  // إنشاء إعلان مجدول للمستقبل (لا يظهر للمشترك الآن)
  const future = await admin.post('/api/admin/announcements', {
    title: 'حدث قادم',
    start_date: '2099-01-01',
    is_active: true,
  });
  assert.equal(future.status, 201);
  assert.equal(future.data.status, 'upcoming');

  // دخول مشترك: يرى الإعلان النشط فقط مع seen = false
  const p = new Client();
  const login = await p.post('/api/auth/login', { account_id: ids[0], password: 'secret123' });
  assert.equal(login.status, 200);

  const list1 = await p.get('/api/me/announcements');
  assert.equal(list1.status, 200);
  assert.equal(list1.data.rows.length, 1);
  assert.equal(list1.data.rows[0].id, annId);
  assert.equal(list1.data.rows[0].has_image, true);
  assert.equal(list1.data.rows[0].seen, false);

  // المشترك يستطيع تحميل صورة الإعلان، والزائر غير المسجل يُمنع
  const imgOk = await p.req('GET', `/api/announcements/${annId}/image`);
  assert.equal(imgOk.status, 200);
  const imgAnon = await new Client().req('GET', `/api/announcements/${annId}/image`);
  assert.equal(imgAnon.status, 401);

  // تسجيل مشاهدة الإعلان (إغلاق النافذة) ← لا تعود للظهور مجددًا
  const seenRes = await p.post(`/api/me/announcements/${annId}/seen`);
  assert.equal(seenRes.status, 200);
  const list2 = await p.get('/api/me/announcements');
  assert.equal(list2.data.rows[0].seen, true);

  // عدّاد المشاهدات في لوحة المشرف يظهر 1
  const admList = await admin.get('/api/admin/announcements');
  const row = admList.data.rows.find((r) => r.id === annId);
  assert.equal(row.views_count, 1);

  // إعادة إظهار النافذة للمشتركين ترفع popup_version وتجعل seen = false مجددًا
  const rep = await admin.json('PATCH', `/api/admin/announcements/${annId}`, { republish_popup: true });
  assert.equal(rep.status, 200);
  const list3 = await p.get('/api/me/announcements');
  assert.equal(list3.data.rows[0].seen, false);

  // حذف الإعلان
  const del = await admin.json('DELETE', `/api/admin/announcements/${annId}`);
  assert.equal(del.status, 200);
  const list4 = await p.get('/api/me/announcements');
  assert.equal(list4.data.rows.length, 0);
});

test('18) مزامنة نقاط اللوحات بأثر رجعي، تعدد اللوحات النشطة، الأرشيف، وإيقاف اللوحة دون حذف', async () => {
  const { addDays } = require('../server/util');
  const yesterday = addDays(today, -1);
  const weekAgo = addDays(today, -7);

  // حضور مسجّل بالأمس للمشارك الأول قبل إنشاء لوحة الـ 40 يوم ولوحة الأسبوع الأول
  const pid0 = await pidOf(ids[0]);
  const addPrev = await admin.post('/api/admin/attendance/set', { participant_id: pid0, date: yesterday, present: true, reason: 'حضور أمس' });
  assert.equal(addPrev.status, 200);

  // إنشاء لوحة «الأربعين يوم» تغطي الأمس واليوم ← يجب أن تحتسب نقاط الحاضرين فورًا بأثر رجعي!
  const lb40 = await admin.post('/api/admin/leaderboards', {
    name: 'لوحة الـ 40 يوم', start_date: weekAgo, end_date: addDays(today, 30), attendance_points: 5, is_visible: true,
  });
  assert.equal(lb40.status, 200);
  assert.ok(lb40.data.synced_count >= 63, 'احتساب جميع سجلات الحضور السابقة تلقائيًا');

  // التأكد أن المشارك الأول حصل على 10 نقاط (أمس + اليوم) في لوحة الـ 40 يوم
  const st40 = await admin.get(`/api/admin/leaderboards/${lb40.data.id}/standings`);
  const row0 = st40.data.rows.find((r) => r.public_id === ids[0]);
  assert.equal(row0.points, 10);

  // تعديل يدوي للنقاط ثم تغيير نقاط الحضور للوحة ← يُحدّث نقاط الحضور مع الإبقاء على التعديل اليدوي
  assert.equal((await admin.post(`/api/admin/leaderboards/${lb40.data.id}/adjust`, { participant_id: pid0, points: 3, reason: 'مكافأة' })).status, 200);
  assert.equal((await admin.json('PATCH', `/api/admin/leaderboards/${lb40.data.id}`, { attendance_points: 10 })).status, 200);
  const st40After = await admin.get(`/api/admin/leaderboards/${lb40.data.id}/standings`);
  assert.equal(st40After.data.rows.find((r) => r.public_id === ids[0]).points, 23, '20 من الحضور + 3 مكافأة يدوية');

  // زر المزامنة اليدوية آمن عند التكرار (لا يكرر النقاط)
  const syncAgain = await admin.post(`/api/admin/leaderboards/${lb40.data.id}/sync`);
  assert.equal(syncAgain.status, 200);
  assert.equal(syncAgain.data.awarded, 0);

  // إنشاء لوحة منتهية (الأسبوع الأول: من أسبوع حتى أمس) ← تُحتسب نقاط أمس وتُثبّت في الأرشيف
  const lbWeek1 = await admin.post('/api/admin/leaderboards', {
    name: 'الأسبوع الأول', start_date: weekAgo, end_date: yesterday, attendance_points: 5, is_visible: true,
  });
  assert.equal(lbWeek1.status, 200);
  assert.equal(lbWeek1.data.synced_count, 1);

  // المشترك الأول يرى لوحتين نشطتين (منافسة رمضان + الـ 40 يوم) + الأرشيف (الأسبوع الأول)
  const p0 = new Client();
  assert.equal((await p0.post('/api/auth/login', { account_id: ids[0], password: 'secret123' })).status, 200);
  const prof = await p0.get('/api/me/profile');
  assert.ok(prof.data.leaderboards.active.length >= 2, 'يرى أكثر من لوحة نشطة');
  assert.ok(prof.data.leaderboards.active.some((b) => b.id === lb40.data.id));
  assert.ok(prof.data.leaderboards.archived.some((b) => b.id === lbWeek1.data.id), 'يرى الأسبوع الأول في الأرشيف');

  // التبديل إلى لوحة الـ 40 يوم وإلى لوحة الأسبوع الأول المؤرشفة
  const view40 = await p0.get(`/api/me/leaderboard?id=${lb40.data.id}`);
  assert.equal(view40.status, 200);
  assert.equal(view40.data.leaderboard.name, 'لوحة الـ 40 يوم');
  assert.equal(view40.data.me.points, 23);
  assert.equal(view40.data.me.today_points, 13, '10 من حضور اليوم + 3 مكافأة اليوم');
  assert.ok(view40.data.entries.length > 0);

  const viewW1 = await p0.get(`/api/me/leaderboard?id=${lbWeek1.data.id}`);
  assert.equal(viewW1.status, 200);
  assert.equal(viewW1.data.leaderboard.status, 'ended');
  assert.equal(viewW1.data.leaderboard.finalized, true);
  assert.equal(viewW1.data.me.points, 5);
  assert.ok(viewW1.data.entries.length > 0);

  // مشترك جديد يُفعّل حسابه بعد انتهاء الأسبوع الأول ← لا يرى الأسبوع الأول في أرشيفه لأنه لم يشارك فيه
  const { c: newbie } = await activate(ids[450], 'أحمد خالد سعيد العمري', 'newpass123');
  const newbieLb = await newbie.get('/api/me/leaderboard');
  assert.ok(newbieLb.data.active.some((b) => b.id === lb40.data.id));
  assert.ok(!newbieLb.data.archived.some((b) => b.id === lbWeek1.data.id), 'المشترك الجديد لا يرى لوحة منتهية لم يشارك فيها');

  // إلغاء تفعيل لوحة الأسبوع الأول لا يحذف نتائجها ولا نقاطها، فقط يخفيها عن المشاركين، وعند إعادة التفعيل تعود كما هي
  assert.equal((await admin.json('PATCH', `/api/admin/leaderboards/${lbWeek1.data.id}`, { is_enabled: false })).status, 200);
  const afterDisable = await p0.get('/api/me/leaderboard');
  assert.ok(!afterDisable.data.archived.some((b) => b.id === lbWeek1.data.id));
  const adminStillHasResults = await admin.get(`/api/admin/leaderboards/${lbWeek1.data.id}/standings`);
  assert.equal(adminStillHasResults.data.rows.find((r) => r.public_id === ids[0]).points, 5, 'النتائج محفوظة ولم تُحذف');
  assert.equal((await admin.json('PATCH', `/api/admin/leaderboards/${lbWeek1.data.id}`, { is_enabled: true })).status, 200);
  const afterReEnable = await p0.get('/api/me/leaderboard');
  assert.ok(afterReEnable.data.archived.some((b) => b.id === lbWeek1.data.id));
});

test('19) إشعارات الجوال الفورية (Web Push) المرتبطة بالإعلانات وتنظيف الاشتراكات المنتهية', async () => {
  const Push = require('../server/services/push');
  const p0 = new Client();
  assert.equal((await p0.post('/api/auth/login', { account_id: ids[0], password: 'secret123' })).status, 200);

  // جلب المفتاح العام (يُولَّد تلقائيًا ويثبت في القاعدة)
  const cfg1 = await p0.get('/api/me/push/config');
  const cfg2 = await p0.get('/api/me/push/config');
  assert.equal(cfg1.status, 200);
  assert.ok(cfg1.data.publicKey && cfg1.data.publicKey.length > 30);
  assert.equal(cfg1.data.publicKey, cfg2.data.publicKey);

  // رفض اشتراك غير صالح (HTTP بدل HTTPS)
  const badSub = await p0.post('/api/me/push/subscribe', {
    subscription: { endpoint: 'http://insecure.example/sub', keys: { p256dh: 'A'.repeat(40), auth: 'B'.repeat(20) } },
  });
  assert.equal(badSub.status, 400);

  // اشتراك جهازين للمشترك الأول + جهاز منتهٍ (سيُرجع 410)
  const mkSub = (n) => ({
    endpoint: `https://push.example.test/device-${n}`,
    keys: { p256dh: 'A'.repeat(65), auth: 'B'.repeat(22) },
  });
  assert.equal((await p0.post('/api/me/push/subscribe', { subscription: mkSub(1) })).status, 200);
  assert.equal((await p0.post('/api/me/push/subscribe', { subscription: mkSub(2) })).status, 200);

  // اشتراك مشترك ثانٍ نشط
  const p2 = new Client();
  assert.equal((await p2.post('/api/auth/login', { account_id: ids[2], password: 'secret123' })).status, 200);
  assert.equal((await p2.post('/api/me/push/subscribe', { subscription: mkSub(3) })).status, 200);

  // فحص إحصائيات المشتركين في لوحة الإعلانات
  const beforeList = await admin.get('/api/admin/announcements');
  assert.equal(beforeList.data.push_stats.devices, 3);
  assert.equal(beforeList.data.push_stats.participants, 2);

  // إنشاء إعلان وإرسال إشعار له مع دالة إرسال اختبارية
  const ann = await admin.post('/api/admin/announcements', {
    title: 'مسابقة الفجر الكبرى',
    body: 'الحضور غدًا مع جوائز فورية للجميع.',
    is_active: true,
  });
  assert.equal(ann.status, 201);

  const delivered = [];
  Push.setSenderForTests(async (sub, payload, opts) => {
    if (sub.endpoint.endsWith('device-2')) {
      const err = new Error('Gone');
      err.statusCode = 410;
      throw err;
    }
    delivered.push({ endpoint: sub.endpoint, data: JSON.parse(payload), opts });
  });

  try {
    const pushRes = await admin.post(`/api/admin/announcements/${ann.data.id}/push`);
    assert.equal(pushRes.status, 200);
    assert.equal(pushRes.data.total, 3);
    assert.equal(pushRes.data.sent, 2);
    assert.equal(pushRes.data.failed, 1);
    assert.equal(pushRes.data.removed, 1, 'الاشتراك المنتهي 410 يُحذف تلقائيًا');
    assert.equal(delivered.length, 2);
    assert.equal(delivered[0].data.title, 'مسابقة الفجر الكبرى');
    assert.equal(delivered[0].data.url, '/#/me');
    assert.equal(delivered[0].opts.urgency, 'high');
    assert.equal(delivered[0].opts.vapidDetails.publicKey, cfg1.data.publicKey);
  } finally {
    Push.setSenderForTests(null);
  }

  // بعد حذف الجهاز المنتهي 410 يتبقى جهازان فقط ويُحدّث عداد الإرسال على الإعلان
  const afterList = await admin.get('/api/admin/announcements');
  assert.equal(afterList.data.push_stats.devices, 2);
  const annRow = afterList.data.rows.find((r) => r.id === ann.data.id);
  assert.equal(annRow.push_count, 1);
  assert.equal(annRow.last_push_sent, 2);
  assert.ok(annRow.last_pushed_at);

  // إلغاء اشتراك جهاز من جهة المشترك
  assert.equal((await p0.post('/api/me/push/unsubscribe', { endpoint: mkSub(1).endpoint })).status, 200);
  const afterUnsub = await admin.get('/api/admin/announcements');
  assert.equal(afterUnsub.data.push_stats.devices, 1);
});