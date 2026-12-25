"use strict";

// ============================================================
// ATS PREMIER LEAGUE
// Firebase live league dashboard
// UNIVERSAL 4-TEAM ROUND SYSTEM + TEAM-WISE ACCESS + PLAYOFFS
// ============================================================

const firebaseConfig = {
  apiKey: "AIzaSyANUlhUxXo3LEJCaHwTa7F8hRdbuUiVtdM",
  authDomain: "adichu-thooku-saami.firebaseapp.com",
  projectId: "adichu-thooku-saami",
  storageBucket: "adichu-thooku-saami.firebasestorage.app",
  messagingSenderId: "235604258156",
  appId: "1:235604258156:web:eeda3431ff6951ae801749",
  measurementId: "G-RHGSXHJ4BR"
};

if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);

const auth = firebase.auth();
const db = firebase.firestore();

const $ = id => document.getElementById(id);

const params = new URLSearchParams(window.location.search);
const roomId = params.get("roomId") || params.get("id");

let user = null;
let room = null;
let myTeam = null;
let unsubscribe = null;
let unsubscribeMatchStates = null;

let activeFilter = "ALL";
let openingFixtureId = null;

let leaguePlayerPhotos = {};
let leaguePlayerNames = {};

async function loadLeaguePlayerPhotos() {
  try {
    const response = await fetch("./players.csv", {
      cache: "no-store"
    });

    if (!response.ok) throw new Error("players.csv not found");

    const csv = await response.text();
    const rows = csv.trim().split(/\r?\n/);
    const headers = rows[0].split(",").map(h => h.trim());

    const idIndex = headers.indexOf("Player_ID");
    const photoIndex = headers.indexOf("Photo_URL");
    const nameIndex = headers.indexOf("Player_Name");

    if (idIndex === -1 || photoIndex === -1) return;

    leaguePlayerPhotos = {};
    leaguePlayerNames = {};

    rows.slice(1).forEach(line => {
      const columns = line.split(",");
      const id = String(columns[idIndex] || "").trim();
      const photo = String(columns[photoIndex] || "").trim();

      if (id && photo) leaguePlayerPhotos[id] = photo;

      if (id && nameIndex !== -1) {
  leaguePlayerNames[id] = String(columns[nameIndex] || "").trim();
}
    });

  } catch (error) {
    console.warn("League player photos unavailable:", error);
  }
}

function updateAwardPhoto(elementId, playerId) {
  const image = $(elementId);
  if (!image) return;

  const photo = leaguePlayerPhotos[String(playerId || "")] || "";

  if (!photo) {
    image.hidden = true;
    image.removeAttribute("src");
    return;
  }

  image.onerror = () => {
    image.hidden = true;
    image.removeAttribute("src");
  };

  image.src = photo;
  image.hidden = false;
}

function getLeaguePlayerName(playerId, fallback) {
  const id = String(playerId || "").trim();

  return leaguePlayerNames[id] ||
    (fallback && !/^IN\d+$/i.test(String(fallback).trim())
      ? fallback
      : "Unknown Player");
}


let legacyLeagueMatchStates = {};
let archivedLeagueMatchStates = {};

function refreshLeagueMatchStates() {
  if (!room) return;

  room.leagueMatchStates = {
    ...legacyLeagueMatchStates,
    ...archivedLeagueMatchStates
  };

  renderEverything();
}

// ------------------------------------------------------------
// HELPERS
// ------------------------------------------------------------

function toast(message) {
  const el = $("toast");
  if (!el) return;

  el.textContent = message;
  el.classList.add("show");

  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 3000);
}

function safeText(id, value) {
  const el = $(id);
  if (el) el.textContent = value ?? "";
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function getRoomRef() {
  return db.collection("rooms").doc(roomId);
}

function getTournament() {
  return room?.tournament || {};
}

function getTeams() {
  return Array.isArray(room?.teams) ? room.teams : [];
}

function getLeagueTeams() {
  return getTeams().filter(team => team.ownerType === "HUMAN");
}

function getTeam(teamId) {
  return getTeams().find(team => team.id === teamId) || null;
}

function getFixtures() {
  const schedule = getTournament().schedule;
  if (!Array.isArray(schedule)) return [];

  return [...schedule].sort((a, b) =>
    Number(a.matchNumber || 0) - Number(b.matchNumber || 0)
  );
}

function isCompleted(fixture) {
  return [
    "COMPLETED",
    "FINISHED",
    "RESULT",
    "MATCH_COMPLETED"
  ].includes(String(fixture?.status || "").toUpperCase());
}

function isInProgress(fixture) {
  return [
    "IN_PROGRESS",
    "LIVE",
    "MATCH_LIVE"
  ].includes(String(fixture?.status || "").toUpperCase());
}

function teamShortName(name) {
  const words = String(name || "").trim().split(/\s+/);

  if (!words.length || !words[0]) return "ATS";
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();

  return words.map(word => word[0]).join("").slice(0, 3).toUpperCase();
}

function getTeamColor(team) {
  return team?.color || "#d8b56b";
}

function getFixtureTeams(fixture) {
  return {
    teamA: getTeam(fixture.teamAId),
    teamB: getTeam(fixture.teamBId)
  };
}

function formatNRR(value) {
  const number = Number(value || 0);
  return (number > 0 ? "+" : "") + number.toFixed(3);
}

function getStandings() {
  const stored = getTournament().standings;
  if (!Array.isArray(stored)) return [];

  return [...stored].sort((a, b) => {
    const pointsDifference =
      Number(b.points || 0) - Number(a.points || 0);

    if (pointsDifference !== 0) return pointsDifference;

    return Number(b.nrr || 0) - Number(a.nrr || 0);
  });
}

function getResultText(fixture) {
  const result = fixture?.result;

  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "Match completed";

  return result.text ||
    result.summary ||
    result.resultText ||
    result.description ||
    "Match completed";
}

function getScoreText(fixture) {
  const result = fixture?.result;

  if (!result || typeof result !== "object") return "";
  if (result.scoreText) return result.scoreText;

  const scoreA = result.teamAScore || result.scoreA;
  const scoreB = result.teamBScore || result.scoreB;

  if (scoreA && scoreB) return `${scoreA}  •  ${scoreB}`;

  const first = result.firstInnings;
  const second = result.secondInnings;

  if (first && second) {
    const a = `${first.score ?? 0}/${first.wickets ?? 0}`;
    const b = `${second.score ?? 0}/${second.wickets ?? 0}`;
    return `${a}  •  ${b}`;
  }

  return "";
}

// ------------------------------------------------------------
// AUTH + ROOM LISTENER
// ------------------------------------------------------------

async function initialize() {
  if (!roomId) {
    toast("Room ID missing. Return to auction and open League again.");
    safeText("leagueStatus", "ROOM NOT FOUND");
    return;
  }

  try {
    if (auth.currentUser) {
      user = auth.currentUser;
    } else {
      const result = await auth.signInAnonymously();
      user = result.user;
    }

    await loadLeaguePlayerPhotos();

    if (!user) {
      throw new Error("Could not authenticate.");
    }

    // MAIN ROOM LISTENER
    unsubscribe = getRoomRef().onSnapshot(snapshot => {
      if (!snapshot.exists) {
        toast("League room not found.");
        safeText("leagueStatus", "ROOM NOT FOUND");
        return;
      }

      const data = snapshot.data() || {};

      room = {
        id: snapshot.id,
        ...data
      };

      // Keep older match data for backward compatibility.
      legacyLeagueMatchStates = data.leagueMatchStates || {};

      myTeam = getTeams().find(team =>
        team.ownerId === user.uid ||
        team.ownerUid === user.uid
      ) || null;

      refreshLeagueMatchStates();

    }, error => {
      console.error("LEAGUE ROOM LISTENER ERROR:", error);
      toast("Live connection error: " + error.message);
      safeText("leagueStatus", "CONNECTION ERROR");
    });

    // COMPLETED MATCHES SUBCOLLECTION LISTENER
    unsubscribeMatchStates = getRoomRef()
      .collection("leagueMatchStates")
      .onSnapshot(snapshot => {
        const updatedStates = {};

        snapshot.forEach(doc => {
          const data = doc.data() || {};

          updatedStates[doc.id] =
            data.matchState || data;
        });

        archivedLeagueMatchStates = updatedStates;

        refreshLeagueMatchStates();

      }, error => {
        console.error("LEAGUE MATCH STATES ERROR:", error);
        toast("Match history loading error: " + error.message);
      });

  } catch (error) {
    console.error("LEAGUE INITIALIZATION ERROR:", error);
    toast(error.message || "Could not load league.");
    safeText("leagueStatus", "CONNECTION ERROR");
  }
}

// ------------------------------------------------------------
// HEADER + SUMMARY
// ------------------------------------------------------------

function renderHeader() {
  const tournament = getTournament();
  const fixtures = getFixtures();
  const teams = getLeagueTeams();

  const completed = fixtures.filter(isCompleted).length;
  const remaining = Math.max(0, fixtures.length - completed);

  safeText(
    "leagueStatus",
    tournament.status === "COMPLETED"
      ? "SEASON COMPLETED"
      : "SEASON IN PROGRESS"
  );

  safeText("teamCountLabel", `${teams.length} FRANCHISES`);
  safeText("matchCountLabel", `${fixtures.length} LEAGUE MATCHES`);

  safeText("statTeams", teams.length);
  safeText("statCompleted", completed);
  safeText("statRemaining", remaining);

  const championId = tournament.playoffs?.championTeamId;
  const champion = championId ? getTeam(championId) : null;

  safeText("statChampion", champion?.name || "TBD");
  safeText("infoMatches", fixtures.length);

  const format = tournament.playoffFormat || "TOP_FOUR_IPL";

  const formatLabels = {
    TWO_TEAM_FINAL: "Two-team final",
    TOP_TWO_FINAL: "Top-two final",
    TOP_FOUR_IPL: "Top-four playoffs"
  };

  safeText("infoPlayoffs", formatLabels[format] || "Top-four playoffs");

  safeText(
    "infoQualification",
    format === "TWO_TEAM_FINAL" || format === "TOP_TWO_FINAL"
      ? "Top 2 qualify"
      : "Top 4 qualify"
  );
}

// ------------------------------------------------------------
// POINTS TABLE
// ------------------------------------------------------------

function renderStandings() {
  const body = $("standingsBody");
  if (!body) return;

  const standings = getStandings();

  if (!standings.length) {
    body.innerHTML = `
      <tr>
        <td colspan="8" class="empty-cell">
          Standings will appear here.
        </td>
      </tr>
    `;
    return;
  }

  body.innerHTML = standings.map((row, index) => {
    const team = getTeam(row.teamId);
    const name = row.teamName || team?.name || "Unknown team";
    const color = getTeamColor(team);
    const nrr = Number(row.nrr || 0);
    const zone = index < Math.min(4, standings.length);

    return `
      <tr class="${zone ? "playoff-zone" : ""}">
        <td>${index + 1}</td>
        <td>
          <div class="team-cell">
            <span class="team-crest" style="background:${escapeHTML(color)}">
              ${escapeHTML(teamShortName(name))}
            </span>
            <span class="team-name">${escapeHTML(name)}</span>
          </div>
        </td>
        <td>${Number(row.played || 0)}</td>
        <td>${Number(row.won || 0)}</td>
        <td>${Number(row.lost || 0)}</td>
        <td>${Number(row.noResult || 0)}</td>
        <td class="points-cell">${Number(row.points || 0)}</td>
        <td class="${nrr >= 0 ? "nrr-positive" : "nrr-negative"}">
          ${formatNRR(nrr)}
        </td>
      </tr>
    `;
  }).join("");
}

// ============================================================
// ROUND-BASED FIXTURE ACCESS
// ============================================================

// For a 4-team / 6-match schedule:
//
// Round 1 = Match 1 + Match 6
// Round 2 = Match 2 + Match 5
// Round 3 = Match 3 + Match 4
//
// This works for ANY four teams.
// CSK / MI / PK / GT, or any other combination.
//
// For other league sizes:
// Use an explicit round / roundNumber / matchDay field if present.
// Otherwise each matchNumber is treated as its own round.

function isFourTeamRoundRobin(fixtures, teams) {
  return teams.length === 4 &&
    fixtures.length === 6;
}

function getFixtureRoundNumber(fixture, fixtures, teams) {
  if (!fixture) return null;

  if (isFourTeamRoundRobin(fixtures, teams)) {
    const number = Number(fixture.matchNumber || 0);

    const fourTeamRounds = {
      1: 1,
      6: 1,
      2: 2,
      5: 2,
      3: 3,
      4: 3
    };

    return fourTeamRounds[number] || null;
  }

  const explicitRound =
    fixture.roundNumber ??
    fixture.round ??
    fixture.matchDay;

  if (
    explicitRound !== undefined &&
    explicitRound !== null &&
    Number.isFinite(Number(explicitRound))
  ) {
    return Number(explicitRound);
  }

  const sorted = [...fixtures].sort((a, b) =>
    Number(a.matchNumber || 0) - Number(b.matchNumber || 0)
  );

  const index = sorted.findIndex(item => item.id === fixture.id);

  return index >= 0 ? index + 1 : null;
}

function arePreviousRoundsCompleted(fixture, fixtures, teams) {
  const currentRound = getFixtureRoundNumber(
    fixture,
    fixtures,
    teams
  );

  if (!currentRound) return false;

  return fixtures
    .filter(item =>
      getFixtureRoundNumber(item, fixtures, teams) < currentRound
    )
    .every(isCompleted);
}

function canTeamPlayFixture(teamId, fixture, fixtures, teams) {
  if (!teamId || !fixture || isCompleted(fixture)) {
    return false;
  }

  const isParticipant =
    fixture.teamAId === teamId ||
    fixture.teamBId === teamId;

  if (!isParticipant) return false;

  return arePreviousRoundsCompleted(
    fixture,
    fixtures,
    teams
  );
}

function canPlayFixture(fixture) {
  if (!myTeam || !fixture) return false;

  return canTeamPlayFixture(
    myTeam.id,
    fixture,
    getFixtures(),
    getLeagueTeams()
  );
}

function getFixtureAvailability(fixture) {
  if (isCompleted(fixture)) {
    return {
      type: "COMPLETED",
      label: "COMPLETED"
    };
  }

  if (!myTeam) {
    return {
      type: "LOCKED",
      label: "MANAGER ONLY"
    };
  }

  const isParticipant =
    fixture.teamAId === myTeam.id ||
    fixture.teamBId === myTeam.id;

  if (!isParticipant) {
    return {
      type: "LOCKED",
      label: "OTHER FIXTURE"
    };
  }

  if (!canPlayFixture(fixture)) {
    return {
      type: "LOCKED",
      label: "COMPLETE PREVIOUS ROUND"
    };
  }

  if (isInProgress(fixture)) {
    return {
      type: "WAITING",
      label: "MATCH IN PROGRESS"
    };
  }

  return {
    type: "READY",
    label: "YOUR NEXT MATCH"
  };
}

// ------------------------------------------------------------
// FIXTURE CARD
// ------------------------------------------------------------

function renderFixtureCard(fixture) {
  const { teamA, teamB } = getFixtureTeams(fixture);

  const nameA = fixture.teamAName || teamA?.name || "Team A";
  const nameB = fixture.teamBName || teamB?.name || "Team B";

  const colorA = getTeamColor(teamA);
  const colorB = getTeamColor(teamB);

  const availability = getFixtureAvailability(fixture);
  const completed = isCompleted(fixture);

  const mine = !!myTeam && (
    fixture.teamAId === myTeam.id ||
    fixture.teamBId === myTeam.id
  );

  let actionHTML = "";

  if (completed) {
    actionHTML = `<span class="completed-label">RESULT</span>`;

  } else if (
    availability.type === "READY" ||
    availability.type === "WAITING"
  ) {
    const buttonText =
      availability.type === "WAITING"
        ? "OPEN MATCH"
        : "PLAY NOW";

    actionHTML = `
      <button class="play-button"
        data-play-fixture="${escapeHTML(fixture.id)}"
        ${openingFixtureId === fixture.id ? "disabled" : ""}>
        ${openingFixtureId === fixture.id ? "OPENING..." : buttonText}
      </button>
    `;

  } else {
    actionHTML = `<span class="locked-button">LOCKED</span>`;
  }

  let resultHTML = "";

  if (completed) {
    const winner = fixture.winnerTeamId
      ? getTeam(fixture.winnerTeamId)
      : null;

    const score = getScoreText(fixture);

    resultHTML = `
      <div class="fixture-result">
        <strong>
          ${escapeHTML(winner?.name || getResultText(fixture))}
        </strong>
        ${score ? `<br>${escapeHTML(score)}` : ""}
        ${winner ? `<br>${escapeHTML(getResultText(fixture))}` : ""}
      </div>
    `;

  } else if (availability.type === "WAITING") {
    resultHTML = `
      <div class="fixture-result">
        Match room opened. You can enter this match.
      </div>
    `;

  } else if (availability.type === "LOCKED" && mine) {
    resultHTML = `
      <div class="fixture-result">
        Complete both matches in the previous round first.
      </div>
    `;
  }

  const stage = fixture.stage || "LEAGUE";
  const number = fixture.matchNumber || "";

  return `
    <article class="fixture-card
      ${mine ? "is-mine" : ""}
      ${availability.type === "LOCKED" ? "is-locked" : ""}
      ${completed ? "is-completed" : ""}">

      <div>
        <div class="fixture-number">
          MATCH ${escapeHTML(number)}
        </div>
        <span class="fixture-stage">
          ${escapeHTML(stage)}
        </span>
      </div>

      <div class="fixture-teams">
        <div class="fixture-team">
          <span class="mini-crest" style="background:${escapeHTML(colorA)}">
            ${escapeHTML(teamShortName(nameA))}
          </span>
          <strong>${escapeHTML(nameA)}</strong>
        </div>

        <span class="fixture-vs">VS</span>

        <div class="fixture-team">
          <span class="mini-crest" style="background:${escapeHTML(colorB)}">
            ${escapeHTML(teamShortName(nameB))}
          </span>
          <strong>${escapeHTML(nameB)}</strong>
        </div>
      </div>

      <div class="fixture-action">
        <span class="fixture-status">
          ${escapeHTML(availability.label)}
        </span>

        ${resultHTML}
        ${actionHTML}
      </div>
    </article>
  `;
}

// ------------------------------------------------------------
// FIXTURES RENDER + FILTER
// ------------------------------------------------------------

function renderFixtures() {
  const container = $("fixturesList");
  if (!container) return;

  const fixtures = getFixtures();

  if (!fixtures.length) {
    container.innerHTML = `
      <div class="empty-state">No league fixtures found.</div>
    `;
    return;
  }

  let visible = fixtures;

  if (activeFilter === "MY") {
    visible = myTeam
      ? fixtures.filter(fixture =>
          fixture.teamAId === myTeam.id ||
          fixture.teamBId === myTeam.id
        )
      : [];

  } else if (activeFilter === "UPCOMING") {
    visible = fixtures.filter(fixture => !isCompleted(fixture));

  } else if (activeFilter === "COMPLETED") {
    visible = fixtures.filter(isCompleted);
  }

  if (!visible.length) {
    container.innerHTML = `
      <div class="empty-state">No matches in this section.</div>
    `;
    return;
  }

  container.innerHTML = visible.map(renderFixtureCard).join("");

  container.querySelectorAll("[data-play-fixture]").forEach(button => {
    button.addEventListener("click", () => {
      openFixture(button.dataset.playFixture);
    });
  });
}

function renderMyTeam() {
  const label = $("myTeamLabel");
  const dot = document.querySelector(".my-team-dot");

  if (!label) return;

  if (!myTeam) {
    label.textContent = "You are viewing this league as a guest.";
    if (dot) dot.style.background = "#81798f";
    return;
  }

  label.textContent = `YOUR FRANCHISE  •  ${myTeam.name}`;

  if (dot) dot.style.background = getTeamColor(myTeam);
}

// ------------------------------------------------------------
// OPEN / JOIN LEAGUE FIXTURE
// ------------------------------------------------------------

async function openFixture(fixtureId) {
  if (!user || !room) {
    toast("League is still loading.");
    return;
  }

  if (openingFixtureId) return;

  const fixture = getFixtures().find(item => item.id === fixtureId);

  if (!fixture) {
    toast("Fixture not found.");
    return;
  }

  if (!myTeam || (
    fixture.teamAId !== myTeam.id &&
    fixture.teamBId !== myTeam.id
  )) {
    toast("Only the two participating managers can enter this match.");
    return;
  }

  if (!canPlayFixture(fixture)) {
    toast("Complete both matches in the previous round first.");
    return;
  }

  openingFixtureId = fixtureId;
  renderFixtures();

  try {
    const roomRef = getRoomRef();
    const fixtureRef = roomRef.collection("leagueMatches").doc(fixtureId);

    await db.runTransaction(async transaction => {
      const roomSnapshot = await transaction.get(roomRef);
      const fixtureSnapshot = await transaction.get(fixtureRef);

      if (!roomSnapshot.exists) {
        throw new Error("League room not found.");
      }

      const latestRoom = roomSnapshot.data();
      const latestTournament = latestRoom.tournament || {};

      const latestSchedule = Array.isArray(latestTournament.schedule)
        ? latestTournament.schedule
        : [];

      const latestFixture = latestSchedule.find(item =>
        item.id === fixtureId
      );

      if (!latestFixture) {
        throw new Error("Fixture no longer exists.");
      }

      const latestTeam = (latestRoom.teams || []).find(team =>
        team.ownerId === user.uid ||
        team.ownerUid === user.uid
      );

      if (!latestTeam || (
        latestFixture.teamAId !== latestTeam.id &&
        latestFixture.teamBId !== latestTeam.id
      )) {
        throw new Error("You are not a manager of this fixture.");
      }

      const latestTeams = (latestRoom.teams || [])
        .filter(team => team.ownerType === "HUMAN");

      const completedStatuses = [
        "COMPLETED",
        "FINISHED",
        "RESULT",
        "MATCH_COMPLETED"
      ];

      const latestCompleted = item =>
        completedStatuses.includes(
          String(item?.status || "").toUpperCase()
        );

      if (latestCompleted(latestFixture)) {
        throw new Error("This match has already been completed.");
      }

      // SAME ROUND LOGIC AS THE DASHBOARD.
      // This prevents the UI and Firebase from disagreeing.

      const getLatestRound = fixture => {
        if (
          latestTeams.length === 4 &&
          latestSchedule.length === 6
        ) {
          const roundOrder = {
            1: 1,
            6: 1,
            2: 2,
            5: 2,
            3: 3,
            4: 3
          };

          return roundOrder[
            Number(fixture?.matchNumber || 0)
          ] || null;
        }

        const explicitRound =
          fixture?.roundNumber ??
          fixture?.round ??
          fixture?.matchDay;

        if (
          explicitRound !== undefined &&
          explicitRound !== null &&
          Number.isFinite(Number(explicitRound))
        ) {
          return Number(explicitRound);
        }

        const sorted = [...latestSchedule].sort((a, b) =>
          Number(a.matchNumber || 0) -
          Number(b.matchNumber || 0)
        );

        const index = sorted.findIndex(item =>
          item.id === fixture.id
        );

        return index >= 0 ? index + 1 : null;
      };

      const currentRound = getLatestRound(latestFixture);

      if (!currentRound) {
        throw new Error("Could not determine this fixture's round.");
      }

      const previousRoundPending = latestSchedule.some(item => {
        const itemRound = getLatestRound(item);

        return itemRound !== null &&
          itemRound < currentRound &&
          !latestCompleted(item);
      });

      if (previousRoundPending) {
        throw new Error(
          "Complete BOTH matches in the previous round first."
        );
      }

      const now = Date.now();

      const existing = fixtureSnapshot.exists
        ? fixtureSnapshot.data()
        : {};

      if (latestCompleted(existing)) {
        throw new Error("This fixture is already completed.");
      }

      const fixtureData = {
        fixtureId,
        roomId,
        teamAId: latestFixture.teamAId,
        teamBId: latestFixture.teamBId,
        teamAName: latestFixture.teamAName || "",
        teamBName: latestFixture.teamBName || "",
        status: "WAITING",
        createdAt: existing.createdAt || now,
        updatedAt: now,
        joinedTeams: existing.joinedTeams || []
      };

      transaction.set(fixtureRef, {
        ...fixtureData,
        ...existing,
        fixtureId,
        roomId,
        teamAId: latestFixture.teamAId,
        teamBId: latestFixture.teamBId,
        updatedAt: now
      }, { merge: true });

      if (![
        "IN_PROGRESS",
        "LIVE",
        "MATCH_LIVE"
      ].includes(String(latestFixture.status || "").toUpperCase())) {

        const updatedSchedule = latestSchedule.map(item =>
          item.id === fixtureId
            ? {
                ...item,
                status: "IN_PROGRESS",
                startedAt: item.startedAt || now
              }
            : item
        );

        transaction.update(roomRef, {
          "tournament.schedule": updatedSchedule
        });
      }
    });

    window.location.href =
      `match.html?roomId=${encodeURIComponent(roomId)}&fixtureId=${encodeURIComponent(fixtureId)}`;

  } catch (error) {
    console.error("OPEN FIXTURE ERROR:", error);
    toast(error.message || "Could not open this fixture.");

  } finally {
    openingFixtureId = null;
    renderFixtures();
  }
}

// ------------------------------------------------------------
// LEAGUE COMPLETION CHECK
// ------------------------------------------------------------

function areAllLeagueFixturesCompleted() {
  const fixtures = getFixtures();

  return fixtures.length > 0 &&
    fixtures.every(isCompleted);
}

// ------------------------------------------------------------
// PLAYOFF OVERVIEW HELPERS
// ------------------------------------------------------------

function getPlayoffStages() {
  const tournament = getTournament();
  const saved = tournament.playoffs || {};
  const standings = getStandings();

  const getSeed = index => standings[index] || null;

  const q1Saved = saved.q1 || {};
  const eliminatorSaved = saved.eliminator || {};

  const q1TeamAId =
    getSeed(0)?.teamId || q1Saved.teamAId || null;

  const q1TeamBId =
    getSeed(1)?.teamId || q1Saved.teamBId || null;

  const eliminatorTeamAId =
    getSeed(2)?.teamId || eliminatorSaved.teamAId || null;

  const eliminatorTeamBId =
    getSeed(3)?.teamId || eliminatorSaved.teamBId || null;

  const q1 = {
    ...q1Saved,
    id: "PLAYOFF_Q1",
    stage: "QUALIFIER 1",
    teamAId: q1TeamAId,
    teamBId: q1TeamBId,
    teamAName: getTeam(q1TeamAId)?.name || q1Saved.teamAName || "",
    teamBName: getTeam(q1TeamBId)?.name || q1Saved.teamBName || "",
    status: q1Saved.status || "WAITING"
  };

  const eliminator = {
    ...eliminatorSaved,
    id: "PLAYOFF_ELIMINATOR",
    stage: "ELIMINATOR",
    teamAId: eliminatorTeamAId,
    teamBId: eliminatorTeamBId,
    teamAName:
      getTeam(eliminatorTeamAId)?.name ||
      eliminatorSaved.teamAName || "",
    teamBName:
      getTeam(eliminatorTeamBId)?.name ||
      eliminatorSaved.teamBName || "",
    status: eliminatorSaved.status || "WAITING"
  };

  const q2Saved = saved.q2 || {};

  const q2TeamAId =
    q1.loserTeamId || q2Saved.teamAId || null;

  const q2TeamBId =
    eliminator.winnerTeamId || q2Saved.teamBId || null;

  const q2 = {
    ...q2Saved,
    id: "PLAYOFF_Q2",
    stage: "QUALIFIER 2",
    teamAId: q2TeamAId,
    teamBId: q2TeamBId,
    teamAName: getTeam(q2TeamAId)?.name || "",
    teamBName: getTeam(q2TeamBId)?.name || "",
    status: q2Saved.status || "WAITING"
  };

  const finalSaved = saved.final || {};

  const finalTeamAId =
    q1.winnerTeamId || finalSaved.teamAId || null;

  const finalTeamBId =
    q2.winnerTeamId || finalSaved.teamBId || null;

  const final = {
    ...finalSaved,
    id: "PLAYOFF_FINAL",
    stage: "GRAND FINAL",
    teamAId: finalTeamAId,
    teamBId: finalTeamBId,
    teamAName: getTeam(finalTeamAId)?.name || "",
    teamBName: getTeam(finalTeamBId)?.name || "",
    status: finalSaved.status || "WAITING"
  };

  return { q1, eliminator, q2, final };
}

// ------------------------------------------------------------
// PLAYOFF ACCESS
// ------------------------------------------------------------

function canPlayPlayoff(fixture) {
  if (!myTeam || !fixture) return false;
  if (!areAllLeagueFixturesCompleted()) return false;

  const isParticipant =
    fixture.teamAId === myTeam.id ||
    fixture.teamBId === myTeam.id;

  if (!isParticipant) return false;

  return !!fixture.teamAId && !!fixture.teamBId;
}

// ------------------------------------------------------------
// OPEN / JOIN PLAYOFF MATCH
// ------------------------------------------------------------

async function openPlayoffFixture(stageKey) {
  if (!user || !room) {
    toast("League is still loading.");
    return;
  }

  if (!areAllLeagueFixturesCompleted()) {
    toast("Complete all league matches before entering playoffs.");
    return;
  }

  if (openingFixtureId) return;

  const stageMap = {
    q1: "PLAYOFF_Q1",
    eliminator: "PLAYOFF_ELIMINATOR",
    q2: "PLAYOFF_Q2",
    final: "PLAYOFF_FINAL"
  };

  const fixtureId = stageMap[stageKey];

  if (!fixtureId) {
    toast("Invalid playoff fixture.");
    return;
  }

  const stages = getPlayoffStages();
  const fixture = stages[stageKey];

  if (!fixture?.teamAId || !fixture?.teamBId) {
    toast("Both playoff teams are not decided yet.");
    return;
  }

  if (!canPlayPlayoff(fixture)) {
    toast("Only participating team managers can enter this playoff.");
    return;
  }

  openingFixtureId = fixtureId;
  renderPlayoffs();

  try {
    const roomRef = getRoomRef();
    const fixtureRef = roomRef.collection("leagueMatches").doc(fixtureId);

    await db.runTransaction(async transaction => {
      const roomSnapshot = await transaction.get(roomRef);
      const fixtureSnapshot = await transaction.get(fixtureRef);

      if (!roomSnapshot.exists) {
        throw new Error("League room not found.");
      }

      const latestRoom = roomSnapshot.data();
      const latestTournament = latestRoom.tournament || {};

      const latestSchedule = Array.isArray(latestTournament.schedule)
        ? latestTournament.schedule
        : [];

      const leagueFinished = latestSchedule.length > 0 &&
        latestSchedule.every(item =>
          [
            "COMPLETED",
            "FINISHED",
            "RESULT",
            "MATCH_COMPLETED"
          ].includes(String(item.status || "").toUpperCase())
        );

      if (!leagueFinished) {
        throw new Error(
          "Complete all league matches before entering playoffs."
        );
      }

      const latestPlayoffs = latestTournament.playoffs || {};

      const latestStandings = Array.isArray(latestTournament.standings)
        ? [...latestTournament.standings].sort((a, b) => {
            const points =
              Number(b.points || 0) - Number(a.points || 0);

            return points ||
              Number(b.nrr || 0) - Number(a.nrr || 0);
          })
        : [];

      const seed = index => latestStandings[index] || null;

      const latestQ1Saved = latestPlayoffs.q1 || {};
      const latestEliminatorSaved = latestPlayoffs.eliminator || {};

      const latestQ1 = {
        ...latestQ1Saved,
        teamAId: seed(0)?.teamId || latestQ1Saved.teamAId || null,
        teamBId: seed(1)?.teamId || latestQ1Saved.teamBId || null
      };

      const latestEliminator = {
        ...latestEliminatorSaved,
        teamAId:
          seed(2)?.teamId || latestEliminatorSaved.teamAId || null,
        teamBId:
          seed(3)?.teamId || latestEliminatorSaved.teamBId || null
      };

      const latestQ2Saved = latestPlayoffs.q2 || {};

      const latestQ2 = {
        ...latestQ2Saved,
        teamAId:
          latestQ1.loserTeamId ||
          latestQ2Saved.teamAId ||
          null,
        teamBId:
          latestEliminator.winnerTeamId ||
          latestQ2Saved.teamBId ||
          null
      };

      const latestFinalSaved = latestPlayoffs.final || {};

      const latestFinal = {
        ...latestFinalSaved,
        teamAId:
          latestQ1.winnerTeamId ||
          latestFinalSaved.teamAId ||
          null,
        teamBId:
          latestQ2.winnerTeamId ||
          latestFinalSaved.teamBId ||
          null
      };

      const latestStages = {
        q1: latestQ1,
        eliminator: latestEliminator,
        q2: latestQ2,
        final: latestFinal
      };

      const latestFixture = latestStages[stageKey];

      if (!latestFixture?.teamAId || !latestFixture?.teamBId) {
        throw new Error("Playoff teams are not ready yet.");
      }

      const latestTeam = (latestRoom.teams || []).find(team =>
        team.ownerId === user.uid ||
        team.ownerUid === user.uid
      );

      if (!latestTeam || (
        latestTeam.id !== latestFixture.teamAId &&
        latestTeam.id !== latestFixture.teamBId
      )) {
        throw new Error(
          "Only participating team managers can enter this match."
        );
      }

      const existing = fixtureSnapshot.exists
        ? fixtureSnapshot.data()
        : {};

      const completed = [
        "COMPLETED",
        "FINISHED",
        "RESULT",
        "MATCH_COMPLETED"
      ].includes(
        String(existing.status || latestFixture.status || "").toUpperCase()
      );

      if (completed) {
        throw new Error("This playoff match is already completed.");
      }

      const now = Date.now();

      const stageNames = {
        q1: "QUALIFIER 1",
        eliminator: "ELIMINATOR",
        q2: "QUALIFIER 2",
        final: "GRAND FINAL"
      };

      const fixtureData = {
        fixtureId,
        roomId,
        isPlayoff: true,
        playoffStage: stageKey,
        stage: latestFixture.stage || stageNames[stageKey],
        teamAId: latestFixture.teamAId,
        teamBId: latestFixture.teamBId,
        teamAName:
          latestFixture.teamAName ||
          (latestRoom.teams || []).find(t =>
            t.id === latestFixture.teamAId
          )?.name || "",
        teamBName:
          latestFixture.teamBName ||
          (latestRoom.teams || []).find(t =>
            t.id === latestFixture.teamBId
          )?.name || "",
        status: "WAITING",
        createdAt: existing.createdAt || now,
        updatedAt: now,
        joinedTeams: existing.joinedTeams || []
      };

      transaction.set(fixtureRef, {
        ...fixtureData,
        ...existing,
        fixtureId,
        roomId,
        isPlayoff: true,
        playoffStage: stageKey,
        teamAId: latestFixture.teamAId,
        teamBId: latestFixture.teamBId,
        updatedAt: now
      }, { merge: true });

      if (![
        "IN_PROGRESS",
        "LIVE",
        "MATCH_LIVE"
      ].includes(String(latestFixture.status || "").toUpperCase())) {

        const updatedPlayoffs = {
          ...latestPlayoffs,
          [stageKey]: {
            ...latestFixture,
            id: fixtureId,
            stage: latestFixture.stage || stageNames[stageKey],
            status: "IN_PROGRESS",
            startedAt: now
          }
        };

        transaction.update(roomRef, {
          "tournament.playoffs": updatedPlayoffs
        });
      }
    });

    window.location.href =
      `match.html?roomId=${encodeURIComponent(roomId)}&fixtureId=${encodeURIComponent(fixtureId)}`;

  } catch (error) {
    console.error("OPEN PLAYOFF FIXTURE ERROR:", error);
    toast(error.message || "Could not open playoff match.");

  } finally {
    openingFixtureId = null;
    renderPlayoffs();
  }
}

// ------------------------------------------------------------
// PLAYOFF OVERVIEW
// ------------------------------------------------------------

function renderPlayoffs() {
  const container = $("playoffGrid");
  if (!container) return;

  const tournament = getTournament();
  const format = tournament.playoffFormat || "TOP_FOUR_IPL";

  const formatLabels = {
    TWO_TEAM_FINAL: "TWO-TEAM FINAL",
    TOP_TWO_FINAL: "TOP-TWO FINAL",
    TOP_FOUR_IPL: "TOP-FOUR PLAYOFFS"
  };

  safeText("playoffFormatLabel", formatLabels[format] || "PLAYOFFS");

  if (!areAllLeagueFixturesCompleted()) {
    container.innerHTML = `
      <div class="empty-state">
        <strong>PLAYOFFS LOCKED</strong>
        <p>Complete all league matches to unlock the playoffs.</p>
      </div>
    `;
    return;
  }

  const playoffData = tournament.playoffs || {};

  // TWO TEAM FINAL / TOP TWO FINAL

  if (
    format === "TWO_TEAM_FINAL" ||
    format === "TOP_TWO_FINAL"
  ) {
    const standings = getStandings();
    const final = playoffData.final || {};

    const teamAId = standings[0]?.teamId || final.teamAId || null;
    const teamBId = standings[1]?.teamId || final.teamBId || null;

    const teamA = getTeam(teamAId);
    const teamB = getTeam(teamBId);

    const fixture = {
      ...final,
      teamAId,
      teamBId
    };

    const completed = isCompleted(final);
    const participant = canPlayPlayoff(fixture);

    let action = "";

    if (completed) {
      action = `
        <button class="play-button"
          data-playoff-view="final">
          VIEW RESULT
        </button>
      `;

    } else if (!teamAId || !teamBId) {
      action = `<span class="locked-button">WAITING FOR TEAMS</span>`;

    } else if (participant) {
      action = `
        <button class="play-button"
          data-playoff-play="final">
          ${isInProgress(final) ? "OPEN MATCH" : "PLAY NOW"}
        </button>
      `;

    } else {
      action = `<span class="locked-button">OTHER FIXTURE</span>`;
    }

    container.innerHTML = `
      <article class="playoff-card">
        <small>CHAMPIONSHIP FINAL</small>
        <strong>
          ${escapeHTML(teamA?.name || "1st place")} vs
          ${escapeHTML(teamB?.name || "2nd place")}
        </strong>
        <p>
          ${format === "TWO_TEAM_FINAL"
            ? "Two-team championship final."
            : "Top two teams qualify for the final."}
        </p>
        ${action}
      </article>
    `;

    container.querySelectorAll("[data-playoff-play]").forEach(button => {
      button.addEventListener("click", () => {
        openPlayoffFixture(button.dataset.playoffPlay);
      });
    });

    container.querySelectorAll("[data-playoff-view]").forEach(button => {
      button.addEventListener("click", () => {
        openPlayoffFixture(button.dataset.playoffView);
      });
    });

    return;
  }

  // TOP FOUR IPL PLAYOFFS

  const stages = getPlayoffStages();

  const slots = [
    {
      key: "q1",
      data: stages.q1,
      detail: "1st vs 2nd"
    },
    {
      key: "eliminator",
      data: stages.eliminator,
      detail: "3rd vs 4th"
    },
    {
      key: "q2",
      data: stages.q2,
      detail: "Qualifier 1 loser vs Eliminator winner"
    },
    {
      key: "final",
      data: stages.final,
      detail: "Qualifier 1 winner vs Qualifier 2 winner"
    }
  ];

  container.innerHTML = slots.map(slot => {
    const fixture = slot.data || {};

    const teamA = getTeam(fixture.teamAId);
    const teamB = getTeam(fixture.teamBId);

    const nameA = fixture.teamAName ||
      teamA?.name ||
      "To be decided";

    const nameB = fixture.teamBName ||
      teamB?.name ||
      "To be decided";

    const completed = isCompleted(fixture);
    const inProgress = isInProgress(fixture);

    const hasTeams =
      !!fixture.teamAId &&
      !!fixture.teamBId;

    const participant = canPlayPlayoff(fixture);

    let action = "";

    if (completed) {
      action = `
        <button class="play-button"
          data-playoff-view="${slot.key}">
          VIEW RESULT
        </button>
      `;

    } else if (!hasTeams) {
      action = `
        <span class="locked-button">
          WAITING FOR TEAMS
        </span>
      `;

    } else if (participant) {
      action = `
        <button class="play-button"
          data-playoff-play="${slot.key}">
          ${inProgress ? "OPEN MATCH" : "PLAY NOW"}
        </button>
      `;

    } else {
      action = `
        <span class="locked-button">
          OTHER FIXTURE
        </span>
      `;
    }

    const winner = fixture.winnerTeamId
      ? getTeam(fixture.winnerTeamId)
      : null;

    return `
      <article class="playoff-card">
        <small>
          ${escapeHTML(fixture.stage || slot.key.toUpperCase())}
        </small>

        <strong>
          ${escapeHTML(nameA)} vs ${escapeHTML(nameB)}
        </strong>

        <p>${escapeHTML(slot.detail)}</p>

        ${winner
          ? `<div class="fixture-result">${escapeHTML(winner.name)} WON</div>`
          : ""
        }

        ${action}
      </article>
    `;
  }).join("");

  container.querySelectorAll("[data-playoff-play]").forEach(button => {
    button.addEventListener("click", () => {
      openPlayoffFixture(button.dataset.playoffPlay);
    });
  });

  container.querySelectorAll("[data-playoff-view]").forEach(button => {
    button.addEventListener("click", () => {
      openPlayoffFixture(button.dataset.playoffView);
    });
  });
}

// ------------------------------------------------------------
// PLAYER AWARDS
// ------------------------------------------------------------

function getPlayerStatEntries() {
  const stored = getTournament().playerStats || {};

  const storedEntries = Array.isArray(stored)
    ? stored.map(item => ({ ...(item || {}) }))
    : Object.entries(stored).map(([playerId, value]) => ({
        playerId,
        ...(value || {})
      }));

  const matchStates = room?.leagueMatchStates || {};
  const totals = {};

  function addStat(playerId, teamId, field, amount) {
    if (!playerId) return;

    const key = String(playerId);

    const row = totals[key] || (totals[key] = {
      playerId: key,
      playerName: key,
      teamId: teamId || null,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      wickets: 0,
      conceded: 0,
      bowlingBalls: 0
    });

    if (!row.teamId && teamId) {
      row.teamId = teamId;
    }

    row[field] =
      Number(row[field] || 0) + Number(amount || 0);
  }

  Object.values(matchStates).forEach(match => {
    if (
      !match ||
      String(match.status || "").toUpperCase() !== "COMPLETED"
    ) {
      return;
    }

    const inningsList = [
      ...(Array.isArray(match.inningsHistory)
        ? match.inningsHistory
        : []),
      match.current
    ].filter(Boolean);

    inningsList.forEach(innings => {
      Object.entries(innings.battingStats || {}).forEach(
        ([playerId, stats]) => {
          addStat(
            playerId,
            innings.battingTeamId,
            "runs",
            stats?.runs || 0
          );

          addStat(
            playerId,
            innings.battingTeamId,
            "balls",
            stats?.balls || 0
          );

          addStat(
            playerId,
            innings.battingTeamId,
            "fours",
            stats?.fours || 0
          );

          addStat(
            playerId,
            innings.battingTeamId,
            "sixes",
            stats?.sixes || 0
          );
        }
      );

      Object.entries(innings.bowlingStats || {}).forEach(
        ([playerId, stats]) => {
          addStat(
            playerId,
            innings.bowlingTeamId,
            "wickets",
            stats?.wickets || 0
          );

          addStat(
            playerId,
            innings.bowlingTeamId,
            "conceded",
            stats?.runs || 0
          );

          addStat(
            playerId,
            innings.bowlingTeamId,
            "bowlingBalls",
            stats?.balls || 0
          );
        }
      );
    });
  });

  const rebuilt = Object.values(totals);

  if (rebuilt.length) {
    const storedById = new Map(
      storedEntries.map(item => [
        String(
          item.playerId ||
          item.Player_ID ||
          item.id ||
          ""
        ),
        item
      ])
    );

    return rebuilt.map(item => {
      const saved = storedById.get(String(item.playerId)) || {};
      const team = getTeam(item.teamId || saved.teamId);

      const squadItem = (team?.squad || []).find(player =>
        String(
          player?.playerId ||
          player?.Player_ID ||
          player?.id ||
          player
        ) === String(item.playerId)
      );

      return {
        ...saved,
        ...item,
        playerName:
          saved.playerName ||
          saved.name ||
          squadItem?.playerName ||
          squadItem?.Player_Name ||
          squadItem?.name ||
          item.playerName ||
          item.playerId,
        teamId: item.teamId || saved.teamId || null
      };
    });
  }

  return storedEntries;
}


function renderAwards() {
  const entries = getPlayerStatEntries();

  const orangeTop = [...entries]
    .filter(p => Number(p.runs || p.totalRuns || 0) > 0)
    .sort((a, b) =>
      Number(b.runs || b.totalRuns || 0) -
      Number(a.runs || a.totalRuns || 0)
    );

  const purpleTop = [...entries]
    .filter(p => Number(p.wickets || p.totalWickets || 0) > 0)
    .sort((a, b) =>
      Number(b.wickets || b.totalWickets || 0) -
      Number(a.wickets || a.totalWickets || 0)
    );

  function getAwardId(player) {
    return String(
      player?.playerId ||
      player?.Player_ID ||
      player?.id ||
      ""
    );
  }

  function getAwardName(player) {
    return getLeaguePlayerName(
      getAwardId(player),
      player?.playerName || player?.name || "Unknown Player"
    );
  }

  // ORANGE CAP - TOP PLAYER
  if (orangeTop.length) {
    const player = orangeTop[0];
    const runs = Number(player.runs || player.totalRuns || 0);
    const team = getTeam(player.teamId);

    safeText("orangePlayer", getAwardName(player));
    safeText("orangeTeam", team?.name || "TOP RUN SCORER");
    safeText("orangeRuns", runs);

    updateAwardPhoto("orangePlayerPhoto", getAwardId(player));
  } else {
    safeText("orangePlayer", "Awaiting the first innings");
    safeText("orangeTeam", "TOP RUN SCORER");
    safeText("orangeRuns", "0");
    updateAwardPhoto("orangePlayerPhoto", "");
  }

  // PURPLE CAP - TOP PLAYER
  if (purpleTop.length) {
    const player = purpleTop[0];
    const wickets = Number(player.wickets || player.totalWickets || 0);
    const team = getTeam(player.teamId);

    safeText("purplePlayer", getAwardName(player));
    safeText("purpleTeam", team?.name || "LEADING WICKET TAKER");
    safeText("purpleWickets", wickets);

    updateAwardPhoto("purplePlayerPhoto", getAwardId(player));
  } else {
    safeText("purplePlayer", "Awaiting the first wicket");
    safeText("purpleTeam", "LEADING WICKET TAKER");
    safeText("purpleWickets", "0");
    updateAwardPhoto("purplePlayerPhoto", "");
  }

  // MAKE AWARD CARDS CLICKABLE
  const orangeCard = document.querySelector(".orange-award");
  const purpleCard = document.querySelector(".purple-award");

  if (orangeCard) {
    orangeCard.style.cursor = "pointer";
    orangeCard.onclick = () => openAwardTopFive("orange");
  }

  if (purpleCard) {
    purpleCard.style.cursor = "pointer";
    purpleCard.onclick = () => openAwardTopFive("purple");
  }
}


// ======================================================
// AWARD TOP 5 POPUP
// ======================================================

function openAwardTopFive(type) {
  const entries = getPlayerStatEntries();

  const isOrange = type === "orange";

  const topFive = entries
    .filter(player =>
      Number(
        isOrange
          ? player.runs || player.totalRuns || 0
          : player.wickets || player.totalWickets || 0
      ) > 0
    )
    .sort((a, b) =>
      Number(
        isOrange
          ? b.runs || b.totalRuns || 0
          : b.wickets || b.totalWickets || 0
      ) -
      Number(
        isOrange
          ? a.runs || a.totalRuns || 0
          : a.wickets || a.totalWickets || 0
      )
    )
    .slice(0, 5);

  closeAwardTopFive();

  const overlay = document.createElement("div");
  overlay.id = "awardTopFiveModal";

  Object.assign(overlay.style, {
    position: "fixed",
    inset: "0",
    zIndex: "99999",
    background: "rgba(5, 12, 25, 0.82)",
    backdropFilter: "blur(7px)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "16px"
  });

  const modal = document.createElement("div");

  Object.assign(modal.style, {
    width: "100%",
    maxWidth: "520px",
    maxHeight: "85vh",
    overflowY: "auto",
    background: "#111d30",
    color: "#ffffff",
    borderRadius: "18px",
    padding: "22px",
    borderTop: isOrange
      ? "5px solid #ff9800"
      : "5px solid #a855f7",
    boxShadow: "0 20px 60px rgba(0,0,0,.5)"
  });

  // HEADER
  const header = document.createElement("div");

  Object.assign(header.style, {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: "20px",
    gap: "10px"
  });

  const heading = document.createElement("h2");

  heading.textContent = isOrange
    ? "🟠 ORANGE CAP · TOP 5"
    : "🟣 PURPLE CAP · TOP 5";

  heading.style.fontSize = "18px";
  heading.style.margin = "0";

  const closeButton = document.createElement("button");

  closeButton.textContent = "✕";
  closeButton.type = "button";

  Object.assign(closeButton.style, {
    background: "#293950",
    color: "#ffffff",
    border: "none",
    borderRadius: "8px",
    padding: "9px 13px",
    cursor: "pointer",
    fontSize: "17px"
  });

  closeButton.onclick = closeAwardTopFive;

  header.append(heading, closeButton);
  modal.appendChild(header);

  // PLAYER LIST
  if (!topFive.length) {
    const empty = document.createElement("p");
    empty.textContent = "No player statistics available yet.";
    empty.style.color = "#b8c5d8";
    modal.appendChild(empty);
  }

  topFive.forEach((player, index) => {
    const playerId = String(
      player.playerId ||
      player.Player_ID ||
      player.id ||
      ""
    );

    const playerName = getLeaguePlayerName(
      playerId,
      player.playerName || player.name || "Unknown Player"
    );

    const statValue = Number(
      isOrange
        ? player.runs || player.totalRuns || 0
        : player.wickets || player.totalWickets || 0
    );

    const team = getTeam(player.teamId);

    const photo = leaguePlayerPhotos[playerId] || "";

    const row = document.createElement("div");

    Object.assign(row.style, {
      display: "flex",
      alignItems: "center",
      gap: "12px",
      padding: "11px",
      marginBottom: "10px",
      borderRadius: "12px",
      background: "#1d2c43",
      borderLeft: index === 0
        ? `4px solid ${isOrange ? "#ff9800" : "#a855f7"}`
        : "4px solid #46566d"
    });

    const rank = document.createElement("strong");

    rank.textContent = String(index + 1) + ".";

    Object.assign(rank.style, {
      fontSize: "17px",
      minWidth: "22px",
      color: index === 0
        ? (isOrange ? "#ffb02e" : "#c084fc")
        : "#ffffff"
    });

    const image = document.createElement("img");

    image.alt = playerName;

    Object.assign(image.style, {
      width: "54px",
      height: "60px",
      objectFit: "cover",
      objectPosition: "top center",
      borderRadius: "9px",
      background: "#30435d",
      flexShrink: "0"
    });

    if (photo) {
      image.src = photo;

      image.onerror = () => {
        image.style.display = "none";
      };
    } else {
      image.style.display = "none";
    }

    const details = document.createElement("div");

    details.style.flex = "1";
    details.style.minWidth = "0";

    const name = document.createElement("strong");

    name.textContent = playerName;

    Object.assign(name.style, {
      display: "block",
      fontSize: "14px",
      color: "#ffffff"
    });

    const teamName = document.createElement("small");

    teamName.textContent = team?.name || "";

    Object.assign(teamName.style, {
      display: "block",
      color: "#aebbd0",
      marginTop: "4px",
      fontSize: "11px"
    });

    details.append(name, teamName);

    const stats = document.createElement("strong");

    stats.textContent = isOrange
      ? statValue + " RUNS"
      : statValue + " WICKETS";

    Object.assign(stats.style, {
      color: isOrange ? "#ffb02e" : "#c084fc",
      fontSize: "14px",
      whiteSpace: "nowrap"
    });

    if (index === 0) {
      stats.textContent += isOrange ? " 🟠" : " 🟣";
    }

    row.append(rank, image, details, stats);

    modal.appendChild(row);
  });

  overlay.appendChild(modal);

  overlay.addEventListener("click", event => {
    if (event.target === overlay) {
      closeAwardTopFive();
    }
  });

  document.body.appendChild(overlay);

  document.addEventListener("keydown", handleAwardPopupEscape);
}


// ======================================================
// CLOSE AWARD POPUP
// ======================================================

function handleAwardPopupEscape(event) {
  if (event.key === "Escape") {
    closeAwardTopFive();
  }
}

function closeAwardTopFive() {
  document.getElementById("awardTopFiveModal")?.remove();

  document.removeEventListener(
    "keydown",
    handleAwardPopupEscape
  );
}


// ------------------------------------------------------------
// FILTERS + NAVIGATION
// ------------------------------------------------------------

function setupFilters() {
  document.querySelectorAll("[data-filter]").forEach(button => {
    button.addEventListener("click", () => {
      activeFilter = button.dataset.filter || "ALL";

      document.querySelectorAll("[data-filter]").forEach(item => {
        item.classList.toggle("active", item === button);
      });

      renderFixtures();
    });
  });
}

function setupNavigation() {
  const back = $("backAuctionBtn");

  if (back) {
    back.addEventListener("click", () => {
      window.location.href =
        `index.html?roomId=${encodeURIComponent(roomId)}`;
    });
  }

  const refresh = $("refreshBtn");

  if (refresh) {
    refresh.addEventListener("click", () => {
      refresh.textContent = "…";

      getRoomRef().get({ source: "server" })
        .then(snapshot => {
          if (snapshot.exists) {
            room = {
              id: snapshot.id,
              ...snapshot.data()
            };

            myTeam = getTeams().find(team =>
              team.ownerId === user?.uid ||
              team.ownerUid === user?.uid
            ) || null;

            renderEverything();
            toast("League refreshed.");
          }
        })
        .catch(error => toast(error.message))
        .finally(() => {
          refresh.textContent = "↻";
        });
    });
  }
}

// ------------------------------------------------------------
// RENDER ALL
// ------------------------------------------------------------

function renderEverything() {
  if (!room) return;

  renderHeader();
  renderStandings();
  renderMyTeam();
  renderFixtures();
  renderPlayoffs();
  renderAwards();
}

// ------------------------------------------------------------
// START
// ------------------------------------------------------------

document.addEventListener("DOMContentLoaded", () => {
  setupFilters();
  setupNavigation();
  initialize();
});

window.addEventListener("beforeunload", () => {
  if (unsubscribe) unsubscribe();
  if (unsubscribeMatchStates) unsubscribeMatchStates();
});