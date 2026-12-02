// Lớp lưu trữ: PostgreSQL (Supabase). Mọi bảng nằm trong schema riêng (mặc định "ssp"),
// không nằm trong "public", nên API công khai của Supabase (PostgREST) không đọc được.
const { Pool, types } = require('pg');

types.setTypeParser(20, v => Number(v)); // bigint (COUNT, id nhật ký) -> number

const SCHEMA = process.env.DB_SCHEMA || 'ssp';
if (!/^[a-z_][a-z0-9_]{0,40}$/.test(SCHEMA)) throw new Error('DB_SCHEMA không hợp lệ');
const T = name => `${SCHEMA}.${name}`;

const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL;

function makePool() {
  if (!DATABASE_URL) throw Object.assign(new Error('Chưa đặt biến môi trường DATABASE_URL (chuỗi kết nối Postgres của Supabase)'), { status: 500, expose: true });
  const u = new URL(DATABASE_URL);
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname) || u.searchParams.get('sslmode') === 'disable';
  u.searchParams.delete('sslmode'); // tự cấu hình SSL bên dưới
  return new Pool({
    connectionString: u.toString(),
    ssl: local ? false : { rejectUnauthorized: false },
    max: Number(process.env.PG_POOL_MAX || (process.env.VERCEL ? 2 : 10)),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
}
let pool = null;
const getPool = () => (pool ||= makePool());

// q(sql, args) -> rows ; dùng client (trong giao dịch) nếu truyền vào
async function q(sql, args = [], client) {
  const r = await (client || getPool()).query(sql, args);
  return r.rows;
}
const one = async (sql, args, client) => (await q(sql, args, client))[0] || null;

// Giao dịch: tx(async c => { await q('...', [], c) })
async function tx(fn) {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}

const SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS ${SCHEMA};

CREATE TABLE IF NOT EXISTS ${T('users')} (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_ci ON ${T('users')} (lower(username));

CREATE TABLE IF NOT EXISTS ${T('sessions')} (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES ${T('users')}(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip         TEXT,
  ua         TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON ${T('sessions')}(user_id);

-- Kho tài liệu dạng "collection/doc" (giống Firestore):
--   catalog/{id}, concepts/{id}, projects/{id}, projects/{id}/lines/{id}, projects/{id}/checks/{id}
CREATE TABLE IF NOT EXISTS ${T('documents')} (
  path       TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  doc_id     TEXT NOT NULL,
  data       JSONB NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_documents_collection ON ${T('documents')}(collection);

CREATE TABLE IF NOT EXISTS ${T('assets')} (
  id         TEXT PRIMARY KEY,
  filename   TEXT,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ${T('audit_log')} (
  id      BIGSERIAL PRIMARY KEY,
  at      TEXT NOT NULL,
  user_id TEXT,
  action  TEXT NOT NULL,
  path    TEXT,
  detail  TEXT,
  ip      TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_path ON ${T('audit_log')}(path);
CREATE INDEX IF NOT EXISTS idx_audit_at ON ${T('audit_log')}(at);
CREATE INDEX IF NOT EXISTS idx_audit_login ON ${T('audit_log')}(action, ip, at);

-- Khoá kín: bật RLS (không có policy = không ai đọc qua API công khai) và thu quyền của vai trò anon/authenticated
ALTER TABLE ${T('users')} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${T('sessions')} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${T('documents')} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${T('assets')} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${T('audit_log')} ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA ${SCHEMA} FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA ${SCHEMA} FROM anon, authenticated';
  END IF;
END $$;
`;

// Tạo bảng nếu chưa có — chạy 1 lần cho mỗi tiến trình (mỗi lần Vercel khởi động hàm)
let schemaReady = null;
function ensureSchema() {
  return (schemaReady ||= q(SCHEMA_SQL).catch(e => { schemaReady = null; throw e; }));
}

const now = () => new Date().toISOString();

async function audit(userId, action, p, detail, client, ip) {
  await q(`INSERT INTO ${T('audit_log')} (at,user_id,action,path,detail,ip) VALUES ($1,$2,$3,$4,$5,$6)`,
    [now(), userId || null, action, p || null, detail == null ? null : JSON.stringify(detail).slice(0, 4000), ip || null], client);
}

async function close() { if (pool) { const p = pool; pool = null; schemaReady = null; await p.end(); } }

module.exports = { q, one, tx, T, SCHEMA, SCHEMA_SQL, ensureSchema, now, audit, close };
