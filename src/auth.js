// Xác thực: mật khẩu băm bằng scrypt, phiên đăng nhập lưu trong bảng sessions (cookie httpOnly "sid").
const crypto = require('crypto');
const { db, now, audit } = require('./db');

const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const COOKIE = 'sid';
const ROLES = ['admin', 'editor', 'viewer'];

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const newId = p => p + crypto.randomBytes(9).toString('base64url');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 64);
  return 'scrypt$' + salt.toString('hex') + '$' + key.toString('hex');
}
function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, 'hex'));
}

function createUser({ username, name, password, role = 'editor' }) {
  username = String(username || '').trim();
  if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username)) throw err('invalid_argument', 'Tên đăng nhập 3–40 ký tự, chỉ gồm chữ không dấu, số, . _ -');
  if (String(password || '').length < 8) throw err('invalid_argument', 'Mật khẩu tối thiểu 8 ký tự');
  if (!ROLES.includes(role)) throw err('invalid_argument', 'Vai trò không hợp lệ');
  if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw err('already_exists', 'Tên đăng nhập đã tồn tại');
  const id = newId('u_');
  db.prepare('INSERT INTO users (id,username,name,password_hash,role,active,created_at) VALUES (?,?,?,?,?,1,?)')
    .run(id, username, String(name || username).trim().slice(0, 80), hashPassword(password), role, now());
  return publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id));
}

function publicUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active,
    canWrite: u.role !== 'viewer', createdAt: u.created_at, lastLoginAt: u.last_login_at };
}

function err(code, message, status) {
  const e = new Error(message || code); e.code = code;
  e.status = status || ({ invalid_argument: 400, unauthenticated: 401, permission_denied: 403, not_found: 404,
    already_exists: 409, failed_precondition: 409, too_large: 413, unsupported_type: 415, resource_exhausted: 429 }[code] || 500);
  return e;
}

// ---- chống dò mật khẩu: tối đa 10 lần sai / 15 phút / (ip+username)
const fails = new Map();
function tooMany(key) {
  const f = fails.get(key); if (!f) return false;
  if (Date.now() - f.first > 15 * 60e3) { fails.delete(key); return false; }
  return f.n >= 10;
}
function noteFail(key) { const f = fails.get(key); if (!f || Date.now() - f.first > 15 * 60e3) fails.set(key, { n: 1, first: Date.now() }); else f.n++; }

function login(req, res) {
  const { username, password } = req.body || {};
  const key = req.ip + '|' + String(username || '').toLowerCase();
  if (tooMany(key)) throw err('resource_exhausted', 'Sai mật khẩu quá nhiều lần, thử lại sau 15 phút');
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(username || '').trim());
  if (!u || !u.active || !verifyPassword(password || '', u.password_hash)) {
    noteFail(key); audit(u && u.id, 'login.fail', null, { username });
    throw err('unauthenticated', 'Sai tên đăng nhập hoặc mật khẩu');
  }
  fails.delete(key);
  const token = crypto.randomBytes(32).toString('base64url');
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare('INSERT INTO sessions (token_hash,user_id,created_at,expires_at,ip,ua) VALUES (?,?,?,?,?,?)')
    .run(sha(token), u.id, now(), exp, req.ip, String(req.get('user-agent') || '').slice(0, 200));
  db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run(now(), u.id);
  audit(u.id, 'login', null, null);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure || process.env.COOKIE_SECURE === '1',
    maxAge: SESSION_DAYS * 864e5, path: '/' });
  return publicUser(u);
}

function logout(req, res) {
  const t = req.cookies[COOKIE];
  if (t) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(t));
  res.clearCookie(COOKIE, { path: '/' });
}

// Đọc cookie thủ công (không cần cookie-parser)
function cookies(req, _res, next) {
  req.cookies = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    try { req.cookies[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (_) {}
  }
  next();
}

function loadUser(req, _res, next) {
  const t = req.cookies[COOKIE];
  if (t) {
    const row = db.prepare(`SELECT u.* , s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(sha(t));
    if (row && row.active && row.expires_at > now()) req.user = publicUser(row);
  }
  next();
}

const requireAuth = (req, _res, next) => next(req.user ? undefined : err('unauthenticated', 'Cần đăng nhập'));
const requireWrite = (req, _res, next) => next(!req.user ? err('unauthenticated', 'Cần đăng nhập')
  : req.user.canWrite ? undefined : err('permission_denied', 'Tài khoản chỉ có quyền xem'));
const requireAdmin = (req, _res, next) => next(!req.user ? err('unauthenticated', 'Cần đăng nhập')
  : req.user.role === 'admin' ? undefined : err('permission_denied', 'Chỉ quản trị viên được làm thao tác này'));

// Tạo admin đầu tiên khi CSDL chưa có tài khoản nào
function ensureFirstAdmin() {
  const n = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (n) return null;
  const username = process.env.ADMIN_USER || 'admin';
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
  createUser({ username, name: process.env.ADMIN_NAME || 'Quản trị', password, role: 'admin' });
  return { username, password, generated: !process.env.ADMIN_PASSWORD };
}

setInterval(() => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now()), 6 * 3600e3).unref();

module.exports = { ROLES, hashPassword, verifyPassword, createUser, publicUser, err, login, logout, cookies, loadUser,
  requireAuth, requireWrite, requireAdmin, ensureFirstAdmin, newId };
