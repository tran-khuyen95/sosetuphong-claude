// Realtime: khi có ghi dữ liệu, báo cho mọi trình duyệt đang mở biết collection nào vừa đổi
// để chúng tải lại (giống onSnapshot).
//  - Có Supabase (Vercel): gửi Broadcast qua REST tới kênh REALTIME_TOPIC, trình duyệt nghe bằng supabase-js.
//  - Không có Supabase (chạy cục bộ): Server-Sent Events như trước.
const supa = require('./supabase');

const clients = new Set();

function subscribe(req, res) {
  if (supa.enabled) return res.status(410).json({ code: 'failed_precondition', message: 'Realtime dùng Supabase, xem /api/config' });
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const c = { res, userId: req.user.id };
  clients.add(c);
  req.on('close', () => clients.delete(c));
}

// Gửi ngay (trên Vercel phải gửi xong trước khi trả response, nếu không hàm bị dừng giữa chừng)
async function changed(cols) {
  const payload = { collections: [...new Set(cols)], at: Date.now() };
  if (supa.enabled) {
    try {
      const ch = supa.sb().channel(supa.TOPIC);
      const r = await ch.httpSend('change', payload);
      if (r && r.success === false) console.warn('Realtime broadcast lỗi:', r.error || r);
      supa.sb().removeChannel(ch).catch(() => {});
    } catch (e) { console.warn('Realtime broadcast lỗi:', e.message); } // không làm hỏng thao tác ghi
    return;
  }
  const msg = `event: change\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const c of clients) { try { c.res.write(msg); } catch (_) {} }
}

setInterval(() => { for (const c of clients) { try { c.res.write(': ping\n\n'); } catch (_) {} } }, 25000).unref();

module.exports = { subscribe, changed, count: () => (supa.enabled ? null : clients.size) };
