// Lớp lưu trữ: SQLite (file data/app.db) + thư mục data/uploads cho ảnh.
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip         TEXT,
  ua         TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- Kho tài liệu dạng "collection/doc" (giống Firestore) để app giữ nguyên cấu trúc dữ liệu:
--   catalog/{id}, concepts/{id}, projects/{id}, projects/{id}/lines/{id}, projects/{id}/checks/{id}
CREATE TABLE IF NOT EXISTS documents (
  path       TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  doc_id     TEXT NOT NULL,
  data       TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_documents_collection ON documents(collection);

CREATE TABLE IF NOT EXISTS assets (
  id         TEXT PRIMARY KEY,
  filename   TEXT,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      TEXT NOT NULL,
  user_id TEXT,
  action  TEXT NOT NULL,
  path    TEXT,
  detail  TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_path ON audit_log(path);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
`);

const now = () => new Date().toISOString();

function audit(userId, action, p, detail) {
  db.prepare('INSERT INTO audit_log (at,user_id,action,path,detail) VALUES (?,?,?,?,?)')
    .run(now(), userId || null, action, p || null, detail == null ? null : JSON.stringify(detail).slice(0, 4000));
}

module.exports = { db, DATA_DIR, UPLOAD_DIR, now, audit };
