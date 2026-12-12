const { randomInt, randomUUID } = require("node:crypto");
const words = require("./words");

const TEAM_NAMES = ["Cedar", "Ember"];
const TEAM_SIZE = 8;
const MAX_PLAYERS = TEAM_SIZE * TEAM_NAMES.length;
const CLUE_MAX = 8;
const BOARD_SIZE = 25;
const CARD_WORD = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[ ’'-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*$/u;
const TEAM_KINDS = ["cedar", "ember"];

function shuffled(values) {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index--) {
    const swap = randomInt(index + 1);
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

function wordKey(word) {
  return word.normalize("NFKC").toLowerCase().replace(/[ ’'-]/g, "");
}

function availableWords(room) {
  const used = new Set([...room.previousWords, ...room.board.map(card => card.word)].map(wordKey));
  return words.filter(word => !used.has(wordKey(word)));
}

function dealLobbyBoard(room) {
  room.board = shuffled(availableWords(room)).slice(0, BOARD_SIZE)
    .map(word => ({ word, kind: null, revealed: false }));
}

function editLobbyCard(room, index, expectedWord, value) {
  const card = Number.isInteger(index) && room.board[index];
  if (!card) throw new Error("Choose a card on the board.");
  if (card.word !== expectedWord) throw new Error("This card changed. Reopen it to see the latest word.");
  const word = typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/gu, " ") : "";
  if (word.length > 24 || !CARD_WORD.test(word)) {
    throw new Error("Enter a word or phrase of up to 24 characters.");
  }
  if (room.board.some((other, otherIndex) => otherIndex !== index && wordKey(other.word) === wordKey(word))) {
    throw new Error("That word is already on the board.");
  }
  if (card.word === word) return false;
  card.word = word;
  return true;
}

function drawLobbyCard(room, index, expectedWord) {
  const available = availableWords(room);
  return editLobbyCard(room, index, expectedWord, available[randomInt(available.length)]);
}

function newPlayer(name, tokenHash, team) {
  return { id: randomUUID(), name, tokenHash, team };
}

function newRoom(code, host, requestId) {
  const room = {
    code, requestId, hostId: host.id, players: [host], guides: [null, null],
    keyholders: [], phase: "lobby", round: 1, turn: 0, move: 0, active: 0,
    board: [], previousWords: [], remaining: [8, 8], clue: null, votes: {}, voteRetry: false, lastVote: null,
    history: [], winner: null
  };
  dealLobbyBoard(room);
  return room;
}

function viewRoom(room, playerId, connected) {
  const me = room.players.find(player => player.id === playerId);
  const canSeeKey = room.keyholders.includes(me?.id) || room.phase === "finished";
  const voting = room.phase === "guess" ? voteStatus(room, connected) : null;
  return {
    code: room.code,
    players: room.players.map(({ id, name, team }) => ({ id, name, team, online: connected.has(id) })),
    me: me?.id ?? null,
    hostId: room.hostId,
    guides: room.guides,
    keyholders: room.keyholders,
    phase: room.phase,
    round: room.round,
    turn: room.turn,
    move: room.move,
    active: room.active,
    board: room.board.map(({ word, kind, revealed }) => ({ word, revealed, kind: revealed || canSeeKey ? kind : null })),
    remaining: room.remaining,
    clue: room.clue,
    voting: voting ? { ...voting, mine: room.votes[me?.id] ?? null, retry: room.voteRetry } : null,
    lastVote: room.lastVote,
    history: room.history,
    winner: room.winner
  };
}

function addPlayer(room, name, tokenHash) {
  if (room.phase !== "lobby") throw new Error("Play has started. You can watch this game.");
  if (room.players.length >= MAX_PLAYERS) throw new Error("All 16 player seats are taken. You can still watch.");
  const cedarCount = room.players.filter(player => player.team === 0).length;
  const player = newPlayer(name, tokenHash, cedarCount <= room.players.length - cedarCount ? 0 : 1);
  room.players.push(player);
  return player;
}

function movePlayer(room, player, team) {
  if (player.team === team) return false;
  if (room.players.filter(member => member.team === team).length >= TEAM_SIZE) {
    throw new Error(`Team ${TEAM_NAMES[team]} already has eight players.`);
  }
  if (room.guides[player.team] === player.id) room.guides[player.team] = null;
  player.team = team;
  return true;
}

function record(room, text) {
  room.history.unshift({ text, turn: room.turn });
  room.history.length = Math.min(room.history.length, 40);
}

function clearVotes(room) {
  room.votes = {};
  room.voteRetry = false;
  room.lastVote = null;
}

function nextTurn(room) {
  room.active = 1 - room.active;
  room.turn++;
  room.phase = "clue";
  room.clue = null;
  clearVotes(room);
}

function startRound(room, connected) {
  const lineups = TEAM_NAMES.map((_, team) => room.players.filter(player => player.team === team && connected.has(player.id)));
  if (lineups.some(lineup => lineup.length < 2)) {
    throw new Error("Each team needs at least two connected players to start.");
  }
  room.guides = lineups.map((lineup, team) => lineup.find(player => player.id === room.guides[team])?.id ?? lineup[0].id);
  room.keyholders = [...room.guides];
  const ownership = shuffled([
    ...Array(8).fill("cedar"), ...Array(8).fill("ember"),
    ...Array(8).fill("clear"), "black"
  ]);
  room.board = room.board.map(({ word }, index) => ({ word, kind: ownership[index], revealed: false }));
  room.previousWords = room.board.map(card => card.word);
  room.active = (room.round - 1) % 2;
  room.turn = 1;
  room.remaining = [8, 8];
  room.history = [];
  clearVotes(room);
  room.phase = "clue";
  record(room, `Team ${TEAM_NAMES[room.active]} opens the game.`);
}

function prepareRematch(room) {
  room.round++;
  room.turn = 0;
  room.active = (room.round - 1) % 2;
  room.phase = "lobby";
  dealLobbyBoard(room);
  room.keyholders = [];
  room.remaining = [8, 8];
  room.clue = null;
  clearVotes(room);
  room.history = [];
  room.winner = null;
}

function giveClue(room, word, limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > CLUE_MAX) {
    throw new Error(`Choose a clue count from 1 to ${CLUE_MAX}.`);
  }
  const plainWord = wordKey(word);
  if (room.board.some(card => !card.revealed && wordKey(card.word) === plainWord)) {
    throw new Error("Choose a clue that isn’t an unrevealed board word.");
  }
  const bonus = limit === 4 ? 1 : 0;
  room.clue = { word, limit, bonus, remaining: limit + bonus };
  room.phase = "guess";
  record(room, `Team ${TEAM_NAMES[room.active]} transmitted “${word}” × ${limit}${bonus ? " (+1 guess)" : ""}.`);
}

function endTurn(room, text) {
  record(room, text);
  nextTurn(room);
}

function finish(room, team) {
  room.winner = team;
  room.phase = "finished";
  clearVotes(room);
  record(room, `Team ${TEAM_NAMES[team]} found all eight words.`);
}

function revealCard(room, index) {
  const card = room.board[index];
  const team = TEAM_KINDS.indexOf(card.kind);
  const otherTeam = 1 - room.active;
  const name = TEAM_NAMES[room.active];
  card.revealed = true;

  if (card.kind === "black") {
    const otherKind = TEAM_KINDS[otherTeam];
    const available = room.board.filter(tile => tile.kind === otherKind && !tile.revealed);
    const intercepted = available[randomInt(available.length)];
    intercepted.revealed = true;
    room.remaining[otherTeam]--;
    record(room, `${card.word} was the black card. Team ${TEAM_NAMES[otherTeam]} intercepted ${intercepted.word}.`);
    if (room.remaining[otherTeam] === 0) finish(room, otherTeam);
    else nextTurn(room);
    return;
  }

  if (team === -1) {
    endTurn(room, `${card.word} was a bystander. Team ${name}’s turn ended.`);
    return;
  }

  room.remaining[team]--;
  record(room, `${card.word} belongs to Team ${TEAM_NAMES[team]}.`);
  if (room.remaining[team] === 0) {
    finish(room, team);
    return;
  }
  room.clue.remaining--;
  if (team !== room.active || room.clue.remaining === 0) nextTurn(room);
}

function voteStatus(room, connected) {
  const picks = Object.values(room.votes);
  const eligible = room.players.filter(player => player.team === room.active && !room.keyholders.includes(player.id) &&
    (connected.has(player.id) || Object.hasOwn(room.votes, player.id)));
  const counts = {};
  for (const index of picks) counts[index] = (counts[index] ?? 0) + 1;
  return { counts, cast: picks.length, total: eligible.length, needed: Math.floor(eligible.length / 2) + 1 };
}

function resolveVotes(room, connected) {
  if (room.phase !== "guess" || !Object.keys(room.votes).length) return false;
  const { counts, cast, total, needed } = voteStatus(room, connected);
  const majority = Object.entries(counts).find(([, count]) => count >= needed);
  if (majority) {
    const [index, count] = majority;
    clearVotes(room);
    revealCard(room, Number(index));
    room.lastVote = { index: Number(index), count };
    return true;
  }
  if (cast === total) {
    clearVotes(room);
    room.voteRetry = true;
    record(room, "No majority. Votes cleared.");
    return true;
  }
  return false;
}

module.exports = {
  MAX_PLAYERS, TEAM_NAMES, addPlayer, dealLobbyBoard, drawLobbyCard, editLobbyCard, endTurn, giveClue, movePlayer,
  newPlayer, newRoom, prepareRematch, resolveVotes, revealCard, startRound, viewRoom
};
