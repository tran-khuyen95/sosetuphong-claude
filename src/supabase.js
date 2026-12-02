// Cấu hình Supabase (Storage cho ảnh + Realtime Broadcast cho đồng bộ).
// Không đặt SUPABASE_URL -> chạy chế độ cục bộ: ảnh lưu ổ đĩa, realtime bằng SSE (tiện khi phát triển).
const URL_ = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
// Khoá bí mật chỉ dùng ở máy chủ (sb_secret_… hoặc service_role cũ)
const SECRET = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
// Khoá công khai gửi cho trình duyệt để nghe realtime (sb_publishable_… hoặc anon cũ)
const PUBLIC_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
const BUCKET = process.env.SUPABASE_BUCKET || 'ssp-uploads';
const TOPIC = process.env.REALTIME_TOPIC || 'ssp-changes';

const enabled = !!(URL_ && SECRET);
let client = null;
function sb() {
  if (!enabled) return null;
  if (!client) {
    const { createClient } = require('@supabase/supabase-js');
    client = createClient(URL_, SECRET, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return client;
}

module.exports = { enabled, sb, URL: URL_, PUBLIC_KEY, BUCKET, TOPIC };
