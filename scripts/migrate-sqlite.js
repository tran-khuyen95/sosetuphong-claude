// Chuyển toàn bộ dữ liệu từ bản cũ (SQLite data/app.db + ảnh data/uploads) lên Supabase.
// Chạy trên máy đang có thư mục data/, sau khi đã điền .env (DATABASE_URL, SUPABASE_URL, SUPABASE_SECRET_KEY):
//   npm run migrate                 (mặc định đọc ./data)
//   npm run migrate -- /duong/dan/data
// Chạy lại nhiều lần được: bản ghi đã có sẽ được ghi đè bằng dữ liệu từ SQLite, ảnh đã có thì bỏ qua.
require('../src/env');
const fs = require('fs');
const path = require('path');

const dataDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data'));
const dbFile = path.join(dataDir, 'app.db');
if (!fs.existsSync(dbFile)) { console.error('Không thấy', dbFile); process.exit(1); }

let Database;
try { Database = require('better-sqlite3'); }
catch (_) { console.error('Thiếu better-sqlite3 (chỉ cần cho lệnh này): chạy "npm install --no-save better-sqlite3" rồi thử lại.'); process.exit(1); }

const { q, tx, T, ensureSchema, close } = require('../src/db');
const store = require('../src/store');
const storage = require('../src/storage');
const supa = require('../src/supabase');

(async () => {
  const lite = new Database(dbFile, { readonly: true, fileMustExist: true });
  const all = sql => lite.prepare(sql).all();
  await ensureSchema();
  console.log('Đã kết nối Postgres, bảng sẵn sàng.');

  // 1) Người dùng (giữ nguyên id + mật khẩu đã băm => mọi người đăng nhập như cũ)
  const users = all('SELECT * FROM users');
  let uAdded = 0, uSkipped = [];
  for (const u of users) {
    const clash = (await q(`SELECT id FROM ${T('users')} WHERE lower(username)=lower($1) AND id<>$2`, [u.username, u.id]))[0];
    if (clash) {
      // Tên đăng nhập đã bị chiếm bởi tài khoản tự tạo trên web mới (thường là admin đầu tiên) -> thay bằng tài khoản cũ
      const { n } = (await q(`SELECT COUNT(*) n FROM ${T('documents')} WHERE updated_by=$1`, [clash.id]))[0];
      if (n) { uSkipped.push(u.username); continue; }
      await q(`DELETE FROM ${T('users')} WHERE id=$1`, [clash.id]);
    }
    await q(`INSERT INTO ${T('users')} (id,username,name,password_hash,role,active,created_at,last_login_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (id) DO UPDATE SET username=EXCLUDED.username, name=EXCLUDED.name, password_hash=EXCLUDED.password_hash,
        role=EXCLUDED.role, active=EXCLUDED.active`,
    [u.id, u.username, u.name, u.password_hash, u.role, !!u.active, u.created_at, u.last_login_at]);
    uAdded++;
  }
  console.log(`Người dùng: ${uAdded}/${users.length}` + (uSkipped.length ? ` (bỏ qua vì trùng tên: ${uSkipped.join(', ')})` : ''));

  // 2) Dữ liệu nghiệp vụ (giữ nguyên thời gian cập nhật và người cập nhật)
  const docs = all('SELECT * FROM documents ORDER BY path');
  await tx(async c => {
    for (let i = 0; i < docs.length; i += 500) {
      const part = docs.slice(i, i + 500);
      await q(`INSERT INTO ${T('documents')} AS d (path,collection,doc_id,data,version,created_at,updated_at,updated_by)
        SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]::jsonb[], $5::int[], $6::text[], $7::text[], $8::text[])
        ON CONFLICT (path) DO UPDATE SET data=EXCLUDED.data, version=EXCLUDED.version, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by`,
      [part.map(r => r.path), part.map(r => r.collection), part.map(r => r.doc_id), part.map(r => r.data),
        part.map(r => r.version), part.map(r => r.created_at), part.map(r => r.updated_at), part.map(r => r.updated_by)], c);
    }
  });
  console.log(`Bản ghi dữ liệu: ${docs.length}`);
  console.log('  ' + (await store.stats()).map(s => `${s.col}: ${s.n}`).join(' · '));

  // 3) Ảnh: thông tin trong bảng assets + file lên Supabase Storage
  const assets = all('SELECT * FROM assets');
  const have = new Set((await q(`SELECT id FROM ${T('assets')}`)).map(r => r.id));
  if (!supa.enabled && assets.length) console.warn('Chưa đặt SUPABASE_URL / SUPABASE_SECRET_KEY: ảnh sẽ được chép vào ổ đĩa cục bộ, không lên Supabase.');
  let aOk = 0, aMissing = 0, aSkip = 0;
  for (const a of assets) {
    if (have.has(a.id)) { aSkip++; continue; }
    const f = path.join(dataDir, 'uploads', a.id);
    if (!fs.existsSync(f)) { aMissing++; continue; }
    await storage.put(a.id, fs.readFileSync(f), a.mime);
    await q(`INSERT INTO ${T('assets')} (id,filename,mime,size,sha256,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
      [a.id, a.filename, a.mime, a.size, a.sha256, a.created_by, a.created_at]);
    aOk++;
    if (aOk % 10 === 0) process.stdout.write(`  …đã tải ${aOk} ảnh\r`);
  }
  console.log(`Ảnh: tải lên ${aOk}, đã có sẵn ${aSkip}, thiếu file ${aMissing}       `);

  // 4) Nhật ký (chỉ chép khi web mới chưa có nhật ký cũ, tránh trùng khi chạy lại)
  const { n: migrated } = (await q(`SELECT COUNT(*) n FROM ${T('audit_log')} WHERE action='migrate.sqlite'`))[0];
  if (!migrated) {
    const logs = all('SELECT * FROM audit_log ORDER BY id');
    await tx(async c => {
      for (let i = 0; i < logs.length; i += 1000) {
        const part = logs.slice(i, i + 1000);
        await q(`INSERT INTO ${T('audit_log')} (at,user_id,action,path,detail)
          SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])`,
        [part.map(r => r.at), part.map(r => r.user_id), part.map(r => r.action), part.map(r => r.path), part.map(r => r.detail)], c);
      }
      await q(`INSERT INTO ${T('audit_log')} (at,action,detail) VALUES ($1,'migrate.sqlite',$2)`,
        [new Date().toISOString(), JSON.stringify({ users: uAdded, documents: docs.length, assets: aOk, logs: logs.length })], c);
    });
    console.log(`Nhật ký: ${logs.length} dòng`);
  } else console.log('Nhật ký: đã chép ở lần chạy trước, bỏ qua');

  lite.close();
  await close();
  console.log('\nXong. Mở web và đăng nhập bằng tài khoản cũ.');
})().catch(async e => { console.error('\nLỖI:', e.message); await close().catch(() => {}); process.exit(1); });
