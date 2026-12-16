/* Ponte da Fila do TikTok — versão GitHub.
   A Fila original guarda os dados dentro do Claude. Esta cópia lê uma foto
   desses dados guardada num gist secreto da conta do GitHub ("Fila do TikTok (painel)")
   e anota cada mudança num arquivo de pedidos. Uma tarefa automática no computador
   leva os pedidos para a Fila do Claude e atualiza a foto.
   Aqui imitamos o pedaço do Claude que a página usa: claude.use("db") e claude.use("user"). */
(function () {
  const GIST_DESC = "Fila do TikTok (painel)";
  const F_DADOS = "fila-dados.json", F_PEDIDOS = "fila-pedidos.json";
  const LS_TOKEN = ["painel_gh_token", "me_gh_token", "ac_gh_token"];
  const POLL_MS = 60000;

  const getToken = () => { for (const k of LS_TOKEN) { try { const v = localStorage.getItem(k); if (v) return v; } catch {} } return ""; };
  async function gh(path, opt = {}) {
    const r = await fetch("https://api.github.com" + path, {
      method: opt.method || "GET",
      headers: { Authorization: "token " + getToken(), Accept: "application/vnd.github+json", ...(opt.body ? { "Content-Type": "application/json" } : {}) },
      body: opt.body ? JSON.stringify(opt.body) : undefined, cache: "no-store",
    });
    if (!r.ok) { const e = new Error("GitHub " + r.status); e.status = r.status; throw e; }
    return r.status === 204 ? null : r.json();
  }
  async function fileText(f) { if (!f) return ""; if (!f.truncated) return f.content; return (await fetch(f.raw_url, { cache: "no-store" })).text(); }
  let gistId = (() => { try { return localStorage.getItem("painel_fila_gist") || ""; } catch { return ""; } })();
  async function findGist() {
    if (gistId) return gistId;
    for (let p = 1; p < 6; p++) {
      const list = await gh(`/gists?per_page=100&page=${p}`);
      const g = list.find(x => x.description === GIST_DESC);
      if (g) { gistId = g.id; break; }
      if (list.length < 100) break;
    }
    if (gistId) try { localStorage.setItem("painel_fila_gist", gistId); } catch {}
    return gistId;
  }

  // ---- dados em memória ----
  let base = { exportedAt: null, collections: {} }, pedidos = [];
  const cols = () => base.collections;
  const clone = o => JSON.parse(JSON.stringify(o));
  function applyPatch(obj, patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === "object" && v.__delete__) delete obj[k]; else obj[k] = v;
    }
    return obj;
  }
  function view() {
    const c = clone(cols());
    for (const p of pedidos) {
      const [col, id] = p.path.split("/");
      c[col] = c[col] || {};
      if (p.op === "set") c[col][id] = applyPatch({}, p.data);
      else c[col][id] = applyPatch(c[col][id] || {}, p.data);
    }
    // capas da Fila ficam dentro do Claude: aqui não abrem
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
    try { localStorage.setItem("painel_fila_cache", JSON.stringify({ exportedAt: base.exportedAt, pendentes: pedidos.length, collections: c, savedAt: new Date().toISOString() })); } catch {}
    setStatus();
  }
  function setStatus() {
    const el = document.getElementById("live"); if (!el) return;
    const when = base.exportedAt ? new Date(base.exportedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
    el.innerHTML = `<i></i> Cópia de ${when}` + (pedidos.length ? ` · ${pedidos.length} mudança${pedidos.length > 1 ? "s" : ""} a caminho do Claude` : "");
  }

  async function load() {
    const id = await findGist();
    if (!id) throw Object.assign(new Error("sem gist"), { code: "nogist" });
    const g = await gh("/gists/" + id);
    const dados = await fileText(g.files[F_DADOS]);
    const ped = await fileText(g.files[F_PEDIDOS]);
    if (dados) base = JSON.parse(dados);
    pedidos = ped ? (JSON.parse(ped) || []) : [];
    emit();
  }

  let saving = Promise.resolve();
  function addPedido(path, op, data) {
    const p = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), path, op, data };
    pedidos.push(p); emit();
    saving = saving.then(async () => {
      // relê os pedidos antes de gravar, para não apagar o que a tarefa já tirou ou o que outra janela pôs
      const g = await gh("/gists/" + gistId);
      let atuais = []; try { atuais = JSON.parse(await fileText(g.files[F_PEDIDOS]) || "[]") || []; } catch {}
      if (!atuais.some(x => x.id === p.id)) atuais.push(p);
      await gh("/gists/" + gistId, { method: "PATCH", body: { files: { [F_PEDIDOS]: { content: JSON.stringify(atuais, null, 1) } } } });
    });
    return saving.catch(e => { pedidos = pedidos.filter(x => x.id !== p.id); emit(); throw e; });
  }

  const db = {
    collection(name) { return { onSnapshot(cb, err) { const s = { name, cb, err }; colSubs.push(s); if (ready) emit(); return () => colSubs.splice(colSubs.indexOf(s), 1); } }; },
    doc(path) {
      return {
        onSnapshot(cb, err) { const s = { path, cb, err }; docSubs.push(s); if (ready) emit(); return () => docSubs.splice(docSubs.indexOf(s), 1); },
        update(patch) { return addPedido(path, "update", patch); },
        set(data) { return addPedido(path, "set", data); },
      };
    },
  };
  let ready = false;

  // ---- tela de configuração (só na primeira vez) ----
  function setupBox(msg) {
    if (document.getElementById("pf-setup")) { document.getElementById("pf-msg").textContent = msg || ""; return; }
    const d = document.createElement("div");
    d.id = "pf-setup";
    d.innerHTML = `<div style="position:fixed;inset:0;z-index:50;background:rgb(20 10 40 / .55);display:grid;place-items:center;padding:20px;font-family:var(--f-body)">
      <div style="background:#fff;color:#22133f;border-radius:20px;max-width:520px;padding:28px;display:grid;gap:14px">
        <b style="font-family:var(--f-display);font-size:24px;line-height:1.1">Ligar a Fila ao GitHub</b>
        <p style="margin:0;color:#6a5d86">Esta cópia lê os dados da Fila num arquivo secreto da sua conta do GitHub. Cole aqui a chave do GitHub (começa com <b>ghp_</b>). Ela fica salva só neste navegador.</p>
        <input id="pf-token" type="password" autocomplete="off" placeholder="ghp_…" style="width:100%">
        <button class="btn" id="pf-go" type="button" style="justify-content:center;padding:12px">Ligar</button>
        <small id="pf-msg" style="color:#c4425a;min-height:18px">${msg || ""}</small>
      </div></div>`;
    document.body.appendChild(d);
    document.getElementById("pf-go").onclick = async () => {
      const t = (document.getElementById("pf-token").value.match(/gh[po]_[A-Za-z0-9]{36}/) || [])[0];
      if (!t) { setupBox("Isso não parece uma chave do GitHub (começa com ghp_)."); return; }
      try { localStorage.setItem("painel_gh_token", t); } catch {}
      gistId = ""; try { localStorage.removeItem("painel_fila_gist"); } catch {}
      document.getElementById("pf-msg").textContent = "Conferindo…";
      try { await start(); d.remove(); } catch (e) { setupBox(errMsg(e)); }
    };
  }
  const errMsg = e => e && e.status === 401 ? "A chave não foi aceita pelo GitHub. Confira se copiou inteira."
    : e && e.code === "nogist" ? "A chave funcionou, mas a cópia da Fila ainda não foi criada. Ela aparece depois que você abrir a Fila no Claude e colar a chave lá também."
    : "Não consegui falar com o GitHub agora. Tente de novo.";

  let timer = null;
  async function start() {
    await load(); ready = true;
    clearInterval(timer); timer = setInterval(() => load().catch(() => {}), POLL_MS);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && ready) load().catch(() => {}); });

  window.claude = {
    use: async what => {
      if (what === "user") return { can: async () => true };
      if (what !== "db") return null;
      if (!getToken()) { setupBox(""); return db; }
      try { await start(); } catch (e) { setupBox(errMsg(e)); }
      return db;
    },
  };
})();
