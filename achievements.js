/* achievements.js - badges for Doing the 92. Loads after cloud.js.
   Achievements.render(container, state, people) fills the container with one card per person.
   Badges are worked out from existing data each time, so nothing new is saved. */
(function () {
  const ENG = ["Premier League", "Championship", "League One", "League Two"];

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/"/g, "&quot;");
  const daysBetween = (a, b) =>
    Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

  // Every team in the catalogue, with its ground id.
  function rowsFrom(state) {
    const out = [];
    (state.T || []).forEach(([league, list]) =>
      list.forEach((line) => {
        const [club, ground, town, country] = line.split("|");
        const g = Cloud.groundOf(club);
        out.push({
          league,
          club,
          ground,
          town,
          country: country || "England",
          gid: g == null ? null : Number(g),
          eng: ENG.includes(league),
        });
      }),
    );
    return out;
  }

  // Everything the badges need to know about one person.
  function metrics(state, p, rows) {
    const isMe = p.id === state.me.id;
    const games = state.games.filter((g) =>
      (g.attendeeIds || []).includes(p.id),
    );
    const visited = p.visited;
    const tickedRows = rows.filter((r) => r.gid != null && visited.has(r.gid));
    const engRows = rows.filter((r) => r.eng);
    const tickedEng = tickedRows.filter((r) => r.eng);

    const leagueTotal = {},
      leagueTicked = {},
      teamsAtGround = {};
    engRows.forEach((r) => {
      leagueTotal[r.league] = (leagueTotal[r.league] || 0) + 1;
      if (r.gid != null) teamsAtGround[r.gid] = (teamsAtGround[r.gid] || 0) + 1;
      if (r.gid != null && visited.has(r.gid)) {
        leagueTicked[r.league] = (leagueTicked[r.league] || 0) + 1;
      }
    });
    const sharedVisited = Math.max(
      0,
      ...[...visited].map((g) => teamsAtGround[g] || 0),
    );

    let miles = 0,
      longest = 0;
    games.forEach((g) => {
      const m = Cloud.travelMiles(p.id, g.club);
      if (m != null) {
        miles += m;
        longest = Math.max(longest, m);
      }
    });

    const pts = [...visited].map((g) => Cloud.coords(g)).filter(Boolean);

    const dated = games.filter((g) => g.date);
    const perDate = {},
      perMonth = {};
    dated.forEach((g) => {
      perDate[g.date] = (perDate[g.date] || 0) + 1;
      const month = g.date.slice(0, 7);
      perMonth[month] = (perMonth[month] || 0) + 1;
    });
    const dates = Object.keys(perDate).sort();

    const hasScore = (g) =>
      g.hg !== "" && g.hg != null && g.ag !== "" && g.ag != null;

    return {
      tickedAll: tickedRows.length,
      tickedEng: tickedEng.length,
      leagueTicked,
      leagueTotal,
      countries: new Set(tickedRows.map((r) => r.country)),
      sharedVisited,
      miles,
      longest,
      north: pts.some(([la]) => la >= 54.5),
      south: pts.some(([la]) => la <= 50.9),
      east: pts.some(([, ln]) => ln >= 1.0),
      west: pts.some(([, ln]) => ln <= -4.0),
      games: games.length,
      scored: games.some(hasScore),
      bigCrowd: games.some((g) => Number(g.att) >= 10000),
      company: games.some((g) => (g.attendeeIds || []).length >= 2),
      fullCoach: games.some((g) => (g.attendeeIds || []).length >= 4),
      doubleheader: Object.values(perDate).some((n) => n >= 2),
      weekend: dates.some(
        (d, i) => i > 0 && daysBetween(dates[i - 1], d) === 1,
      ),
      busyMonth: Math.max(0, ...Object.values(perMonth)),
      connections: isMe ? state.people.length - 1 : 0,
      englishLeaguesComplete: ENG.filter(
        (l) => leagueTotal[l] && leagueTicked[l] === leagueTotal[l],
      ).length,
      scoredCount: games.filter(hasScore).length,
      bigCrowd25: games.some((g) => Number(g.att) >= 25000),
      smallCrowd: games.some(
        (g) =>
          g.att !== "" &&
          g.att != null &&
          Number(g.att) > 0 &&
          Number(g.att) < 1000,
      ),
    };
  }

  const leagueDef = (league, id, name) => ({
    group: "Leagues and places",
    id,
    name,
    desc: `Tick every ${league} ground`,
    value: (m) => m.leagueTicked[league] || 0,
    target: (m) => m.leagueTotal[league] || 1,
  });

  // value(m) must reach target (a number or a function of m) to unlock.
  const DEFS = [
    // Ticking off
    {
      group: "Ticking off",
      id: "t1",
      name: "First ground",
      desc: "Tick your first ground",
      value: (m) => m.tickedEng,
      target: 1,
    },
    {
      group: "Ticking off",
      id: "t10",
      name: "Ten down",
      desc: "Tick 10 of the 92",
      value: (m) => m.tickedEng,
      target: 10,
    },
    {
      group: "Ticking off",
      id: "t25",
      name: "Quarter of the way",
      desc: "Tick 25 of the 92",
      value: (m) => m.tickedEng,
      target: 25,
    },
    {
      group: "Ticking off",
      id: "t50",
      name: "Halfway there",
      desc: "Tick 50 of the 92",
      value: (m) => m.tickedEng,
      target: 50,
    },
    {
      group: "Ticking off",
      id: "t75",
      name: "Three quarters",
      desc: "Tick 75 of the 92",
      value: (m) => m.tickedEng,
      target: 75,
    },
    {
      group: "Ticking off",
      id: "t92",
      name: "The full 92",
      desc: "Tick all 92 of the English teams",
      value: (m) => m.tickedEng,
      target: 92,
    },

    // Leagues and places
    leagueDef("Premier League", "pl", "Top of the pile"),
    leagueDef("Championship", "champ", "Second city"),
    leagueDef("League One", "l1", "Middle England"),
    leagueDef("League Two", "l2", "Bottom rung"),
    {
      group: "Leagues and places",
      id: "pl10",
      name: "Ten in the top flight",
      desc: "Tick 10 Premier League grounds",
      value: (m) => m.leagueTicked["Premier League"] || 0,
      target: 10,
    },
    {
      group: "Leagues and places",
      id: "grand",
      name: "Grand slam",
      desc: "Complete all four English leagues",
      value: (m) => m.englishLeaguesComplete,
      target: 4,
    },
    {
      group: "Leagues and places",
      id: "scot",
      name: "Into Scotland",
      desc: "Tick a Scottish ground",
      value: (m) => (m.countries.has("Scotland") ? 1 : 0),
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "wales",
      name: "Into Wales",
      desc: "Tick a Welsh ground",
      value: (m) => (m.countries.has("Wales") ? 1 : 0),
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "shared2",
      name: "Shared roof",
      desc: "Visit a ground used by two of the 92",
      value: (m) => m.sharedVisited,
      target: 2,
    },
    {
      group: "Leagues and places",
      id: "shared3",
      name: "Crowded house",
      desc: "Visit a ground used by three of the 92",
      value: (m) => m.sharedVisited,
      target: 3,
    },
    {
      group: "Leagues and places",
      id: "north",
      name: "North of the wall",
      desc: "Visit a ground north of 54.5°N",
      value: (m) => (m.north ? 1 : 0),
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "south",
      name: "Down south",
      desc: "Visit a ground south of 50.9°N",
      value: (m) => (m.south ? 1 : 0),
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "east",
      name: "Furthest east",
      desc: "Visit a ground east of 1.0°E",
      value: (m) => (m.east ? 1 : 0),
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "west",
      name: "Furthest west",
      desc: "Visit a ground west of 4.0°W",
      value: (m) => (m.west ? 1 : 0),
      target: 1,
    },

    // Games
    {
      group: "Games",
      id: "g1",
      name: "Matchday rookie",
      desc: "Log your first game",
      value: (m) => m.games,
      target: 1,
    },
    {
      group: "Games",
      id: "g5",
      name: "Regular",
      desc: "Log 5 games",
      value: (m) => m.games,
      target: 5,
    },
    {
      group: "Games",
      id: "g10",
      name: "Season in the stands",
      desc: "Log 10 games",
      value: (m) => m.games,
      target: 10,
    },
    {
      group: "Games",
      id: "g25",
      name: "Serial attender",
      desc: "Log 25 games",
      value: (m) => m.games,
      target: 25,
    },
    {
      group: "Games",
      id: "g50",
      name: "Lifer",
      desc: "Log 50 games",
      value: (m) => m.games,
      target: 50,
    },
    {
      group: "Games",
      id: "score",
      name: "Scorekeeper",
      desc: "Log a game with the score",
      value: (m) => (m.scored ? 1 : 0),
      target: 1,
    },
    {
      group: "Games",
      id: "crowd",
      name: "Packed house",
      desc: "Log a game with 10,000+ in the crowd",
      value: (m) => (m.bigCrowd ? 1 : 0),
      target: 1,
    },
    {
      group: "Games",
      id: "company",
      name: "Good company",
      desc: "Go to a game with someone else",
      value: (m) => (m.company ? 1 : 0),
      target: 1,
    },
    {
      group: "Games",
      id: "coach",
      name: "Full coach",
      desc: "Log a game with four or more of you",
      value: (m) => (m.fullCoach ? 1 : 0),
      target: 1,
    },
    {
      group: "Games",
      id: "double",
      name: "Doubleheader",
      desc: "Two games on the same day",
      value: (m) => (m.doubleheader ? 1 : 0),
      target: 1,
    },
    {
      group: "Games",
      id: "weekend",
      name: "Weekend warrior",
      desc: "Games on consecutive days",
      value: (m) => (m.weekend ? 1 : 0),
      target: 1,
    },
    {
      group: "Games",
      id: "busy",
      name: "Busy month",
      desc: "Three games in one calendar month",
      value: (m) => m.busyMonth,
      target: 3,
    },

    // Miles
    {
      group: "Miles",
      id: "mi500",
      name: "Clocking up",
      desc: "Travel 500 miles to games",
      value: (m) => m.miles,
      target: 500,
    },
    {
      group: "Miles",
      id: "mi1000",
      name: "Motorway miles",
      desc: "Travel 1,000 miles to games",
      value: (m) => m.miles,
      target: 1000,
    },
    {
      group: "Miles",
      id: "mi5000",
      name: "Across the land",
      desc: "Travel 5,000 miles to games",
      value: (m) => m.miles,
      target: 5000,
    },
    {
      group: "Miles",
      id: "mi10000",
      name: "Ten thousand miles",
      desc: "Travel 10,000 miles to games",
      value: (m) => m.miles,
      target: 10000,
    },
    {
      group: "Miles",
      id: "long",
      name: "Long haul",
      desc: "One game 300+ miles away (round trip)",
      value: (m) => m.longest,
      target: 300,
    },

    // Social
    {
      group: "Social",
      id: "soc1",
      name: "Connected",
      desc: "Connect with one other person",
      value: (m) => m.connections,
      target: 1,
    },
    {
      group: "Social",
      id: "soc3",
      name: "Squad",
      desc: "Connect with three other people",
      value: (m) => m.connections,
      target: 3,
    },
    {
      group: "Social",
      id: "soc5",
      name: "Crew",
      desc: "Connect with five other people",
      value: (m) => m.connections,
      target: 5,
    },
    // More ticking off
    {
      group: "Ticking off",
      id: "t2",
      name: "Double figures plus two",
      desc: "Tick 12 of the 92",
      value: (m) => m.tickedEng,
      target: 12,
    },
    {
      group: "Ticking off",
      id: "t35",
      name: "Getting serious",
      desc: "Tick 35 of the 92",
      value: (m) => m.tickedEng,
      target: 35,
    },
    {
      group: "Ticking off",
      id: "t60",
      name: "Sixty and counting",
      desc: "Tick 60 of the 92",
      value: (m) => m.tickedEng,
      target: 60,
    },
    {
      group: "Ticking off",
      id: "t85",
      name: "Home stretch",
      desc: "Tick 85 of the 92",
      value: (m) => m.tickedEng,
      target: 85,
    },

    // More leagues and places
    {
      group: "Leagues and places",
      id: "pl20",
      name: "Twenty at the top",
      desc: "Tick 20 Premier League grounds",
      value: (m) => m.leagueTicked["Premier League"] || 0,
      target: 20,
    },
    {
      group: "Leagues and places",
      id: "champ10",
      name: "Championship chaser",
      desc: "Tick 10 Championship grounds",
      value: (m) => m.leagueTicked["Championship"] || 0,
      target: 10,
    },
    {
      group: "Leagues and places",
      id: "l1_10",
      name: "League One regular",
      desc: "Tick 10 League One grounds",
      value: (m) => m.leagueTicked["League One"] || 0,
      target: 10,
    },
    {
      group: "Leagues and places",
      id: "l2_10",
      name: "League Two loyalist",
      desc: "Tick 10 League Two grounds",
      value: (m) => m.leagueTicked["League Two"] || 0,
      target: 10,
    },
    {
      group: "Leagues and places",
      id: "pl_all",
      name: "Premier League complete",
      desc: "Tick every Premier League ground",
      value: (m) =>
        m.leagueTotal["Premier League"] &&
        m.leagueTicked["Premier League"] === m.leagueTotal["Premier League"]
          ? 1
          : 0,
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "champ_all",
      name: "Championship complete",
      desc: "Tick every Championship ground",
      value: (m) =>
        m.leagueTotal["Championship"] &&
        m.leagueTicked["Championship"] === m.leagueTotal["Championship"]
          ? 1
          : 0,
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "l1_all",
      name: "League One complete",
      desc: "Tick every League One ground",
      value: (m) =>
        m.leagueTotal["League One"] &&
        m.leagueTicked["League One"] === m.leagueTotal["League One"]
          ? 1
          : 0,
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "l2_all",
      name: "League Two complete",
      desc: "Tick every League Two ground",
      value: (m) =>
        m.leagueTotal["League Two"] &&
        m.leagueTicked["League Two"] === m.leagueTotal["League Two"]
          ? 1
          : 0,
      target: 1,
    },
    {
      group: "Leagues and places",
      id: "shared4",
      name: "Four to a pitch",
      desc: "Visit a ground used by four of the 92",
      value: (m) => m.sharedVisited,
      target: 4,
    },
    {
      group: "Leagues and places",
      id: "ground_all",
      name: "Hat-trick of countries",
      desc: "Tick grounds in England, Scotland and Wales",
      value: (m) =>
        ["England", "Scotland", "Wales"].filter((c) => m.countries.has(c))
          .length,
      target: 3,
    },

    // More games
    {
      group: "Games",
      id: "g3",
      name: "Hat-trick of games",
      desc: "Log 3 games",
      value: (m) => m.games,
      target: 3,
    },
    {
      group: "Games",
      id: "g15",
      name: "Fifteen and counting",
      desc: "Log 15 games",
      value: (m) => m.games,
      target: 15,
    },
    {
      group: "Games",
      id: "g100",
      name: "Centurion",
      desc: "Log 100 games",
      value: (m) => m.games,
      target: 100,
    },
    {
      group: "Games",
      id: "busy5",
      name: "Hectic month",
      desc: "Five games in one calendar month",
      value: (m) => m.busyMonth,
      target: 5,
    },
    {
      group: "Games",
      id: "pair",
      name: "Twin fixtures",
      desc: "Log two games on the same day",
      value: (m) => (m.doubleheader ? 1 : 0),
      target: 1,
    },
    {
      group: "Games",
      id: "scored5",
      name: "Goal fest",
      desc: "Log 5 games with the score recorded",
      value: (m) => m.scoredCount,
      target: 5,
    },
    {
      group: "Games",
      id: "crowd25",
      name: "Big attendance",
      desc: "Log a game with 25,000+ in the crowd",
      value: (m) => (m.bigCrowd25 ? 1 : 0),
      target: 1,
    },
    {
      group: "Games",
      id: "crowd_low",
      name: "Non-league spirit",
      desc: "Log a game with fewer than 1,000 in the crowd",
      value: (m) => (m.smallCrowd ? 1 : 0),
      target: 1,
    },

    // More miles
    {
      group: "Miles",
      id: "mi250",
      name: "Quarter thousand",
      desc: "Travel 250 miles to games",
      value: (m) => m.miles,
      target: 250,
    },
    {
      group: "Miles",
      id: "mi2500",
      name: "Two and a half thousand",
      desc: "Travel 2,500 miles to games",
      value: (m) => m.miles,
      target: 2500,
    },
    {
      group: "Miles",
      id: "mi25000",
      name: "Round the world",
      desc: "Travel 25,000 miles to games",
      value: (m) => m.miles,
      target: 25000,
    },
    {
      group: "Miles",
      id: "long500",
      name: "Epic trip",
      desc: "One game 500+ miles away (round trip)",
      value: (m) => m.longest,
      target: 500,
    },

    // Social
    {
      group: "Social",
      id: "soc10",
      name: "Community",
      desc: "Connect with ten other people",
      value: (m) => m.connections,
      target: 10,
    },
  ];

  function render(container, state, people) {
    const rows = rowsFrom(state);
    const groups = [...new Set(DEFS.map((d) => d.group))];

    container.innerHTML = people
      .map((p) => {
        const m = metrics(state, p, rows);
        const results = DEFS.map((d) => {
          const need = typeof d.target === "function" ? d.target(m) : d.target;
          const have = d.value(m);
          return { ...d, need, have, won: have >= need };
        });
        const won = results.filter((r) => r.won).length;
        const name = p.id === state.me.id ? state.me.name || "You" : p.name;

        return `<article class="ach-person">
        <h3>${esc(name)} <span class="dl-who">${won} of ${results.length} unlocked</span></h3>
        ${groups
          .map(
            (g) => `
          <h4 class="ach-group">${esc(g)}</h4>
          <div class="ach-grid">
            ${results
              .filter((r) => r.group === g)
              .map(
                (r) => `
              <div class="ach ${r.won ? "won" : "locked"}">
                <b>${esc(r.name)}</b>
                <small>${esc(r.desc)}</small>
                ${r.need > 1 ? `<small class="ach-prog">${Math.min(r.have, r.need)} / ${r.need}</small>` : ""}
              </div>`,
              )
              .join("")}
          </div>`,
          )
          .join("")}
      </article>`;
      })
      .join("");
  }

  window.Achievements = { render };
})();
