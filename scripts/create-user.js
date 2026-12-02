// Tạo tài khoản từ dòng lệnh:
//   npm run user -- <tên_đăng_nhập> <mật_khẩu> [admin|editor|viewer] ["Tên hiển thị"]
const { createUser } = require('../src/auth');
const [username, password, role = 'editor', name] = process.argv.slice(2);
if (!username || !password) {
  console.log('Cách dùng: npm run user -- <tên_đăng_nhập> <mật_khẩu> [admin|editor|viewer] ["Tên hiển thị"]');
  process.exit(1);
}
try {
  const u = createUser({ username, password, role, name });
  console.log('Đã tạo tài khoản:', u.username, '–', u.role);
} catch (e) { console.error('Lỗi:', e.message); process.exit(1); }
