/* Ponte do Meu Estúdio — cópia do painel.
   O Meu Estúdio do Claude abre a janelinha de ponte (botão "Abrir painel"), e por ela esta cópia usa
   os mesmos dados, a mesma IA, o Google Agenda, o Instagram (Windsor) e os downloads da página do Claude.
   Sem ponte, mostra a última cópia guardada neste navegador, e as mudanças esperam a próxima ligação.
   Aqui imitamos o pedaço do Claude que a página usa: claude.use("db" | "user" | "sample" | "mcp" | "downloads"). */
(function () {
  const HOST = "https://b8d91b39-0172-4485-a395-0c455bc87673.frame.claudeusercontent.com";
  const LS_C = "painel_estudio_cache", LS_Q = "painel_estudio_fila", LS_U = "painel_estudio_uid";
  const clone = o => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
  const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  let cache = lsGet(LS_C, {});      // "col:videos" -> {id: data}, "doc:settings/profile" -> data | null
  let fila = lsGet(LS_Q, []);       // mudanças esperando: {id, op, path, data}
  let lastSeen = 0;
  const ligada = () => Date.now() - lastSeen < 25000;

  // ---- canais: janelinha de ponte (canal do navegador) e, se houver, a janela que abriu o painel ----
  const canal = (() => { try { return new BroadcastChannel("painel-ponte-estudio"); } catch { return null; } })();
  function post(m) {
    if (canal) { try { canal.postMessage(m); } catch {} }
    try { const o = window.top.opener; if (o) o.postMessage(m, HOST); } catch {}
  }

  // ---- pedidos com resposta ----
  const esperando = new Map();
  function rpc(op, extra, prazo) {
    return new Promise((res, rej) => {
      const go = () => {
        const id = rid();
        const t = setTimeout(() => { esperando.delete(id); rej({ code: "timeout", message: "O Claude não respondeu." }); }, prazo || 120000);
        esperando.set(id, { res: v => { clearTimeout(t); res(v); }, rej: e => { clearTimeout(t); rej(e); } });
        post(Object.assign({ t: "estudio-rpc", id, op }, extra));
      };
      if (ligada()) return go();
      hello();
      let n = 0; const iv = setInterval(() => {
        if (ligada()) { clearInterval(iv); go(); }
        else if (++n > 12) { clearInterval(iv); rej({ code: "not_connected", message: "Abra o Meu Estúdio no Claude e clique em Abrir painel." }); }
      }, 250);
    });
  }

  // ---- banco: lê da cópia + mudanças esperando; assina no Claude quando ligado ----
  function aplica(base, q) {
    if (q.op === "delete") return undefined;
    if (q.op === "set") return clone(q.data);
    const o = Object.assign({}, base || {});
    for (const [k, v] of Object.entries(q.data || {})) { if (v && typeof v === "object" && v.__delete__) delete o[k]; else o[k] = v; }
    return o;
  }
  const colDe = p => p.split("/").slice(0, -1).join("/"), idDe = p => p.split("/").pop();
  function docAtual(path) {
    const col = cache["col:" + colDe(path)];
    let v = col && Object.prototype.hasOwnProperty.call(col, idDe(path)) ? col[idDe(path)] : cache["doc:" + path];
    v = v == null ? undefined : clone(v);
    for (const q of fila) if (q.path === path) v = aplica(v, q);
    return v;
  }
  function colAtual(name) {
    const m = Object.assign({}, clone(cache["col:" + name] || {}));
    for (const q of fila) if (colDe(q.path) === name) { const v = aplica(m[idDe(q.path)], q); if (v === undefined) delete m[idDe(q.path)]; else m[idDe(q.path)] = v; }
    return m;
  }
  const docSnap = (path, v) => ({ id: idDe(path), exists: v !== undefined, data: () => clone(v) });
  function colSnap(name) {
    const docs = Object.entries(colAtual(name)).map(([id, d]) => ({ id, exists: true, data: () => clone(d) }));
    return { docs, size: docs.length, empty: !docs.length, forEach: f => docs.forEach(f) };
  }

  const subs = new Map(); // id -> {kind, path, cb}
  function avisar() {
    subs.forEach(s => { try { s.cb(s.kind === "col" ? colSnap(s.path) : docSnap(s.path, docAtual(s.path))); } catch (e) { console.error(e); } });
  }
  let tGuarda = null;
  function guardar() { clearTimeout(tGuarda); tGuarda = setTimeout(() => lsSet(LS_C, cache), 500); }
  function assinar(id) { const s = subs.get(id); if (s) post({ t: "estudio-sub", id, kind: s.kind, path: s.path }); }
  function onSnapshot(kind, path, cb) {
    const id = rid(); subs.set(id, { kind, path, cb });
    setTimeout(() => cb(kind === "col" ? colSnap(path) : docSnap(path, docAtual(path))), 0);
    if (ligada()) assinar(id);
    return () => { subs.delete(id); post({ t: "estudio-unsub", id }); };
  }
  function mudar(op, path, data) {
    const q = { id: rid(), op, path, data: data === undefined ? null : clone(data) };
    fila.push(q); lsSet(LS_Q, fila); avisar(); enviarFila();
    return Promise.resolve();
  }
  let enviando = false;
  async function enviarFila() {
    if (enviando || !ligada() || !fila.length) return;
    enviando = true;
    while (fila.length && ligada()) {
      const q = fila[0];
      try {
        await rpcComId(q.id, "db." + q.op, { path: q.path, data: q.data });
        // grava na cópia a mudança confirmada, para não piscar até chegar a atualização do Claude
        const col = cache["col:" + colDe(q.path)];
        const base = col ? col[idDe(q.path)] : cache["doc:" + q.path];
        const v = aplica(base == null ? undefined : base, q);
        if (col) { if (v === undefined) delete col[idDe(q.path)]; else col[idDe(q.path)] = v; }
        if (("doc:" + q.path) in cache) cache["doc:" + q.path] = v === undefined ? null : v;
        fila.shift(); lsSet(LS_Q, fila); guardar(); avisar();
      } catch (e) {
        if (e && (e.code === "timeout" || e.code === "not_connected")) break;
        fila.shift(); lsSet(LS_Q, fila); avisar(); // o Claude recusou: desfaz aqui
      }
    }
    enviando = false;
  }
  function rpcComId(id, op, extra) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => { esperando.delete(id); rej({ code: "timeout" }); }, 30000);
      esperando.set(id, { res: v => { clearTimeout(t); res(v); }, rej: e => { clearTimeout(t); rej(e); } });
      post(Object.assign({ t: "estudio-rpc", id, op }, extra));
    });
  }

  const ref = path => ({
    id: idDe(path), path,
    onSnapshot: (cb, err) => onSnapshot("doc", path, cb, err),
    get: async () => {
      if (ligada()) {
        try { const r = await rpc("db.get", { path }, 20000); cache["doc:" + path] = r.exists ? r.data : null; guardar(); } catch {}
      }
      return docSnap(path, docAtual(path));
    },
    set: data => mudar("set", path, data),
    update: data => mudar("update", path, data),
    delete: () => mudar("delete", path),
  });
  const db = {
    collection: name => ({
      onSnapshot: (cb, err) => onSnapshot("col", name, cb, err),
      doc: id => ref(name + "/" + id),
    }),
    doc: path => ref(path),
  };

  // ---- respostas do Claude ----
  function receber(m) {
    m = m || {};
    if (m.t === "estudio-ola-ok") {
      const antes = ligada(); lastSeen = Date.now();
      if (!antes) { subs.forEach((s, id) => assinar(id)); enviarFila(); }
      status(); return;
    }
    if (m.t === "estudio-snap") {
      const s = subs.get(m.id); if (!s) return;
      lastSeen = Date.now();
      if (m.error) return;
      if (s.kind === "col") { const o = {}; (m.docs || []).forEach(d => { o[d.id] = d.data; }); cache["col:" + s.path] = o; }
      else cache["doc:" + s.path] = m.exists ? m.data : null;
      guardar(); avisar(); return;
    }
    if (m.t === "estudio-res") {
      const w = esperando.get(m.id); if (!w) return;
      lastSeen = Date.now(); esperando.delete(m.id);
      m.ok ? w.res(m.result) : w.rej(m.error || { code: "error" });
    }
  }
  if (canal) canal.onmessage = e => receber(e.data);
  window.addEventListener("message", e => { if (e.origin === HOST) receber(e.data); });
  function hello() { post({ t: "estudio-ola" }); }
  hello();
  setInterval(() => { hello(); status(); }, 8000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) hello(); });

  // ---- aviso quando não está ligado ----
  function status() {
    let a = document.getElementById("pe-aviso");
    if (ligada()) { if (a) a.remove(); return; }
    if (!document.body) return;
    if (!a) {
      a = document.createElement("div"); a.id = "pe-aviso";
      a.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;background:#22133f;color:#fff;border-radius:14px;padding:12px 16px;font:14px/1.4 system-ui,'Segoe UI',sans-serif;max-width:560px;box-shadow:0 8px 30px rgb(0 0 0 / .25)";
      document.body.appendChild(a);
    }
    a.innerHTML = Object.keys(cache).length
      ? "Mostrando a última cópia. Para atualizar e usar a IA, abra o Meu Estúdio no Claude e clique em <b>Abrir painel</b> (no menu da esquerda)."
      : "Para ver o Meu Estúdio aqui, abra o Meu Estúdio no Claude e clique em <b>Abrir painel</b> (no menu da esquerda).";
  }
  setTimeout(status, 4000);

  // ---- o que a página pede ----
  const prontos = new Promise(res => { const t0 = Date.now(); const iv = setInterval(() => { if (ligada() || Date.now() - t0 > 3500) { clearInterval(iv); res(); } }, 100); });
  const mcp = {
    server: async name => new Proxy({}, {
      get: (_, tool) => (tool === "then" || typeof tool !== "string") ? undefined : body => rpc("mcp.call", { server: name, tool, body: clone(body) }),
    }),
  };
  window.claude = {
    use: async what => {
      await prontos;
      if (what === "db") return db;
      if (what === "user") return { id: async () => { if (!ligada()) return lsGet(LS_U, null); try { const v = await rpc("user.id", {}, 10000); lsSet(LS_U, v); return v; } catch { return lsGet(LS_U, null); } } };
      if (what === "sample") return { json: (prompt, opts) => rpc("sample.json", { prompt, opts: clone(opts) || {} }) };
      if (what === "mcp") return mcp;
      if (what === "downloads") return { save: file => rpc("dl.save", { file }) };
      return null;
    },
  };
})();
