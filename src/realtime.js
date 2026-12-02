// Realtime bằng Server-Sent Events: khi có ghi dữ liệu, máy chủ báo các collection vừa đổi
// để mọi trình duyệt đang mở tải lại collection đó (giống onSnapshot).
const clients = new Set();
let pending = new Set();
let timer = null;

function subscribe(req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const c = { res, userId: req.user.id };
  clients.add(c);
  req.on('close', () => clients.delete(c));
}

// Gom các thay đổi trong 30ms thành 1 sự kiện (vd tạo dự án sinh ra hàng trăm dòng đồ)
function changed(cols) {
  cols.forEach(c => pending.add(c));
  if (timer) return;
  timer = setTimeout(() => {
    const msg = `event: change\ndata: ${JSON.stringify({ collections: [...pending], at: Date.now() })}\n\n`;
    pending = new Set(); timer = null;
    for (const c of clients) { try { c.res.write(msg); } catch (_) {} }
  }, 30);
}

setInterval(() => { for (const c of clients) { try { c.res.write(': ping\n\n'); } catch (_) {} } }, 25000).unref();

module.exports = { subscribe, changed, count: () => clients.size };
