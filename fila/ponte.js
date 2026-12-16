/* Ponte da Fila do TikTok — versão GitHub.
   A Fila original guarda os dados dentro do Claude. Quando a Fila do Claude abre o painel
   (botão "Abrir painel"), as duas janelas conversam direto (postMessage):
   a Fila manda os dados para cá, e cada mudança feita aqui volta para a Fila.
   Sem conexão, mostramos a última cópia guardada neste navegador e as mudanças esperam.
   Aqui imitamos o pedaço do Claude que a página usa: claude.use("db") e claude.use("user"). */
(function () {
  const FILA_ORIGIN = "https://6de42661-82a1-480d-a572-f97952186104.frame.claudeusercontent.com";
  const LS_CACHE = "painel_fila_cache", LS_PED = "painel_fila_pedidos";
  const clone = o => JSON.parse(JSON.stringify(o));
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  let base = lsGet(LS_CACHE, null) || { exportedAt: null, collections: {} };
  let pedidos = lsGet(LS_PED, []);
  let lastSeen = 0;

  function applyPatch(obj, patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === "object" && v.__delete__) delete obj[k]; else obj[k] = v;
    }
    return obj;
  }
  function view() {
    const c = clone(base.collections || {});
    for (const p of pedidos) {
      const [col, id] = p.path.split("/");
      c[col] = c[col] || {};
      c[col][id] = p.op === "set" ? applyPatch({}, p.data) : applyPatch(c[col][id] || {}, p.data);
    }
    for (const k of ["videos", "tiktokVideos"]) for (const d of Object.values(c[k] || {})) if (d.coverUrl && d.coverUrl.startsWith("/_blob/")) delete d.coverUrl;
    return c;
  }
  const colSubs = [], docSubs = [];
  function emit() {
    const c = view();
    colSubs.forEach(s => {
      const m = c[s.name] || {};
      s.cb({ docs: Object.entries(m).map(([id, d]) => ({ id, data: () => clone(d) })), metadata: { fromCache: false } });
    });
    docSubs.forEach(s => {
      const [col, id] = s.path.split("/"), d = (c[col] || {})[id];
      s.cb({ exists: !!d, data: () => (d ? clone(d) : undefined) });
    });
    setStatus();
  }

  // ---- conversa com a Fila do Claude ----
  const fila = () => { try { return window.top.opener || null; } catch { return null; } };
  const ligada = () => Date.now() - lastSeen < 90000;
  // a Fila fala com o painel pela janelinha de ponte (canal do navegador) ou, nas versões antigas, direto pela janela que abriu o painel
  const canal = (() => { try { return new BroadcastChannel("painel-ponte-fila"); } catch { return null; } })();
  function send(msg) {
    let foi = false;
    if (canal) { try { canal.postMessage(msg); foi = true; } catch {} }
    const w = fila(); if (w) { try { w.postMessage(msg, FILA_ORIGIN); foi = true; } catch {} }
    return foi;
  }
  function hello() { send({ t: "painel-ola" }); }
  function flush() { for (const p of pedidos) send({ t: "painel-pedido", p }); }

  function receber(m) {
    m = m || {};
    if (m.t === "fila-dados" && m.collections) {
      lastSeen = Date.now();
      base = { exportedAt: m.at || new Date().toISOString(), collections: m.collections };
      lsSet(LS_CACHE, { exportedAt: base.exportedAt, collections: base.collections, savedAt: new Date().toISOString() });
      emit(); flush();
    } else if (m.t === "fila-feito" && m.id) {
      lastSeen = Date.now();
      pedidos = pedidos.filter(p => p.id !== m.id); lsSet(LS_PED, pedidos); emit();
    }
  }
  window.addEventListener("message", e => { if (e.origin === FILA_ORIGIN) receber(e.data); });
  if (canal) canal.onmessage = e => receber(e.data);
  window.addEventListener("storage", e => {
    if (e.key === LS_CACHE) {
      const nova = lsGet(LS_CACHE, null);
      // só aceita uma cópia mais nova e completa (janelas antigas do painel podem gravar cópias vazias)
      if (nova && nova.exportedAt && nova.collections && (!base.exportedAt || nova.exportedAt > base.exportedAt)) { base = nova; emit(); }
      else if (base.exportedAt && (!nova || !nova.exportedAt)) lsSet(LS_CACHE, { exportedAt: base.exportedAt, collections: base.collections, savedAt: new Date().toISOString() });
    }
    if (e.key === LS_PED) { pedidos = lsGet(LS_PED, []); emit(); }
  });

  function setStatus() {
    const el = document.getElementById("live"); if (!el) return;
    const when = base.exportedAt ? new Date(base.exportedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
    const n = pedidos.length, fila_ = n ? ` · ${n} mudança${n > 1 ? "s" : ""} esperando a Fila do Claude` : "";
    el.innerHTML = ligada() ? `<i></i> Ligada à Fila do Claude${fila_}` : `<i style="background:#e0a100"></i> Cópia de ${when || "—"}${fila_}`;
    aviso();
  }
  function aviso() {
    let a = document.getElementById("pf-aviso");
    if (ligada()) { if (a) a.remove(); return; }
    if (!a) {
      a = document.createElement("div"); a.id = "pf-aviso";
      a.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:50;background:#22133f;color:#fff;border-radius:14px;padding:12px 16px;font:14px/1.4 var(--f-body);max-width:560px;box-shadow:0 8px 30px rgb(0 0 0 / .25)";
      document.body.appendChild(a);
    }
    a.innerHTML = base.exportedAt
      ? "Mostrando a última cópia. Para atualizar, abra a Fila no Claude e clique em <b>Abrir painel</b> (lá embaixo, na barra roxa)."
      : "Para ver a Fila aqui, abra a Fila no Claude e clique em <b>Abrir painel</b>.";
  }

  function addPedido(path, op, data) {
    const p = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), path, op, data };
    pedidos.push(p); lsSet(LS_PED, pedidos); emit(); send({ t: "painel-pedido", p });
    return Promise.resolve();
  }

  const db = {
    collection(name) { return { onSnapshot(cb) { const s = { name, cb }; colSubs.push(s); emit(); return () => colSubs.splice(colSubs.indexOf(s), 1); } }; },
    doc(path) {
      return {
        onSnapshot(cb) { const s = { path, cb }; docSubs.push(s); emit(); return () => docSubs.splice(docSubs.indexOf(s), 1); },
        update(patch) { return addPedido(path, "update", patch); },
        set(data) { return addPedido(path, "set", data); },
      };
    },
  };

  hello();
  setInterval(() => { if (!ligada() || Date.now() - lastSeen > 30000) hello(); setStatus(); }, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) hello(); });

  window.claude = { use: async what => what === "user" ? { can: async () => true } : what === "db" ? db : null };
})();
