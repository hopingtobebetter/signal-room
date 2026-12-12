const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomInt } = require("node:crypto");
const {
  TEAM_NAMES, addPlayer, dealLobbyBoard, drawLobbyCard, editLobbyCard, endTurn, giveClue, movePlayer,
  newPlayer, newRoom, prepareRematch, resolveVotes, startRound, viewRoom
} = require("./game");

const CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const ROOM_CODE = /^[2-9A-HJ-NP-Z]{5}$/;
const TOKEN = /^[a-f0-9]{64}$/;
const REQUEST_ID = /^[a-f0-9]{32}$/;
const CLUE = /^[\p{L}\p{M}]+(?:[’'-][\p{L}\p{M}]+)*$/u;
const STORAGE_ERROR = "The server couldn’t save that change. Try again.";

function playerName(value) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > 24 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new Error("Enter a name of 1–24 characters.");
  }
  return name;
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function roomStorage(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const rooms = new Map();
  const reserved = new Set();

  function save(room) {
    const file = path.join(directory, `${room.code}.json`);
    const temporary = `${file}.tmp`;
    try {
      const fd = fs.openSync(temporary, "w", 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(room));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temporary, file);
    } catch (error) {
      console.error(`Could not save Signal Room ${room.code}:`, error.message);
      throw new Error(STORAGE_ERROR);
    }
    reserved.add(room.code);
    rooms.set(room.code, room);
  }

  for (const file of fs.readdirSync(directory)) {
    if (!file.endsWith(".json")) continue;
    const code = file.slice(0, -5);
    if (!ROOM_CODE.test(code)) continue;
    reserved.add(code);
    try {
      const room = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
      if (room.code !== code || !Array.isArray(room.players) || !Array.isArray(room.board)) {
        throw new Error("Invalid room data");
      }
      rooms.set(code, room);
      if (room.phase === "lobby" && room.board.length === 0) {
        dealLobbyBoard(room);
        try { save(room); } catch { /* The lobby remains available in memory. */ }
      }
    } catch (error) {
      console.error(`Could not load Signal Room ${code}:`, error.message);
    }
  }

  return {
    rooms,
    createCode() {
      let code;
      do {
        code = Array.from({ length: 5 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("");
      } while (reserved.has(code));
      return code;
    },
    save
  };
}

function applyAction(room, player, data, connected) {
  const host = room.hostId === player.id;
  const guide = room.guides[room.active] === player.id;
  const field = player.team === room.active && !room.keyholders.includes(player.id);
  const gameplay = room.phase === "clue" || room.phase === "guess";
  const target = room.players.find(member => member.id === data.playerId);
  requireCondition(data.round === room.round, "The room has moved to a new game.");

  switch (data.action) {
    case "team": {
      requireCondition(room.phase === "lobby" && (host || target?.id === player.id), "Only the host can move other players before play.");
      requireCondition(target && (data.team === 0 || data.team === 1), "Choose a player and team.");
      return movePlayer(room, target, data.team);
    }
    case "guide": {
      requireCondition(room.phase === "lobby" && (host || target?.id === player.id), "Only the host can change another player’s role.");
      requireCondition(target && connected.has(target.id), "Choose a connected player.");
      const team = target.team;
      const previous = room.guides[team];
      requireCondition(host || !previous || previous === target.id, "Your team already has a guide.");
      room.guides[team] = previous === target.id ? null : target.id;
      return true;
    }
    case "remove": {
      requireCondition(room.phase === "lobby" && host && target && target.id !== player.id, "The host can remove other players in the lobby.");
      room.players = room.players.filter(member => member.id !== target.id);
      if (room.guides[target.team] === target.id) room.guides[target.team] = null;
      return true;
    }
    case "leave": {
      requireCondition(room.phase === "lobby", "Seats are kept until the game ends.");
      room.players = room.players.filter(member => member.id !== player.id);
      if (room.guides[player.team] === player.id) room.guides[player.team] = null;
      if (host) room.hostId = (room.players.find(member => connected.has(member.id)) ?? room.players[0])?.id ?? null;
      return true;
    }
    case "claim-host": {
      requireCondition(!connected.has(room.hostId), "The host is connected.");
      room.hostId = player.id;
      return true;
    }
    case "start": {
      requireCondition(host && room.phase === "lobby", "Only the host can start a game from the lobby.");
      requireCondition(data.move === room.move, "The board changed. Review it and start again.");
      startRound(room, connected);
      break;
    }
    case "board-deal": {
      requireCondition(room.phase === "lobby", "The board is locked once the game starts.");
      requireCondition(data.move === room.move, "The board changed. Review it before dealing again.");
      dealLobbyBoard(room);
      break;
    }
    case "board-edit":
    case "board-draw": {
      requireCondition(room.phase === "lobby", "The board is locked once the game starts.");
      const changed = data.action === "board-edit"
        ? editLobbyCard(room, data.index, data.expectedWord, data.word)
        : drawLobbyCard(room, data.index, data.expectedWord);
      if (!changed) return false;
      break;
    }
    case "rematch": {
      requireCondition(host && room.phase === "finished", "The host can open the next lobby when the game ends.");
      prepareRematch(room);
      break;
    }
    case "clue": {
      requireCondition(room.phase === "clue" && guide && data.move === room.move, "It’s no longer your turn to give a clue.");
      const word = typeof data.word === "string" ? data.word.trim() : "";
      requireCondition(word.length <= 24 && CLUE.test(word), "Enter one word, using up to 24 letters.");
      giveClue(room, word, data.limit);
      break;
    }
    case "vote": {
      requireCondition(room.phase === "guess" && field && data.move === room.move, "That vote has closed. Check the board before voting again.");
      requireCondition(Number.isInteger(data.index) && room.board[data.index] && !room.board[data.index].revealed, "Choose an unrevealed word.");
      const previous = room.votes[player.id];
      requireCondition(previous === undefined || previous === data.index, "You’ve already locked a vote.");
      room.votes[player.id] = data.index;
      room.voteRetry = false;
      room.lastVote = null;
      if (!resolveVotes(room, connected)) return previous === undefined;
      room.move++;
      return true;
    }
    case "pass": {
      requireCondition(room.phase === "guess" && field && data.move === room.move, "It’s no longer your turn to pass.");
      requireCondition(!Object.keys(room.votes).length, "Wait for this vote to finish before passing.");
      endTurn(room, `Team ${TEAM_NAMES[room.active]} passed.`);
      break;
    }
    case "replace": {
      requireCondition(gameplay && host && data.move === room.move, "Only the host can replace a guide during play.");
      const team = target?.team;
      const eligible = room.players.filter(member => member.team === team && connected.has(member.id) && !room.keyholders.includes(member.id));
      requireCondition(
        eligible.length >= 2 && eligible.some(member => member.id === target.id) && !connected.has(room.guides[team]),
        "Choose a connected teammate from a team with an offline guide and at least two connected field players."
      );
      room.guides[team] = target.id;
      room.keyholders.push(target.id);
      delete room.votes[target.id];
      resolveVotes(room, connected);
      break;
    }
    case "skip": {
      const plays = room.phase === "clue" ? connected.has(room.guides[room.active]) :
        room.players.some(member => member.team === room.active && connected.has(member.id) && !room.keyholders.includes(member.id));
      requireCondition(gameplay && host && !plays && data.move === room.move, "The active team has a connected player who can take this action.");
      endTurn(room, `Team ${TEAM_NAMES[room.active]} skipped while a role was offline.`);
      break;
    }
    default:
      throw new Error("That action isn’t available.");
  }
  room.move++;
  return true;
}

function registerSignal(app, io, directory) {
  const index = path.join(__dirname, "public", "index.html");
  app.get(["/", "/screen"], (_request, response) => response.sendFile(index));
  const namespace = io.of("/signal-room");
  const storage = roomStorage(directory);

  function clients(code) {
    const ids = namespace.adapter.rooms.get(code) ?? [];
    return Array.from(ids, id => namespace.sockets.get(id)).filter(Boolean);
  }

  function connectedPlayers(code) {
    return new Set(clients(code).map(socket => socket.data.playerId).filter(Boolean));
  }

  function broadcast(code) {
    const room = storage.rooms.get(code);
    if (!room) return;
    const connected = connectedPlayers(code);
    for (const socket of clients(code)) {
      socket.emit("room:state", viewRoom(room, socket.data.playerId, connected));
    }
  }

  function subscribe(socket, room, player) {
    const previous = socket.data.code;
    if (previous && previous !== room?.code) socket.leave(previous);
    socket.data.code = room?.code;
    socket.data.playerId = player?.id;
    if (room) socket.join(room.code);
    if (previous && previous !== room?.code) broadcast(previous);
  }

  function findRoom(code) {
    const room = typeof code === "string" && ROOM_CODE.test(code) && storage.rooms.get(code);
    requireCondition(room, "That room code wasn’t found.");
    return room;
  }

  function reply(ack, room, socket) {
    ack({ ok: true, state: viewRoom(room, socket.data.playerId, connectedPlayers(room.code)) });
    broadcast(room.code);
  }

  namespace.on("connection", socket => {
    const { token } = socket.handshake.auth;
    const tokenHash = typeof token === "string" && TOKEN.test(token)
      ? createHash("sha256").update(token).digest("hex") : null;

    function handle(event, action) {
      socket.on(event, (body, ack) => {
        if (typeof ack !== "function") return;
        try {
          action(body && typeof body === "object" ? body : {}, ack);
        } catch (error) {
          ack({ ok: false, error: error.message });
        }
      });
    }

    handle("room:subscribe", ({ code, watch }, ack) => {
      if (!code) {
        subscribe(socket, null);
        return ack({ ok: true });
      }
      let room;
      try {
        room = findRoom(code);
      } catch (error) {
        subscribe(socket, null);
        throw error;
      }
      const player = watch === true ? null : room.players.find(member => member.tokenHash === tokenHash);
      const previousPlayer = socket.data.playerId;
      subscribe(socket, room, player);
      if (!player && !previousPlayer) return ack({ ok: true, state: viewRoom(room, null, connectedPlayers(code)) });
      reply(ack, room, socket);
    });

    handle("room:create", ({ name, requestId }, ack) => {
      requireCondition(tokenHash && typeof requestId === "string" && REQUEST_ID.test(requestId), "Refresh this page and try again.");
      let room = [...storage.rooms.values()].find(candidate =>
        candidate.requestId === requestId && candidate.players.some(player => player.tokenHash === tokenHash));
      if (!room) {
        room = newRoom(storage.createCode(), newPlayer(playerName(name), tokenHash, 0), requestId);
        storage.save(room);
      }
      subscribe(socket, room, room.players.find(member => member.tokenHash === tokenHash));
      reply(ack, room, socket);
    });

    handle("room:join", ({ code, name }, ack) => {
      requireCondition(tokenHash, "Refresh this page and try again.");
      let room = findRoom(code);
      let player = room.players.find(member => member.tokenHash === tokenHash);
      if (!player) {
        room = structuredClone(room);
        player = addPlayer(room, playerName(name), tokenHash);
        if (!room.hostId) room.hostId = player.id;
        storage.save(room);
      }
      subscribe(socket, room, player);
      reply(ack, room, socket);
    });

    handle("room:action", (data, ack) => {
      const room = findRoom(data.code);
      const playerId = socket.data.code === room.code ? socket.data.playerId : null;
      requireCondition(playerId && room.players.some(player => player.id === playerId), "Join this room to play.");
      const next = structuredClone(room);
      const player = next.players.find(member => member.id === playerId);
      const changed = applyAction(next, player, data, connectedPlayers(room.code));
      if (changed) storage.save(next);
      ack({ ok: true });
      if (changed) broadcast(room.code);
    });

    socket.on("disconnect", () => {
      if (socket.data.playerId) broadcast(socket.data.code);
    });
  });
}

module.exports = { registerSignal };
