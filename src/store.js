// Kho tài liệu: đọc/ghi các document theo đường dẫn "collection/id", kiểm tra đường dẫn hợp lệ, ghi nhật ký, phát sự kiện realtime.
const { db, now, audit } = require('./db');
const { err } = require('./auth');
const rt = require('./realtime');

// Chỉ các collection này được phép (đúng với cấu trúc của app Sổ Setup Phòng)
const COLLECTIONS = [
  /^catalog$/,                         // Danh mục đồ (cả decor, tiêu hao)
  /^concepts$/,                        // Concept decor
  /^projects$/,                        // Dự án setup (1 nhà / nhiều phòng)
  /^projects\/[^/]+\/lines$/,          // Dòng đồ cần mua của dự án
  /^projects\/[^/]+\/checks$/,         // Kết quả kiểm phòng theo từng phòng
];
const ID_RE = /^[A-Za-z0-9_\-.:]{1,128}$/;
const MAX_DOC_BYTES = Number(process.env.MAX_DOC_BYTES || 1_000_000);

function parsePath(raw) {
  const segs = String(raw || '').split('/').filter(Boolean);
  if (!segs.length || segs.some(s => !ID_RE.test(s))) throw err('invalid_argument', 'Đường dẫn không hợp lệ: ' + raw);
  const isDoc = segs.length % 2 === 0;
  const collection = (isDoc ? segs.slice(0, -1) : segs).join('/');
  if (!COLLECTIONS.some(r => r.test(collection))) throw err('invalid_argument', 'Collection không được phép: ' + collection);
  return { isDoc, collection, id: isDoc ? segs[segs.length - 1] : null, path: segs.join('/') };
}

const row2doc = r => ({ id: r.doc_id, data: JSON.parse(r.data), version: r.version, updatedAt: r.updated_at, updatedBy: r.updated_by });

function list(collection) {
  return db.prepare('SELECT * FROM documents WHERE collection=? ORDER BY doc_id').all(collection).map(row2doc);
}
function get(path) {
  const r = db.prepare('SELECT * FROM documents WHERE path=?').get(path);
  return r ? row2doc(r) : null;
}

function checkData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw err('invalid_argument', 'Dữ liệu phải là object JSON');
  const s = JSON.stringify(data);
  if (Buffer.byteLength(s) > MAX_DOC_BYTES) throw err('too_large', 'Bản ghi quá lớn');
  return s;
}

const upsertStmt = db.prepare(`INSERT INTO documents (path,collection,doc_id,data,version,created_at,updated_at,updated_by)
  VALUES (@path,@collection,@id,@data,1,@t,@t,@by)
  ON CONFLICT(path) DO UPDATE SET data=excluded.data, version=documents.version+1, updated_at=excluded.updated_at, updated_by=excluded.updated_by`);

// set: ghi đè toàn bộ document (tạo mới nếu chưa có)
function set(p, data, userId) {
  const { path, collection, id } = p;
  const s = checkData(data);
  db.transaction(() => {
    upsertStmt.run({ path, collection, id, data: s, t: now(), by: userId });
    audit(userId, 'doc.set', path, data);
  })();
  rt.changed([collection]);
  return get(path);
}

// update: gộp nông (shallow merge) các trường; document phải tồn tại
function update(p, patch, userId) {
  checkData(patch);
  let out;
  db.transaction(() => {
    const cur = get(p.path);
    if (!cur) throw err('not_found', 'Không tìm thấy bản ghi ' + p.path);
    const merged = { ...cur.data, ...patch };
    const s = checkData(merged);
    db.prepare('UPDATE documents SET data=?, version=version+1, updated_at=?, updated_by=? WHERE path=?').run(s, now(), userId, p.path);
    audit(userId, 'doc.update', p.path, patch);
  })();
  rt.changed([p.collection]);
  out = get(p.path);
  return out;
}

// delete: xoá document và mọi collection con (vd xoá dự án -> xoá luôn lines/checks)
function remove(p, userId) {
  const prefix = p.path + '/';
  const cols = new Set([p.collection]);
  db.transaction(() => {
    const before = get(p.path);
    db.prepare('DELETE FROM documents WHERE path=?').run(p.path);
    for (const r of db.prepare('SELECT DISTINCT collection FROM documents WHERE substr(path,1,?)=?').all(prefix.length, prefix)) cols.add(r.collection);
    const n = db.prepare('DELETE FROM documents WHERE substr(path,1,?)=?').run(prefix.length, prefix).changes;
    audit(userId, 'doc.delete', p.path, { existed: !!before, children: n, before: before && before.data });
  })();
  rt.changed([...cols]);
}

// ---- Sao lưu / khôi phục toàn bộ dữ liệu
function exportAll() {
  return db.prepare('SELECT path,data,updated_at,updated_by FROM documents ORDER BY path').all()
    .map(r => ({ path: r.path, data: JSON.parse(r.data), updatedAt: r.updated_at, updatedBy: r.updated_by }));
}
function importAll(docs, { replace = false } = {}, userId) {
  if (!Array.isArray(docs)) throw err('invalid_argument', 'documents phải là mảng');
  const parsed = docs.map(d => {
    const p = parsePath(d && d.path);
    if (!p.isDoc) throw err('invalid_argument', 'Không phải đường dẫn document: ' + d.path);
    return { p, s: checkData(d.data) };
  });
  db.transaction(() => {
    if (replace) db.prepare('DELETE FROM documents').run();
    for (const { p, s } of parsed) upsertStmt.run({ path: p.path, collection: p.collection, id: p.id, data: s, t: now(), by: userId });
    audit(userId, 'backup.import', null, { count: parsed.length, replace });
  })();
  rt.changed(['*']);
  return { imported: parsed.length };
}

function stats() {
  return db.prepare(`SELECT CASE WHEN collection LIKE 'projects/%/lines' THEN 'projects/*/lines'
      WHEN collection LIKE 'projects/%/checks' THEN 'projects/*/checks' ELSE collection END col, COUNT(*) n
    FROM documents GROUP BY col ORDER BY col`).all();
}

module.exports = { parsePath, list, get, set, update, remove, exportAll, importAll, stats, COLLECTIONS };
