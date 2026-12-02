// Tạo public/index.html từ file giao diện gốc setup-phong.html (không sửa file gốc).
// Dùng: npm run build            (mặc định đọc setup-phong.html trong repo)
//       npm run build -- duong/dan/khac.html
const fs = require('fs');
const path = require('path');

const src = path.resolve(process.argv[2] || path.join(__dirname, '..', 'setup-phong.html'));
const out = path.join(__dirname, '..', 'public', 'index.html');
if (!fs.existsSync(src)) { console.error('Không thấy file giao diện:', src); process.exit(1); }

let html = fs.readFileSync(src, 'utf8');
if (!html.includes('claude.use')) console.warn('Cảnh báo: file không gọi claude.use – có thể không phải Sổ Setup Phòng');

// 1) nạp lớp nối backend trước mọi script của app
const tag = '<script src="/shim.js"></script>\n';
const i = html.indexOf('<script');
if (i < 0) { console.error('Không tìm thấy thẻ <script> trong file'); process.exit(1); }
html = html.slice(0, i) + tag + html.slice(i);

// 2) đổi câu báo lỗi vốn nói về claude.ai
html = html.replace('Mở trang khi đã đăng nhập claude.ai để xem và cập nhật dự án.', 'Kiểm tra máy chủ đang chạy rồi tải lại trang.');
html = html.replace(/đăng nhập app Claude bằng tài khoản quản lý trang, hoặc nhờ người quản lý mở nút Chia sẻ của trang và cấp quyền chỉnh sửa cho tài khoản này/g,
  'nhờ quản trị viên đổi vai trò tài khoản này sang "Biên tập" trong trang Quản trị');

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log('Đã tạo', path.relative(process.cwd(), out), 'từ', src);

// 3) chép sơ đồ luồng để phục vụ tĩnh (flow.html đọc /flow.md)
const flowSrc = path.join(__dirname, '..', 'docs', 'FLOW.md');
if (fs.existsSync(flowSrc)) fs.copyFileSync(flowSrc, path.join(__dirname, '..', 'public', 'flow.md'));
