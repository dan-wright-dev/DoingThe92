/* cloud.js - login, profiles, your network, visits to grounds, and saving with Supabase.
   Every page uses it. It exposes one object, Cloud:
     Cloud.start(fn)              shows the login if needed, loads everything, calls fn(state)
                                  (and calls it again whenever the data is reloaded)
     Cloud.visit(id, groundId, add)  records (or removes) a visit to a ground for one person
     Cloud.groundOf(teamName)     returns the ground id for a team name (or undefined)
     Cloud.coords(groundId)       returns [lat, lng] for a ground (or undefined if not yet filled in)
     Cloud.mutate(id, change)     changes ONE person's games (ticks are derived from visits now)
     Cloud.net                    find / request / accept / setEdit / remove (used by network.html)

   Ticks are no longer saved. A person's ticks are derived: a team is ticked when they have a
   visit to that team's ground. So one visit ticks every team that plays there.

   state looks like this:
     me:      { id, name, handle }
     people:  [ { id, name, handle, canEdit, visited: Set of ground ids, ticks: [team names], games: [...] } ]
     net:     { incoming, outgoing, following, sharing }   see load() below */
(function () {
  // Project URL and PUBLISHABLE key. Safe in a page because Row Level Security protects the data.
  const URL = "https://uzwjdgdekinhuikzvswa.supabase.co";
  const KEY = "sb_publishable_MJHOKp4lkIW16uVVg8vukQ_p2u_4Gu0";
  const db = supabase.createClient(URL, KEY);

  // user = who is logged in; apply = the page's function that takes loaded data;
  // loaded = true once data has been read (saving is blocked until then);
  // queue makes saves run one after another, in order.
  let user = null,
    apply = null,
    loaded = false,
    pending = 0,
    queue = Promise.resolve();
  let navLink,
    state = null;

  // team name -> ground id (number). Filled in on every load from the teams table.
  let teamGround = {};

  // ground id -> [lat, lng]. Filled in on every load from the grounds table.  // ADDED
  let groundCoords = {}; // ADDED

  // The team names whose ground is in a set of visited ground ids.
  function ticksFrom(visited) {
    return Object.keys(teamGround).filter((n) => visited.has(teamGround[n]));
  }

  // Status messages pop up briefly at the bottom of the screen instead of sitting at the top.
  let toast = null,
    toastTimer = null;

  function setStatus(t, bad) {
    if (t === "Loaded") return; // don't pop up every time the data reloads
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "ctoast";
      toast.setAttribute("role", bad ? "alert" : "status");
      toast.setAttribute("aria-live", "polite");
      document.body.append(toast);
    }
    clearTimeout(toastTimer);
    toast.setAttribute("role", bad ? "alert" : "status");
    toast.textContent = t;
    toast.className = "ctoast show" + (bad ? " bad" : "");
    // "Saving..." stays up until the save finishes and replaces it. Other messages fade out by themselves.
    if (t !== "Saving...") {
      toastTimer = setTimeout(
        () => toast.classList.remove("show"),
        bad ? 8000 : 2500,
      );
    }
  }

  /* ---------- LOGIN SCREEN ---------- */
  function showLock() {
    const d = document.createElement("div");
    d.className = "lock";
    d.innerHTML =
      '<form><h2>Doing the 92</h2><label>Email<input id="lem" type="email" autocomplete="username" required></label><label>Password<input id="lpw" type="password" autocomplete="current-password" required></label><button type="submit">Sign in</button><p class="err" id="ler" role="alert"></p></form>';
    document.body.append(d);
    let busy = false;
    d.querySelector("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      const { data, error } = await db.auth.signInWithPassword({
        email: d.querySelector("#lem").value.trim(),
        password: d.querySelector("#lpw").value,
      });
      busy = false;
      if (error) {
        d.querySelector("#ler").textContent =
          "Sign in failed. Check your email and password.";
        return;
      }
      d.remove();
      enter(data.user);
    });
  }

  /* ---------- FIRST-TIME PROFILE SCREEN ----------
     Shown once, the first time someone signs in. Friends find you by your handle. */
  function showProfileForm() {
    return new Promise((resolve) => {
      const d = document.createElement("div");
      d.className = "lock";
      d.innerHTML =
        '<form><h2>Choose your name</h2><label>Display name<input id="pdn" maxlength="30" required></label><label>Handle (friends search for this)<input id="phd" maxlength="20" pattern="[A-Za-z0-9_\\-]{3,20}" title="3 to 20 letters, numbers, - or _" autocapitalize="none" required></label><button type="submit">Save</button><p class="err" id="per" role="alert"></p></form>';
      document.body.append(d);
      let busy = false;
      d.querySelector("form").addEventListener("submit", async (e) => {
        e.preventDefault();
        if (busy) return;
        busy = true;
        const row = {
          user_id: user.id,
          display_name: d.querySelector("#pdn").value.trim(),
          handle: d.querySelector("#phd").value.trim().toLowerCase(),
        };
        const { error } = await db.from("profiles").insert(row);
        busy = false;
        if (error) {
          d.querySelector("#per").textContent =
            error.code === "23505"
              ? "That handle is taken. Try another."
              : "Could not save. Use 3 to 20 letters, numbers, - or _.";
          return;
        }
        d.remove();
        resolve(row);
      });
    });
  }

  /* ---------- AFTER LOGIN: menu button, then load ---------- */
  async function enter(u) {
    if (user) return; // already signed in on this page, don't build a second menu
    user = u;
    const menu = document.createElement("div");
    menu.className = "cmenu";
    menu.innerHTML =
      '<button type="button" id="cham" class="cham" aria-label="Menu" aria-haspopup="true" aria-expanded="false" aria-controls="cpanel"><span></span><span></span><span></span></button>' +
      '<div id="cpanel" class="cpanel" hidden><a id="cnet" href="network.html">Network</a><button type="button" id="cpw">Change password</button><button type="button" id="cout">Sign out</button></div>';
    // Put the menu on the same row as the page title, so the two line up.
    const title = document.querySelector("main h1");
    if (title) {
      const row = document.createElement("div");
      row.className = "ttl";
      title.replaceWith(row);
      row.append(title, menu);
    } else {
      document.querySelector("main").prepend(menu);
    }
    const ham = menu.querySelector("#cham"),
      panel = menu.querySelector("#cpanel");
    const setOpen = (open) => {
      panel.hidden = !open;
      ham.setAttribute("aria-expanded", String(open));
    };
    ham.onclick = () => setOpen(panel.hidden);
    // Close when tapping anywhere else, or when pressing Escape.
    document.addEventListener("click", (e) => {
      if (!menu.contains(e.target)) setOpen(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !panel.hidden) {
        setOpen(false);
        ham.focus();
      }
    });

    navLink = menu.querySelector("#cnet");
    menu.querySelector("#cpw").onclick = () => {
      setOpen(false);
      changePassword();
    };
    menu.querySelector("#cout").onclick = async () => {
      await db.auth.signOut();
      location.reload();
    };
    await refresh();
  }
  /* ---------- LOADING ----------
     RLS (row level security in the database) means each query only returns what you are allowed to see. */
  async function load() {
    let { data: mine, error } = await db
      .from("profiles")
      .select("*")
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) throw error;
    if (!mine) mine = await showProfileForm();

    const { data: conns, error: e2 } = await db.from("connections").select("*");
    if (e2) throw e2;

    // Look up the names of everyone mentioned in a connection.
    const ids = new Set([user.id]);
    conns.forEach((c) => {
      ids.add(c.owner_id);
      ids.add(c.viewer_id);
    });
    const { data: profs, error: e3 } = await db
      .from("profiles")
      .select("*")
      .in("user_id", [...ids]);
    if (e3) throw e3;
    const P = {};
    profs.forEach(
      (p) =>
        (P[p.user_id] = {
          id: p.user_id,
          name: p.display_name,
          handle: p.handle,
        }),
    );
    const who = (id) => P[id] || { id, name: "Unknown", handle: "" };

    const following = conns.filter(
      (c) => c.viewer_id === user.id && c.status === "accepted",
    ); // people whose grounds I can see
    const seeIds = [user.id, ...following.map((c) => c.owner_id)];

    // Games still live in user_data. Ticks no longer do.
    const { data: rows, error: e4 } = await db
      .from("user_data")
      .select("user_id,games")
      .in("user_id", seeIds);
    if (e4) throw e4;
    const R = {};
    rows.forEach((r) => (R[r.user_id] = r));

    // The team -> ground map, used to turn visits into ticks.
    const { data: teamRows, error: e5 } = await db
      .from("teams")
      .select("name,ground_id");
    if (e5) throw e5;
    teamGround = {};
    teamRows.forEach((t) => (teamGround[t.name] = Number(t.ground_id)));

    // The ground -> coordinates map, used to place pins on the map. Grounds without them are left out.  // ADDED
    const { data: groundRows, error: e7 } = await db // ADDED
      .from("grounds") // ADDED
      .select("id,lat,lng"); // ADDED
    if (e7) throw e7; // ADDED
    groundCoords = {}; // ADDED
    groundRows.forEach((g) => {
      // ADDED
      if (g.lat != null && g.lng != null)
        groundCoords[Number(g.id)] = [g.lat, g.lng]; // ADDED
    }); // ADDED

    // Visits: which grounds each person has been to.
    const { data: visitRows, error: e6 } = await db
      .from("visits")
      .select("user_id,ground_id")
      .in("user_id", seeIds);
    if (e6) throw e6;
    const V = {};
    visitRows.forEach((v) => {
      (V[v.user_id] = V[v.user_id] || new Set()).add(Number(v.ground_id));
    });

    const mk = (id, canEdit) => {
      const r = R[id] || {};
      const visited = V[id] || new Set();
      return {
        ...who(id),
        canEdit,
        visited,
        ticks: ticksFrom(visited),
        games: Array.isArray(r.games) ? r.games : [],
      };
    };

    state = {
      me: who(user.id),
      people: [
        mk(user.id, true),
        ...following.map((c) => mk(c.owner_id, c.can_edit)),
      ],
      net: {
        incoming: conns
          .filter((c) => c.owner_id === user.id && c.status === "pending")
          .map((c) => ({ id: c.id, person: who(c.viewer_id) })),
        outgoing: conns
          .filter((c) => c.viewer_id === user.id && c.status === "pending")
          .map((c) => ({ id: c.id, person: who(c.owner_id) })),
        following: following.map((c) => ({
          id: c.id,
          person: who(c.owner_id),
          canEdit: c.can_edit,
        })),
        sharing: conns
          .filter((c) => c.owner_id === user.id && c.status === "accepted")
          .map((c) => ({
            id: c.id,
            person: who(c.viewer_id),
            canEdit: c.can_edit,
          })),
      },
    };
  }

  async function refresh() {
    await queue; // wait for any save in progress first
    try {
      await load();
    } catch (e) {
      console.error("Cloud load failed:", e);
      setStatus(
        "Could not load your data: " +
          (e.message || "unknown error") +
          ". Have you run the SQL files in Supabase?",
        true,
      );
      return;
    }
    loaded = true;
    setStatus("Loaded");
    const n = state.net.incoming.length;
    navLink.textContent = n ? "Network (" + n + ")" : "Network";
    document.querySelector(".cham")?.classList.toggle("has-dot", n > 0);
    apply(state);
  }

  /* ---------- SAVING ---------- */

  // Shared save queue: runs one job at a time, and shows status while it works.
  function enqueue(job, okMessage) {
    if (!loaded) {
      setStatus("Not saved: data has not loaded. Refresh the page.", true);
      return Promise.resolve(false);
    }
    pending++;
    setStatus("Saving...");
    queue = queue.then(async () => {
      let ok = false;
      try {
        ok = await job();
      } catch (e) {
        ok = false;
      }
      pending--;
      if (!ok)
        setStatus(
          "Not saved. You may not have permission, or check your connection.",
          true,
        );
      else if (!pending) setStatus(okMessage || "Saved");
      return ok;
    });
    return queue;
  }

  /* visit(ownerId, groundId, add): records a visit to a ground for one person (or removes it).
     Every team at that ground is then ticked for them, because ticks come from visits.
     Resolves true if it saved. */
  function visit(ownerId, groundId, add) {
    return enqueue(async () => {
      const q = add
        ? db
            .from("visits")
            .upsert(
              { user_id: ownerId, ground_id: groundId },
              { onConflict: "user_id,ground_id" },
            )
        : db
            .from("visits")
            .delete()
            .eq("user_id", ownerId)
            .eq("ground_id", groundId);
      const { error } = await q;
      if (error) return false;
      // Keep the page's copy in step with what was saved.
      const p = state && state.people.find((x) => x.id === ownerId);
      if (p) {
        add ? p.visited.add(groundId) : p.visited.delete(groundId);
        p.ticks = ticksFrom(p.visited);
      }
      return true;
    });
  }

  /* mutate(ownerId, change): changes ONE person's games.
     Reads the LATEST saved row first, so two people editing at once don't overwrite each other.
     change gets { ticks: [...], games: [...] } and must return { ticks, games }.
     Ticks written here are ignored; they are derived from visits. Resolves true if it saved. */
  function mutate(ownerId, change) {
    return enqueue(async () => {
      const { data, error } = await db
        .from("user_data")
        .select("games")
        .eq("user_id", ownerId)
        .maybeSingle();
      if (error) return false;
      const out = change({
        ticks: (data && data.ticks) || [],
        games: (data && data.games) || [],
      });
      const { error: e2 } = await db
        .from("user_data")
        .upsert({ user_id: ownerId, games: out.games });
      if (e2) return false;
      const p = state && state.people.find((x) => x.id === ownerId);
      if (p) p.games = out.games;
      return true;
    });
  }

  /* ---------- NETWORK ---------- */
  // Runs a connections change, then reloads so every page shows the new situation.
  async function netOp(request) {
    const { error } = await request;
    if (error) {
      setStatus(
        error.code === "23505"
          ? "You have already asked, or are already connected."
          : "That did not work: " + error.message,
        true,
      );
      return false;
    }
    await refresh();
    return true;
  }

  const net = {
    async find(handle) {
      const h = handle.trim().toLowerCase().replace(/^@/, "");
      const { data } = await db
        .from("profiles")
        .select("*")
        .eq("handle", h)
        .maybeSingle();
      return data
        ? { id: data.user_id, name: data.display_name, handle: data.handle }
        : null;
    },
    request: (ownerId) =>
      netOp(
        db
          .from("connections")
          .insert({ owner_id: ownerId, viewer_id: user.id }),
      ),
    accept: (id, canEdit) =>
      netOp(
        db
          .from("connections")
          .update({ status: "accepted", can_edit: canEdit })
          .eq("id", id),
      ),
    setEdit: (id, canEdit) =>
      netOp(db.from("connections").update({ can_edit: canEdit }).eq("id", id)),
    remove: (id) => netOp(db.from("connections").delete().eq("id", id)),
  };

  // Change password: a small form laid over the page. Supabase changes it for the signed-in user.
  function changePassword() {
    const d = document.createElement("div");
    d.className = "lock";
    d.innerHTML =
      '<form><h2>Change password</h2><label>New password<input id="npw" type="password" autocomplete="new-password" minlength="8" required></label><label>Confirm new password<input id="npw2" type="password" autocomplete="new-password" minlength="8" required></label><button type="submit">Save password</button><button type="button" class="ghost" id="npc">Cancel</button><p class="err" id="npe" role="alert"></p></form>';
    document.body.append(d);
    const err = d.querySelector("#npe");
    d.querySelector("#npc").onclick = () => d.remove();
    let busy = false;
    d.querySelector("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      const a = d.querySelector("#npw").value,
        b = d.querySelector("#npw2").value;
      if (a !== b) {
        err.textContent = "The two passwords do not match.";
        return;
      }
      busy = true;
      err.textContent = "Saving...";
      const { error } = await db.auth.updateUser({ password: a });
      busy = false;
      if (error) {
        err.textContent = "Could not change password: " + error.message;
        return;
      }
      d.remove();
      setStatus("Password changed");
    });
  }

  async function start(fn) {
    apply = fn;
    const { data } = await db.auth.getSession(); // already logged in on this device?
    if (data.session) enter(data.session.user);
    else showLock();
    // Coming back to the tab (or switching devices) reloads the latest data, so an old screen can't overwrite newer visits.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && loaded) refresh();
    });
  }

  window.Cloud = {
    start,
    visit,
    mutate,
    net,
    groundOf: (teamName) => teamGround[teamName],
    coords: (groundId) => groundCoords[Number(groundId)], // ADDED
  };
})();
