# Sổ Setup Phòng – bản web có backend riêng

Giao diện giữ nguyên `setup-phong.html` (dự án setup, danh mục đồ, decor, đồ tiêu hao, đặt lẻ, kiểm phòng),
nhưng dữ liệu không còn phụ thuộc claude.ai: lưu trên máy chủ riêng (Node.js + Express + SQLite),
có đăng nhập, phân quyền, đồng bộ realtime giữa nhiều người, lưu ảnh, nhật ký thay đổi và sao lưu.

Sơ đồ luồng: xem `docs/FLOW.md` hoặc mở **http://localhost:3000/flow.html** khi web đang chạy.

## 1. Chạy thử

Cần Node.js 18 trở lên (`node -v`).

```bash
cd so-setup-phong/web
npm install          # cài express + better-sqlite3
npm run build        # tạo public/index.html từ setup-phong.html (đã build sẵn, chạy lại khi sửa file gốc)
npm start            # http://localhost:3000
```

Lần chạy đầu, máy chủ tự tạo tài khoản quản trị và in **tên đăng nhập + mật khẩu** ra màn hình.
Muốn tự đặt: `ADMIN_USER=khuyen ADMIN_PASSWORD='mat-khau-manh' npm start`.

Kiểm thử tự động toàn bộ API: `npm test` (dùng CSDL tạm, không đụng dữ liệu thật).

### Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Cổng và địa chỉ lắng nghe |
| `DATA_DIR` | `./data` | Nơi chứa `app.db` và `uploads/` |
| `ADMIN_USER`, `ADMIN_PASSWORD`, `ADMIN_NAME` | `admin`, ngẫu nhiên, `Quản trị` | Tài khoản quản trị đầu tiên |
| `SESSION_DAYS` | `30` | Thời hạn phiên đăng nhập |
| `MAX_UPLOAD_MB` | `10` | Dung lượng ảnh tối đa |
| `COOKIE_SECURE=1` | – | Bật khi chạy sau HTTPS |
| `TRUST_PROXY` | – | Đặt `1` khi chạy sau Nginx/Caddy |

Tạo tài khoản từ dòng lệnh: `npm run user -- lan matkhau123 editor "Chị Lan"`.

## 2. Cấu trúc thư mục

```
web/
├─ setup-phong.html      Giao diện gốc (sửa file này rồi chạy npm run build)
├─ server.js              Máy chủ Express: định tuyến API, phục vụ giao diện, xử lý lỗi
├─ src/
│  ├─ db.js               Kết nối SQLite, tạo bảng, ghi nhật ký
│  ├─ auth.js             Băm mật khẩu (scrypt), phiên đăng nhập, phân quyền
│  ├─ store.js            Kho document: kiểm tra đường dẫn, set / update / delete, sao lưu
│  └─ realtime.js         Server-Sent Events báo thay đổi cho mọi trình duyệt
├─ public/
│  ├─ index.html          Giao diện (sinh từ setup-phong.html + shim.js)
│  ├─ shim.js             Thay window.claude.use(...) bằng lời gọi API, màn hình đăng nhập
│  ├─ admin.html          Quản trị: người dùng, nhật ký, sao lưu/nhập, thống kê
│  └─ flow.html           Xem sơ đồ luồng
├─ scripts/               build-frontend · create-user · smoke-test
├─ docs/FLOW.md           Sơ đồ luồng (Mermaid)
└─ data/                  (tự tạo) app.db + uploads/  ← cần sao lưu thư mục này
```

## 3. Cơ sở dữ liệu (SQLite – `data/app.db`)

| Bảng | Cột chính | Vai trò |
|---|---|---|
| `users` | id, username, name, password_hash, role (`admin`/`editor`/`viewer`), active, last_login_at | Tài khoản |
| `sessions` | token_hash, user_id, expires_at, ip, ua | Phiên đăng nhập (chỉ lưu mã băm SHA-256 của token) |
| `documents` | path, collection, doc_id, data (JSON), version, updated_at, updated_by | Toàn bộ dữ liệu nghiệp vụ |
| `assets` | id, filename, mime, size, sha256, created_by | Thông tin ảnh (file ở `data/uploads/{id}`) |
| `audit_log` | at, user_id, action, path, detail | Nhật ký mọi lần ghi/xoá/đăng nhập |

Dữ liệu nghiệp vụ trong `documents` giữ đúng cấu trúc app đang dùng:

| Collection | Nội dung |
|---|---|
| `catalog/{id}` | Món đồ: name, group, scope (`room` đồ phòng · `shared` đầu tư chung · `decor` · `cons` tiêu hao), unit, price, qty (SL/phòng), supplier, link, image, spec, sku, brand, lastOrder, imgReq, linkIssue… |
| `concepts/{id}` | Concept decor: tên, ảnh, danh sách món + SL/màu/kích thước/vị trí |
| `projects/{id}` | Dự án (1 căn nhà): name, address, roomType, rooms[], stage (`plan` → `buy` → `check` → `live`), target, roomDecor… |
| `projects/{id}/lines/{catalogId}` | Dòng đồ của dự án: qtyPerRoom, roomsCount, spare, ordered, received, orderRef, supplier, price… |
| `projects/{id}/checks/{r-phòng}` | Kết quả kiểm phòng: mỗi món `ok` · `missing` · `broken` · `na` |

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
| GET | `/api/events` | đăng nhập | SSE: `event: change` `{collections:[…]}` |
| POST | `/api/assets` | editor | Thân request là file ảnh (jpg/png/webp/gif) → `{id, url}` |
| GET | `/_blob/{id}` | đăng nhập | Tải ảnh |
| GET | `/api/audit?path=&user=&before=&limit=` | admin | Nhật ký thay đổi |
| GET | `/api/backup` | admin | Tải toàn bộ dữ liệu JSON |
| POST | `/api/backup/import` | admin | `{documents:[{path,data}], replace}` nhập dữ liệu |
| GET | `/api/stats` · `/api/health` | đăng nhập · – | Thống kê · kiểm tra sống |

## 5. Chuyển dữ liệu từ bản trên claude.ai

Dữ liệu cũ (dự án, danh mục, concept…) đang nằm trong kho của artifact trên claude.ai. Cần một file JSON dạng
`{"documents":[{"path":"projects/pmvt8yaqohjai","data":{…}}, …]}` rồi vào **Quản trị → Sao lưu / Nhập dữ liệu → Nhập**.
Ảnh cũ (trường `image`, `images`) là mã ảnh của claude.ai nên cần tải lại hoặc chuyển riêng.

## 6. Đưa lên mạng nội bộ / Internet

- Trong cùng Wi-Fi: chạy `npm start`, máy khác mở `http://<IP-máy-chủ>:3000`.
- Lên VPS: chạy bằng `pm2 start server.js --name so-setup-phong`, đặt sau Caddy/Nginx có HTTPS, bật `COOKIE_SECURE=1` và `TRUST_PROXY=1`.
- Sao lưu định kỳ thư mục `data/` (hoặc tải `/api/backup` + thư mục `data/uploads`).
# sosetuphong-claude
