/* cloud.js - the login screen plus loading and saving to Supabase.
   Both pages use it. It exposes one object, Cloud, with two functions:
     Cloud.start(fn)  shows the login if needed, then calls fn(data) with your saved data
     Cloud.save({ticks, games})  saves one or both of them to your database row */
(function () {
  // Project URL and PUBLISHABLE key. Safe in a page because Row Level Security protects the data.
  const URL = "https://uzwjdgdekinhuikzvswa.supabase.co";
  const KEY = "sb_publishable_MJHOKp4lkIW16uVVg8vukQ_p2u_4Gu0";
  const db = supabase.createClient(URL, KEY);

  // user = who is logged in; apply = the page's function that takes loaded data;
  // loaded = true once data has been read (saving is blocked until then, so an empty page can never overwrite real data);
  // queue makes saves run one after another, in order.
  let user = null, apply = null, loaded = false, pending = 0, queue = Promise.resolve();
  let stat, imp;

  function setStatus(t, bad) { if (stat) { stat.textContent = t; stat.className = bad ? "bad" : "" } }

  // The email and password screen, laid over the whole page.
  function showLock() {
    const d = document.createElement("div");
    d.className = "lock";
    d.innerHTML = '<form><h2>Doing the 92</h2><label>Email<input id="lem" type="email" autocomplete="username" required></label><label>Password<input id="lpw" type="password" autocomplete="current-password" required></label><button type="submit">Sign in</button><p class="err" id="ler" role="alert"></p></form>';
    document.body.append(d);
    let busy = false;
    d.querySelector("form").addEventListener("submit", async e => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      const { data, error } = await db.auth.signInWithPassword({ email: d.querySelector("#lem").value.trim(), password: d.querySelector("#lpw").value });
      busy = false;
      if (error) { d.querySelector("#ler").textContent = "Sign in failed. Check your email and password."; return }
      d.remove(); enter(data.user);
    });
  }

  // After login: add the small status bar at the top of the page, then load your data.
  async function enter(u) {
    if (user) return;   // already signed in on this page, don't build a second bar
    user = u;
    const bar = document.createElement("div");
    bar.className = "cbar";
    bar.innerHTML = '<span id="cst"></span><button id="cim" hidden>Import from this browser</button><button id="cout">Sign out</button>';
    document.querySelector("main").prepend(bar);
    stat = bar.querySelector("#cst"); imp = bar.querySelector("#cim");
    bar.querySelector("#cout").onclick = async () => { await db.auth.signOut(); location.reload() };
    imp.onclick = importLocal;
    await refresh();
    if (loaded && localData()) imp.hidden = false;
  }

  // Read your row from the database and hand it to the page. RLS means you only ever get your own row.
  async function refresh() {
    await queue;   // wait for any save in progress first
    const { data, error } = await db.from("user_data").select("ticks,games").maybeSingle();
    if (error) { setStatus("Could not load your data. Refresh the page.", true); return }
    loaded = true; setStatus("Loaded");
    apply({ ticks: (data && data.ticks) || { dan: [], seth: [] }, games: (data && data.games) || [] });
  }

  // Save. "upsert" means: create your row if it doesn't exist yet, otherwise update it.
  function save(fields) {
    if (!loaded) { setStatus("Not saved: data has not loaded. Refresh the page.", true); return Promise.resolve(false) }
    pending++; setStatus("Saving...");
    queue = queue.then(async () => {
      let ok = false;
      try { ok = !(await db.from("user_data").upsert({ user_id: user.id, ...fields })).error } catch (e) { }
      pending--;
      if (!ok) setStatus("Not saved. Check your connection, or sign out and back in.", true);
      else if (!pending) setStatus("Saved");
      return ok;
    });
    return queue;
  }

  // Anything still in this browser's old storage (from before the login existed).
  function localData() {
    try {
      if (localStorage.getItem("doing-the-92-imported")) return null;
      const t = JSON.parse(localStorage.getItem("doing-the-92-v2")) || {};
      const g = JSON.parse(localStorage.getItem("doing-the-92-games"));
      const l = { ticks: { dan: t.dan || [], seth: t.seth || [] }, games: Array.isArray(g) ? g : [] };
      return l.ticks.dan.length || l.ticks.seth.length || l.games.length ? l : null;
    } catch (e) { return null }
  }

  // One-off import: merges this browser's old ticks and games into your database row.
  async function importLocal() {
    const l = localData(); if (!l) return;
    await queue;
    const { data, error } = await db.from("user_data").select("ticks,games").maybeSingle();
    if (error) { setStatus("Could not import. Try again.", true); return }
    const t = (data && data.ticks) || {};
    const ticks = { dan: [...new Set([...(t.dan || []), ...l.ticks.dan])], seth: [...new Set([...(t.seth || []), ...l.ticks.seth])] };
    const games = (data && data.games) || [], ids = new Set(games.map(g => g.id));
    l.games.forEach(g => { if (!ids.has(g.id)) games.push(g) });
    if (await save({ ticks, games })) { localStorage.setItem("doing-the-92-imported", "1"); imp.hidden = true; apply({ ticks, games }) }
  }

  async function start(fn) {
    apply = fn;
    const { data } = await db.auth.getSession();   // already logged in on this device?
    if (data.session) enter(data.session.user); else showLock();
    // Coming back to the tab (or switching devices) reloads the latest data, so an old screen can't overwrite newer ticks.
    document.addEventListener("visibilitychange", () => { if (!document.hidden && loaded) refresh() });
  }

  window.Cloud = { start, save };
})();
