// Lưu file ảnh: Supabase Storage (bucket riêng tư) khi có cấu hình Supabase, ngược lại ghi ra ổ đĩa DATA_DIR/uploads.
const path = require('path');
const fs = require('fs');
const supa = require('./supabase');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

let bucketReady = null;
function ensureBucket() {
  if (!supa.enabled) return Promise.resolve();
  return (bucketReady ||= (async () => {
    const s = supa.sb().storage;
    const { data } = await s.getBucket(supa.BUCKET);
    if (data) return;
    const { error } = await s.createBucket(supa.BUCKET, { public: false });
    if (error && !/exist/i.test(error.message)) throw new Error('Không tạo được bucket ảnh: ' + error.message);
  })().catch(e => { bucketReady = null; throw e; }));
}

async function put(id, buf, mime) {
  if (supa.enabled) {
    await ensureBucket();
    const { error } = await supa.sb().storage.from(supa.BUCKET).upload(id, buf, { contentType: mime, upsert: true, cacheControl: '31536000' });
    if (error) throw new Error('Lưu ảnh lên Supabase lỗi: ' + error.message);
    return;
  }
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, id), buf);
}

// Trả về { redirect } (đường dẫn ký tạm của Supabase) hoặc { file } (đường dẫn trên ổ đĩa)
const SIGN_SECONDS = 6 * 3600;
async function locate(id) {
  if (supa.enabled) {
    const { data, error } = await supa.sb().storage.from(supa.BUCKET).createSignedUrl(id, SIGN_SECONDS);
    if (error || !data) return null;
    return { redirect: data.signedUrl, maxAge: SIGN_SECONDS - 600 };
  }
  const f = path.join(UPLOAD_DIR, id);
  return fs.existsSync(f) ? { file: f } : null;
}

module.exports = { put, locate, ensureBucket, UPLOAD_DIR, DATA_DIR };
