// Kho tài liệu: đọc/ghi các document theo đường dẫn "collection/id", kiểm tra đường dẫn hợp lệ, ghi nhật ký, phát sự kiện realtime.
const { q, one, tx, T, now, audit } = require('./db');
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

const row2doc = r => ({ id: r.doc_id, data: r.data, version: r.version, updatedAt: r.updated_at, updatedBy: r.updated_by });

async function list(collection) {
  return (await q(`SELECT * FROM ${T('documents')} WHERE collection=$1 ORDER BY doc_id COLLATE "C"`, [collection])).map(row2doc);
}
async function get(path, client) {
  const r = await one(`SELECT * FROM ${T('documents')} WHERE path=$1`, [path], client);
  return r ? row2doc(r) : null;
}

function checkData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw err('invalid_argument', 'Dữ liệu phải là object JSON');
  const s = JSON.stringify(data);
  if (Buffer.byteLength(s) > MAX_DOC_BYTES) throw err('too_large', 'Bản ghi quá lớn');
  return s;
}

const UPSERT = `INSERT INTO ${T('documents')} AS d (path,collection,doc_id,data,version,created_at,updated_at,updated_by)
  VALUES ($1,$2,$3,$4::jsonb,1,$5,$5,$6)
  ON CONFLICT (path) DO UPDATE SET data=EXCLUDED.data, version=d.version+1, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by
  RETURNING *`;

// set: ghi đè toàn bộ document (tạo mới nếu chưa có)
async function set(p, data, userId) {
  const { path, collection, id } = p;
  const s = checkData(data);
  const row = await tx(async c => {
    const r = await one(UPSERT, [path, collection, id, s, now(), userId], c);
    await audit(userId, 'doc.set', path, data, c);
    return r;
  });
  await rt.changed([collection]);
  return row2doc(row);
}

// update: gộp nông (shallow merge) các trường; document phải tồn tại
async function update(p, patch, userId) {
  checkData(patch);
  const row = await tx(async c => {
    const cur = await one(`SELECT data FROM ${T('documents')} WHERE path=$1 FOR UPDATE`, [p.path], c);
    if (!cur) throw err('not_found', 'Không tìm thấy bản ghi ' + p.path);
    const s = checkData({ ...cur.data, ...patch });
    const r = await one(`UPDATE ${T('documents')} SET data=$1::jsonb, version=version+1, updated_at=$2, updated_by=$3 WHERE path=$4 RETURNING *`,
      [s, now(), userId, p.path], c);
    await audit(userId, 'doc.update', p.path, patch, c);
    return r;
  });
  await rt.changed([p.collection]);
  return row2doc(row);
}

// delete: xoá document và mọi collection con (vd xoá dự án -> xoá luôn lines/checks)
async function remove(p, userId) {
  const prefix = p.path + '/';
  const cols = new Set([p.collection]);
  await tx(async c => {
    const before = await get(p.path, c);
    await q(`DELETE FROM ${T('documents')} WHERE path=$1`, [p.path], c);
    const kids = await q(`DELETE FROM ${T('documents')} WHERE left(path, $1) = $2 RETURNING collection`, [prefix.length, prefix], c);
    kids.forEach(r => cols.add(r.collection));
    await audit(userId, 'doc.delete', p.path, { existed: !!before, children: kids.length, before: before && before.data }, c);
  });
  await rt.changed([...cols]);
}

// ---- Sao lưu / khôi phục toàn bộ dữ liệu
async function exportAll() {
  return (await q(`SELECT path,data,updated_at,updated_by FROM ${T('documents')} ORDER BY path COLLATE "C"`))
    .map(r => ({ path: r.path, data: r.data, updatedAt: r.updated_at, updatedBy: r.updated_by }));
}

// Ghi nhiều document một lượt (dùng cho nhập sao lưu và script chuyển dữ liệu)
async function bulkUpsert(c, items, userId, t = now()) {
  for (let i = 0; i < items.length; i += 500) {
    const part = items.slice(i, i + 500);
    await q(`INSERT INTO ${T('documents')} AS d (path,collection,doc_id,data,version,created_at,updated_at,updated_by)
      SELECT x.path, x.col, x.id, x.data::jsonb, 1, $5, $5, $6
      FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS x(path, col, id, data)
      ON CONFLICT (path) DO UPDATE SET data=EXCLUDED.data, version=d.version+1, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by`,
    [part.map(x => x.p.path), part.map(x => x.p.collection), part.map(x => x.p.id), part.map(x => x.s), t, userId], c);
  }
}

async function importAll(docs, { replace = false } = {}, userId) {
  if (!Array.isArray(docs)) throw err('invalid_argument', 'documents phải là mảng');
  const parsed = docs.map(d => {
    const p = parsePath(d && d.path);
    if (!p.isDoc) throw err('invalid_argument', 'Không phải đường dẫn document: ' + d.path);
    return { p, s: checkData(d.data) };
  });
  await tx(async c => {
    if (replace) await q(`DELETE FROM ${T('documents')}`, [], c);
    await bulkUpsert(c, parsed, userId);
    await audit(userId, 'backup.import', null, { count: parsed.length, replace }, c);
  });
  await rt.changed(['*']);
  return { imported: parsed.length };
}

async function stats() {
  return q(`SELECT CASE WHEN collection LIKE 'projects/%/lines' THEN 'projects/*/lines'
      WHEN collection LIKE 'projects/%/checks' THEN 'projects/*/checks' ELSE collection END col, COUNT(*) n
    FROM ${T('documents')} GROUP BY 1 ORDER BY 1`);
}

module.exports = { parsePath, list, get, set, update, remove, exportAll, importAll, bulkUpsert, checkData, stats, COLLECTIONS };
