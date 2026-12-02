# Sơ đồ luồng – Sổ Setup Phòng

Các sơ đồ dưới đây viết bằng Mermaid (GitHub, VS Code, Notion… đều hiển thị được). Bản xem trực tiếp có ở trang **/flow.html** của web.

## 1. Kiến trúc tổng thể

```mermaid
flowchart LR
  subgraph B["Trình duyệt"]
    UI["index.html<br/>(giao diện Sổ Setup Phòng)"]
    SHIM["shim.js<br/>window.claude.use(db · user · assets · downloads)"]
    ADM["admin.html<br/>Quản trị"]
    UI --> SHIM
  end
  subgraph S["Vercel · hàm api/index.js (Express · server.js)"]
    MW["Middleware<br/>cookie phiên · loadUser · chặn CSRF (X-SSP)"]
    AUTH["/api/auth/*<br/>login · logout · me · password"]
    USERS["/api/users/*<br/>profiles · CRUD (admin)"]
    DOCS["/api/db/*<br/>GET · PUT · PATCH · DELETE"]
    ASSET["/api/assets · /_blob/:id<br/>ảnh"]
    BAK["/api/audit · /api/backup · /api/stats"]
  end
  subgraph D["Supabase"]
    DB[("Postgres · schema ssp<br/>users · sessions · documents<br/>assets · audit_log")]
    UP[["Storage · bucket ssp-uploads<br/>file ảnh"]]
    RT["Realtime Broadcast<br/>kênh ssp-changes"]
  end
  SHIM -- "fetch JSON + cookie sid" --> MW
  ADM --> MW
  MW --> AUTH & USERS & DOCS & ASSET & BAK
  AUTH & USERS & DOCS & BAK --> DB
  ASSET --> DB
  ASSET --> UP
  DOCS -- "báo collection đã đổi" --> RT
  RT -. "WebSocket" .-> SHIM
```

Chạy cục bộ không cấu hình Supabase: ảnh lưu ở `data/uploads/`, realtime dùng Server-Sent Events (`/api/events`).

## 2. Đăng nhập và khởi động trang

```mermaid
sequenceDiagram
  autonumber
  actor U as Người dùng
  participant P as index.html + shim.js
  participant API as Express API
  participant DB as Postgres
  U->>P: Mở http://máy-chủ:3000
  P->>API: GET /api/auth/me (cookie sid)
  alt Chưa đăng nhập / phiên hết hạn
    API-->>P: 401 unauthenticated
    P->>U: Hiện màn hình đăng nhập
    U->>P: Nhập tên đăng nhập + mật khẩu
    P->>API: POST /api/auth/login
    API->>DB: Kiểm tra users (scrypt), tạo sessions
    API-->>P: Set-Cookie sid (httpOnly) + thông tin user
  else Đã có phiên
    API-->>P: user {id, name, role, canWrite}
  end
  P->>API: GET /api/db/catalog · concepts · projects
  P->>API: GET /api/db/projects/{id}/lines · checks (mỗi dự án)
  API->>DB: SELECT documents theo collection
  API-->>P: Danh sách document
  P->>API: Nghe kênh Realtime ssp-changes (Supabase)
  P->>U: Vẽ danh sách dự án, danh mục…
```

## 3. Ghi dữ liệu và đồng bộ realtime

```mermaid
sequenceDiagram
  autonumber
  actor A as Người dùng A
  participant PA as Trình duyệt A
  participant API as Express API
  participant DB as Postgres
  participant PB as Trình duyệt B (đang mở)
  A->>PA: Sửa số lượng đã đặt / đánh dấu kiểm phòng…
  PA->>API: PATCH /api/db/projects/{pid}/lines/{lid} {data}
  API->>API: Kiểm tra phiên, vai trò (viewer bị chặn 403), đường dẫn hợp lệ, kích thước
  API->>DB: BEGIN · gộp trường · version+1 · ghi audit_log · COMMIT
  API-->>PA: 200 document mới
  API--)PA: Realtime "change" {collections:[projects/{pid}/lines]}
  API--)PB: Realtime "change" {collections:[projects/{pid}/lines]}
  PA->>API: GET /api/db/projects/{pid}/lines
  PB->>API: GET /api/db/projects/{pid}/lines
  PA->>A: Cập nhật màn hình
  PB->>PB: Cập nhật màn hình (không cần tải lại trang)
```

## 4. Luồng nghiệp vụ một dự án setup

```mermaid
flowchart TD
  CAT[("Danh mục đồ<br/>catalog: nhóm, giá, NCC, link, ảnh,<br/>SL/phòng, scope room · shared · decor · cons")]
  CON[("Concept decor<br/>concepts")]
  A["Tạo dự án setup<br/>tên nhà, địa chỉ, loại phòng, danh sách phòng, ngày mục tiêu"]
  B["Tự sinh dòng đồ cần mua<br/>projects/{id}/lines ← mỗi món trong danh mục<br/>SL = SL/phòng × số phòng (+ dự phòng)"]
  C["Giai đoạn 1 · Lên dự toán<br/>chỉnh SL, giá, bỏ món, xem tổng tiền"]
  D["Giai đoạn 2 · Đang mua đồ<br/>gom theo nơi đặt / đơn, xuất Excel đơn hàng,<br/>cập nhật Đã đặt · Đã nhận"]
  DS{"Trạng thái từng món"}
  E["Giai đoạn 3 · Kiểm phòng<br/>từng phòng × từng món: Đủ · Thiếu · Hỏng · K.áp dụng<br/>projects/{id}/checks/{phòng}"]
  F{"Còn món Thiếu/Hỏng?"}
  G["Giai đoạn 4 · Đã vận hành"]
  DEC["Decor cho từng phòng<br/>chọn concept → thêm dòng decor"]
  TH["Đồ tiêu hao / Đặt lẻ<br/>đặt nhanh theo NCC, lưu lần đặt gần nhất"]
  CAT --> B
  A --> B --> C --> D --> DS
  DS -- "Chưa đặt · Đặt thiếu · Chờ hàng" --> D
  DS -- "Đã về đủ · Có sẵn đủ · Không mua" --> E
  CON --> DEC --> D
  CAT --> TH
  E --> F
  F -- "Có" --> D
  F -- "Không" --> G
```

## 5. Phân quyền

```mermaid
flowchart LR
  R{"Vai trò"} --> V["viewer · Chỉ xem<br/>đọc mọi dữ liệu, xem ảnh"]
  R --> E["editor · Biên tập<br/>+ tạo/sửa/xoá dự án, danh mục, concept<br/>+ tải ảnh lên"]
  R --> AD["admin · Quản trị<br/>+ quản lý người dùng<br/>+ nhật ký thay đổi<br/>+ sao lưu / nhập dữ liệu"]
```
