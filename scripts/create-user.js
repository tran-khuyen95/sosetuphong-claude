// Tạo tài khoản từ dòng lệnh (đọc DATABASE_URL trong .env):
//   npm run user -- <tên_đăng_nhập> <mật_khẩu> [admin|editor|viewer] ["Tên hiển thị"]
require('../src/env');
const { ensureSchema, close } = require('../src/db');
const { createUser } = require('../src/auth');
const [username, password, role = 'editor', name] = process.argv.slice(2);
if (!username || !password) {
  console.log('Cách dùng: npm run user -- <tên_đăng_nhập> <mật_khẩu> [admin|editor|viewer] ["Tên hiển thị"]');
  process.exit(1);
}
(async () => {
  try {
    await ensureSchema();
    const u = await createUser({ username, password, role, name });
    console.log('Đã tạo tài khoản:', u.username, '–', u.role);
  } catch (e) { console.error('Lỗi:', e.message); process.exitCode = 1; }
  await close();
})();
