# Sổ Setup Phòng – bản web (Vercel + Supabase)

Giao diện giữ nguyên `setup-phong.html` (dự án setup, danh mục đồ, decor, đồ tiêu hao, đặt lẻ, kiểm phòng).
Dữ liệu lưu trên **Supabase** (Postgres + Storage cho ảnh + Realtime để đồng bộ nhiều người), máy chủ API chạy trên **Vercel**.
Có đăng nhập, phân quyền, nhật ký thay đổi và sao lưu.

Sơ đồ luồng: xem `docs/FLOW.md` hoặc trang **/flow.html** của web.

## 1. Đưa lên Vercel + Supabase

### Bước 1 – Tạo project Supabase
1. Vào supabase.com → **New project**. Chọn vùng **Southeast Asia (Singapore)**, đặt và **ghi lại mật khẩu database**.
2. Lấy 4 giá trị (nút **Connect** trên đầu trang, và **Project Settings → API Keys**):
   - `DATABASE_URL`: Connect → **Transaction pooler** (cổng `6543`), thay `[YOUR-PASSWORD]` bằng mật khẩu database.
   - `SUPABASE_URL`: dạng `https://xxxx.supabase.co`.
   - `SUPABASE_PUBLISHABLE_KEY`: khoá `sb_publishable_…` (hoặc khoá `anon` kiểu cũ).
   - `SUPABASE_SECRET_KEY`: khoá `sb_secret_…` (hoặc `service_role` kiểu cũ). **Không chia sẻ khoá này.**

Không cần tạo bảng hay bucket bằng tay: web tự tạo bảng (schema `ssp`) và bucket ảnh `ssp-uploads` ở lần chạy đầu.

### Bước 2 – (Nếu có dữ liệu cũ) chuyển dữ liệu lên Supabase
Làm **trước khi** mở web lần đầu, trên máy đang có thư mục `data/` (Node.js 20 trở lên):
```bash
cd so-setup-phong/web
cp .env.example .env      # rồi mở .env, điền 4 giá trị ở bước 1
npm install
npm install --no-save better-sqlite3   # chỉ cần cho bước chuyển dữ liệu
npm run migrate           # chép tài khoản, dữ liệu, ảnh, nhật ký từ data/ lên Supabase
```
Tài khoản và mật khẩu cũ giữ nguyên. Chạy lại nhiều lần cũng không sao.

### Bước 3 – Deploy lên Vercel
1. Đẩy code lên GitHub (`git add -A && git commit -m "Chuyển sang Vercel + Supabase" && git push`).
2. Vào vercel.com → **Add New → Project** → chọn repo `sosetuphong-claude`.
   Framework Preset: **Other** (giữ nguyên Build/Output, đã khai báo trong `vercel.json`).
3. Mở **Environment Variables**, thêm:
   `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`,
   và (nếu không chuyển dữ liệu cũ) `ADMIN_USER`, `ADMIN_PASSWORD`, `ADMIN_NAME` cho tài khoản quản trị đầu tiên.
4. **Deploy**. Mở link `https://<tên>.vercel.app`, đăng nhập. Vào **Quản trị** để thêm tài khoản cho mọi người.
5. Nên vào **Settings → Functions** đặt Function Region là **Singapore (sin1)** cho gần Supabase.

Mỗi lần `git push`, Vercel tự deploy lại.

### Giới hạn cần biết
- Ảnh tối đa ~4 MB mỗi lần tải (giới hạn của Vercel); app đã tự nén ảnh trước khi tải nên thường không chạm tới.
- Nhập file sao lưu JSON qua trang Quản trị tối đa ~4 MB. File lớn hơn: chạy `npm run migrate` hoặc nhập từ máy.
- Gói miễn phí của Supabase có thể tạm dừng project khi lâu không dùng; vào supabase.com bấm Restore là chạy lại.

### Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `DATABASE_URL` | – (bắt buộc) | Chuỗi kết nối Postgres (Supabase Transaction pooler) |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | – | Bật lưu ảnh lên Storage + gửi realtime. Thiếu → ảnh lưu ổ đĩa, realtime SSE (chỉ hợp chạy cục bộ) |
| `SUPABASE_PUBLISHABLE_KEY` | – | Khoá công khai để trình duyệt nghe realtime. Thiếu → trình duyệt tự tải lại 15 giây/lần |
| `SUPABASE_BUCKET` / `REALTIME_TOPIC` / `DB_SCHEMA` | `ssp-uploads` / `ssp-changes` / `ssp` | Tên bucket ảnh / kênh realtime / schema |
| `ADMIN_USER`, `ADMIN_PASSWORD`, `ADMIN_NAME` | `admin`, ngẫu nhiên, `Quản trị` | Tài khoản quản trị đầu tiên (chỉ khi chưa có tài khoản nào) |
| `SESSION_DAYS` | `30` | Thời hạn phiên đăng nhập |
| `MAX_UPLOAD_MB` | `4` trên Vercel, `10` nơi khác | Dung lượng ảnh tối đa |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Khi chạy `npm start` |
| `COOKIE_SECURE=1`, `TRUST_PROXY=1` | tự bật trên Vercel | Khi tự chạy sau HTTPS / Nginx |

### Chạy trên máy (phát triển)
```bash
npm install
npm run build        # tạo public/index.html từ setup-phong.html (chạy lại khi sửa file gốc)
npm start            # http://localhost:3000, đọc biến trong .env
```
Kiểm thử tự động toàn bộ API: `TEST_DATABASE_URL=postgres://… npm test` (tạo schema tạm rồi xoá, không đụng dữ liệu thật).
Tạo tài khoản từ dòng lệnh: `npm run user -- lan matkhau123 editor "Chị Lan"`.

## 2. Cấu trúc thư mục

```
web/
├─ setup-phong.html      Giao diện gốc (sửa file này rồi chạy npm run build)
├─ server.js              Express: định tuyến API, phục vụ giao diện, xử lý lỗi
├─ api/index.js           Điểm vào hàm serverless trên Vercel (dùng lại server.js)
├─ vercel.json            Cấu hình build + chuyển /api/*, /_blob/* vào hàm
├─ src/
│  ├─ db.js               Kết nối Postgres, tạo bảng, ghi nhật ký
│  ├─ auth.js             Băm mật khẩu (scrypt), phiên đăng nhập, phân quyền, chống dò mật khẩu
│  ├─ store.js            Kho document: kiểm tra đường dẫn, set / update / delete, sao lưu
│  ├─ storage.js          Lưu ảnh: Supabase Storage hoặc ổ đĩa
│  ├─ realtime.js         Báo thay đổi: Supabase Realtime Broadcast hoặc SSE
│  ├─ supabase.js         Đọc cấu hình Supabase
│  └─ env.js              Nạp file .env khi chạy trên máy
├─ public/
│  ├─ index.html          Giao diện (sinh từ setup-phong.html + shim.js)
│  ├─ shim.js             Thay window.claude.use(...) bằng lời gọi API + realtime, màn hình đăng nhập
│  ├─ admin.html          Quản trị: người dùng, nhật ký, sao lưu/nhập, thống kê
│  ├─ flow.html, flow.md  Xem sơ đồ luồng
├─ scripts/               build-frontend · create-user · migrate-sqlite · smoke-test
└─ docs/FLOW.md           Sơ đồ luồng (Mermaid)
```

## 3. Cơ sở dữ liệu (Postgres trên Supabase, schema `ssp`)

| Bảng | Cột chính | Vai trò |
|---|---|---|
| `users` | id, username, name, password_hash, role (`admin`/`editor`/`viewer`), active, last_login_at | Tài khoản |
| `sessions` | token_hash, user_id, expires_at, ip, ua | Phiên đăng nhập (chỉ lưu mã băm SHA-256 của token) |
| `documents` | path, collection, doc_id, data (JSONB), version, updated_at, updated_by | Toàn bộ dữ liệu nghiệp vụ |
| `assets` | id, filename, mime, size, sha256, created_by | Thông tin ảnh (file ở Supabase Storage, bucket `ssp-uploads`) |
| `audit_log` | at, user_id, action, path, detail, ip | Nhật ký mọi lần ghi/xoá/đăng nhập |

Dữ liệu nghiệp vụ trong `documents` giữ đúng cấu trúc app đang dùng:

| Collection | Nội dung |
|---|---|
| `catalog/{id}` | Món đồ: name, group, scope (`room` đồ phòng · `shared` đầu tư chung · `decor` · `cons` tiêu hao), unit, price, qty (SL/phòng), supplier, link, image, spec, sku, brand, lastOrder, imgReq, linkIssue… |
| `concepts/{id}` | Concept decor: tên, ảnh, danh sách món + SL/màu/kích thước/vị trí |
| `projects/{id}` | Dự án (1 căn nhà): name, address, roomType, rooms[], stage (`plan` → `buy` → `check` → `live`), target, roomDecor… |
| `projects/{id}/lines/{catalogId}` | Dòng đồ của dự án: qtyPerRoom, roomsCount, spare, ordered, received, orderRef, supplier, price… |
| `projects/{id}/checks/{r-phòng}` | Kết quả kiểm phòng: mỗi món `ok` · `missing` · `broken` · `na` |

Bảng nằm trong schema riêng `ssp` (không phải `public`), đã bật RLS và thu quyền của vai trò `anon`/`authenticated`,
nên khoá công khai của Supabase không đọc được dữ liệu. Chỉ máy chủ (qua `DATABASE_URL`) mới truy cập.
Bảng được tạo tự động ở lần gọi API đầu tiên.

## 4. API

Mọi request ghi phải kèm header `X-SSP: 1` (chống CSRF) và cookie phiên `sid`. Lỗi trả về `{ code, message }`
với `code` ∈ `unauthenticated`, `permission_denied`, `invalid_argument`, `not_found`, `too_large`, `unsupported_type`, `failed_precondition`, `resource_exhausted`.

| Phương thức | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| POST | `/api/auth/login` | – | `{username, password}` → đặt cookie, trả `user` |
| POST | `/api/auth/logout` | – | Huỷ phiên |
| GET | `/api/auth/me` | đăng nhập | Thông tin người đang dùng |
| POST | `/api/auth/password` | đăng nhập | `{current, next}` đổi mật khẩu |
| GET | `/api/users/profiles?ids=a,b` | đăng nhập | Tên hiển thị cho "Cập nhật bởi …" |
| GET / POST | `/api/users` | admin | Danh sách / tạo người dùng |
| PATCH | `/api/users/:id` | admin | Đổi tên, vai trò, khoá, đặt lại mật khẩu |
| GET | `/api/db/{collection}` | đăng nhập | Danh sách document |
| GET | `/api/db/{collection}/{id}` | đăng nhập | Một document |
| PUT | `/api/db/{collection}/{id}` | editor | `{data}` ghi đè / tạo mới |
| PATCH | `/api/db/{collection}/{id}` | editor | `{data}` cập nhật một phần |
| DELETE | `/api/db/{collection}/{id}` | editor | Xoá (kèm collection con) |
| GET | `/api/config` | – | Cho trình duyệt biết kiểu realtime (Supabase: URL + khoá công khai + tên kênh) |
| GET | `/api/events` | đăng nhập | Chỉ khi chạy cục bộ không có Supabase: SSE `event: change` `{collections:[…]}` |
| POST | `/api/assets` | editor | Thân request là file ảnh (jpg/png/webp/gif) → `{id, url}` |
| GET | `/_blob/{id}` | đăng nhập | Ảnh (trên Supabase: chuyển hướng tới link ký tạm 6 giờ) |
| GET | `/api/audit?path=&user=&before=&limit=` | admin | Nhật ký thay đổi |
| GET | `/api/backup` | admin | Tải toàn bộ dữ liệu JSON |
| POST | `/api/backup/import` | admin | `{documents:[{path,data}], replace}` nhập dữ liệu |
| GET | `/api/stats` · `/api/health` | đăng nhập · – | Thống kê · kiểm tra sống |

## 5. Chuyển dữ liệu

- **Từ bản SQLite cũ (thư mục `data/`)**: `npm run migrate` (xem bước 2 ở trên). Có thể chỉ thư mục khác: `npm run migrate -- /duong/dan/data`.
- **Từ bản trên claude.ai**: cần file JSON dạng `{"documents":[{"path":"projects/pmvt8yaqohjai","data":{…}}, …]}`
  rồi vào **Quản trị → Sao lưu / Nhập dữ liệu → Nhập**. Ảnh cũ (trường `image`, `images`) là mã ảnh của claude.ai nên cần tải lại.

## 6. Sao lưu

- Supabase tự sao lưu database hằng ngày (gói trả phí giữ lâu hơn).
- Tự tải bản JSON bất cứ lúc nào: **Quản trị → Sao lưu → Tải file JSON** (`/api/backup`). Ảnh nằm trong Storage, bucket `ssp-uploads`.
