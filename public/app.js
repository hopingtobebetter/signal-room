const app = document.querySelector("#app");
const dialog = document.querySelector("#dialog");
const notice = document.querySelector("#notice");
const announcement = document.querySelector("#announcement");
const teams = [
  { name: "Cedar", kind: "cedar", letter: "C" },
  { name: "Ember", kind: "ember", letter: "E" }
];
const tileKinds = {
  cedar: { name: "Cedar", mark: "C" },
  ember: { name: "Ember", mark: "E" },
  clear: { name: "Bystander", mark: "·" },
  black: { name: "Black card", mark: "×" }
};
const clueCounts = [1, 2, 3, 4, 5, 6, 7, 8];
const loopback = ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(location.hostname);

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeStorage(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // The current tab can still play when browser storage is unavailable.
  }
}

function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), number => number.toString(16).padStart(2, "0")).join("");
}

const savedToken = readStorage("signal:token");
const token = /^[a-f0-9]{64}$/.test(savedToken) ? savedToken : randomHex(32);
writeStorage("signal:token", token);
const socket = io("/signal-room", { auth: { token } });
const drafts = { name: readStorage("signal:name") || "", code: "", clue: "", limit: 2 };
let lastRoom = readStorage("signal:last-room");
let creationRequest = null;
let entryMode = "create";
let room = null;
let ready = false;
let subscribed = false;
let pending = false;
let actionFocus = "";
let routeVersion = 0;
let routeError = "";
let noticeTimer;
let keyVisible = false;
let selectedIndex = null;
let rosterOpen = false;
let inviteHosts = [location.hostname];
let chosenHost = inviteHosts[0];
let modal = null;
let lastMessage = "";
let renderedMarkup = "";

function readRoute() {
  const url = new URL(location.href);
  return { code: (url.searchParams.get("room") || "").trim().toUpperCase().slice(0, 32),
    watch: url.pathname.replace(/\/$/, "") === "/screen" };
}

let route = readRoute();

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function roomPath(code, watch = false) {
  return `${watch ? "/screen" : "/"}${code ? `?room=${encodeURIComponent(code)}` : ""}`;
}

function shareUrl(code, watch = false) {
  const url = new URL(roomPath(code, watch), location.origin);
  if (loopback && chosenHost) url.hostname = chosenHost;
  return url.href;
}

function showNotice(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 6500);
}

function playerById(id) {
  return room.players.find(player => player.id === id);
}

function currentPlayer() {
  return room ? playerById(room.me) : null;
}

function isHost() {
  return Boolean(room?.me && room.me === room.hostId);
}

function canClaimHost() {
  return room.me && !isHost() && !playerById(room.hostId)?.online;
}

function claimHostButton() {
  return `<button class="small" data-action="claim-host" id="claim-host"${disabled()}>Take host controls</button>`;
}

function isFieldPlayer(player) {
  return player && !room.keyholders.includes(player.id);
}

function canGuess() {
  const me = currentPlayer();
  return room?.phase === "guess" && me?.team === room.active && isFieldPlayer(me);
}

function canClue() {
  return room?.phase === "clue" && room.me && room.guides[room.active] === room.me;
}

function chooseState(state) {
  if (!state || state.code !== route.code) return;
  const previous = room;
  if (previous?.round !== state.round || previous?.turn !== state.turn || previous?.me !== state.me) {
    Object.assign(drafts, { clue: "", limit: 2 });
  }
  if (previous?.round !== state.round || previous?.me !== state.me) keyVisible = false;
  if (previous?.move !== state.move || previous?.me !== state.me) selectedIndex = null;
  room = state;
  if (modal?.type === "card" && dialog.open && (state.phase !== "lobby" || state.round !== modal.round || !state.me)) {
    dialog.close();
  }
  if (state.me && !route.watch) {
    lastRoom = state.code;
    writeStorage("signal:last-room", lastRoom);
  } else if (previous?.me && lastRoom === state.code) {
    lastRoom = null;
    writeStorage("signal:last-room", null);
  }
  const message = state.history[0]?.text || "";
  if (message && message !== lastMessage) announcement.textContent = message;
  lastMessage = message;
  render();
}

function subscribe() {
  subscribed = false;
  if (!ready) return render();
  const version = ++routeVersion;
  socket.timeout(7000).emit("room:subscribe", route, (error, response) => {
    if (routeVersion !== version) return;
    subscribed = !error && Boolean(response);
    routeError = error ? "The room didn’t respond. Try reconnecting." : response?.error || "";
    if (response?.state) chooseState(response.state);
    else render();
  });
  render();
}

function moveRoute(code, watch = false, state = null) {
  history.pushState(null, "", roomPath(code, watch));
  changeRoute(state);
}

function changeRoute(state = null) {
  routeVersion++;
  route = readRoute();
  routeError = "";
  room = null;
  lastMessage = "";
  keyVisible = false;
  selectedIndex = null;
  actionFocus = "";
  rosterOpen = false;
  if (dialog.open) dialog.close();
  if (state) {
    subscribed = true;
    chooseState(state);
  } else {
    if (route.code) drafts.code = route.code;
    subscribe();
  }
}

window.addEventListener("popstate", () => changeRoute());
socket.on("connect", () => {
  ready = true;
  subscribe();
});
socket.on("disconnect", () => {
  ready = false;
  subscribed = false;
  render();
});
socket.on("connect_error", () => render());
socket.on("room:state", chooseState);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !socket.connected) socket.connect();
});

if (loopback) {
  fetch("/api/network").then(response => response.json()).then(({ addresses }) => {
    if (!Array.isArray(addresses)) return;
    const usable = [...new Set(addresses)].filter(address => !address.startsWith("169.254."));
    if (usable.length) {
      inviteHosts = usable;
      chosenHost = usable[0];
      if (modal?.type === "invite") renderModal();
      if (route.watch) render();
    }
  }).catch(() => { /* The current browser address remains available. */ });
}

function send(event, data, onSuccess, onError = showNotice) {
  if (pending) return;
  if (!ready || !subscribed) return onError("Wait for the room to reconnect.");
  const version = routeVersion;
  actionFocus = app.contains(document.activeElement) ? document.activeElement.id : "";
  pending = true;
  render();
  socket.timeout(7000).emit(event, data, (error, response) => {
    pending = false;
    if (version === routeVersion) {
      if (error) onError("No response from the server. Check the board before trying again.");
      else if (!response?.ok) onError(response?.error || "The room couldn’t make that change.");
      else onSuccess?.(response);
    }
    render();
    actionFocus = "";
  });
}

function act(action, details = {}, onSuccess, onError) {
  if (!room) return;
  send("room:action", { code: room.code, round: room.round, move: room.move, action, ...details }, onSuccess, onError);
}

function disabled(condition = false) {
  return pending || !ready || !subscribed || condition ? " disabled" : "";
}

function masthead() {
  return `<header class="masthead">
    <a class="wordmark" href="/" data-route><span class="wordmark-icon" aria-hidden="true"><i></i><i></i><i></i></span> Signal Room</a>
    <nav aria-label="Game">
      ${room && !route.watch ? '<button class="small" data-action="invite" id="invite">Invite <span aria-hidden="true">↗</span></button>' : ""}
      ${route.watch && route.code ? `<a class="small" href="${roomPath(route.code)}">Join as player</a>` : ""}
      <button class="small help-button" data-action="rules" id="help">How to play</button>
    </nav>
  </header>`;
}

function preview() {
  const cards = [
    ["Lantern"], ["Harbor", "cedar"], ["Clover"], ["Radio"], ["Shell"],
    ["Anchor", "ember"], ["Moth"], ["Velvet"], ["Reef", "cedar"], ["Pine"],
    ["Flint"], ["Owl"], ["Crown", "clear"], ["Maple"], ["Trout"],
    ["Kite"], ["Volcano"], ["Tunnel", "black"], ["Birch"], ["Moss"],
    ["Dust"], ["Echo"], ["Quill"], ["Fog"], ["Star"]
  ];
  return `<section class="preview" aria-label="Example game board">
    <div class="preview-top"><span>Board preview</span><span class="preview-live"><i></i> Cedar’s turn</span></div>
    <div class="preview-clue"><span>Current clue</span><strong>Coast <b>2</b></strong></div>
    <div class="preview-grid">
      ${cards.map(([word, kind]) => `<div class="preview-tile ${kind || ""}">
        ${kind ? `<span aria-label="${tileKinds[kind].name}">${tileKinds[kind].mark}</span>` : '<i aria-hidden="true"></i>'}
        <strong>${word}</strong></div>`).join("")}
    </div>
    <div class="preview-foot"><span><i class="cedar"></i> Team Cedar</span><span><i class="ember"></i> Team Ember</span></div>
  </section>`;
}

function entryForm(mode, code = null) {
  const joining = mode === "join";
  return `<form id="entry-form" data-form="${mode}">
    ${joining && code === null ? `<label for="room-code">Room code</label>
      <input id="room-code" name="code" value="${escapeHtml(drafts.code)}" placeholder="ABCDE" maxlength="5" required pattern="[2-9A-HJ-NP-Z]{5}" autocapitalize="characters" autocomplete="off" spellcheck="false">` : ""}
    <label for="player-name">Your name</label>
    <input id="player-name" name="name" value="${escapeHtml(drafts.name)}" placeholder="Name on the roster" maxlength="24" autocomplete="nickname" required>
    <button class="primary entry-submit" id="entry-submit"${disabled()}>${joining ? "Join game" : "Create room"} <span aria-hidden="true">→</span></button>
  </form>`;
}

function lobbyEntry() {
  const direct = Boolean(route.code && room);
  const canJoin = room?.phase === "lobby" && room.players.length < 16;
  const roomHeading = canJoin ? "Join the room" : room?.phase === "lobby" ? "The room is full" :
    room?.phase === "finished" ? "Game complete" : "Game in progress";
  return `<div class="landing">
    <section class="intro">
      <div class="eyebrow"><span class="on-dot"></span> ${direct ? `Room ${escapeHtml(route.code)}` : "Local multiplayer · 4–16 players"}</div>
      <h1>${direct ? roomHeading : "Find your team’s words"}</h1>
      <p class="intro-copy">${direct ? canJoin
        ? "Enter your name and we’ll place you on a team." : "You can follow the board from the public screen."
        : "Give a one-word clue. Connect it to the board. Find all eight of your team’s words before the other side."}</p>
      ${routeError ? `<p class="error-text" role="alert">${escapeHtml(routeError)} <button class="text-button" data-action="retry">Try again</button></p>` : ""}
      ${direct ? canJoin
        ? `<div class="entry-panel">${entryForm("join", room.code)}<a class="quiet-link" href="${roomPath(room.code, true)}">Watch instead</a></div>`
        : `<a class="primary inline" href="${roomPath(room.code, true)}">Open public screen <span aria-hidden="true">↗</span></a>`
        : `<div class="entry-panel">
          <div class="switcher" role="group" aria-label="Room action">
            <button type="button" data-action="entry-create" id="entry-create" aria-pressed="${entryMode === "create"}">Create room</button>
            <button type="button" data-action="entry-join" id="entry-join" aria-pressed="${entryMode === "join"}">Join with code</button>
          </div>
          ${entryForm(entryMode)}
          ${lastRoom ? `<a class="quiet-link" href="${roomPath(lastRoom)}" data-route>Resume room ${escapeHtml(lastRoom)} <span aria-hidden="true">→</span></a>` : ""}
        </div>`}
    </section>
    ${preview()}
  </div>
  <footer class="site-footer">Keep the host computer running and join from the same Wi-Fi.</footer>`;
}

function standings() {
  return teams.map((team, index) => `<div class="score ${team.kind}${room.active === index ? " is-active" : ""}">
    <span class="team-insignia" aria-hidden="true">${team.letter}</span>
    <span class="score-label"><strong>${team.name}</strong><small>words left</small></span>
    <strong class="score-count">${room.remaining[index]}</strong>
  </div>`);
}

function playerRow(player, controls) {
  const team = teams[player.team];
  const isGuide = room.guides[player.team] === player.id;
  const retired = !isGuide && room.keyholders.includes(player.id);
  const self = player.id === room.me;
  return `<li class="person">
    <span class="presence${player.online ? " online" : ""}" aria-label="${player.online ? "Connected" : "Offline"}"></span>
    <span class="person-info"><strong>${escapeHtml(player.name)}${self ? " <small>(you)</small>" : ""}</strong>
    <span>${[player.id === room.hostId ? "Host" : "", isGuide ? "Guide" : retired ? "Watching" : "", !player.online ? "Offline" : ""].filter(Boolean).join(" · ")}</span></span>
    ${controls ? `<select class="person-control" id="manage-${player.id}" data-manage="${player.id}" aria-label="Manage ${escapeHtml(player.name)}"${disabled()}>
      <option value="">Manage</option>
      <option value="move">Move to ${teams[1 - player.team].name}</option>
      ${player.online ? `<option value="guide">${isGuide ? "Clear guide role" : `Set ${team.name} guide`}</option>` : ""}
      ${!self ? '<option value="remove">Remove player</option>' : ""}
    </select>` : ""}
  </li>`;
}

function lobbyTeam(team, index) {
  const lineup = room.players.filter(player => player.team === index);
  const me = currentPlayer();
  const host = isHost();
  const guide = playerById(room.guides[index]);
  return `<section class="team-panel ${team.kind}">
    <div class="team-panel-heading">
      <span class="team-insignia" aria-hidden="true">${team.letter}</span>
      <div><h2>Team ${team.name}</h2><p>${lineup.length}/8 seats · ${lineup.filter(player => player.online).length} connected</p></div>
    </div>
    ${lineup.length ? `<ul class="people">${lineup.map(player => playerRow(player, host)).join("")}</ul>` : '<p class="roster-empty">Waiting for teammates</p>'}
    ${me?.team === index && !host && (!guide || guide.id === me.id)
      ? `<button class="small team-action" data-action="volunteer" id="volunteer"${disabled()}>${guide ? "Step down as guide" : "Volunteer as guide"}</button>` : ""}
    ${me && me.team !== index && lineup.length < 8
      ? `<button class="small team-action" data-action="switch-team" data-team="${index}" id="switch-team-${index}"${disabled()}>Join ${team.name}</button>` : ""}
  </section>`;
}

function lobby() {
  const enough = teams.every((_, team) => room.players.filter(player => player.team === team && player.online).length >= 2);
  const host = isHost();
  return `<section class="room-heading">
    <div><span class="eyebrow">Room ${room.code} · Game ${room.round}</span><h1>Game lobby</h1>
      <p>Each team needs a guide and at least one guesser. The host can assign guides, or the game will choose.</p>
      ${room.me ? '<button class="text-button" data-action="jump-board">Edit word board</button>' : ""}</div>
    ${host ? `<div class="start-controls"><button class="primary" id="start-game" data-action="start"${disabled(!enough)}>Start game <span aria-hidden="true">→</span></button>
      ${enough ? "" : "<small>Waiting for two connected players per team.</small>"}</div>` : canClaimHost() ? claimHostButton() : ""}
  </section>
  <div class="lobby-layout">
    <div class="teams-grid">${teams.map(lobbyTeam).join("")}</div>
    ${route.watch ? `<aside class="invite-card"><span class="eyebrow">Join the game</span><strong class="invite-code">${room.code}</strong>
      <img class="invite-qr" alt="Scan to join room ${room.code}" src="/api/qr?text=${encodeURIComponent(shareUrl(room.code))}">
      <p>Scan with your phone on the same Wi-Fi.</p></aside>` : `<aside class="invite-card"><span class="eyebrow">Invite players</span><strong class="invite-code">${room.code}</strong>
      <p>Share the room code, link, or QR code.</p><button class="small" data-action="invite" id="lobby-invite">Share room <span aria-hidden="true">↗</span></button>
      <a class="quiet-link" href="${roomPath(room.code, true)}" target="_blank" rel="noopener">Open TV view <span aria-hidden="true">↗</span></a></aside>`}
  </div>
  <section class="lobby-board" aria-labelledby="word-board">
    <div class="board-heading">
      <div><h2 id="word-board" tabindex="-1">Word board</h2>${room.me ? '<p class="fine-print">Tap a card to edit it or draw a replacement.</p>' : ""}</div>
      ${room.me ? `<button class="small" data-action="deal-board" id="deal-board"${disabled()}>Deal new board</button>` : ""}
    </div>
    <div class="word-grid">${tiles()}</div>
  </section>
  ${currentPlayer() ? '<div class="lobby-footer"><button class="text-button" data-action="leave" id="leave">Leave room</button></div>' : ""}`;
}

function tiles() {
  const guessing = canGuess();
  const selected = guessing ? room.voting.mine ?? selectedIndex : null;
  const canVote = guessing && room.voting.mine === null;
  const canEdit = room.phase === "lobby" && room.me;
  return room.board.map((card, index) => {
    const tag = card.revealed || room.phase === "finished" || keyVisible ? tileKinds[card.kind] : null;
    const picked = selected === index;
    const votes = room.voting?.counts[index] ?? (room.lastVote?.index === index ? room.lastVote.count : 0);
    const label = escapeHtml(card.word);
    const contents = `<span class="tile-meta">${tag ? `<span aria-hidden="true">${tag.mark}</span><span class="visually-hidden">${tag.name}</span>` : '<i aria-hidden="true"></i>'}
      ${votes ? `<span class="vote-count">${votes}<span class="visually-hidden"> ${votes === 1 ? "vote" : "votes"}</span></span>` : ""}</span><strong>${label}</strong>`;
    const classes = `tile${tag ? ` ${card.kind}` : ""}${card.revealed ? " revealed" : ""}${picked ? " selected" : ""}`;
    if (canEdit) {
      return `<button class="${classes}" data-action="edit-card" data-index="${index}" id="edit-card-${index}" aria-label="Edit ${label}"${disabled()}>${contents}</button>`;
    }
    if (canVote && !card.revealed) {
      return `<button class="${classes}" data-action="select-card" data-index="${index}" id="tile-${index}" aria-pressed="${picked}"${disabled()}>${contents}</button>`;
    }
    return `<div class="${classes}">${contents}</div>`;
  }).join("");
}

function turnBanner() {
  const team = teams[room.active];
  const guide = playerById(room.guides[room.active]);
  if (room.phase === "finished") {
    return `<div class="turn-banner ${teams[room.winner].kind}"><span class="eyebrow">Game ${room.round} complete</span>
      <h1>${teams[room.winner].name} wins</h1></div>`;
  }
  return `<div class="turn-banner ${team.kind}"><span class="eyebrow">Turn ${room.turn} · ${team.name}</span>
    ${room.phase === "guess"
      ? `<h1>${escapeHtml(room.clue.word)} <b class="clue-count" aria-label="Clue count ${room.clue.limit}">${room.clue.limit}</b></h1><p>${room.clue.remaining} ${room.clue.remaining === 1 ? "guess" : "guesses"} left${room.clue.bonus ? " · includes a bonus guess" : ""}</p>`
      : `<h1>${canClue() ? "Give a clue" : "Waiting for a clue"}</h1><p>${escapeHtml(guide?.name || "Guide")}${guide?.online ? " is on deck" : " is offline"}</p>`}
  </div>`;
}

function clueForm() {
  return `<form class="play-box clue-form" data-form="clue">
    <div><label for="clue-word">One-word clue</label>
      <input id="clue-word" name="clue" value="${escapeHtml(drafts.clue)}" maxlength="24" placeholder="Type a clue" autocomplete="off" required></div>
    <div><label for="clue-limit">Words linked</label><select id="clue-limit" name="limit">
      ${clueCounts.map(limit => `<option value="${limit}"${drafts.limit === limit ? " selected" : ""}>${limit === 4 ? "4 (+1 guess)" : limit}</option>`).join("")}
    </select></div>
    <button class="primary" id="send-clue"${disabled()}>Send clue <span aria-hidden="true">→</span></button>
  </form>`;
}

function guessControls() {
  const { mine, cast, total, needed, counts, retry } = room.voting;
  const locked = mine !== null;
  const index = mine ?? selectedIndex;
  const selected = room.board[index];
  const canResolve = locked && (cast === total || Object.values(counts).some(count => count >= needed));
  return `<div class="play-box guess-controls${selected ? " has-selection" : ""}">
    <div class="selection">
      ${selected ? `<strong>${escapeHtml(selected.word)}${locked ? " · vote locked" : ""}</strong>`
        : `<strong>${retry ? "No majority. Vote again." : "Choose a word to vote."}</strong>`}
      <span>${cast}/${total} voted · ${needed} to reveal</span>
    </div>
    ${selected && (!locked || canResolve) ? `<button class="primary" data-action="vote" data-index="${index}" id="lock-vote"${disabled()}>${locked ? "Resolve vote" : "Lock vote"}</button>` : ""}
    ${!cast ? `<button class="small pass-button" id="pass" data-action="pass"${disabled()}>Pass</button>` : ""}
  </div>`;
}

function recoverControls() {
  if (canClaimHost()) return `<section class="side-panel"><h2>Host offline</h2>${claimHostButton()}</section>`;
  if (!isHost() || room.phase === "finished") return "";
  const activeHasPlayer = room.phase === "clue" ? playerById(room.guides[room.active])?.online :
    room.players.some(player => player.team === room.active && player.online && isFieldPlayer(player));
  const replacements = teams.flatMap((team, index) => {
    if (playerById(room.guides[index])?.online) return [];
    const available = room.players.filter(player => player.team === index && player.online && isFieldPlayer(player));
    return available.length >= 2 ? [{ team, available }] : [];
  });
  if (activeHasPlayer && !replacements.length) return "";
  return `<section class="side-panel"><h2>Offline roles</h2>
    ${replacements.map(({ team, available }) => `<label for="replace-${team.kind}">Replace ${team.name} guide</label>
      <select id="replace-${team.kind}" data-replace${disabled()}>
        <option value="">Choose a teammate</option>${available.map(player => `<option value="${player.id}">${escapeHtml(player.name)}</option>`).join("")}
      </select>`).join("")}
    ${activeHasPlayer ? "" : `<button class="small" data-action="skip" id="skip"${disabled()}>Skip offline turn</button>`}
  </section>`;
}

function roleText() {
  const me = currentPlayer();
  if (!me) return "";
  if (room.guides[me.team] === me.id) return `<strong>${teams[me.team].name} guide</strong><p>Use the private key to link your team’s words.</p>`;
  if (!isFieldPlayer(me)) return "<strong>Watching this game</strong><p>You’ve seen the key. You can play again in the next game.</p>";
  return `<strong>${teams[me.team].name} guesser</strong><p>${canGuess() ? "Vote for the word you think your guide meant." : "You’ll guess when your team’s clue is live."}</p>`;
}

function match() {
  const [cedar, ember] = standings();
  const canShowKey = room.phase !== "finished" && room.me && room.keyholders.includes(room.me);
  const role = roleText();
  return `<section class="match-top">${cedar}${turnBanner()}${ember}</section>
    ${room.phase === "finished" ? `<div class="result-panel"><p>${teams[room.winner].name} found all eight words.</p>
      ${isHost() ? `<button class="primary" data-action="rematch" id="rematch"${disabled()}>Open rematch lobby <span aria-hidden="true">→</span></button>`
        : route.watch ? "" : "<span>Waiting for the host to open the next lobby.</span>"}</div>` : ""}
    <div class="match-layout${route.watch ? " watch-layout" : ""}">
      <section class="game-board" aria-label="Word board">
        <div class="board-heading"><h2 id="word-board" tabindex="-1">Word board</h2>
          ${canShowKey ? `<button class="small key-button" data-action="key" id="key" aria-pressed="${keyVisible}">${keyVisible ? "Hide private key" : "Show private key"}</button>` : ""}
          ${room.phase === "finished" ? '<span class="fine-print">Full key revealed</span>' : ""}
        </div>
        <div class="word-grid">${tiles()}</div>
        ${keyVisible || room.phase === "finished" ? `<div class="key-legend">${Object.entries(tileKinds).map(([kind, tag]) =>
          `<span class="${kind}"><b aria-hidden="true">${tag.mark}</b> ${tag.name}</span>`).join("")}</div>` : ""}
      </section>
      ${canClue() ? clueForm() : canGuess() ? guessControls() : ""}
      <aside class="match-side">
        ${role ? `<section class="role-panel ${teams[currentPlayer().team].kind}">${role}</section>` : ""}
        ${recoverControls()}
        <section class="side-panel activity"><h2>Activity</h2><ol>${room.history.slice(0, route.watch ? 3 : 6).map(item =>
          `<li>${escapeHtml(item.text)}</li>`).join("")}</ol></section>
        ${!route.watch ? `<details class="side-panel roster" id="roster"${rosterOpen ? " open" : ""}><summary>Players <span>${room.players.filter(player => player.online).length}/${room.players.length}</span></summary>
          ${teams.map((team, index) => `<h3>${team.name}</h3><ul class="people">
            ${room.players.filter(player => player.team === index).map(player => playerRow(player, false)).join("")}
          </ul>`).join("")}</details>` : ""}
      </aside>
    </div>`;
}

function render() {
  const active = document.activeElement;
  const focusId = app.contains(active) ? active.id : active === document.body ? actionFocus : "";
  const selection = focusId && active instanceof HTMLInputElement ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = window.scrollY;
  const disconnected = !ready ? "Connecting to the room…" : !subscribed && !routeError ? "Syncing room…" : "";
  let main;
  if (room && (room.me || route.watch)) main = room.phase === "lobby" ? lobby() : match();
  else if (route.code && !routeError && !room) main = '<section class="loading-room"><h1>Opening room</h1><p>Looking for the host computer.</p></section>';
  else if (route.watch && !room) main = `<section class="loading-room"><h1>Open a public screen</h1><p>${escapeHtml(routeError || "Open the TV view from a game lobby.")}</p><a class="primary inline" href="/" data-route>Find a room</a></section>`;
  else main = lobbyEntry();
  const markup = `<div class="shell${route.watch ? " screen" : ""}">${masthead()}
    ${disconnected ? `<p role="status" class="connection">${disconnected}</p>` : ""}
    ${routeError && room ? `<p class="connection error-text">${escapeHtml(routeError)} <button class="text-button" data-action="retry">Retry</button></p>` : ""}
    <main>${main}</main></div>`;
  // Presence updates should leave in-progress input and confirmation controls in place.
  if (renderedMarkup === markup) return;
  renderedMarkup = markup;
  app.innerHTML = markup;
  const replacement = focusId && document.getElementById(focusId);
  if (replacement && !replacement.disabled) {
    replacement.focus({ preventScroll: true });
    if (selection?.[0] != null && replacement instanceof HTMLInputElement) replacement.setSelectionRange(...selection);
  } else if (focusId && !pending && !replacement && /^(edit-card-\d+|tile-\d+|lock-vote|send-clue|pass)$/.test(focusId)) {
    document.getElementById("word-board")?.focus({ preventScroll: true });
  }
  if (window.scrollY !== scroll) window.scrollTo(0, scroll);
}

function renderModal() {
  if (!modal) return;
  let content;
  if (modal.type === "rules") {
    content = `<span class="eyebrow">Signal Room</span><h2 id="dialog-title">How to play</h2>
      <ol class="rules">
        <li><strong>Choose guides.</strong> One guide per team sees the hidden key. Everyone else guesses.</li>
        <li><strong>Send a clue.</strong> On your turn, the guide gives one word and a count from 1 to 8. A count of 4 gives the team a fifth guess it can use for a word from an earlier clue. Avoid unrevealed board words, spelling hints, and gestures.</li>
        <li><strong>Vote to reveal.</strong> Choose a word and lock your vote. A word is revealed when more than half of your guessers vote for it. If everyone votes and there’s no majority, votes clear and you can try again. Your team can pass between guesses.</li>
        <li><strong>Read the board.</strong> Finding your own word uses one guess. A bystander or an opposing word ends your turn. The black card also ends your turn and hands the other team one of its words.</li>
        <li><strong>Find all eight.</strong> The first team to reveal all its words wins.</li>
      </ol>`;
  } else if (modal.type === "invite" && room) {
    const link = shareUrl(room.code);
    content = `<span class="eyebrow">Same Wi-Fi</span><h2 id="dialog-title">Invite players</h2>
      <div class="share-grid"><img class="invite-qr" src="/api/qr?text=${encodeURIComponent(link)}" alt="Scan to join room ${room.code}">
      <div><span class="fine-print">Room code</span><strong class="invite-code">${room.code}</strong><p>Share the link or scan the code with a phone.</p></div></div>
      ${inviteHosts.length > 1 ? `<label for="invite-host">Host address</label><select id="invite-host">
        ${inviteHosts.map(host => `<option${host === chosenHost ? " selected" : ""}>${escapeHtml(host)}</option>`).join("")}
      </select>` : ""}
      <label for="share-link">Join link</label><div class="copy-row"><input id="share-link" readonly value="${escapeHtml(link)}">
        <button class="primary" id="copy-link" data-action="copy-link">Copy link</button></div>
      <output id="copy-status" class="fine-print" aria-live="polite"></output>
      <a class="quiet-link" href="${roomPath(room.code, true)}" target="_blank" rel="noopener">Open TV view <span aria-hidden="true">↗</span></a>`;
  } else if (modal.type === "card") {
    content = `<h2 id="dialog-title">Edit card</h2>
      <form data-form="card">
        <label for="card-word">Word or phrase</label>
        <input id="card-word" name="word" value="${escapeHtml(modal.word)}" maxlength="24" autocomplete="off" autofocus required>
        <p class="error-text" id="card-error" role="alert"></p>
        <div class="card-editor-actions">
          <button class="small" type="button" data-action="draw-card" id="draw-card">Draw random word</button>
          <button class="primary" id="save-card">Save card</button>
        </div>
      </form>`;
  } else if (modal.type === "confirm") {
    content = `<h2 id="dialog-title">${escapeHtml(modal.title)}</h2><p>${escapeHtml(modal.description)}</p>
      <button class="primary" id="confirm" data-action="confirm">${escapeHtml(modal.button)}</button>`;
  }
  if (!content) return;
  const focusId = dialog.contains(document.activeElement) ? document.activeElement.id : "";
  dialog.innerHTML = `<button class="dialog-close small" id="close-dialog" data-action="close-dialog" aria-label="Close"${modal.type === "card" ? "" : " autofocus"}>×</button>${content}`;
  if (!dialog.open) dialog.showModal();
  else if (focusId) document.getElementById(focusId)?.focus();
}

function openModal(type) {
  modal = { type };
  renderModal();
}

function openCard(index) {
  const card = room.board[index];
  if (!card) return;
  modal = { type: "card", index, word: card.word, round: room.round };
  renderModal();
  document.getElementById("card-word")?.select();
}

function saveCard(action, word) {
  const editor = modal;
  if (editor?.type !== "card" || pending) return;
  const { index, word: expectedWord, round } = editor;
  const error = document.getElementById("card-error");
  error.textContent = "";
  act(action, { index, expectedWord, round, word }, () => {
    if (modal === editor && dialog.open) dialog.close();
  }, message => {
    if (modal === editor && dialog.open) error.textContent = message;
    else showNotice(message);
  });
}

function confirmAction(action, title, description, details = {}) {
  modal = { type: "confirm", title, description, button: title.replace(/\?$/, ""), action, details: { ...details, move: room.move, round: room.round } };
  renderModal();
}

dialog.addEventListener("close", () => { modal = null; });

async function copyInvite() {
  const input = document.querySelector("#share-link");
  const status = document.querySelector("#copy-status");
  if (!input || !status) return;
  try {
    if (!navigator.clipboard) throw new Error("Clipboard API unavailable");
    await navigator.clipboard.writeText(input.value);
    status.textContent = "Join link copied.";
  } catch {
    input.focus();
    input.select();
    status.textContent = document.execCommand("copy") ? "Join link copied." : "Join link selected. Copy it from the address field.";
  }
}

document.addEventListener("input", event => {
  switch (event.target.id) {
    case "room-code":
      drafts.code = event.target.value.toUpperCase();
      event.target.value = drafts.code;
      break;
    case "player-name": drafts.name = event.target.value; break;
    case "clue-word": drafts.clue = event.target.value; break;
    case "clue-limit": drafts.limit = Number(event.target.value); break;
  }
});

document.addEventListener("change", event => {
  const select = event.target;
  if (select.id === "invite-host") {
    chosenHost = select.value;
    renderModal();
    if (route.watch) render();
  } else if (select.dataset.manage && select.value) {
    const player = playerById(select.dataset.manage);
    const action = select.value;
    select.value = "";
    if (action === "move") act("team", { playerId: player.id, team: 1 - player.team });
    if (action === "guide") act("guide", { playerId: player.id });
    if (action === "remove") confirmAction("remove", "Remove player?", `${player.name} will lose their seat in the lobby.`, { playerId: player.id });
  } else if ("replace" in select.dataset && select.value) {
    const player = playerById(select.value);
    select.value = "";
    confirmAction("replace", "Replace guide?", `${player.name} will see the key and can’t guess for the rest of this game.`, { playerId: player.id });
  }
});

app.addEventListener("toggle", event => {
  if (event.target.id === "roster" && event.target.isConnected) rosterOpen = event.target.open;
}, true);

document.addEventListener("submit", event => {
  const type = event.target.dataset.form;
  if (!type) return;
  event.preventDefault();
  if (type === "clue") {
    act("clue", { word: drafts.clue, limit: drafts.limit });
    return;
  }
  if (type === "card") {
    saveCard("board-edit", event.target.elements.word.value);
    return;
  }
  const joined = ({ state }) => {
    writeStorage("signal:name", drafts.name.trim());
    creationRequest = null;
    moveRoute(state.code, false, state);
  };
  if (type === "create") {
    creationRequest ??= randomHex(16);
    send("room:create", { name: drafts.name, requestId: creationRequest }, joined);
  } else send("room:join", { code: room?.code || drafts.code, name: drafts.name }, joined);
});

document.addEventListener("click", event => {
  const link = event.target.closest("a[data-route]");
  if (link && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    const url = new URL(link.href);
    moveRoute(url.searchParams.get("room"));
    return;
  }
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const index = Number(button.dataset.index);
  switch (button.dataset.action) {
    case "rules": openModal("rules"); break;
    case "invite": openModal("invite"); break;
    case "close-dialog": dialog.close(); break;
    case "copy-link": copyInvite(); break;
    case "entry-create": entryMode = "create"; render(); break;
    case "entry-join": entryMode = "join"; render(); break;
    case "retry": subscribe(); break;
    case "key": keyVisible = !keyVisible; render(); break;
    case "jump-board": document.getElementById("word-board")?.focus(); break;
    case "deal-board": confirmAction("board-deal", "Deal a new board?", "This replaces all 25 words, including any edits."); break;
    case "edit-card": openCard(index); break;
    case "draw-card": saveCard("board-draw"); break;
    case "volunteer": act("guide", { playerId: room.me }); break;
    case "switch-team": act("team", { playerId: room.me, team: Number(button.dataset.team) }); break;
    case "start": act("start"); break;
    case "claim-host": act("claim-host"); break;
    case "rematch": act("rematch"); break;
    case "leave": confirmAction("leave", "Leave room?", "Your seat will open for someone else."); break;
    case "skip": confirmAction("skip", "Skip offline turn?", "Play will pass to the other team."); break;
    case "pass": confirmAction("pass", "Pass turn?", "Your team’s remaining guesses will expire."); break;
    case "select-card":
      selectedIndex = index === selectedIndex ? null : index;
      render();
      break;
    case "vote": act("vote", { index }); break;
    case "confirm": {
      const { action, details } = modal;
      dialog.close();
      act(action, details);
      break;
    }
  }
});

render();
