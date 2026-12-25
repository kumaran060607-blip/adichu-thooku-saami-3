"use strict";

// ======================================================
// ADICHU THOOKU SAAMI
// CRICKET AUCTION - FIREBASE MULTIPLAYER
// ======================================================

// FIREBASE CONFIGURATION
const firebaseConfig = {
  apiKey: "AIzaSyANUlhUxXo3LEJCaHwTa7F8hRdbuUiVtdM",
  authDomain: "adichu-thooku-saami.firebaseapp.com",
  projectId: "adichu-thooku-saami",
  storageBucket: "adichu-thooku-saami.firebasestorage.app",
  messagingSenderId: "235604258156",
  appId: "1:235604258156:web:eeda3431ff6951ae801749",
  measurementId: "G-RHGSXHJ4BR"
};

// FIREBASE INITIALIZATION
if (typeof firebase === "undefined") {
  throw new Error("Firebase SDK not loaded. Check index.html.");
}

if (!firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}

const auth = firebase.auth();
const db = firebase.firestore();

console.log("Firebase Project:", firebase.app().options.projectId);
console.log("Firebase App ID:", firebase.app().options.appId);

// ======================================================
// SETTINGS
// ======================================================

const STARTING_PURSE = 120;
const OPENING_BID = 1;
const BID_INCREMENT = 0.25;
const AUCTION_SECONDS = 10;

const MAX_TEAMS = 10;
const MAX_SQUAD = 25;
const MAX_OVERSEAS = 8;

function getOpeningBid(player) {
  const rating = Number(player?.Overall_Rating ?? player?.overallRating ?? player?.rating ?? 0);
  return rating >= 90 ? 2 : 1;
}

// ======================================================
// TEAMS
// ======================================================

const TEAM_NAMES = [
  "Chennai Super Kings",
  "Mumbai Indians",
  "Royal Challengers Bengaluru",
  "Kolkata Knight Riders",
  "Rajasthan Royals",
  "Sunrisers Hyderabad",
  "Delhi Capitals",
  "Punjab Kings",
  "Lucknow Super Giants",
  "Gujarat Titans"
];

const TEAM_COLORS = [
  "#F5C400",
  "#1685CE",
  "#D92D35",
  "#7045A5",
  "#E879A0",
  "#F47721",
  "#168BCB",
  "#ff0015",
  "#168C61",
  "#529baf"
];

// ======================================================
// GLOBAL STATE
// ======================================================

let currentUser = null;
let currentRoom = null;
let currentRoomId = null;
let currentTeamId = null;

let isHost = false;
let selectedMode = "SOLO";

let players = [];

let roomUnsubscribe = null;
let hostLoopTimer = null;
let displayTimer = null;

let initializationComplete = false;
let aiBusy = false;
let isSettling = false;
let isStartingAuction = false;
let isStartingMatch = false;
let isStartingLeague = false;

let lastSeenSoldPlayers = null;
let soldSoundContext = null;

let lastAIPlayerId = null;
let lastAIActionAt = 0;

// ======================================================
// DOM HELPERS
// ======================================================

const $ = id => document.getElementById(id);

function safeText(id, value) {
  const element = $(id);
  if (element) element.textContent = value;
}

function toast(message) {
  const element = $("toast");

  if (!element) {
    console.log(message);
    return;
  }

  element.textContent = message;
  element.classList.add("show");

  clearTimeout(toast.timeout);

  toast.timeout = setTimeout(() => {
    element.classList.remove("show");
  }, 3200);
}

// ======================================================
// PLAYER SOLD SOUND
// ======================================================


let soldSoundAudio = null;

function playSoldSound() {
  if (!soldSoundAudio) {
    soldSoundAudio = new Audio("sounds/sold.mp4");
    soldSoundAudio.preload = "auto";
  }

  soldSoundAudio.currentTime = 0;

  soldSoundAudio.play().catch(error => {
    console.warn("Sold sound error:", error);
  });
}

function setConnection(message, connected = false) {
  safeText("connectionStatus", message);

  const dot = document.querySelector(".connection-dot");

  if (dot) {
    dot.style.background = connected ? "#16a36b" : "#d5a83e";
  }
}

function money(value) {
  return "₹" + Number(value || 0).toFixed(2) + " Cr";
}

function randomNumber(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffle(items) {
  const array = [...items];

  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }

  return array;
}

function cleanName(value, fallback) {
  return String(value || "").trim().slice(0, 24) || fallback;
}

function getHumanLimit(mode) {
  if (mode === "SOLO") return 1;
  if (mode === "1V1") return 10;
  return 10;
}

function getRoomRef() {
  return currentRoomId
    ? db.collection("rooms").doc(currentRoomId)
    : null;
}

function getSquad(team) {
  return Array.isArray(team?.squad) ? team.squad : [];
}

function teamPurse(team) {
  return Number(team?.purse ?? STARTING_PURSE);
}

function teamSpent(team) {
  return Number(team?.spent || 0);
}

function getPlayer(playerId) {
  return players.find(
    player => String(player.Player_ID) === String(playerId)
  ) || null;
}

function getCurrentPlayer(room = currentRoom) {
  return room?.currentPlayerId
    ? getPlayer(room.currentPlayerId)
    : null;
}

function isOverseas(player) {
  return String(player?.Category || "").toLowerCase() === "overseas";
}

function overseasCount(team) {
  return getSquad(team).filter(item => {
    const player = getPlayer(item.playerId);
    return player && isOverseas(player);
  }).length;
}

function getMyTeam(room = currentRoom) {
  if (!room || !currentUser || !Array.isArray(room.teams)) {
    return null;
  }

  return room.teams.find(
    team => team.ownerId === currentUser.uid
  ) || null;
}

function getHumanTeams(room = currentRoom) {
  return room && Array.isArray(room.teams)
    ? room.teams.filter(team => team.ownerType === "HUMAN")
    : [];
}

function getParticipatingTeams(room = currentRoom) {
  if (!room || !Array.isArray(room.teams)) return [];

  if (room.mode === "SOLO") {
    return room.teams.filter(team =>
      team.ownerType === "HUMAN" || team.ownerType === "AI"
    );
  }

  return room.teams.filter(team => team.ownerType === "HUMAN");
}

// ======================================================
// MATCH / LEAGUE READINESS
// ======================================================

function getMatchReadiness(room = currentRoom) {
  if (!room || !Array.isArray(room.teams)) {
    return {
      ready: false,
      missing: [],
      participatingTeams: []
    };
  }

  const participatingTeams = getParticipatingTeams(room);

  const missing = participatingTeams.filter(team =>
    getSquad(team).length < 11
  );

  let correctTeamCount = false;

  if (room.mode === "SOLO") {
    correctTeamCount = participatingTeams.length === MAX_TEAMS;
  } else if (room.mode === "1V1") {
    correctTeamCount =
  participatingTeams.length >= 2 &&
  participatingTeams.length <= MAX_TEAMS;
  } else if (room.mode === "LEAGUE") {
    correctTeamCount =
      participatingTeams.length >= 2 &&
      participatingTeams.length <= MAX_TEAMS;
  }

  return {
    ready:
      correctTeamCount &&
      participatingTeams.length > 0 &&
      missing.length === 0,
    missing,
    participatingTeams
  };
}

function setScreen(screen) {
  const home = $("homeScreen");
  const game = $("gameScreen");

  if (home) home.classList.toggle("hidden", screen !== "home");
  if (game) game.classList.toggle("hidden", screen !== "game");
}

// ======================================================
// TEAM DATA
// ======================================================

function makeTeams() {
  return TEAM_NAMES.map((name, index) => ({
    id: "team_" + (index + 1),
    name,
    color: TEAM_COLORS[index],
    ownerType: "EMPTY",
    ownerId: null,
    ownerName: null,
    purse: STARTING_PURSE,
    spent: 0,
    squad: []
  }));
}

function populateTeamSelects() {
  ["createTeamSelect", "joinTeamSelect"].forEach(id => {
    const select = $(id);
    if (!select) return;

    select.innerHTML = "";

    TEAM_NAMES.forEach((name, index) => {
      const option = document.createElement("option");
      option.value = "team_" + (index + 1);
      option.textContent = name;
      select.appendChild(option);
    });
  });

  updateSelectedFranchise();
}

function updateSelectedFranchise() {
  const select = $("createTeamSelect");
  const label = $("selectedFranchiseName");

  if (!select || !label) return;

  const index = Number(select.value.replace("team_", "")) - 1;

  label.textContent = TEAM_NAMES[index] || "Select a franchise";

  const dot = document.querySelector(".preview-color");

  if (dot) {
    dot.style.background = TEAM_COLORS[index] || "#F5C400";
  }
}

function renderFranchiseDirectory() {
  const grid = $("franchiseGrid");
  if (!grid) return;

  grid.innerHTML = "";

  TEAM_NAMES.forEach((name, index) => {
    const card = document.createElement("div");
    card.className = "franchise-card";

    const top = document.createElement("div");
    top.className = "franchise-top";

    const color = document.createElement("span");
    color.className = "franchise-color";
    color.style.background = TEAM_COLORS[index];

    const number = document.createElement("span");
    number.className = "franchise-index";
    number.textContent = "FRANCHISE " + (index + 1);

    const title = document.createElement("strong");
    title.textContent = name;

    top.append(color, number);
    card.append(top, title);
    grid.appendChild(card);
  });
}

// ======================================================
// MODE
// ======================================================

function selectMode(mode) {
  if (!["SOLO", "1V1", "LEAGUE"].includes(mode)) return;

  selectedMode = mode;

  document.querySelectorAll("[data-mode]").forEach(button => {
    button.classList.toggle("active", button.dataset.mode === mode);
  });

  const joinPanel = $("joinPanel");

  if (joinPanel) {
    joinPanel.classList.toggle("hidden", mode === "SOLO");
  }
}

// ======================================================
// AUTHENTICATION
// ======================================================

async function initializeAuthentication() {
  setConnection("Connecting to Firebase...");

  if (auth.currentUser) {
    currentUser = auth.currentUser;
    setConnection("Firebase connected", true);
    return currentUser;
  }

  const result = await auth.signInAnonymously();

  currentUser = result.user;

  if (!currentUser) {
    throw new Error("Authentication failed.");
  }

  setConnection("Firebase connected", true);

  return currentUser;
}

// ======================================================
// CSV PARSER
// ======================================================

function parseCSV(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];

    if (char === '"' && quoted && next === '"') {
      value += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(value.trim());
      value = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") i++;

      row.push(value.trim());

      if (row.some(Boolean)) rows.push(row);

      row = [];
      value = "";
    } else {
      value += char;
    }
  }

  row.push(value.trim());

  if (row.some(Boolean)) rows.push(row);

  return rows;
}

async function loadPlayers() {
  const response = await fetch("./players.csv", {
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error("players.csv could not be loaded.");
  }

  const rows = parseCSV(
    (await response.text()).replace(/^\uFEFF/, "")
  );

  if (rows.length < 2) {
    throw new Error("Player database is empty.");
  }

  const headers = rows[0].map(header => header.trim());

  const required = [
    "Player_ID",
    "Player_Name",
    "Country",
    "Category",
    "Role",
    "Overall_Rating"
  ];

  const missing = required.filter(header => !headers.includes(header));

  if (missing.length) {
    throw new Error("Missing CSV columns: " + missing.join(", "));
  }

  players = rows.slice(1).map(row => {
    const player = {};

    headers.forEach((header, index) => {
      player[header] = row[index] || "";
    });

    return player;
  }).filter(player => player.Player_ID && player.Player_Name);

  if (!players.length) {
    throw new Error("No valid players found.");
  }

  console.log("Players loaded:", players.length);
}

// ======================================================
// INITIALIZE
// ======================================================

async function initializeAppPage() {
  const createButton = $("createRoomBtn");
  const joinButton = $("joinRoomBtn");

  if (createButton) createButton.disabled = true;
  if (joinButton) joinButton.disabled = true;

  populateTeamSelects();
  renderFranchiseDirectory();
  selectMode("SOLO");

  try {
    await initializeAuthentication();
    await loadPlayers();

    initializationComplete = true;

    if (createButton) createButton.disabled = false;
    if (joinButton) joinButton.disabled = false;

    setConnection("Firebase connected", true);
    toast("Auction system ready.");

  } catch (error) {
    console.error("INITIALIZATION ERROR:", error);
    setConnection("Connection failed");
    toast(error.message);
  }
}

// ======================================================
// CREATE ROOM
// ======================================================

async function createRoom() {
  if (!initializationComplete || !currentUser) {
    return toast("Firebase is not connected.");
  }

  const button = $("createRoomBtn");
  if (button) button.disabled = true;

  try {
    const managerName = cleanName($("hostName")?.value, "Host Manager");
    const teamId = $("createTeamSelect")?.value;

    const teams = makeTeams();
    const chosenTeam = teams.find(team => team.id === teamId);

    if (!chosenTeam) throw new Error("Select a franchise.");

    chosenTeam.ownerType = "HUMAN";
    chosenTeam.ownerId = currentUser.uid;
    chosenTeam.ownerName = managerName;

    const roomCode = Math.random()
      .toString(36)
      .slice(2, 8)
      .toUpperCase();

    const roomData = {
      roomCode,
      mode: selectedMode,
      status: "WAITING",
      hostId: currentUser.uid,
      hostName: managerName,

      teams,

      playerPool: players.map(player => player.Player_ID),
      soldPlayers: [],

      currentPlayerId: null,
      currentBid: OPENING_BID,
      currentBidTeamId: null,
      currentBidderName: null,
      auctionEndsAt: null,

      bidHistory: [],

      activity: [{
        message: managerName + " created the room.",
        amount: "",
        time: Date.now()
      }],

      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    const doc = await db.collection("rooms").add(roomData);

    currentRoomId = doc.id;
    currentTeamId = teamId;
    isHost = true;

    await enterRoom(doc.id);

    toast("Room created: " + roomCode);

  } catch (error) {
    console.error("CREATE ERROR:", error);
    toast("Create failed: " + error.message);

  } finally {
    if (button && !currentRoom) button.disabled = false;
  }
}

// ======================================================
// JOIN ROOM
// ======================================================

// ======================================================
// JOIN ROOM - WAITING / LIVE + REJOIN
// ======================================================

async function joinRoom() {
  if (!initializationComplete || !currentUser) {
    return toast("Firebase is not connected.");
  }

  if (selectedMode === "SOLO") {
    return toast("Choose 1V1 or League.");
  }

  const code = $("roomCodeInput")?.value.trim().toUpperCase();
  const teamId = $("joinTeamSelect")?.value;
  const managerName = cleanName($("joinName")?.value, "Manager");

  if (!code) return toast("Enter room code.");

  const button = $("joinRoomBtn");
  if (button) button.disabled = true;

  try {
    const result = await db.collection("rooms")
      .where("roomCode", "==", code)
      .limit(1)
      .get();

    if (result.empty) {
      throw new Error("Room not found.");
    }

    const doc = result.docs[0];
    const ref = doc.ref;

    let joinedTeamId = null;
    let joinedAsHost = false;
    let wasRejoining = false;

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Room not found.");
      }

      const room = snapshot.data();

      if (room.mode !== selectedMode) {
        throw new Error(
          "Room mode does not match. Select " + room.mode + "."
        );
      }

      // EXISTING MANAGER REJOIN
      const existing = (room.teams || []).find(
        team =>
          team.ownerId === currentUser.uid &&
          team.ownerType === "HUMAN"
      );

      if (existing) {
        joinedTeamId = existing.id;
        joinedAsHost = room.hostId === currentUser.uid;
        wasRejoining = true;
        return;
      }

      // NEW MANAGER CAN JOIN ONLY WAITING OR LIVE
      if (!["WAITING", "LIVE"].includes(room.status)) {
        throw new Error("This room is no longer accepting managers.");
      }

      const humans = (room.teams || []).filter(
        team => team.ownerType === "HUMAN"
      );

      if (humans.length >= getHumanLimit(room.mode)) {
        throw new Error("Room is full.");
      }

      const selectedTeam = (room.teams || []).find(
        team => team.id === teamId
      );

      if (!selectedTeam || selectedTeam.ownerType !== "EMPTY") {
        throw new Error("Franchise already selected. Choose another team.");
      }

      const updatedTeams = room.teams.map(team => {
        if (team.id !== teamId) return team;

        return {
          ...team,
          ownerType: "HUMAN",
          ownerId: currentUser.uid,
          ownerName: managerName
        };
      });

      transaction.update(ref, {
        teams: updatedTeams,

        activity: [{
          message:
            managerName +
            (room.status === "LIVE"
              ? " joined during the live auction."
              : " joined the room."),
          amount: "",
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });

      joinedTeamId = teamId;
      joinedAsHost = false;
    });

    currentRoomId = doc.id;
    currentTeamId = joinedTeamId;
    isHost = joinedAsHost;

    await enterRoom(doc.id);

    toast(
      wasRejoining
        ? "Welcome back! Your team has been restored."
        : "Joined successfully!"
    );

  } catch (error) {
    console.error("JOIN ERROR:", error);
    toast(error.message);

  } finally {
    if (button) button.disabled = false;
  }
}
// ======================================================
// ENTER ROOM
// ======================================================

async function enterRoom(roomId) {
  if (roomUnsubscribe) roomUnsubscribe();

  if (hostLoopTimer) {
    clearInterval(hostLoopTimer);
    hostLoopTimer = null;
  }

  currentRoomId = roomId;

    lastSeenSoldPlayers = null;

  roomUnsubscribe = db.collection("rooms").doc(roomId)
    .onSnapshot(snapshot => {
      if (!snapshot.exists) {
        toast("Room not found.");
        leaveRoom();
        return;
      }

      currentRoom = {
        id: snapshot.id,
        ...snapshot.data()
      };

            // Play sound only when a player is successfully SOLD
      const currentSoldPlayers = currentRoom.soldPlayers || [];

      if (lastSeenSoldPlayers !== null) {
        const newlyAddedPlayers = currentSoldPlayers.filter(
          id => !lastSeenSoldPlayers.includes(id)
        );

        const successfullySold = newlyAddedPlayers.some(playerId =>
          (currentRoom.teams || []).some(team =>
            (team.squad || []).some(item =>
              String(item.playerId) === String(playerId)
            )
          )
        );

        if (successfullySold) {
          playSoldSound();
        }
      }

      lastSeenSoldPlayers = [...currentSoldPlayers];

      isHost = currentRoom.hostId === currentUser.uid;

      if (currentRoom.tournament &&
          String(currentRoom.mode || "").toUpperCase() === "LEAGUE") {
        const target =
          "league.html?roomId=" + encodeURIComponent(currentRoomId);

        if (!window.location.pathname.endsWith("/league.html")) {
          window.location.href = target;
        }

        return;
      }

      if (
        ["MATCH_SETUP", "MATCH_LIVE", "MATCH_COMPLETED"].includes(
          currentRoom.status
        )
      ) {
        const target =
          "match.html?roomId=" + encodeURIComponent(currentRoomId);

        if (!window.location.pathname.endsWith("/match.html")) {
          window.location.href = target;
        }

        return;
      }

      const myTeam = getMyTeam();

      if (myTeam) currentTeamId = myTeam.id;

      setScreen("game");
      renderEverything();
      startHostLoop();

    }, error => {
      console.error("ROOM LISTENER:", error);
      toast("Live connection error: " + error.message);
    });
}

// ======================================================
// START AUCTION
// ======================================================

async function startAuction() {
  if (isStartingAuction) return;

  if (!currentRoom || !currentUser) {
    return toast("Room is not loaded. Please wait.");
  }

  if (currentRoom.hostId !== currentUser.uid) {
    return toast("Only host can start.");
  }

  const button = $("startAuctionBtn");

  isStartingAuction = true;
  if (button) button.disabled = true;

  const ref = getRoomRef();

  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) throw new Error("Room not found.");

      const room = snapshot.data();

      if (room.hostId !== currentUser.uid) {
        throw new Error("Only host can start.");
      }

      if (room.status !== "WAITING") {
        throw new Error("Auction already started.");
      }

      const humanCount = room.teams.filter(
        team => team.ownerType === "HUMAN"
      ).length;

      if (room.mode === "SOLO" && humanCount !== 1) {
        throw new Error("Solo needs one human manager.");
      }

      if (room.mode === "1V1" && (humanCount < 2 || humanCount > MAX_TEAMS)) {
  throw new Error("1V1 needs at least 2 and at most 10 human managers.");
}

      if (room.mode === "LEAGUE" && (humanCount < 2 || humanCount > MAX_TEAMS)) {
        throw new Error("League needs at least 2 and at most 10 human managers.");
      }

      const updatedTeams = room.teams.map(team => {
        if (team.ownerType !== "EMPTY") return team;

        if (room.mode === "SOLO") {
          return {
            ...team,
            ownerType: "AI",
            ownerId: "AI_" + team.id,
            ownerName: "AI Manager"
          };
        }

        return team;
      });

      const pool = shuffle(room.playerPool || []);

      if (!pool.length) throw new Error("Player pool is empty.");

      const firstPlayer = pool.shift();

      transaction.update(ref, {
        teams: updatedTeams,
        playerPool: pool,

        currentPlayerId: firstPlayer,
        currentBid: getOpeningBid(getPlayer(firstPlayer)),
        currentBidTeamId: null,
        currentBidderName: null,
        auctionEndsAt: Date.now() + AUCTION_SECONDS * 1000,

        bidHistory: [],
        status: "LIVE",

        activity: [{
          message: "Auction started: " + room.mode,
          amount: "",
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

    toast("Auction started!");

  } catch (error) {
    console.error("START ERROR:", error);
    toast(error.message);

  } finally {
    isStartingAuction = false;

    if (button && currentRoom) {
      button.disabled = !(
        currentRoom.hostId === currentUser.uid &&
        currentRoom.status === "WAITING"
      );
    }
  }
}

// ======================================================
// START MATCH MODULE
// ======================================================

async function startMatchModule() {
  if (isStartingMatch) return;

  if (!currentRoom || !currentUser) {
    return toast("Room is not loaded.");
  }

  if (currentRoom.hostId !== currentUser.uid) {
    return toast("Only host can start the match.");
  }

  if (currentRoom.mode === "LEAGUE") {
    return toast("Use START LEAGUE for tournament mode.");
  }

  const readiness = getMatchReadiness(currentRoom);

  if (!readiness.ready) {
    return toast("All participating teams need 11 players.");
  }

  if (!["LIVE", "COMPLETED"].includes(currentRoom.status)) {
    return toast("Auction has not started.");
  }

  const button = $("startGameBtn");

  isStartingMatch = true;
  if (button) button.disabled = true;

  try {
    const ref = getRoomRef();

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Room not found.");
      }

      const room = snapshot.data();

      if (room.hostId !== currentUser.uid) {
        throw new Error("Only host can start the match.");
      }

      if (room.mode === "LEAGUE") {
        throw new Error("Use START LEAGUE for tournament mode.");
      }

      if (!["LIVE", "COMPLETED"].includes(room.status)) {
        throw new Error("Auction has not started.");
      }

      let participatingTeams = [];

      if (room.mode === "SOLO") {
        participatingTeams = (room.teams || []).filter(team =>
          team.ownerType === "HUMAN" || team.ownerType === "AI"
        );

        if (participatingTeams.length !== MAX_TEAMS) {
          throw new Error("Solo mode needs all 10 teams.");
        }
      } else if (room.mode === "1V1") {
        participatingTeams = (room.teams || []).filter(team =>
          team.ownerType === "HUMAN"
        );

        if (
  participatingTeams.length < 2 ||
  participatingTeams.length > MAX_TEAMS
) {
  throw new Error("1V1 mode needs at least 2 and at most 10 human teams.");
}
      } else {
        throw new Error("Invalid match mode.");
      }

      const allTeamsReady = participatingTeams.every(team =>
        Array.isArray(team.squad) && team.squad.length >= 11
      );

      if (!allTeamsReady) {
        throw new Error("All participating teams need 11 players.");
      }

      transaction.update(ref, {
        status: "MATCH_SETUP",

        matchState: {
          status: "SETUP",
          createdAt: Date.now(),
          lineups: {},
          battingTeamId: null,
          bowlingTeamId: null,
          tossWinnerId: null,
          innings: 1,
          score: 0,
          wickets: 0,
          balls: 0,
          events: []
        },

        activity: [{
          message: "Host started the match module.",
          amount: "",
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

    window.location.href =
      "match.html?roomId=" + encodeURIComponent(currentRoomId);

  } catch (error) {
    console.error("MATCH START ERROR:", error);
    toast(error.message);

    isStartingMatch = false;

    if (button) button.disabled = false;
    renderControls();
  }
}

// ======================================================
// LEAGUE SCHEDULE GENERATOR
// ======================================================

function generateLeagueSchedule(leagueTeams) {
  if (!Array.isArray(leagueTeams) || leagueTeams.length < 2) {
    throw new Error("At least 2 teams are required for a league.");
  }

  const schedule = [];
  let matchNumber = 1;

  for (let i = 0; i < leagueTeams.length; i++) {
    for (let j = i + 1; j < leagueTeams.length; j++) {
      const teamA = leagueTeams[i];
      const teamB = leagueTeams[j];

      schedule.push({
        id: "LEAGUE_MATCH_" + matchNumber,
        matchNumber,
        stage: "LEAGUE",
        teamAId: teamA.id,
        teamBId: teamB.id,
        teamAName: teamA.name,
        teamBName: teamB.name,
        status: "SCHEDULED",
        winnerTeamId: null,
        result: null,
        createdAt: Date.now()
      });

      matchNumber++;
    }
  }

  return schedule;
}

// ======================================================
// LEAGUE STANDINGS GENERATOR
// ======================================================

function generateLeagueStandings(leagueTeams) {
  return leagueTeams.map(team => ({
    teamId: team.id,
    teamName: team.name,
    played: 0,
    won: 0,
    lost: 0,
    noResult: 0,
    points: 0,
    runsFor: 0,
    ballsFaced: 0,
    runsAgainst: 0,
    ballsBowled: 0,
    nrr: 0
  }));
}

// ======================================================
// OPEN / CONTINUE LEAGUE TOURNAMENT
// ======================================================

async function openLeagueTournament() {
  if (isStartingLeague) return;

  if (!currentRoom || !currentUser || !currentRoomId) {
    return toast("Room is not loaded.");
  }

  if (currentRoom.hostId !== currentUser.uid) {
    return toast("Only the host can start the league.");
  }

  if (String(currentRoom.mode || "").toUpperCase() !== "LEAGUE") {
    return toast("This room is not in League mode.");
  }

  if (currentRoom.tournament) {
    window.location.href =
      "league.html?roomId=" + encodeURIComponent(currentRoomId);
    return;
  }

  const button = $("openTournamentBtn");

  isStartingLeague = true;

  if (button) {
    button.disabled = true;
    button.textContent = "CREATING TOURNAMENT...";
  }

  try {
    const ref = db.collection("rooms").doc(currentRoomId);

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Room not found.");
      }

      const room = snapshot.data();

      if (room.hostId !== currentUser.uid) {
        throw new Error("Only the host can start the league.");
      }

      if (String(room.mode || "").toUpperCase() !== "LEAGUE") {
        throw new Error("This room is not in League mode.");
      }

      if (!["LIVE", "COMPLETED"].includes(
        String(room.status || "").toUpperCase()
      )) {
        throw new Error("Start the auction before starting the league.");
      }

      if (room.tournament) return;

      const leagueTeams = (room.teams || []).filter(team =>
        String(team.ownerType || "").toUpperCase() === "HUMAN"
      );

      if (leagueTeams.length < 2 || leagueTeams.length > MAX_TEAMS) {
        throw new Error(
          "League needs at least 2 and at most 10 human teams."
        );
      }

      const teamsWithoutEleven = leagueTeams.filter(team =>
        !Array.isArray(team.squad) || team.squad.length < 11
      );

      if (teamsWithoutEleven.length > 0) {
        const names = teamsWithoutEleven.map(team => team.name).join(", ");

        throw new Error(
          "Every human team needs 11 players. Still pending: " + names
        );
      }

      const schedule = generateLeagueSchedule(leagueTeams);
      const standings = generateLeagueStandings(leagueTeams);

      let playoffFormat = "TOP_FOUR_IPL";

      if (leagueTeams.length === 2) {
        playoffFormat = "TWO_TEAM_FINAL";
      } else if (leagueTeams.length === 3) {
        playoffFormat = "TOP_TWO_FINAL";
      }

      const tournament = {
        version: 2,
        status: "LEAGUE_STAGE",
        createdAt: Date.now(),

        teamCount: leagueTeams.length,
        totalLeagueMatches: schedule.length,

        playoffFormat,

        schedule,
        standings,

        processedMatchIds: [],

        playoffs: {
          qualifier1: null,
          eliminator: null,
          qualifier2: null,
          final: null,
          championTeamId: null
        },

        playerStats: {}
      };

      transaction.update(ref, {
        status: "LEAGUE",
        auctionEndsAt: null,

        tournament,

        activity: [{
          message:
            "IPL tournament started with " +
            leagueTeams.length +
            " teams and " +
            schedule.length +
            " league matches.",
          amount: "",
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

    window.location.href =
      "league.html?roomId=" + encodeURIComponent(currentRoomId);

  } catch (error) {
    console.error("LEAGUE START ERROR:", error);
    toast(error.message || "Could not start the league.");

    isStartingLeague = false;

    if (button) {
      button.disabled = false;
    }

    renderControls();
  }
}

// ======================================================
// PART 1 END
// ======================================================
// ======================================================
// BID HELPERS
// ======================================================

function getNextBid(room) {
  if (!room.currentBidTeamId) {
    const player = getPlayer(room.currentPlayerId);
    return getOpeningBid(player);
  }

  return Number(
    (Number(room.currentBid || 0) + BID_INCREMENT).toFixed(2)
  );
}

function canTeamBuy(team, player, amount) {
  if (!team || !player) return false;

  if (getSquad(team).length >= MAX_SQUAD) return false;
  if (teamPurse(team) < amount) return false;

  if (isOverseas(player) && overseasCount(team) >= MAX_OVERSEAS) {
    return false;
  }

  return true;
}

// ======================================================
// BID HISTORY ENTRY
// ======================================================

function createBidHistoryEntry(team, player, amount, type = "HUMAN") {
  return {
    playerId: player.Player_ID,
    playerName: player.Player_Name,
    teamId: team.id,
    teamName: team.name,
    bidderName: team.ownerName || team.name,
    amount: Number(amount),
    type,
    time: Date.now()
  };
}

// ======================================================
// HUMAN BID
// ======================================================

async function placeBid() {
  if (!currentRoom || currentRoom.status !== "LIVE") {
    return toast("Auction is not live.");
  }

  const ref = getRoomRef();

  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) throw new Error("Room not found.");

      const room = snapshot.data();

      if (room.status !== "LIVE") {
        throw new Error("Auction is not live.");
      }

      const team = room.teams.find(
        item =>
          item.ownerId === currentUser.uid &&
          item.ownerType === "HUMAN"
      );

      if (!team) throw new Error("Your team was not found.");

      const player = getPlayer(room.currentPlayerId);

      if (!player) throw new Error("Player not found.");

      if (room.currentBidTeamId === team.id) {
        throw new Error("Your team already has the highest bid.");
      }

      const amount = getNextBid(room);

      if (!canTeamBuy(team, player, amount)) {
        throw new Error("Insufficient purse or squad limit reached.");
      }

      const entry = createBidHistoryEntry(
        team,
        player,
        amount,
        "HUMAN"
      );

      transaction.update(ref, {
        currentBid: amount,
        currentBidTeamId: team.id,
        currentBidderName: team.name,

        auctionEndsAt: Date.now() + AUCTION_SECONDS * 1000,

        bidHistory: [
          ...(room.bidHistory || []),
          entry
        ].slice(-100),

        activity: [{
          message: team.name + " placed a bid.",
          amount: money(amount),
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

  } catch (error) {
    console.error("BID ERROR:", error);
    toast(error.message);
  }
}

// ======================================================
// AI BIDDING - SOLO ONLY
// ======================================================

function aiBidChance(team, player, amount) {
  if (!canTeamBuy(team, player, amount)) return false;

  const rating = Number(player.Overall_Rating || 50);
  const purseRatio = teamPurse(team) / STARTING_PURSE;

  const chance = Math.min(
    0.72,
    0.10 + rating / 200 + purseRatio * 0.18
  );

  return Math.random() < chance;
}

async function runAIBidding() {
  if (!currentRoom || currentRoom.mode !== "SOLO") return;
  if (!isHost || aiBusy || currentRoom.status !== "LIVE") return;

  const player = getCurrentPlayer();
  if (!player) return;

  const now = Date.now();

  if (
    lastAIPlayerId === player.Player_ID &&
    now - lastAIActionAt < 2500
  ) {
    return;
  }

  lastAIPlayerId = player.Player_ID;
  lastAIActionAt = now;

  const ref = getRoomRef();

  aiBusy = true;

  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) return;

      const room = snapshot.data();

      if (
        room.status !== "LIVE" ||
        room.mode !== "SOLO" ||
        String(room.currentPlayerId) !== String(player.Player_ID)
      ) {
        return;
      }

      const currentPlayer = getPlayer(room.currentPlayerId);
      if (!currentPlayer) return;

      const amount = getNextBid(room);

      const candidates = room.teams.filter(team => {
        if (team.ownerType !== "AI") return false;
        if (team.id === room.currentBidTeamId) return false;

        return aiBidChance(team, currentPlayer, amount);
      });

      if (!candidates.length) return;

      const team = candidates[randomNumber(0, candidates.length - 1)];

      const entry = createBidHistoryEntry(
        team,
        currentPlayer,
        amount,
        "AI"
      );

      transaction.update(ref, {
        currentBid: amount,
        currentBidTeamId: team.id,
        currentBidderName: team.name,

        auctionEndsAt: Date.now() + AUCTION_SECONDS * 1000,

        bidHistory: [
          ...(room.bidHistory || []),
          entry
        ].slice(-100),

        activity: [{
          message: team.name + " placed an AI bid.",
          amount: money(amount),
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      });
    });

  } catch (error) {
    console.error("AI BID ERROR:", error);

  } finally {
    aiBusy = false;
  }
}

// ======================================================
// SETTLE PLAYER
// ======================================================

async function settleCurrentPlayer() {
  if (!isHost || !currentRoom || isSettling) return;
  if (currentRoom.status !== "LIVE") return;

  isSettling = true;

  const ref = getRoomRef();

  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) throw new Error("Room not found.");

      const room = snapshot.data();

      if (room.status !== "LIVE") return;

      const player = getPlayer(room.currentPlayerId);

      if (!player) throw new Error("Current player not found.");

      let teams = [...room.teams];
      const soldPlayers = [...(room.soldPlayers || [])];
      const activity = [...(room.activity || [])];

      const winner = room.teams.find(
        team => team.id === room.currentBidTeamId
      );

      if (winner) {
        const amount = Number(room.currentBid || OPENING_BID);

        if (!canTeamBuy(winner, player, amount)) {
          throw new Error("Winning team does not meet squad limits.");
        }

        teams = teams.map(team => {
          if (team.id !== winner.id) return team;

          return {
            ...team,
            purse: Number((teamPurse(team) - amount).toFixed(2)),
            spent: Number((teamSpent(team) + amount).toFixed(2)),
            squad: [
              ...getSquad(team),
              {
                playerId: player.Player_ID,
                price: amount
              }
            ]
          };
        });

        activity.unshift({
          message: player.Player_Name + " sold to " + winner.name,
          amount: money(amount),
          time: Date.now()
        });

      } else {
        activity.unshift({
          message: player.Player_Name + " went unsold.",
          amount: "",
          time: Date.now()
        });
      }

      soldPlayers.push(player.Player_ID);

      const pool = [...(room.playerPool || [])];
      const nextPlayerId = pool.shift() || null;

      const updates = {
        teams,
        soldPlayers,
        playerPool: pool,
        activity: activity.slice(0, 35)
      };

      if (nextPlayerId) {
        updates.currentPlayerId = nextPlayerId;

        const nextPlayer = players.find(p => p.Player_ID === nextPlayerId);
updates.currentBid = getOpeningBid(nextPlayer);

        updates.currentBidTeamId = null;
        updates.currentBidderName = null;
        updates.auctionEndsAt = Date.now() + AUCTION_SECONDS * 1000;

      } else {
        updates.currentPlayerId = null;
        updates.currentBid = 0;
        updates.currentBidTeamId = null;
        updates.currentBidderName = null;
        updates.auctionEndsAt = null;
        updates.status = "COMPLETED";
      }

      transaction.update(ref, updates);
    });

  } catch (error) {
    console.error("SETTLEMENT ERROR:", error);
    toast(error.message);

  } finally {
    isSettling = false;
  }
}

// ======================================================
// HOST LOOP
// ======================================================

function startHostLoop() {
  if (!isHost || hostLoopTimer) return;

  hostLoopTimer = setInterval(async () => {
    if (!currentRoom || currentRoom.status !== "LIVE") return;

    const endTime = Number(currentRoom.auctionEndsAt || 0);

    if (endTime && Date.now() >= endTime) {
      await settleCurrentPlayer();
      return;
    }

    if (currentRoom.mode === "SOLO") {
      await runAIBidding();
    }

  }, 1000);
}

async function closeCurrentLot() {
  if (!isHost) return toast("Only host can close the lot.");
  await settleCurrentPlayer();
}

// ======================================================
// ROOM HEADER
// ======================================================

function renderRoomHeader() {
  safeText("gameRoomTitle", "ADICHU THOOKU SAAMI");
  safeText("displayRoomCode", currentRoom.roomCode || "------");
  safeText("displayMode", currentRoom.mode || "SOLO");
  safeText("auctionStatus", currentRoom.status || "WAITING");
}

// ======================================================
// PARTICIPANTS
// ======================================================

// ======================================================
// HOST - REMOVE MANAGER
// ======================================================

async function removeManager(teamId) {
  if (!currentRoom || !currentUser || !isHost) {
    return toast("Only host can remove a manager.");
  }

  const selectedTeam = currentRoom.teams.find(
    team => team.id === teamId
  );

  if (!selectedTeam || selectedTeam.ownerType !== "HUMAN") {
    return toast("Manager not found.");
  }

  if (selectedTeam.ownerId === currentUser.uid) {
    return toast("Host cannot remove their own team.");
  }

  const confirmed = window.confirm(
    "Remove " + (selectedTeam.ownerName || "this manager") +
    " from " + selectedTeam.name +
    "?\n\nTheir squad will be cleared and purse reset to ₹120 Cr."
  );

  if (!confirmed) return;

  try {
    const ref = db.collection("rooms").doc(currentRoomId);

    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);

      if (!snapshot.exists) {
        throw new Error("Room not found.");
      }

      const room = snapshot.data();

      if (room.hostId !== currentUser.uid) {
        throw new Error("Only host can remove a manager.");
      }

      const target = (room.teams || []).find(
        team => team.id === teamId
      );

      if (!target || target.ownerType !== "HUMAN") {
        throw new Error("Manager is no longer in this room.");
      }

      if (target.ownerId === room.hostId) {
        throw new Error("Host cannot remove their own team.");
      }

      const updatedTeams = room.teams.map(team => {
        if (team.id !== teamId) return team;

        return {
          ...team,
          ownerType: "EMPTY",
          ownerId: null,
          ownerName: null,
          purse: STARTING_PURSE,
          spent: 0,
          squad: []
        };
      });

      const updates = {
        teams: updatedTeams,

        activity: [{
          message:
            (target.ownerName || "Manager") +
            " was removed from " + target.name + ".",
          amount: "",
          time: Date.now()
        }, ...(room.activity || [])].slice(0, 35)
      };

      // If removed manager had the current highest bid,
      // cancel that bid and restart the current player's timer.
      if (room.currentBidTeamId === teamId) {
        updates.currentBid = getOpeningBid(
          getPlayer(room.currentPlayerId)
        );

        updates.currentBidTeamId = null;
        updates.currentBidderName = null;

        if (room.status === "LIVE" && room.currentPlayerId) {
          updates.auctionEndsAt =
            Date.now() + AUCTION_SECONDS * 1000;
        }
      }

      transaction.update(ref, updates);
    });

    toast("Manager removed. Team purse reset to ₹120 Cr.");

  } catch (error) {
    console.error("REMOVE MANAGER ERROR:", error);
    toast(error.message || "Could not remove manager.");
  }
}

// ======================================================
// PARTICIPANTS
// ======================================================

function renderParticipants() {
  const list = $("participantList");
  if (!list) return;

  list.innerHTML = "";

  const humans = getHumanTeams();

  safeText(
    "participantCount",
    humans.length + " / " + getHumanLimit(currentRoom.mode)
  );

  humans.forEach(team => {
    const chip = document.createElement("div");
    chip.className = "participant-chip";

    const dot = document.createElement("span");
    dot.style.background = team.color;

    const name = document.createElement("span");
    name.textContent = team.ownerName || "Manager";

    const franchise = document.createElement("span");
    franchise.textContent = " · " + team.name;

    chip.append(dot, name, franchise);

    // HOST REMOVE BUTTON
    if (isHost && team.ownerId !== currentUser.uid) {
      const removeButton = document.createElement("button");

      removeButton.type = "button";
      removeButton.textContent = "REMOVE";
      removeButton.title = "Remove this manager";

      removeButton.style.marginLeft = "10px";
      removeButton.style.padding = "5px 10px";
      removeButton.style.border = "none";
      removeButton.style.borderRadius = "6px";
      removeButton.style.background = "#d92d35";
      removeButton.style.color = "#ffffff";
      removeButton.style.fontSize = "11px";
      removeButton.style.fontWeight = "700";
      removeButton.style.cursor = "pointer";

      removeButton.addEventListener("click", event => {
        event.stopPropagation();
        removeManager(team.id);
      });

      chip.appendChild(removeButton);
    }

    list.appendChild(chip);
  });

  if (!humans.length) {
    const empty = document.createElement("p");
    empty.textContent = "Waiting for managers.";
    list.appendChild(empty);
  }
}

// ======================================================
// PLAYER PANEL
// ======================================================

function renderCurrentPlayer() {
  const player = getCurrentPlayer();

  const photo = document.getElementById("playerPhoto");
  const fallback = document.querySelector(".player-photo-fallback");

  function updatePlayerPhoto(url) {
    if (!photo || !fallback) return;

    photo.onerror = function () {
      photo.style.display = "none";
      fallback.style.display = "flex";
    };

    if (url && String(url).trim()) {
      photo.src = String(url).trim();
      photo.style.display = "block";
      fallback.style.display = "none";
    } else {
      photo.removeAttribute("src");
      photo.style.display = "none";
      fallback.style.display = "flex";
    }
  }

  if (!player) {
    updatePlayerPhoto("");

    safeText(
      "playerName",
      currentRoom.status === "COMPLETED"
        ? "Auction Completed"
        : "Waiting for auction"
    );

    safeText("playerDetails", "No active player");
    safeText("currentPlayerCategory", "AUCTION");
    safeText("playerCountry", "—");
    safeText("playerRole", "—");
    safeText("playerRating", "—");
    safeText("currentBid", "—");
    safeText("highestBidder", "—");
    safeText("timer", "—");
    safeText("nextBidAmount", "—");

    safeText(
      "auctionMessage",
      currentRoom.status === "COMPLETED"
        ? "All players have been processed."
        : "Waiting for the host."
    );

    return;
  }

  updatePlayerPhoto(player.Photo_URL || "");

  safeText("playerName", player.Player_Name);
  safeText("playerDetails", player.Country + " · " + player.Role);
  safeText("currentPlayerCategory", player.Category);
  safeText("playerCountry", player.Country);
  safeText("playerRole", player.Role);
  safeText("playerRating", player.Overall_Rating);

  safeText("currentBid", money(currentRoom.currentBid));
  safeText("highestBidder", currentRoom.currentBidderName || "No bids yet");
  safeText("nextBidAmount", money(getNextBid(currentRoom)));

  const remaining = Math.max(
    0,
    Math.ceil(
      (Number(currentRoom.auctionEndsAt || 0) - Date.now()) / 1000
    )
  );

  safeText("timer", String(remaining));

  safeText(
    "playerNumber",
    "PLAYER " + String((currentRoom.soldPlayers || []).length + 1).padStart(2, "0")
  );

  safeText(
    "auctionMessage",
    currentRoom.status === "LIVE"
      ? "Live bidding is open."
      : "Waiting for auction start."
  );
}


// ======================================================
// TEAM CARDS - CLICK TO VIEW ANY TEAM SQUAD
// ======================================================

function renderTeams() {
  const grid = $("teamsGrid");
  if (!grid || !currentRoom) return;

  grid.innerHTML = "";

  currentRoom.teams.forEach(team => {
    const card = document.createElement("div");
    card.className = "team-card";
    card.style.borderTopColor = team.color;
    card.style.cursor = "pointer";
    card.title = "Click to view " + team.name + " squad";
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");

    const title = document.createElement("h3");
    title.textContent = team.name;

    const owner = document.createElement("p");
    owner.textContent =
      team.ownerType === "HUMAN"
        ? team.ownerName || "Human Manager"
        : team.ownerType === "AI"
          ? "AI Manager"
          : "Not participating";

    const purse = document.createElement("p");
    purse.textContent = "Purse: " + money(teamPurse(team));

    const squad = document.createElement("p");
    squad.textContent =
      "Squad: " + getSquad(team).length + " / " + MAX_SQUAD;

    const hint = document.createElement("small");
    hint.textContent = "VIEW SQUAD →";
    hint.style.display = "block";
    hint.style.marginTop = "10px";
    hint.style.fontWeight = "800";
    hint.style.fontSize = "11px";
    hint.style.color = team.color;

    card.append(title, owner, purse, squad, hint);

    card.addEventListener("click", () => {
      openTeamSquad(team.id);
    });

    card.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openTeamSquad(team.id);
      }
    });

    grid.appendChild(card);
  });
}

// ======================================================
// TEAM SQUAD VIEWER - POPUP
// ======================================================

function openTeamSquad(teamId) {
  if (!currentRoom) return;

  const team = currentRoom.teams.find(item => item.id === teamId);
  if (!team) return;

  // Remove an already-open popup
  closeTeamSquad();

  const overlay = document.createElement("div");
  overlay.id = "teamSquadModal";

  Object.assign(overlay.style, {
    position: "fixed",
    inset: "0",
    zIndex: "99999",
    background: "rgba(3, 10, 22, 0.82)",
    backdropFilter: "blur(7px)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "16px"
  });

  const modal = document.createElement("div");

  Object.assign(modal.style, {
    width: "100%",
    maxWidth: "680px",
    maxHeight: "88vh",
    overflowY: "auto",
    background: "#101d30",
    color: "#ffffff",
    border: "1px solid " + team.color,
    borderTop: "5px solid " + team.color,
    borderRadius: "18px",
    padding: "22px",
    boxShadow: "0 20px 70px rgba(0,0,0,0.5)"
  });

  // HEADER
  const header = document.createElement("div");
  Object.assign(header.style, {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: "12px",
    marginBottom: "18px"
  });

  const headingArea = document.createElement("div");

  const label = document.createElement("small");
  label.textContent = "FRANCHISE SQUAD";
  label.style.color = team.color;
  label.style.fontWeight = "800";
  label.style.letterSpacing = "1.5px";

  const title = document.createElement("h2");
  title.textContent = team.name;
  Object.assign(title.style, {
    margin: "6px 0",
    fontSize: "clamp(20px, 4vw, 27px)"
  });

  const manager = document.createElement("p");
  manager.textContent =
    "Manager: " +
    (team.ownerType === "HUMAN"
      ? team.ownerName || "Human Manager"
      : team.ownerType === "AI"
        ? "AI Manager"
        : "Not participating");

  manager.style.margin = "4px 0";
  manager.style.color = "#b9c8dc";

  headingArea.append(label, title, manager);

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.textContent = "✕";
  closeButton.setAttribute("aria-label", "Close squad viewer");

  Object.assign(closeButton.style, {
    border: "none",
    borderRadius: "9px",
    padding: "9px 13px",
    background: "#26364d",
    color: "#ffffff",
    fontSize: "18px",
    cursor: "pointer"
  });

  closeButton.addEventListener("click", closeTeamSquad);

  header.append(headingArea, closeButton);

  // TEAM SUMMARY
  const summary = document.createElement("div");

  Object.assign(summary.style, {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "10px",
    marginBottom: "20px"
  });

  function makeSummaryBox(labelText, valueText) {
    const box = document.createElement("div");

    Object.assign(box.style, {
      background: "#1b2b42",
      borderRadius: "12px",
      padding: "13px"
    });

    const small = document.createElement("small");
    small.textContent = labelText;
    small.style.display = "block";
    small.style.color = "#9fb0c7";
    small.style.marginBottom = "6px";

    const strong = document.createElement("strong");
    strong.textContent = valueText;
    strong.style.fontSize = "17px";

    box.append(small, strong);
    return box;
  }

  summary.append(
    makeSummaryBox("AVAILABLE PURSE", money(teamPurse(team))),
    makeSummaryBox(
      "SQUAD SIZE",
      getSquad(team).length + " / " + MAX_SQUAD
    )
  );

  // PLAYER LIST
  const playersHeading = document.createElement("h3");
  playersHeading.textContent = "Purchased Players";
  playersHeading.style.margin = "0 0 12px";

  const playerList = document.createElement("div");

  Object.assign(playerList.style, {
    display: "flex",
    flexDirection: "column",
    gap: "9px"
  });

  const squad = getSquad(team);

  if (!squad.length) {
    const empty = document.createElement("div");
    empty.textContent = "No players purchased yet.";
    Object.assign(empty.style, {
      padding: "25px 15px",
      textAlign: "center",
      color: "#aebbd0",
      background: "#1b2b42",
      borderRadius: "12px"
    });

    playerList.appendChild(empty);
  } else {
    squad.forEach((item, index) => {
      const player = getPlayer(item.playerId);
      if (!player) return;

      const row = document.createElement("div");

      Object.assign(row.style, {
        display: "flex",
        alignItems: "center",
        gap: "12px",
        padding: "10px",
        borderRadius: "12px",
        background: "#1b2b42",
        borderLeft: "3px solid " + team.color
      });

      const photo = document.createElement("img");
      photo.src = player.Photo_URL || "";
      photo.alt = player.Player_Name;

      Object.assign(photo.style, {
        width: "55px",
        height: "55px",
        borderRadius: "10px",
        objectFit: "cover",
        background: "#30435d",
        flexShrink: "0"
      });

      photo.onerror = () => {
        photo.style.display = "none";
      };

      const details = document.createElement("div");
      details.style.flex = "1";
      details.style.minWidth = "0";

      const name = document.createElement("strong");
      name.textContent = (index + 1) + ". " + player.Player_Name;
      name.style.display = "block";
      name.style.fontSize = "14px";

      const info = document.createElement("small");
      info.textContent =
        player.Country + " · " +
        player.Role + " · Rating " +
        player.Overall_Rating;

      Object.assign(info.style, {
        display: "block",
        color: "#aebbd0",
        marginTop: "5px",
        fontSize: "11px"
      });

      details.append(name, info);

      const price = document.createElement("strong");
      price.textContent = money(item.price);

      Object.assign(price.style, {
        color: team.color,
        fontSize: "13px",
        whiteSpace: "nowrap"
      });

      row.append(photo, details, price);
      playerList.appendChild(row);
    });
  }

  modal.append(header, summary, playersHeading, playerList);
  overlay.appendChild(modal);

  // Close when clicking outside the popup
  overlay.addEventListener("click", event => {
    if (event.target === overlay) {
      closeTeamSquad();
    }
  });

  document.body.appendChild(overlay);

  // Close with Escape key
  document.addEventListener("keydown", handleTeamSquadEscape);
}

// ======================================================
// CLOSE TEAM SQUAD POPUP
// ======================================================

function handleTeamSquadEscape(event) {
  if (event.key === "Escape") {
    closeTeamSquad();
  }
}

function closeTeamSquad() {
  const modal = $("teamSquadModal");

  if (modal) modal.remove();

  document.removeEventListener("keydown", handleTeamSquadEscape);
}


// ======================================================
// MY SQUAD - CATEGORY WISE DISPLAY
// ======================================================

function renderMySquad() {
  const list = $("squadList");
  if (!list) return;

  list.innerHTML = "";

  const team = getMyTeam();

  if (!team) {
    safeText("myTeamName", "No franchise");
    safeText("myTeamPurse", "—");
    safeText("mySquadCount", "0 / 25");
    return;
  }

  const squad = getSquad(team);

  safeText("myTeamName", team.name);
  safeText("myTeamPurse", money(teamPurse(team)) + " remaining");
  safeText("mySquadCount", squad.length + " / 25");

  if (!squad.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No players purchased yet.";
    list.appendChild(empty);
    return;
  }

  const categories = [
    {
      key: "BATTER",
      title: "🏏 BATTERS",
      color: "#245B86"
    },
    {
      key: "WK",
      title: "🧤 WICKETKEEPERS",
      color: "#27745F"
    },
    {
      key: "AR",
      title: "⚡ ALL-ROUNDERS",
      color: "#76518B"
    },
    {
      key: "BOWL",
      title: "🎯 BOWLERS",
      color: "#98613C"
    }
  ];

  function getPlayerCategory(player) {
    const role = String(player.Role || "").toLowerCase();

    if (
      role.includes("wicket") ||
      role === "wk" ||
      role.includes("keeper")
    ) {
      return "WK";
    }

    if (
      role.includes("all-rounder") ||
      role.includes("all rounder") ||
      role.includes("allrounder") ||
      role === "ar"
    ) {
      return "AR";
    }

    if (
      role.includes("bowler") ||
      role === "bowl"
    ) {
      return "BOWL";
    }

    if (
      role.includes("batter") ||
      role.includes("batsman") ||
      role.includes("opener") ||
      role.includes("middle order")
    ) {
      return "BATTER";
    }

    return "BATTER";
  }

  categories.forEach(category => {
    const categoryPlayers = squad.filter(item => {
      const player = getPlayer(item.playerId);

      return player &&
        getPlayerCategory(player) === category.key;
    });

    if (!categoryPlayers.length) return;

    const section = document.createElement("div");
    section.className = "squad-category";
    section.style.borderLeft = "4px solid " + category.color;
    section.style.marginBottom = "18px";
    section.style.padding = "14px";
    section.style.borderRadius = "12px";
    section.style.background = "rgba(128,128,128,0.07)";

    const heading = document.createElement("div");
    heading.className = "squad-category-heading";

    heading.style.display = "flex";
    heading.style.justifyContent = "space-between";
    heading.style.alignItems = "center";
    heading.style.marginBottom = "12px";

    const title = document.createElement("strong");
    title.textContent = category.title;
    title.style.color = category.color;

    const count = document.createElement("span");
    count.textContent = categoryPlayers.length + " PLAYERS";
    count.style.fontSize = "12px";
    count.style.fontWeight = "700";
    count.style.color = category.color;

    heading.append(title, count);
    section.appendChild(heading);

    categoryPlayers.forEach(item => {
      const player = getPlayer(item.playerId);
      if (!player) return;

      const row = document.createElement("div");
      row.className = "squad-player";

      row.style.display = "flex";
      row.style.justifyContent = "space-between";
      row.style.alignItems = "center";
      row.style.gap = "12px";
      row.style.padding = "11px 12px";
      row.style.marginBottom = "7px";
      row.style.borderRadius = "9px";
      row.style.background = "rgba(128,128,128,0.10)";

      const details = document.createElement("div");
      details.style.display = "flex";
      details.style.flexDirection = "column";
      details.style.gap = "4px";

      const name = document.createElement("strong");

      const overseas = isOverseas(player);

      name.textContent =
        player.Player_Name + (overseas ? " ✈️" : "");

      const info = document.createElement("span");
      info.textContent =
        player.Country + " · " + player.Role;

      info.style.fontSize = "12px";
      info.style.opacity = "0.75";

      details.append(name, info);

      const price = document.createElement("strong");
      price.textContent = money(item.price);
      price.style.whiteSpace = "nowrap";
      price.style.color = category.color;

      row.append(details, price);
      section.appendChild(row);
    });

    list.appendChild(section);
  });
}

// ======================================================
// BID HISTORY
// ======================================================

function renderBidHistory() {
  const list = $("activityList");
  if (!list) return;

  list.innerHTML = "";

  const history = currentRoom.bidHistory || [];

  if (!history.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No bids yet. Be the first to bid!";
    list.appendChild(empty);
    return;
  }

  history.slice().reverse().forEach(item => {
    const row = document.createElement("div");
    row.className = "activity-item";

    const details = document.createElement("div");

    const message = document.createElement("strong");
    message.textContent =
      item.teamName + " bid for " + item.playerName;

    const time = document.createElement("small");
    time.textContent = new Date(item.time).toLocaleTimeString();

    details.append(message, time);

    const amount = document.createElement("strong");
    amount.className = "activity-amount";
    amount.textContent = money(item.amount);

    row.append(details, amount);
    list.appendChild(row);
  });
}

// ======================================================
// ACTIVITY FEED
// ======================================================

function renderActivity() {
  renderBidHistory();
}

// ======================================================
// RESULTS
// ======================================================

function renderResults() {
  const panel = $("resultsPanel");
  const container = $("resultsContainer");

  if (!panel || !container) return;

  panel.classList.toggle(
    "hidden",
    currentRoom.status !== "COMPLETED"
  );

  if (currentRoom.status !== "COMPLETED") return;

  container.innerHTML = "";

  currentRoom.teams.forEach(team => {
    if (team.ownerType === "EMPTY") return;

    const row = document.createElement("div");
    row.className = "result-row";

    const name = document.createElement("strong");
    name.textContent = team.name;

    const summary = document.createElement("span");
    summary.textContent =
      getSquad(team).length + " players · " +
      money(teamSpent(team)) + " spent";

    row.append(name, summary);
    container.appendChild(row);
  });
}

// ======================================================
// CONTROLS - LEAGUE BUTTON
// ======================================================

function renderControls() {
  if (!currentRoom || !currentUser) return;

  const start = $("startAuctionBtn");
  const close = $("nextPlayerBtn");
  const bid = $("bidBtn");
  const hostPanel = $("hostControls");

  isHost = currentRoom.hostId === currentUser.uid;

  const myTeam = getMyTeam();
  const status = String(currentRoom.status || "").toUpperCase();

  const waiting = status === "WAITING";
  const live = status === "LIVE";
  const completed = status === "COMPLETED";

  const auctionCanProceed = live || completed;

  if (hostPanel) {
    hostPanel.classList.toggle("hidden", !isHost);
  }

  safeText("hostRoleLabel", isHost ? "ROOM HOST" : "TEAM MANAGER");

  // START AUCTION
  if (start) {
    const canStart = isHost && waiting && !isStartingAuction;

    start.disabled = !canStart;
    start.classList.toggle("hidden", !isHost || !waiting);
    start.style.pointerEvents = canStart ? "auto" : "none";
    start.style.opacity = canStart ? "1" : "0.5";
  }

  // CLOSE LOT
  if (close) {
    const canClose = isHost && live;

    close.disabled = !canClose;
    close.classList.toggle("hidden", !isHost || !live);
  }

  // BID BUTTON
  if (bid) {
    bid.disabled =
      !live ||
      !myTeam ||
      myTeam.ownerType !== "HUMAN" ||
      currentRoom.currentBidTeamId === myTeam.id;
  }

  const readiness = getMatchReadiness(currentRoom);

  // START MATCH BUTTON
  let startGameBtn = $("startGameBtn");

  if (!startGameBtn) {
    const parent = hostPanel || $("gameScreen");

    if (parent) {
      startGameBtn = document.createElement("button");
      startGameBtn.id = "startGameBtn";
      startGameBtn.type = "button";
      startGameBtn.className = "primary-button";
      parent.appendChild(startGameBtn);
    }
  }

  if (startGameBtn) {
    startGameBtn.onclick = startMatchModule;

    if (currentRoom.mode === "SOLO" || currentRoom.mode === "1V1") {
      const canStartMatch =
        isHost &&
        readiness.ready &&
        auctionCanProceed &&
        !isStartingMatch;

      startGameBtn.textContent = "START MATCH";
      startGameBtn.disabled = !canStartMatch;

      startGameBtn.classList.toggle(
        "hidden",
        !isHost || !auctionCanProceed
      );

      startGameBtn.style.opacity = canStartMatch ? "1" : "0.55";
      startGameBtn.style.pointerEvents = canStartMatch ? "auto" : "none";

    } else {
      startGameBtn.disabled = true;
      startGameBtn.classList.add("hidden");
    }
  }

  // START / CONTINUE LEAGUE BUTTON
  let openTournamentBtn = $("openTournamentBtn");

  if (!openTournamentBtn) {
    const parent = hostPanel || $("gameScreen");

    if (parent) {
      openTournamentBtn = document.createElement("button");
      openTournamentBtn.id = "openTournamentBtn";
      openTournamentBtn.type = "button";
      openTournamentBtn.className = "primary-button";
      parent.appendChild(openTournamentBtn);
    }
  }

  const isLeagueMode =
    String(currentRoom.mode || "").toUpperCase() === "LEAGUE";

  if (openTournamentBtn) {
    openTournamentBtn.onclick = openLeagueTournament;

    if (isLeagueMode) {
      const tournamentExists = !!currentRoom.tournament;

      const leagueTeams = (currentRoom.teams || []).filter(team =>
        String(team.ownerType || "").toUpperCase() === "HUMAN"
      );

      const correctTeamCount =
        leagueTeams.length >= 2 &&
        leagueTeams.length <= MAX_TEAMS;

      const allLeagueTeamsReady =
        correctTeamCount &&
        leagueTeams.every(team =>
          Array.isArray(team.squad) && team.squad.length >= 11
        );

      const validAuctionStatus =
        live || completed;

      const canStartLeague =
        isHost &&
        allLeagueTeamsReady &&
        validAuctionStatus &&
        !isStartingLeague &&
        !tournamentExists;

      const canContinueLeague =
        isHost && tournamentExists && !isStartingLeague;

      openTournamentBtn.textContent = tournamentExists
        ? "CONTINUE IPL TOURNAMENT"
        : "START LEAGUE";

      openTournamentBtn.disabled =
        !(canStartLeague || canContinueLeague);

      openTournamentBtn.classList.toggle("hidden", !isHost);

      openTournamentBtn.style.opacity =
        openTournamentBtn.disabled ? "0.55" : "1";

      openTournamentBtn.style.pointerEvents =
        openTournamentBtn.disabled ? "none" : "auto";

    } else {
      openTournamentBtn.disabled = true;
      openTournamentBtn.classList.add("hidden");
    }
  }

  console.log("AUCTION BUTTON CHECK", {
    isHost,
    roomStatus: status,
    roomMode: currentRoom.mode,
    humanTeamCount: getHumanTeams(currentRoom).length,
    matchReady: readiness.ready,
    leagueButtonDisabled: openTournamentBtn
      ? openTournamentBtn.disabled
      : "Button missing",
    tournamentExists: !!currentRoom.tournament
  });
}

// ======================================================
// RENDER ALL
// ======================================================

function renderEverything() {
  if (!currentRoom) return;

  renderRoomHeader();
  renderParticipants();
  renderCurrentPlayer();
  renderTeams();
  renderMySquad();
  renderActivity();
  renderResults();
  renderControls();
}

// ======================================================
// TIMER
// ======================================================

function startDisplayTimer() {
  if (displayTimer) clearInterval(displayTimer);

  displayTimer = setInterval(() => {
    if (!currentRoom || currentRoom.status !== "LIVE") return;

    const remaining = Math.max(
      0,
      Math.ceil(
        (Number(currentRoom.auctionEndsAt || 0) - Date.now()) / 1000
      )
    );

    safeText("timer", String(remaining));
  }, 250);
}

// ======================================================
// COPY ROOM CODE
// ======================================================

async function copyRoomCode() {
  const code = currentRoom?.roomCode;
  if (!code) return;

  try {
    await navigator.clipboard.writeText(code);
    toast("Room code copied.");
  } catch {
    toast("Room code: " + code);
  }
}

// ======================================================
// LEAVE ROOM
// ======================================================

function leaveRoom() {
  if (roomUnsubscribe) {
    roomUnsubscribe();
    roomUnsubscribe = null;
  }

  if (hostLoopTimer) {
    clearInterval(hostLoopTimer);
    hostLoopTimer = null;
  }

  currentRoom = null;
  currentRoomId = null;
  currentTeamId = null;
  isHost = false;

  aiBusy = false;
  isSettling = false;
  isStartingAuction = false;
  isStartingMatch = false;
  isStartingLeague = false;

  setScreen("home");
  toast("You left the room.");
}

// ======================================================
// EVENTS
// ======================================================

function connectEvents() {
  $("createRoomBtn")?.addEventListener("click", createRoom);
  $("joinRoomBtn")?.addEventListener("click", joinRoom);

  $("startAuctionBtn")?.addEventListener("click", startAuction);
  $("nextPlayerBtn")?.addEventListener("click", closeCurrentLot);
  $("bidBtn")?.addEventListener("click", placeBid);

  $("leaveRoomBtn")?.addEventListener("click", leaveRoom);
  $("copyRoomCodeBtn")?.addEventListener("click", copyRoomCode);

  $("createTeamSelect")?.addEventListener(
    "change",
    updateSelectedFranchise
  );

  $("roomCodeInput")?.addEventListener("input", event => {
    event.target.value = event.target.value
      .replace(/[^a-zA-Z0-9]/g, "")
      .toUpperCase();
  });

  document.querySelectorAll("[data-mode]").forEach(button => {
    button.addEventListener("click", () => {
      selectMode(button.dataset.mode);
    });
  });
}


// ======================================================
// START APPLICATION
// ======================================================

document.addEventListener("DOMContentLoaded", async () => {
  connectEvents();
  startDisplayTimer();
  await initializeAppPage();
});

// ======================================================
// END OF SCRIPT
// ======================================================