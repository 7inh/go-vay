/*
 * Bàn Vây — kết nối phòng chơi trực tuyến (sảnh, tạo/vào phòng, SSE)
 */
(function (root) {
  "use strict";
  const KEY = "bv-online";
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function store(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { } }
  const me = load();
  if (!me.token || !/^[A-Za-z0-9_-]{16,64}$/.test(me.token)) {
    const b = new Uint8Array(18); crypto.getRandomValues(b);
    me.token = Array.from(b, x => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[x & 63]).join("");
    store(me);
  }

  async function api(path, body) {
    let r;
    try {
      r = await fetch(path, body === undefined ? { cache: "no-store" } : {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: me.token, name: me.name || "", ...body })
      });
    } catch (e) { throw new Error("Không kết nối được máy chủ"); }
    let data = {};
    try { data = await r.json(); } catch (e) { }
    if (!r.ok) throw new Error(data.error || (r.status === 404 ? "Máy chủ chưa hỗ trợ chơi trực tuyến" : "Lỗi máy chủ " + r.status));
    return data;
  }

  root.Online = {
    get name() { return me.name || ""; },
    set name(v) { me.name = String(v || "").trim().slice(0, 24); store(me); },
    get token() { return me.token; },
    list: () => api("/api/rooms").then(d => d.rooms || []),
    create: opt => api("/api/rooms", opt),
    join: id => api(`/api/rooms/${encodeURIComponent(id)}/join`, {}),
    action: (id, type, extra = {}) => api(`/api/rooms/${encodeURIComponent(id)}/action`, { type, ...extra }),
    // onState(state) cho mỗi lần đổi; onConn("open" | "retry" | "closed")
    connect(id, onState, onConn) {
      const es = new EventSource(`/api/rooms/${encodeURIComponent(id)}/events?token=${encodeURIComponent(me.token)}`);
      es.addEventListener("state", e => { try { onState(JSON.parse(e.data)); } catch (x) { } });
      es.onopen = () => onConn("open");
      es.onerror = () => onConn(es.readyState === EventSource.CLOSED ? "closed" : "retry");
      return es;
    }
  };
})(window);
