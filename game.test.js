const assert = require("node:assert/strict");
const test = require("node:test");
const {
  addPlayer, giveClue, newPlayer, newRoom, prepareRematch, resolveVotes, revealCard, startRound, viewRoom
} = require("./game");

function fixture() {
  const host = newPlayer("First", "secret-one", 0);
  const room = newRoom("ABCDE", host, "request");
  const emberGuide = addPlayer(room, "Second", "secret-two");
  const cedarGuesser = addPlayer(room, "Third", "secret-three");
  const emberGuesser = addPlayer(room, "Fourth", "secret-four");
  const connected = new Set(room.players.map(player => player.id));
  startRound(room, connected);
  return { room, host, emberGuide, cedarGuesser, emberGuesser, connected };
}

test("only guides receive the unrevealed key, and everyone sees vote counts", () => {
  const { room, host, emberGuide, cedarGuesser, emberGuesser, connected } = fixture();
  const index = room.board.findIndex(card => card.kind === "cedar");
  giveClue(room, "Connection", 2);
  room.votes[cedarGuesser.id] = index;

  for (const id of [null, cedarGuesser.id, emberGuesser.id]) {
    const view = viewRoom(room, id, connected);
    assert.ok(view.board.every(card => card.kind === null));
    assert.equal(JSON.stringify(view).includes("secret-"), false);
    assert.deepEqual(view.voting.counts, { [index]: 1 });
    assert.equal(view.voting.mine, id === cedarGuesser.id ? index : null);
  }
  for (const guide of [host, emberGuide]) {
    const view = viewRoom(room, guide.id, connected);
    assert.ok(view.board.every(card => card.kind));
    assert.deepEqual(view.voting.counts, { [index]: 1 });
  }

  assert.equal(resolveVotes(room, connected), true);
  const publicView = viewRoom(room, null, connected);
  assert.deepEqual(publicView.board.filter(card => card.kind), [room.board[index]]);
  assert.equal(room.clue.remaining, 1);
  assert.deepEqual(publicView.voting.counts, {});
  assert.deepEqual(publicView.lastVote, { index, count: 1 });
});

test("the black card grants the opposing team a reveal and can finish the game", () => {
  const { room, connected } = fixture();
  const emberWords = room.board.filter(card => card.kind === "ember");
  for (const card of emberWords.slice(1)) card.revealed = true;
  room.remaining[1] = 1;
  giveClue(room, "Connection", 2);
  revealCard(room, room.board.findIndex(card => card.kind === "black"));

  assert.equal(emberWords[0].revealed, true);
  assert.equal(room.remaining[1], 0);
  assert.equal(room.phase, "finished");
  assert.equal(room.winner, 1);
  assert.ok(viewRoom(room, null, connected).board.every(card => card.kind));
});

test("each 25-word board has eight cards per team, eight bystanders, and one black card", () => {
  const { room } = fixture();
  assert.equal(new Set(room.board.map(card => card.word)).size, 25);
  const counts = {};
  for (const { kind } of room.board) counts[kind] = (counts[kind] ?? 0) + 1;
  assert.deepEqual(counts, { cedar: 8, ember: 8, clear: 8, black: 1 });
});

test("a rematch alternates the opening team and draws 25 different words", () => {
  const { room, connected } = fixture();
  const initial = new Set(room.board.map(card => card.word));
  assert.equal(initial.size, 25);
  prepareRematch(room);
  assert.equal(room.phase, "lobby");
  assert.deepEqual(room.keyholders, []);
  startRound(room, connected);
  assert.equal(room.active, 1);
  assert.deepEqual(room.remaining, [8, 8]);
  assert.ok(room.board.every(card => !initial.has(card.word)));
});

test("a tied ballot clears the counts and keeps the same clue and guesses", () => {
  const { room, cedarGuesser, connected } = fixture();
  const additional = newPlayer("Other Cedar", "other", 0);
  room.players.push(additional);
  connected.add(additional.id);
  const first = room.board.findIndex(card => card.kind === "cedar");
  const second = room.board.findIndex(card => card.kind === "ember");
  giveClue(room, "Connection", 2);
  room.votes[cedarGuesser.id] = first;
  assert.equal(resolveVotes(room, connected), false);
  room.votes[additional.id] = second;
  assert.equal(resolveVotes(room, connected), true);
  assert.equal(room.voteRetry, true);
  assert.deepEqual(room.votes, {});
  assert.equal(room.clue.remaining, 2);
  assert.equal(room.board.some(card => card.revealed), false);
  assert.equal(room.lastVote, null);

  room.votes[cedarGuesser.id] = first;
  room.votes[additional.id] = first;
  assert.equal(resolveVotes(room, connected), true);
  assert.equal(room.board[first].revealed, true);
  assert.equal(room.clue.remaining, 1);
  assert.equal(room.voteRetry, false);
  assert.deepEqual(room.lastVote, { index: first, count: 2 });
});

test("a plurality of two out of four votes does not reveal a word", () => {
  const { room, cedarGuesser, connected } = fixture();
  const extra = [1, 2, 3].map(index => newPlayer(`Cedar ${index}`, `extra-${index}`, 0));
  for (const player of extra) {
    room.players.push(player);
    connected.add(player.id);
  }
  giveClue(room, "Connection", 2);
  room.votes = { [cedarGuesser.id]: 0, [extra[0].id]: 0, [extra[1].id]: 1, [extra[2].id]: 2 };
  assert.equal(resolveVotes(room, connected), true);
  assert.equal(room.voteRetry, true);
  assert.equal(room.board.some(card => card.revealed), false);
});

test("the lobby balances up to eight players per team and requires connected lineups", () => {
  const host = newPlayer("Host", "secret", 0);
  const room = newRoom("ABCDE", host, "request");
  for (let index = 1; index < 16; index++) addPlayer(room, `Player ${index}`, `secret-${index}`);
  assert.deepEqual([0, 1].map(team => room.players.filter(player => player.team === team).length), [8, 8]);
  assert.throws(() => addPlayer(room, "Overflow", "another-secret"), /All 16 player seats/);
  assert.throws(() => startRound(room, new Set(room.players.slice(0, 3).map(player => player.id))), /two connected players/);
  startRound(room, new Set(room.players.slice(0, 4).map(player => player.id)));
  assert.equal(room.phase, "clue");
});
