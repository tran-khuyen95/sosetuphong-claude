// Sổ Setup Phòng – máy chủ API + phục vụ giao diện
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');

const { db, UPLOAD_DIR, now, audit } = require('./src/db');
const auth = require('./src/auth');
const store = require('./src/store');
const rt = require('./src/realtime');
const { err } = auth;

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_MB || 10) * 1024 * 1024;
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);

// ---- headers bảo mật cơ bản
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' });
  next();
});
app.use(auth.cookies, auth.loadUser);

// ---- chống CSRF: mọi request ghi vào /api phải có header X-SSP (trình duyệt khác site không tự gửi được)
app.use('/api', (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.get('X-SSP') === '1') return next();
  next(err('permission_denied', 'Thiếu header X-SSP'));
});

const json = express.json({ limit: process.env.JSON_LIMIT || '25mb' });
const wrap = fn => (req, res, next) => { try { const r = fn(req, res, next); if (r && r.then) r.catch(next); } catch (e) { next(e); } };

/* =================== AUTH =================== */
app.post('/api/auth/login', json, wrap((req, res) => res.json({ user: auth.login(req, res) })));
app.post('/api/auth/logout', wrap((req, res) => { auth.logout(req, res); res.json({ ok: true }); }));
app.get('/api/auth/me', auth.requireAuth, (req, res) => res.json({ user: req.user }));
app.post('/api/auth/password', auth.requireAuth, json, wrap((req, res) => {
  const { current, next: nw } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!auth.verifyPassword(current || '', u.password_hash)) throw err('invalid_argument', 'Mật khẩu hiện tại không đúng');
  if (String(nw || '').length < 8) throw err('invalid_argument', 'Mật khẩu mới tối thiểu 8 ký tự');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(auth.hashPassword(nw), u.id);
  audit(u.id, 'user.password', null, null);
  res.json({ ok: true });
}));

/* =================== USERS =================== */
// tên hiển thị "Cập nhật bởi …" trong app
app.get('/api/users/profiles', auth.requireAuth, (req, res) => {
  const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 200);
  const out = {};
  if (ids.length) {
    const rows = db.prepare(`SELECT id,name FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    rows.forEach(r => { out[r.id] = { name: r.name, isMe: r.id === req.user.id }; });
  }
  res.json(out);
});
app.get('/api/users', auth.requireAdmin, (_req, res) =>
  res.json({ users: db.prepare('SELECT * FROM users ORDER BY created_at').all().map(auth.publicUser) }));
app.post('/api/users', auth.requireAdmin, json, wrap((req, res) => {
  const u = auth.createUser(req.body || {});
  audit(req.user.id, 'user.create', null, { id: u.id, username: u.username, role: u.role });
  res.status(201).json({ user: u });
}));
app.patch('/api/users/:id', auth.requireAdmin, json, wrap((req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) throw err('not_found', 'Không tìm thấy tài khoản');
  const b = req.body || {};
  const role = b.role ?? u.role, active = b.active === undefined ? !!u.active : !!b.active;
  if (!auth.ROLES.includes(role)) throw err('invalid_argument', 'Vai trò không hợp lệ');
  if (u.role === 'admin' && (role !== 'admin' || !active)) {
    const admins = db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1").get().n;
    if (admins <= 1) throw err('failed_precondition', 'Phải còn ít nhất 1 quản trị viên đang hoạt động');
  }
  db.prepare('UPDATE users SET name=?, role=?, active=? WHERE id=?').run(String(b.name ?? u.name).slice(0, 80), role, active ? 1 : 0, u.id);
  if (b.password) {
    if (String(b.password).length < 8) throw err('invalid_argument', 'Mật khẩu tối thiểu 8 ký tự');
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(auth.hashPassword(b.password), u.id);
  }
  if (!active || b.password) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); // đăng xuất khỏi mọi máy
  audit(req.user.id, 'user.update', null, { id: u.id, role, active, passwordReset: !!b.password });
  res.json({ user: auth.publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(u.id)) });
}));

/* =================== DỮ LIỆU (collection / document) =================== */
// GET  /api/db/projects                 -> danh sách document của collection
// GET  /api/db/projects/{id}            -> 1 document
// PUT  /api/db/projects/{id}            -> ghi đè (set)
// PATCH /api/db/projects/{id}           -> cập nhật một phần (update)
// DELETE /api/db/projects/{id}          -> xoá (kèm collection con)
const dbPath = req => store.parsePath(req.params[0]);
app.get('/api/db/*', auth.requireAuth, wrap((req, res) => {
  const p = dbPath(req);
  if (!p.isDoc) return res.json({ collection: p.collection, docs: store.list(p.collection) });
  const d = store.get(p.path);
  res.json(d ? { exists: true, ...d } : { exists: false, id: p.id });
}));
app.put('/api/db/*', auth.requireWrite, json, wrap((req, res) => {
  const p = dbPath(req); if (!p.isDoc) throw err('invalid_argument', 'Cần đường dẫn document');
  res.json(store.set(p, (req.body || {}).data, req.user.id));
}));
app.patch('/api/db/*', auth.requireWrite, json, wrap((req, res) => {
  const p = dbPath(req); if (!p.isDoc) throw err('invalid_argument', 'Cần đường dẫn document');
  res.json(store.update(p, (req.body || {}).data, req.user.id));
}));
app.delete('/api/db/*', auth.requireWrite, wrap((req, res) => {
  const p = dbPath(req); if (!p.isDoc) throw err('invalid_argument', 'Cần đường dẫn document');
  store.remove(p, req.user.id); res.json({ ok: true });
}));

/* =================== REALTIME =================== */
app.get('/api/events', auth.requireAuth, rt.subscribe);

/* =================== ẢNH (assets) =================== */
app.post('/api/assets', auth.requireWrite,
  express.raw({ type: () => true, limit: MAX_UPLOAD }),
  wrap((req, res) => {
    const mime = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!IMAGE_TYPES[mime]) throw err('unsupported_type', 'Chỉ nhận ảnh JPG, PNG, WEBP, GIF');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw err('invalid_argument', 'File rỗng');
    const id = 'a' + crypto.randomBytes(12).toString('hex');
    fs.writeFileSync(path.join(UPLOAD_DIR, id), req.body);
    let filename = ''; try { filename = decodeURIComponent(req.get('x-filename') || '').slice(0, 200); } catch (_) {}
    db.prepare('INSERT INTO assets (id,filename,mime,size,sha256,created_by,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, filename, mime, req.body.length, crypto.createHash('sha256').update(req.body).digest('hex'), req.user.id, now());
    audit(req.user.id, 'asset.upload', null, { id, filename, size: req.body.length });
    res.status(201).json({ id, url: '/_blob/' + id, mime, size: req.body.length });
  }));
// App gọi ảnh qua /_blob/{id}
app.get('/_blob/:id', auth.requireAuth, (req, res, next) => {
  const a = /^[A-Za-z0-9_-]{1,64}$/.test(req.params.id) && db.prepare('SELECT * FROM assets WHERE id=?').get(req.params.id);
  if (!a) return next(err('not_found', 'Không có ảnh'));
  res.set({ 'Content-Type': a.mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
  res.sendFile(path.join(UPLOAD_DIR, a.id));
});

/* =================== QUẢN TRỊ: nhật ký, sao lưu, thống kê =================== */
app.get('/api/audit', auth.requireAdmin, (req, res) => {
  const limit = Math.min(500, Number(req.query.limit) || 100);
  const where = [], args = [];
  if (req.query.path) { where.push('a.path LIKE ?'); args.push(String(req.query.path) + '%'); }
  if (req.query.user) { where.push('a.user_id=?'); args.push(String(req.query.user)); }
  if (req.query.before) { where.push('a.id<?'); args.push(Number(req.query.before)); }
  const rows = db.prepare(`SELECT a.*, u.name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ?`).all(...args, limit);
  res.json({ entries: rows.map(r => ({ ...r, detail: r.detail ? safeParse(r.detail) : null })) });
});
app.get('/api/backup', auth.requireAdmin, (req, res) => {
  audit(req.user.id, 'backup.export', null, null);
  res.set('Content-Disposition', `attachment; filename="so-setup-phong-${now().slice(0, 10)}.json"`);
  res.json({ app: 'so-setup-phong', version: 1, exportedAt: now(), documents: store.exportAll() });
});
app.post('/api/backup/import', auth.requireAdmin, json, wrap((req, res) => {
  const b = req.body || {};
  res.json(store.importAll(b.documents, { replace: b.replace === true }, req.user.id));
}));
app.get('/api/stats', auth.requireAuth, (_req, res) => res.json({
  collections: store.stats(),
  assets: db.prepare('SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM assets').get(),
  users: db.prepare('SELECT COUNT(*) n FROM users WHERE active=1').get().n,
  online: rt.count(),
}));
app.get('/api/health', (_req, res) => res.json({ ok: true, time: now() }));

/* =================== GIAO DIỆN =================== */
const PUB = path.join(__dirname, 'public');
app.get(['/', '/index.html'], (req, res) => {
  if (!fs.existsSync(path.join(PUB, 'index.html'))) return res.status(500).send('Chưa build giao diện: chạy "npm run build"');
  res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(PUB, 'index.html'));
});
app.get('/flow.md', (_req, res) => res.type('text/markdown; charset=utf-8').sendFile(path.join(__dirname, 'docs', 'FLOW.md')));
app.use(express.static(PUB,{ index: false, setHeaders: r => r.set('Cache-Control', 'no-cache') }));

/* =================== LỖI =================== */
app.use('/api', (_req, _res, next) => next(err('not_found', 'API không tồn tại')));
app.use((e, req, res, _next) => {
  if (e.type === 'entity.too.large') e = err('too_large', 'Dữ liệu gửi lên quá lớn');
  if (e.type === 'entity.parse.failed') e = err('invalid_argument', 'JSON không hợp lệ');
  const status = e.status || 500;
  if (status >= 500) console.error(e);
  const body = { code: e.code || 'internal', message: status >= 500 ? 'Lỗi máy chủ' : e.message };
  if (req.path.startsWith('/api') || req.path.startsWith('/_blob')) return res.status(status).json(body);
  res.status(status).send(body.message);
});

function safeParse(s) { try { return JSON.parse(s); } catch (_) { return s; } }

if (require.main === module) {
  const first = auth.ensureFirstAdmin();
  if (first) {
    console.log('\n=== Đã tạo tài khoản quản trị đầu tiên ===');
    console.log('  Tên đăng nhập:', first.username);
    console.log('  Mật khẩu     :', first.password, first.generated ? '(ngẫu nhiên – hãy đổi sau khi đăng nhập)' : '');
    console.log('==========================================\n');
  }
  app.listen(PORT, HOST, () => console.log(`Sổ Setup Phòng đang chạy: http://localhost:${PORT}`));
}

module.exports = app;
