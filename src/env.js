// Nạp biến môi trường từ file .env (nếu có) khi chạy trên máy. Trên Vercel biến được đặt trong Settings nên bỏ qua.
const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', '.env');
if (!process.env.VERCEL && fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '');
    process.env[m[1]] = v;
  }
}
