// Kiểm thử nhanh toàn bộ API trên CSDL tạm: npm test
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ssp-test-'));
process.env.ADMIN_PASSWORD = 'admin-pass-123';

const app = require('../server');
const auth = require('../src/auth');
auth.ensureFirstAdmin();

const srv = app.listen(0);
const base = `http://127.0.0.1:${srv.address().port}`;
const jar = {};
async function call(who, method, url, body, extra = {}) {
  const headers = { 'X-SSP': '1', ...(extra.headers || {}) };
  if (jar[who]) headers.cookie = jar[who];
  let payload = extra.raw;
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(base + url, { method, headers, body: payload });
  const sc = r.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch (_) { j = t; }
  return { status: r.status, body: j };
}
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; console.log('  ✓', m); };

(async () => {
  try {
    ok((await call('x', 'GET', '/api/db/projects')).status === 401, 'chưa đăng nhập bị chặn 401');
    ok((await call('a', 'POST', '/api/auth/login', { username: 'admin', password: 'sai' })).status === 401, 'sai mật khẩu bị từ chối');
    const me = await call('a', 'POST', '/api/auth/login', { username: 'admin', password: 'admin-pass-123' });
    ok(me.status === 200 && me.body.user.role === 'admin', 'admin đăng nhập được');
    ok((await call('a', 'PUT', '/api/db/projects/p1', { data: {} }, { headers: { 'X-SSP': '' } })).status === 403, 'thiếu header X-SSP bị chặn (CSRF)');

    // CRUD dự án
    const proj = { name: '195 Trần Cung', rooms: ['201', '202'], stage: 'plan', roomType: 'Studio' };
    ok((await call('a', 'PUT', '/api/db/projects/p1', { data: proj })).status === 200, 'tạo dự án (set)');
    ok((await call('a', 'PUT', '/api/db/projects/p1/lines/l1', { data: { name: 'Giường', qtyPerRoom: 1, ordered: 0 } })).status === 200, 'tạo dòng đồ');
    ok((await call('a', 'PUT', '/api/db/projects/p1/checks/r-201', { data: { l1: 'ok' } })).status === 200, 'lưu kiểm phòng');
    const up = await call('a', 'PATCH', '/api/db/projects/p1', { data: { stage: 'buy' } });
    ok(up.body.data.stage === 'buy' && up.body.data.name === proj.name && up.body.version === 2, 'update gộp trường + tăng version');
    ok((await call('a', 'PATCH', '/api/db/projects/khong-co', { data: { a: 1 } })).status === 404, 'update bản ghi không tồn tại -> 404');
    ok((await call('a', 'PUT', '/api/db/hack/x', { data: {} })).status === 400, 'collection lạ bị từ chối');
    ok((await call('a', 'PUT', '/api/db/projects/a b', { data: {} })).status === 400, 'id có ký tự lạ bị từ chối');
    const list = await call('a', 'GET', '/api/db/projects/p1/lines');
    ok(list.body.docs.length === 1 && list.body.docs[0].id === 'l1', 'đọc collection con');

    // Người dùng & phân quyền
    ok((await call('a', 'POST', '/api/users', { username: 'xem', name: 'Người xem', password: 'viewer-123', role: 'viewer' })).status === 201, 'admin tạo tài khoản chỉ xem');
    await call('v', 'POST', '/api/auth/login', { username: 'xem', password: 'viewer-123' });
    ok((await call('v', 'GET', '/api/db/projects')).body.docs.length === 1, 'viewer đọc được');
    const w = await call('v', 'PATCH', '/api/db/projects/p1', { data: { stage: 'live' } });
    ok(w.status === 403 && w.body.code === 'permission_denied', 'viewer không ghi được (permission_denied)');
    ok((await call('v', 'GET', '/api/users')).status === 403, 'viewer không xem được danh sách người dùng');
    const prof = await call('v', 'GET', '/api/users/profiles?ids=' + me.body.user.id);
    ok(prof.body[me.body.user.id].name === 'Quản trị', 'profiles trả tên người cập nhật');

    // Ảnh
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const a = await call('a', 'POST', '/api/assets', undefined, { raw: png, headers: { 'Content-Type': 'image/png' } });
    ok(a.status === 201 && a.body.url.startsWith('/_blob/'), 'tải ảnh lên');
    ok((await call('v', 'GET', a.body.url)).status === 200, 'xem ảnh qua /_blob');
    const bad = await call('a', 'POST', '/api/assets', undefined, { raw: Buffer.from('<svg/>'), headers: { 'Content-Type': 'image/svg+xml' } });
    ok(bad.status === 415 && bad.body.code === 'unsupported_type', 'chặn file SVG/không phải ảnh');

    // Realtime: SSE nhận sự kiện change
    const ctl = new AbortController();
    const es = await fetch(base + '/api/events', { headers: { cookie: jar.v }, signal: ctl.signal });
    const reader = es.body.getReader(); let buf = '';
    const got = (async () => { while (!buf.includes('event: change')) { const { value } = await reader.read(); buf += Buffer.from(value).toString(); } })();
    await new Promise(r => setTimeout(r, 50));
    await call('a', 'PATCH', '/api/db/projects/p1/lines/l1', { data: { ordered: 2 } });
    await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error('SSE timeout')), 2000))]);
    ok(buf.includes('projects/p1/lines'), 'SSE báo collection vừa đổi cho trình duyệt khác');
    ctl.abort();

    // Xoá dây chuyền + sao lưu/nhập
    const bk = await call('a', 'GET', '/api/backup');
    ok(bk.body.documents.length === 3, 'sao lưu đủ 3 bản ghi');
    await call('a', 'DELETE', '/api/db/projects/p1');
    ok((await call('a', 'GET', '/api/db/projects/p1/lines')).body.docs.length === 0, 'xoá dự án xoá luôn lines/checks');
    ok((await call('a', 'POST', '/api/backup/import', { documents: bk.body.documents })).body.imported === 3, 'nhập lại từ sao lưu');
    ok((await call('a', 'GET', '/api/db/projects/p1/checks/r-201')).body.data.l1 === 'ok', 'dữ liệu khôi phục đúng');
    const au = await call('a', 'GET', '/api/audit?path=projects/p1');
    ok(au.body.entries.some(e => e.action === 'doc.delete'), 'nhật ký ghi lại thao tác xoá');
    ok((await call('a', 'PATCH', '/api/users/' + me.body.user.id, { role: 'editor' })).status === 409, 'không hạ quyền admin cuối cùng');
    ok((await call('a', 'GET', '/flow.md')).status === 200, 'phục vụ sơ đồ luồng');
    console.log(`\nĐạt ${n} kiểm tra.`);
    srv.close(); process.exit(0);
  } catch (e) { console.error('\n✗ LỖI:', e.message); srv.close(); process.exit(1); }
})();
