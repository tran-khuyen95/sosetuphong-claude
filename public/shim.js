/* Sổ Setup Phòng – lớp nối giao diện với backend.
 * App gốc gọi window.claude.use('db'|'user'|'assets'|'downloads').
 * File này cung cấp đúng các hàm đó nhưng gọi REST API của máy chủ riêng + realtime (Supabase hoặc SSE),
 * nên setup-phong.html chạy được nguyên vẹn mà không cần sửa logic. */
(function () {
  'use strict';
  const enc = p => String(p).split('/').map(encodeURIComponent).join('/');

  async function api(method, url, body, file) {
    const opt = { method, credentials: 'same-origin', headers: { 'X-SSP': '1' } };
    if (file) {
      opt.body = file;
      opt.headers['Content-Type'] = file.type || 'application/octet-stream';
      opt.headers['X-Filename'] = encodeURIComponent(file.name || '');
    } else if (body !== undefined) {
      opt.body = JSON.stringify(body);
      opt.headers['Content-Type'] = 'application/json';
    }
    let r;
    try { r = await fetch(url, opt); } catch (e) { const x = new Error('Mất kết nối tới máy chủ'); x.code = 'unavailable'; throw x; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const x = new Error(j.message || 'HTTP ' + r.status); x.code = j.code || 'http_' + r.status; x.status = r.status;
      if (r.status === 401 && !url.startsWith('/api/auth/')) location.reload(); // hết phiên -> về màn đăng nhập
      throw x;
    }
    return j;
  }

  /* ---------- Đăng nhập ---------- */
  function loginScreen() {
    return new Promise(resolve => {
      const box = document.createElement('div');
      box.id = 'ssp-login';
      box.innerHTML = `<style>
        #ssp-login{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:#f6f4ef;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1f1d1a}
        #ssp-login form{width:min(360px,92vw);background:#fff;border:1px solid #e4dfd5;border-radius:14px;padding:26px;box-shadow:0 10px 30px rgba(0,0,0,.06)}
        #ssp-login h1{font-size:20px;margin:0 0 4px}#ssp-login p{margin:0 0 18px;color:#6b665d;font-size:13px}
        #ssp-login label{display:block;font-size:13px;margin:10px 0 4px;color:#4a463f}
        #ssp-login input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d8d2c6;border-radius:8px;font:inherit}
        #ssp-login button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#2f5d50;color:#fff;font:600 15px system-ui;cursor:pointer}
        #ssp-login .e{color:#b3261e;font-size:13px;min-height:18px;margin-top:10px}</style>
        <form autocomplete="on"><h1>Sổ Setup Phòng</h1><p>Đăng nhập để xem và cập nhật dự án setup.</p>
        <label for="ssp-u">Tên đăng nhập</label><input id="ssp-u" name="username" autocomplete="username" required>
        <label for="ssp-p">Mật khẩu</label><input id="ssp-p" name="password" type="password" autocomplete="current-password" required>
        <button type="submit">Đăng nhập</button><div class="e" role="alert"></div></form>`;
      document.body.appendChild(box);
      const f = box.querySelector('form');
      box.querySelector('#ssp-u').focus();
      f.addEventListener('submit', async e => {
        e.preventDefault();
        const b = f.querySelector('button'); b.disabled = true;
        try {
          const j = await api('POST', '/api/auth/login', { username: f.username.value, password: f.password.value });
          box.remove(); resolve(j.user);
        } catch (x) { box.querySelector('.e').textContent = x.message; b.disabled = false; }
      });
    });
  }

  const ready = (async () => {
    if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r));
    try { return (await api('GET', '/api/auth/me')).user; }
    catch (e) { if (e.status === 401) return loginScreen(); throw e; }
  })();

  /* ---------- Thanh công cụ tài khoản trên header ---------- */
  ready.then(me => {
    const top = document.querySelector('.top-in'); if (!top) return;
    const bar = document.createElement('span');
    bar.style.cssText = 'display:flex;gap:10px;align-items:center;font-size:13px;margin-left:8px;white-space:nowrap';
    bar.innerHTML = `<a href="/flow.html" style="color:inherit">Sơ đồ luồng</a>` +
      `<a href="/admin.html" style="color:inherit">${me.role === 'admin' ? 'Quản trị' : 'Tài khoản'}</a>` +
      `<a href="#" id="ssp-out" style="color:inherit">Đăng xuất</a>`;
    top.appendChild(bar);
    bar.querySelector('#ssp-out').onclick = async e => { e.preventDefault(); await api('POST', '/api/auth/logout').catch(() => {}); location.reload(); };
  }).catch(() => {});

  /* ---------- db: collection().onSnapshot / doc().set|update|delete|get ---------- */
  const listeners = new Map(); // collectionPath -> Set<{next,error}>
  const timers = new Map();
  let es = null;

  const snap = docs => ({
    docs: docs.map(d => ({ id: d.id, exists: true, data: () => d.data })),
    size: docs.length, empty: !docs.length,
    forEach(fn) { this.docs.forEach(fn); },
  });

  async function refetch(col) {
    const set = listeners.get(col); if (!set || !set.size) return;
    try { const j = await api('GET', '/api/db/' + enc(col)); const s = snap(j.docs); set.forEach(l => l.next(s)); }
    catch (e) { set.forEach(l => l.error && l.error(e)); }
  }
  const schedule = col => { clearTimeout(timers.get(col)); timers.set(col, setTimeout(() => refetch(col), 40)); };

  // Nhận thông báo "collection X vừa đổi" -> tải lại các collection đang được nghe
  function onChange(m) {
    if (!m || !Array.isArray(m.collections)) return;
    if (m.collections.includes('*')) listeners.forEach((_, c) => schedule(c));
    else m.collections.forEach(c => listeners.has(c) && schedule(c));
  }
  const resyncAll = () => listeners.forEach((_, c) => schedule(c));

  function ensureEvents() {
    if (es) return;
    es = true;
    // Quay lại tab / mạng có lại -> đồng bộ lại cho chắc
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resyncAll(); });
    addEventListener('online', resyncAll);
    api('GET', '/api/config').catch(() => ({ realtime: 'sse' })).then(cfg => {
      if (cfg.realtime === 'supabase') return startSupabase(cfg);
      if (cfg.realtime === 'poll') return setInterval(resyncAll, 15000);
      startSSE();
    });
  }

  // Bản chạy cục bộ: Server-Sent Events
  function startSSE() {
    es = new EventSource('/api/events');
    let wasDown = false;
    es.addEventListener('change', ev => { try { onChange(JSON.parse(ev.data)); } catch (_) {} });
    es.onerror = () => { wasDown = true; };
    es.onopen = () => { if (wasDown) { wasDown = false; resyncAll(); } };
  }

  // Bản Vercel + Supabase: nghe kênh Realtime Broadcast (máy chủ gửi sau mỗi lần ghi)
  function startSupabase(cfg) {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
    s.onload = () => {
      try {
        const sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: false, autoRefreshToken: false } });
        let joined = false;
        sb.channel(cfg.topic)
          .on('broadcast', { event: 'change' }, msg => onChange(msg && msg.payload))
          .subscribe(status => {
            if (status === 'SUBSCRIBED') { if (joined) resyncAll(); joined = true; } // nối lại sau khi rớt mạng
          });
      } catch (e) { console.warn('Realtime lỗi, chuyển sang tự tải lại định kỳ', e); setInterval(resyncAll, 15000); }
    };
    s.onerror = () => { console.warn('Không tải được thư viện realtime, chuyển sang tự tải lại định kỳ'); setInterval(resyncAll, 15000); };
    document.head.appendChild(s);
  }

  function doc(path) {
    const id = path.split('/').pop();
    const url = '/api/db/' + enc(path);
    return {
      id, path,
      set: data => api('PUT', url, { data }).then(() => undefined),
      update: data => api('PATCH', url, { data }).then(() => undefined),
      delete: () => api('DELETE', url).then(() => undefined),
      get: () => api('GET', url).then(j => ({ id, exists: !!j.exists, data: () => (j.exists ? j.data : undefined) })),
    };
  }
  function collection(path) {
    return {
      path,
      doc: id => doc(path + '/' + id),
      get: () => api('GET', '/api/db/' + enc(path)).then(j => snap(j.docs)),
      onSnapshot(next, error) {
        let set = listeners.get(path); if (!set) listeners.set(path, (set = new Set()));
        const l = { next, error }; set.add(l);
        ensureEvents();
        api('GET', '/api/db/' + enc(path)).then(j => set.has(l) && next(snap(j.docs)), e => error && error(e));
        return () => set.delete(l);
      },
    };
  }
  const dbApi = { collection, doc };

  /* ---------- user ---------- */
  const userApi = me => ({
    id: async () => me.id,
    me: async () => ({ id: me.id, name: me.name, username: me.username, role: me.role }),
    can: async perm => (perm === 'data.write' ? !!me.canWrite : perm === 'admin' ? me.role === 'admin' : false),
    profiles: async ids => (ids && ids.length ? api('GET', '/api/users/profiles?ids=' + ids.map(encodeURIComponent).join(',')) : {}),
  });

  /* ---------- assets: tải ảnh lên, trả {id,url} ---------- */
  const assetsApi = { upload: file => api('POST', '/api/assets', undefined, file) };

  /* ---------- downloads: lưu file về máy ---------- */
  const downloadsApi = {
    save: async ({ filename, data }) => {
      const b = data instanceof Blob ? data : new Blob([data]);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b); a.download = filename || 'tai-ve';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      return true;
    },
  };

  window.claude = {
    use: async name => {
      const me = await ready;
      return { db: dbApi, user: userApi(me), assets: assetsApi, downloads: downloadsApi }[name] || null;
    },
  };
  window.SSP = { api, ready };
})();
