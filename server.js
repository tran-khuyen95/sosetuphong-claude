// Sổ Setup Phòng – máy chủ API + phục vụ giao diện
// Chạy được 2 kiểu: "npm start" (máy chủ thường) hoặc làm hàm serverless trên Vercel (api/index.js).
require('./src/env');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');

const { q, one, T, now, audit, ensureSchema } = require('./src/db');
const auth = require('./src/auth');
const store = require('./src/store');
const rt = require('./src/realtime');
const storage = require('./src/storage');
const supa = require('./src/supabase');
const { err } = auth;

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
// Vercel giới hạn thân request ~4.5 MB; app đã tự nén ảnh trước khi tải lên
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_MB || (process.env.VERCEL ? 4 : 10)) * 1024 * 1024;
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

const app = express();
app.disable('x-powered-by');
const TRUST_PROXY = process.env.TRUST_PROXY || (process.env.VERCEL ? '1' : '');
if (TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(TRUST_PROXY) ? Number(TRUST_PROXY) : TRUST_PROXY);

// ---- headers bảo mật cơ bản
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' });
  next();
});

const wrap = fn => (req, res, next) => { try { const r = fn(req, res, next); if (r && r.then) r.catch(next); } catch (e) { next(e); } };

// ---- khởi tạo CSDL (tạo bảng + admin đầu tiên) một lần cho mỗi tiến trình
let ready = null;
function init() {
  return (ready ||= (async () => {
    await ensureSchema();
    const first = await auth.ensureFirstAdmin();
    if (first) {
      console.log('\n=== Đã tạo tài khoản quản trị đầu tiên ===');
      console.log('  Tên đăng nhập:', first.username);
      console.log('  Mật khẩu     :', first.generated ? first.password + ' (ngẫu nhiên – hãy đổi sau khi đăng nhập)' : '(lấy từ biến ADMIN_PASSWORD)');
      console.log('==========================================\n');
    }
  })().catch(e => { ready = null; throw e; }));
}
const needsDb = p => p.startsWith('/api/') || p.startsWith('/_blob/');
app.use((req, _res, next) => (needsDb(req.path) && req.path !== '/api/health' && req.path !== '/api/config' ? init().then(() => next(), next) : next()));
app.use(auth.cookies, (req, res, next) => (needsDb(req.path) ? auth.loadUser(req, res, next) : next()));

// ---- chống CSRF: mọi request ghi vào /api phải có header X-SSP (trình duyệt khác site không tự gửi được)
app.use('/api', (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.get('X-SSP') === '1') return next();
  next(err('permission_denied', 'Thiếu header X-SSP'));
});

const json = express.json({ limit: process.env.JSON_LIMIT || (process.env.VERCEL ? '4mb' : '25mb') });

/* =================== CẤU HÌNH CHO TRÌNH DUYỆT =================== */
// Chỉ trả khoá công khai (publishable/anon) để trình duyệt nghe kênh realtime; không bao giờ trả khoá bí mật.
app.get('/api/config', (_req, res) => res.json(supa.enabled && supa.PUBLIC_KEY
  ? { realtime: 'supabase', url: supa.URL, key: supa.PUBLIC_KEY, topic: supa.TOPIC }
  : { realtime: supa.enabled ? 'poll' : 'sse' }));

/* =================== AUTH =================== */
app.post('/api/auth/login', json, wrap(async (req, res) => res.json({ user: await auth.login(req, res) })));
app.post('/api/auth/logout', wrap(async (req, res) => { await auth.logout(req, res); res.json({ ok: true }); }));
app.get('/api/auth/me', auth.requireAuth, (req, res) => res.json({ user: req.user }));
app.post('/api/auth/password', auth.requireAuth, json, wrap(async (req, res) => {
  const { current, next: nw } = req.body || {};
  const u = await one(`SELECT * FROM ${T('users')} WHERE id=$1`, [req.user.id]);
  if (!auth.verifyPassword(current || '', u.password_hash)) throw err('invalid_argument', 'Mật khẩu hiện tại không đúng');
  if (String(nw || '').length < 8) throw err('invalid_argument', 'Mật khẩu mới tối thiểu 8 ký tự');
  await q(`UPDATE ${T('users')} SET password_hash=$1 WHERE id=$2`, [auth.hashPassword(nw), u.id]);
  await audit(u.id, 'user.password', null, null);
  res.json({ ok: true });
}));

/* =================== USERS =================== */
// tên hiển thị "Cập nhật bởi …" trong app
app.get('/api/users/profiles', auth.requireAuth, wrap(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 200);
  const out = {};
  if (ids.length) {
    const rows = await q(`SELECT id,name FROM ${T('users')} WHERE id = ANY($1::text[])`, [ids]);
    rows.forEach(r => { out[r.id] = { name: r.name, isMe: r.id === req.user.id }; });
  }
  res.json(out);
}));
app.get('/api/users', auth.requireAdmin, wrap(async (_req, res) =>
  res.json({ users: (await q(`SELECT * FROM ${T('users')} ORDER BY created_at`)).map(auth.publicUser) })));
app.post('/api/users', auth.requireAdmin, json, wrap(async (req, res) => {
  const u = await auth.createUser(req.body || {});
  await audit(req.user.id, 'user.create', null, { id: u.id, username: u.username, role: u.role });
  res.status(201).json({ user: u });
}));
app.patch('/api/users/:id', auth.requireAdmin, json, wrap(async (req, res) => {
  const u = await one(`SELECT * FROM ${T('users')} WHERE id=$1`, [req.params.id]);
  if (!u) throw err('not_found', 'Không tìm thấy tài khoản');
  const b = req.body || {};
  const role = b.role ?? u.role, active = b.active === undefined ? !!u.active : !!b.active;
  if (!auth.ROLES.includes(role)) throw err('invalid_argument', 'Vai trò không hợp lệ');
  if (u.role === 'admin' && (role !== 'admin' || !active)) {
    const { n } = await one(`SELECT COUNT(*) n FROM ${T('users')} WHERE role='admin' AND active`);
    if (n <= 1) throw err('failed_precondition', 'Phải còn ít nhất 1 quản trị viên đang hoạt động');
  }
  if (b.password && String(b.password).length < 8) throw err('invalid_argument', 'Mật khẩu tối thiểu 8 ký tự');
  await q(`UPDATE ${T('users')} SET name=$1, role=$2, active=$3 WHERE id=$4`, [String(b.name ?? u.name).slice(0, 80), role, active, u.id]);
  if (b.password) await q(`UPDATE ${T('users')} SET password_hash=$1 WHERE id=$2`, [auth.hashPassword(b.password), u.id]);
  if (!active || b.password) await q(`DELETE FROM ${T('sessions')} WHERE user_id=$1`, [u.id]); // đăng xuất khỏi mọi máy
  await audit(req.user.id, 'user.update', null, { id: u.id, role, active, passwordReset: !!b.password });
  res.json({ user: auth.publicUser(await one(`SELECT * FROM ${T('users')} WHERE id=$1`, [u.id])) });
}));

/* =================== DỮ LIỆU (collection / document) =================== */
// GET  /api/db/projects                 -> danh sách document của collection
// GET  /api/db/projects/{id}            -> 1 document
// PUT  /api/db/projects/{id}            -> ghi đè (set)
// PATCH /api/db/projects/{id}           -> cập nhật một phần (update)
// DELETE /api/db/projects/{id}          -> xoá (kèm collection con)
const dbPath = req => store.parsePath(req.params[0]);
app.get('/api/db/*', auth.requireAuth, wrap(async (req, res) => {
  const p = dbPath(req);
  res.set('Cache-Control', 'no-store');
  if (!p.isDoc) return res.json({ collection: p.collection, docs: await store.list(p.collection) });
  const d = await store.get(p.path);
  res.json(d ? { exists: true, ...d } : { exists: false, id: p.id });
}));
app.put('/api/db/*', auth.requireWrite, json, wrap(async (req, res) => {
  const p = dbPath(req); if (!p.isDoc) throw err('invalid_argument', 'Cần đường dẫn document');
  res.json(await store.set(p, (req.body || {}).data, req.user.id));
}));
app.patch('/api/db/*', auth.requireWrite, json, wrap(async (req, res) => {
  const p = dbPath(req); if (!p.isDoc) throw err('invalid_argument', 'Cần đường dẫn document');
  res.json(await store.update(p, (req.body || {}).data, req.user.id));
}));
app.delete('/api/db/*', auth.requireWrite, wrap(async (req, res) => {
  const p = dbPath(req); if (!p.isDoc) throw err('invalid_argument', 'Cần đường dẫn document');
  await store.remove(p, req.user.id); res.json({ ok: true });
}));

/* =================== REALTIME (chỉ khi chạy cục bộ, không có Supabase) =================== */
app.get('/api/events', auth.requireAuth, rt.subscribe);

/* =================== ẢNH (assets) =================== */
app.post('/api/assets', auth.requireWrite,
  express.raw({ type: () => true, limit: MAX_UPLOAD }),
  wrap(async (req, res) => {
    const mime = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!IMAGE_TYPES[mime]) throw err('unsupported_type', 'Chỉ nhận ảnh JPG, PNG, WEBP, GIF');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw err('invalid_argument', 'File rỗng');
    const id = 'a' + crypto.randomBytes(12).toString('hex');
    await storage.put(id, req.body, mime);
    let filename = ''; try { filename = decodeURIComponent(req.get('x-filename') || '').slice(0, 200); } catch (_) {}
    await q(`INSERT INTO ${T('assets')} (id,filename,mime,size,sha256,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, filename, mime, req.body.length, crypto.createHash('sha256').update(req.body).digest('hex'), req.user.id, now()]);
    await audit(req.user.id, 'asset.upload', null, { id, filename, size: req.body.length });
    res.status(201).json({ id, url: '/_blob/' + id, mime, size: req.body.length });
  }));
// App gọi ảnh qua /_blob/{id}
app.get('/_blob/:id', auth.requireAuth, wrap(async (req, res, next) => {
  const a = /^[A-Za-z0-9_-]{1,64}$/.test(req.params.id) && await one(`SELECT * FROM ${T('assets')} WHERE id=$1`, [req.params.id]);
  const loc = a && await storage.locate(a.id);
  if (!loc) return next(err('not_found', 'Không có ảnh'));
  if (loc.redirect) {
    res.set('Cache-Control', `private, max-age=${loc.maxAge}`);
    return res.redirect(302, loc.redirect);
  }
  res.set({ 'Content-Type': a.mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
  res.sendFile(loc.file);
}));

/* =================== QUẢN TRỊ: nhật ký, sao lưu, thống kê =================== */
app.get('/api/audit', auth.requireAdmin, wrap(async (req, res) => {
  const limit = Math.min(500, Number(req.query.limit) || 100);
  const where = [], args = [];
  const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
  if (req.query.path) add('a.path LIKE ?', String(req.query.path) + '%');
  if (req.query.user) add('a.user_id=?', String(req.query.user));
  if (req.query.before) add('a.id<?', Number(req.query.before) || 0);
  args.push(limit);
  const rows = await q(`SELECT a.id,a.at,a.user_id,a.action,a.path,a.detail, u.name user_name FROM ${T('audit_log')} a LEFT JOIN ${T('users')} u ON u.id=a.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT $${args.length}`, args);
  res.json({ entries: rows.map(r => ({ ...r, detail: r.detail ? safeParse(r.detail) : null })) });
}));
app.get('/api/backup', auth.requireAdmin, wrap(async (req, res) => {
  await audit(req.user.id, 'backup.export', null, null);
  res.set('Content-Disposition', `attachment; filename="so-setup-phong-${now().slice(0, 10)}.json"`);
  res.json({ app: 'so-setup-phong', version: 1, exportedAt: now(), documents: await store.exportAll() });
}));
app.post('/api/backup/import', auth.requireAdmin, json, wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await store.importAll(b.documents, { replace: b.replace === true }, req.user.id));
}));
app.get('/api/stats', auth.requireAuth, wrap(async (_req, res) => res.json({
  collections: await store.stats(),
  assets: await one(`SELECT COUNT(*) n, COALESCE(SUM(size),0)::bigint bytes FROM ${T('assets')}`),
  users: (await one(`SELECT COUNT(*) n FROM ${T('users')} WHERE active`)).n,
  online: rt.count(),
})));
app.get('/api/health', (_req, res) => res.json({ ok: true, time: now() }));

/* =================== GIAO DIỆN =================== */
// Trên Vercel, thư mục public/ được phục vụ tĩnh trực tiếp; các route dưới đây dùng khi chạy "npm start".
const PUB = path.join(__dirname, 'public');
app.get(['/', '/index.html'], (req, res) => {
  if (!fs.existsSync(path.join(PUB, 'index.html'))) return res.status(500).send('Chưa build giao diện: chạy "npm run build"');
  res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(PUB, 'index.html'));
});
app.get('/flow.md', (_req, res) => res.type('text/markdown; charset=utf-8').sendFile(path.join(PUB, 'flow.md')));
app.use(express.static(PUB, { index: false, setHeaders: r => r.set('Cache-Control', 'no-cache') }));

/* =================== LỖI =================== */
app.use('/api', (_req, _res, next) => next(err('not_found', 'API không tồn tại')));
app.use((e, req, res, _next) => {
  if (e.type === 'entity.too.large') e = err('too_large', 'Dữ liệu gửi lên quá lớn');
  if (e.type === 'entity.parse.failed') e = err('invalid_argument', 'JSON không hợp lệ');
  const status = e.status || 500;
  if (status >= 500) console.error(e);
  const body = { code: e.code || 'internal', message: status >= 500 ? (e.expose ? e.message : 'Lỗi máy chủ') : e.message };
  if (req.path.startsWith('/api') || req.path.startsWith('/_blob')) return res.status(status).json(body);
  res.status(status).send(body.message);
});

function safeParse(s) { try { return JSON.parse(s); } catch (_) { return s; } }

if (require.main === module) {
  init().then(() => app.listen(PORT, HOST, () => console.log(`Sổ Setup Phòng đang chạy: http://localhost:${PORT}`)),
    e => { console.error('Không khởi động được:', e.message); process.exit(1); });
}

module.exports = app;
module.exports.init = init;
