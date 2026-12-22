/* cloud.js - login, profiles, your network, visits to grounds, shared games, and saving with Supabase.
   Every page uses it. It exposes one object, Cloud:
     Cloud.start(fn)                 shows the login if needed, loads everything, calls fn(state)
                                     (and calls it again whenever the data is reloaded)
     Cloud.visit(id, groundId, add)  records (or removes) a visit to a ground for one person
     Cloud.groundOf(teamName)        returns the ground id for a team name (or undefined)
     Cloud.coords(groundId)          returns [lat, lng] for a ground (or undefined if not yet filled in)
     Cloud.catalog()                 returns the [league, ["Club|Ground|Town|Country", ...]] list from Supabase
     Cloud.addGame(game, ids)        creates a shared game and links attendees + ground visits
     Cloud.updateGame(game, ids)     updates a shared game and syncs attendees + ground visits
     Cloud.deleteGame(gameId)        deletes a shared game (keeps ground visits in `visits`)
     Cloud.net                       find / request / accept / setEdit / remove (used by network.html)
     Cloud.EXTRA_FIELDS              list of extra match-detail fields [key, label, isLong]
     Cloud.buildExtraFields(el, v)   fills a container with the extra-detail inputs
     Cloud.extrasFromForm(el)        reads the extra-detail inputs back into an object

   Ticks are no longer saved. A person's ticks are derived: a team is ticked when they have a
   visit to that team's ground. So one visit ticks every team that plays there.

   Privacy: other people's names and handles come from the public_profiles view. Home
   coordinates and postcodes are readable only by their owner (profiles table, owner-only RLS).

   state looks like this:
     me:      { id, name, handle, home_postcode, home_lat, home_lng, favourites }
     people:  [ { id, name, handle, canEdit, visited: Set of ground ids, ticks: [team names], games: [...] } ]
     games:   [ { id, createdBy, date, club, ground, home, away, hg, ag, att, aatt, attendeeIds, names, details } ]
     net:     { incoming, outgoing, following, sharing }   see load() below
     T:       [ [leagueName, ["Club|Ground|Town|Country", ...]], ... ] */
(function () {
  // Project URL and PUBLISHABLE key. Safe in a page because Row Level Security protects the data.
  const URL = "https://uzwjdgdekinhuikzvswa.supabase.co";
  const KEY = "sb_publishable_MJHOKp4lkIW16uVVg8vukQ_p2u_4Gu0";
  const db = supabase.createClient(URL, KEY, {
    db: { schema: "doing_the_92" },
  });
  // Extra match details, stored in games.details (jsonb).
  // [key, label, isLong]. Add a field here and it appears on both pages.
  const EXTRA_FIELDS = [
    ["memorable", "Memorable moments", true],
    ["lineupHome", "Home lineup", true],
    ["lineupAway", "Away lineup", true],
    ["scorers", "Scorers", true],
    ["mom", "Man of the match", false],
    ["weather", "Weather", false],
    ["parking", "Parking and getting there", true],
    ["notes", "Anything else", true],
  ];
  const EXTRA_MAX = 1000;

  const escAttr = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/"/g, "&quot;");

  // Keeps only known keys, trimmed and capped, and drops empty ones.
  function cleanDetails(d) {
    const out = {};
    EXTRA_FIELDS.forEach(([key]) => {
      const v = String((d && d[key]) || "")
        .trim()
        .slice(0, EXTRA_MAX);
      if (v) out[key] = v;
    });
    return out;
  }

  // Fills a container with the extra-detail inputs, using existing values if given.
  function buildExtraFields(container, values) {
    const v = values || {};
    container.innerHTML = EXTRA_FIELDS.map(([key, label, long]) => {
      const val = v[key] || "";
      const input = long
        ? `<textarea data-extra="${key}" rows="2" maxlength="${EXTRA_MAX}">${escAttr(val)}</textarea>`
        : `<input data-extra="${key}" type="text" maxlength="200" value="${escAttr(val)}">`;
      return `<label class="${long ? "wide" : ""}">${label}${input}</label>`;
    }).join("");
  }

  // Reads the inputs back into a details object.
  function extrasFromForm(container) {
    const d = {};
    container.querySelectorAll("[data-extra]").forEach((el) => {
      d[el.dataset.extra] = el.value;
    });
    return cleanDetails(d);
  }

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

  // ground id -> [lat, lng]. Filled in on every load from the grounds table.
  let groundCoords = {};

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
        const { error } = await db
          .schema("doing_the_92")
          .from("profiles")
          .insert(row);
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
      '<div id="cpanel" class="cpanel" hidden><a id="cprof" href="profile.html">Profile</a><a id="cdash" href="dashboard.html">Dashboard</a><a id="cnet" href="network.html">Network</a><button type="button" id="cpw">Change password</button><button type="button" id="cout">Sign out</button></div>';
    const onHome = !!document.getElementById("out");
    const tools = document.createElement("div");
    tools.className = "ttl-tools";
    if (!onHome) {
      const home = document.createElement("a");
      home.href = "index.html";
      home.className = "theme-btn home-btn";
      home.textContent = "⌂";
      home.title = "Home";
      home.setAttribute("aria-label", "Home");
      tools.append(home);
    }
    tools.append(Theme.button(), menu);
    const title = document.querySelector("main h1");
    if (title) {
      const row = document.createElement("div");
      row.className = "ttl";
      title.replaceWith(row);
      row.append(title, tools);
    } else {
      document.querySelector("main").prepend(tools);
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
    // Your own profile, including your home postcode and coordinates (owner-only).
    let { data: mine, error } = await db
      .from("profiles")
      .select("*")
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) throw error;
    if (!mine) mine = await showProfileForm();

    const { data: conns, error: e2 } = await db
      .schema("doing_the_92")
      .from("connections")
      .select("*");
    if (e2) throw e2;

    // Look up the names and handles of everyone mentioned in a connection.
    // Uses public_profiles, so other people's home locations are never fetched.
    const ids = new Set([user.id]);
    conns.forEach((c) => {
      ids.add(c.owner_id);
      ids.add(c.viewer_id);
    });
    const { data: profs, error: e3 } = await db
      .from("public_profiles")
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

    // The team -> ground map, used to turn visits into ticks, plus league info for the catalogue.
    const { data: teamRows, error: e5 } = await db
      .from("teams")
      .select("name,ground_id,league");
    if (e5) throw e5;
    teamGround = {};
    teamRows.forEach((t) => (teamGround[t.name] = Number(t.ground_id)));

    // The ground -> coordinates map and ground lookup (name, town, country) for building the UI catalogue.
    const { data: groundRows, error: e7 } = await db
      .from("grounds")
      .select("id,name,town,country,lat,lng");
    if (e7) throw e7;
    groundCoords = {};
    const groundById = {};
    groundRows.forEach((g) => {
      const gid = Number(g.id);
      groundById[gid] = g;
      if (g.lat != null && g.lng != null) groundCoords[gid] = [g.lat, g.lng];
    });

    // Build [leagueName, ["Club|Ground|Town|Country", ...]] entries from Supabase teams + grounds.
    const byLeague = new Map();
    teamRows.forEach((t) => {
      const gr = groundById[Number(t.ground_id)];
      if (!gr) return;
      const lg = t.league || "Other";
      const country = gr.country || "England";
      if (!byLeague.has(lg)) byLeague.set(lg, []);
      byLeague.get(lg).push(`${t.name}|${gr.name}|${gr.town || ""}|${country}`);
    });
    const catalog = [...byLeague.entries()];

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

    // Shared games + attendees: single source of truth in public.games and public.game_attendees.
    const { data: attRows, error: e8 } = await db
      .from("game_attendees")
      .select("game_id,user_id");
    if (e8) throw e8;

    const attendeesByGame = new Map();
    const gamesByUser = new Map();
    (attRows || []).forEach((a) => {
      if (!attendeesByGame.has(a.game_id)) attendeesByGame.set(a.game_id, []);
      attendeesByGame.get(a.game_id).push(a.user_id);
      if (!gamesByUser.has(a.user_id)) gamesByUser.set(a.user_id, new Set());
      gamesByUser.get(a.user_id).add(a.game_id);
    });

    const { data: gameRows, error: e9 } = await db
      .from("games")
      .select("*")
      .order("played_on", { ascending: false });
    if (e9) throw e9;

    const personLabel = (id) =>
      id === user.id ? who(id).name || "You" : who(id).name;

    const sharedGames = (gameRows || []).map((g) => {
      const attendeeIds = attendeesByGame.get(g.id) || [];
      return {
        id: g.id,
        createdBy: g.created_by,
        date: g.played_on,
        club: g.club,
        ground: g.ground,
        home: g.home_team || "",
        away: g.away_team || "",
        hg: g.home_goals == null ? "" : String(g.home_goals),
        ag: g.away_goals == null ? "" : String(g.away_goals),
        att: g.attendance == null ? "" : String(g.attendance),
        aatt: g.away_attendance == null ? "" : String(g.away_attendance),
        attendeeIds,
        names: attendeeIds.map(personLabel),
        details: g.details || {},
      };
    });
    const gameById = new Map(sharedGames.map((g) => [g.id, g]));

    const mk = (id, canEdit) => {
      const visited = V[id] || new Set();
      const gIds = gamesByUser.get(id) || new Set();
      const userGames = [...gIds]
        .map((gid) => gameById.get(gid))
        .filter(Boolean);
      return {
        ...who(id),
        canEdit,
        visited,
        ticks: ticksFrom(visited),
        games: userGames,
      };
    };

    // Your favourite teams, leagues and grounds.
    const [ft, fl, fg] = await Promise.all([
      db
        .schema("doing_the_92")
        .from("favourite_teams")
        .select("team_name")
        .eq("user_id", user.id),
      db
        .schema("doing_the_92")
        .from("favourite_leagues")
        .select("league_name")
        .eq("user_id", user.id),
      db
        .schema("doing_the_92")
        .from("favourite_grounds")
        .select("ground_id")
        .eq("user_id", user.id),
    ]);
    for (const r of [ft, fl, fg]) if (r.error) throw r.error;

    state = {
      me: {
        id: user.id,
        name: mine.display_name,
        handle: mine.handle,
        home_postcode: mine.home_postcode,
        home_lat: mine.home_lat,
        home_lng: mine.home_lng,
        favourites: {
          teams: ft.data.map((r) => r.team_name),
          leagues: fl.data.map((r) => r.league_name),
          grounds: fg.data.map((r) => Number(r.ground_id)),
        },
      },
      people: [
        mk(user.id, true),
        ...following.map((c) => mk(c.owner_id, c.can_edit)),
      ],
      games: sharedGames,
      T: catalog,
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

  const toNullableInt = (v) =>
    v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v);

  function gamePayload(game) {
    return {
      id: game.id,
      played_on: game.date,
      club: game.club,
      ground: game.ground,
      home_team: game.home || "",
      away_team: game.away || "",
      home_goals: toNullableInt(game.hg),
      away_goals: toNullableInt(game.ag),
      attendance: toNullableInt(game.att),
      away_attendance: toNullableInt(game.aatt),
      details: cleanDetails(game.details),
    };
  }

  async function syncVisitsForAttendees(clubName, attendeeIds) {
    const gid = teamGround[clubName];
    if (!gid) return true;
    const results = await Promise.all(
      attendeeIds.map(async (uid) => {
        const { error } = await db
          .from("visits")
          .upsert(
            { user_id: uid, ground_id: gid },
            { onConflict: "user_id,ground_id" },
          );
        return !error;
      }),
    );
    return results.every(Boolean);
  }

  // addGame(game, attendeeIds): creates one shared game row, links attendees, and records visits.
  function addGame(game, attendeeIds) {
    return enqueue(async () => {
      const uniqueIds = [...new Set(attendeeIds)];
      const { error: e1 } = await db
        .schema("doing_the_92")
        .from("games")
        .insert({
          ...gamePayload(game),
          created_by: user.id,
        });
      if (e1) {
        if (e1.code === "23505") {
          setStatus("That match is already logged.", true);
        }
        return false;
      }

      if (uniqueIds.length) {
        const { error: e2 } = await db
          .from("game_attendees")
          .insert(uniqueIds.map((uid) => ({ game_id: game.id, user_id: uid })));
        if (e2) return false;
      }
      const visitsOk = await syncVisitsForAttendees(game.club, uniqueIds);
      if (!visitsOk) return false;

      await load();
      apply(state);
      return true;
    }, "Game added");
  }

  // updateGame(game, attendeeIds): updates the single shared game row and syncs attendees.
  function updateGame(game, attendeeIds) {
    return enqueue(async () => {
      const uniqueIds = [...new Set(attendeeIds)];
      const row = gamePayload(game);
      delete row.id;

      const { error: e1 } = await db
        .from("games")
        .update(row)
        .eq("id", game.id);
      if (e1) return false;

      const { data: existing, error: e2 } = await db
        .from("game_attendees")
        .select("user_id")
        .eq("game_id", game.id);
      if (e2) return false;

      const prevIds = new Set((existing || []).map((r) => r.user_id));
      const nextIds = new Set(uniqueIds);
      const toAdd = [...nextIds].filter((id) => !prevIds.has(id));
      const toRemove = [...prevIds].filter((id) => !nextIds.has(id));

      if (toAdd.length) {
        const { error: e3 } = await db
          .from("game_attendees")
          .insert(toAdd.map((uid) => ({ game_id: game.id, user_id: uid })));
        if (e3) return false;
      }

      if (toRemove.length) {
        const { error: e4 } = await db
          .from("game_attendees")
          .delete()
          .eq("game_id", game.id)
          .in("user_id", toRemove);
        if (e4) return false;
      }

      const visitsOk = await syncVisitsForAttendees(game.club, uniqueIds);
      if (!visitsOk) return false;

      await load();
      apply(state);
      return true;
    }, "Game updated");
  }

  // deleteGame(gameId): removes the single shared game row (keeps ground visits in `visits`).
  function deleteGame(gameId) {
    return enqueue(async () => {
      const { error } = await db
        .schema("doing_the_92")
        .from("games")
        .delete()
        .eq("id", gameId);
      if (error) return false;
      await load();
      apply(state);
      return true;
    }, "Game removed");
  }

  /* ---------- FAVOURITES ----------
     Replaces the signed-in user's favourite teams, leagues and grounds.
     favs = { teams: [names], leagues: [names], grounds: [ground ids] } */
  const FAV_TABLES = {
    teams: { table: "favourite_teams", col: "team_name" },
    leagues: { table: "favourite_leagues", col: "league_name" },
    grounds: { table: "favourite_grounds", col: "ground_id" },
  };

  function saveFavourites(favs) {
    return enqueue(async () => {
      for (const kind of Object.keys(FAV_TABLES)) {
        const { table, col } = FAV_TABLES[kind];
        const values = (favs && favs[kind]) || [];

        const { error: e1 } = await db
          .from(table)
          .delete()
          .eq("user_id", user.id);
        if (e1) return false;

        if (values.length) {
          const rows = values.map((v) => ({ user_id: user.id, [col]: v }));
          const { error: e2 } = await db
            .schema("doing_the_92")
            .from(table)
            .insert(rows);
          if (e2) return false;
        }
      }
      await load();
      return true;
    }, "Favourites saved");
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
    // Finds a person by handle. Uses public_profiles, which exposes only user_id, display_name and handle.
    async find(handle) {
      const h = handle.trim().toLowerCase().replace(/^@/, "");
      const { data } = await db
        .from("public_profiles")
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
      netOp(
        db
          .schema("doing_the_92")
          .from("connections")
          .update({ can_edit: canEdit })
          .eq("id", id),
      ),
    remove: (id) =>
      netOp(
        db.schema("doing_the_92").from("connections").delete().eq("id", id),
      ),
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

  /* ---------- MILES ---------- */
  // Round trip from a person's home to a club's ground, in straight-line miles. Use 1 for one way.
  const TRIP_FACTOR = 2;

  function milesBetween(lat1, lng1, lat2, lng2) {
    const R = 3958.8;
    const rad = (d) => (d * Math.PI) / 180;
    const dLat = rad(lat2 - lat1);
    const dLng = rad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // Miles travelled by one person to a club's ground, or null if either home or ground is unknown.
  // Other people's home coordinates are not readable, so their figure is null and is omitted in the UI.
  function travelMiles(userId, clubName) {
    const gid = teamGround[clubName];
    const pos = gid && groundCoords[gid];
    if (!pos) return null;

    let home = null;
    if (state && state.me.id === userId) {
      home = state.me;
    }
    if (!home || home.home_lat == null || home.home_lng == null) return null;

    return (
      milesBetween(home.home_lat, home.home_lng, pos[0], pos[1]) * TRIP_FACTOR
    );
  }

  // Saves the signed-in user's profile fields (used by profile.html), then reloads.
  async function saveProfile(fields) {
    const { error } = await db
      .from("profiles")
      .update({
        display_name: fields.name,
        home_postcode: fields.home_postcode,
        home_lat: fields.home_lat,
        home_lng: fields.home_lng,
      })
      .eq("user_id", user.id);
    if (error) {
      setStatus("Could not save profile: " + error.message, true);
      return false;
    }
    await refresh();
    return true;
  }

  window.Cloud = {
    start,
    visit,
    addGame,
    updateGame,
    deleteGame,
    net,
    groundOf: (teamName) => teamGround[teamName],
    coords: (groundId) => groundCoords[Number(groundId)],
    catalog: () => (state && state.T) || [],
    saveProfile,
    travelMiles,
    EXTRA_FIELDS,
    buildExtraFields,
    extrasFromForm,
  };
})();
