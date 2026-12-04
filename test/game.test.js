'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { io: ioc } = require('socket.io-client');
const { createServer } = require('../server/index');

const FAST = {
  questionTimeMs: 300, betweenMs: 20, introMs: 20, recapMs: 60, questionsPerRound: 3, duelQuestions: 3,
  etoileQuestionTimeMs: 200, etoileChooseMs: 50, etoileFeedbackMs: 20, etoileFinalMs: 100,
  etoileMaxQuestions: 6, disconnectGraceMs: 50, validationMs: 400, etoileValidateMs: 60,
};

const ANSWERS = ['Paris', '1789', 'Le cœur', 'Victor Hugo', 'Mars', '8'];

async function setup() {
  const { server, io } = createServer(FAST);
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;
  const close = () => new Promise((r) => { io.close(); server.close(r); });
  return { url, close };
}

function bot(url, name, { answer = true, onState } = {}) {
  const s = ioc(url, { transports: ['websocket'], forceNew: true });
  const b = { s, name, states: [], last: null, playerId: `bot-${name}-${Math.random().toString(36).slice(2, 10)}` };
  s.on('state', (st) => {
    b.states.push(st);
    b.last = st;
    if (onState) onState(st, b);
    if (!answer) return;
    const guess = () => ANSWERS[Math.floor(Math.random() * ANSWERS.length)];
    if (st.phase === 'question' && st.round.isParticipant && st.question.myAnswer === null) {
      setTimeout(() => s.emit('answer', { text: guess() }), Math.random() * 60);
    }
    if (st.phase === 'validation' && st.me.isHost && b.validatedRound !== st.validation.roundName) {
      b.validatedRound = st.validation.roundName;
      const a = st.validation.questions[0].answers[0];
      s.emit('validate', { qi: 0, playerId: a.playerId, ok: !a.correct }, (r) => { b.lastValidate = { ...r, playerId: a.playerId, ok: !a.correct }; });
      setTimeout(() => s.emit('continue'), 40);
    }
    if (st.phase === 'etoile' && st.me.isHost && st.etoile.sub === 'validate') s.emit('validate', { ok: Math.random() < 0.7 });
    if (st.phase === 'etoile' && st.etoile.isMaitre) {
      if (st.etoile.sub === 'question') s.emit('answer', { text: guess() });
      if (st.etoile.sub === 'choose') s.emit('etoile:pick', { cell: st.etoile.cells.findIndex((c) => !c.revealed) });
    }
  });
  b.emit = (ev, data) => new Promise((r) => s.emit(ev, data, r));
  return b;
}

const waitFor = (b, pred, ms = 15000) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const iv = setInterval(() => {
    if (b.last && pred(b.last)) { clearInterval(iv); resolve(b.last); }
    else if (Date.now() - t0 > ms) { clearInterval(iv); reject(new Error(`timeout (${b.last && b.last.phase})`)); }
  }, 10);
});

test('partie complète à 8 joueurs : manches, coup fatal, étoile, podium', async () => {
  const { url, close } = await setup();
  const bots = Array.from({ length: 8 }, (_, i) => bot(url, `J${i + 1}`));
  const res = await bots[0].emit('create', { name: 'J1', playerId: bots[0].playerId });
  assert.ok(res.ok);
  assert.match(res.code, /^[A-Z0-9]{4}$/);
  for (const b of bots.slice(1)) assert.ok((await b.emit('join', { code: res.code.toLowerCase(), name: b.name, playerId: b.playerId })).ok);
  await waitFor(bots[0], (s) => s.players.length === 8);
  const err = await bots[1].emit('start');
  assert.ok(err.error, 'un non-hôte ne peut pas lancer');
  await bots[0].emit('start');

  const final = await waitFor(bots[0], (s) => s.phase === 'podium', 30000);
  const all = bots.flatMap((b) => b.states);

  for (const st of all.filter((x) => x.phase === 'question')) {
    assert.strictEqual(st.question.reponse, undefined, 'pas de bonne réponse pendant la manche');
    assert.strictEqual(st.question.choix, undefined, 'pas de choix multiples');
    assert.strictEqual(st.recap, undefined);
    assert.ok(!('score' in st.question));
  }
  const recaps = [];
  for (const st of bots[0].states) if (st.phase === 'recap' && recaps[recaps.length - 1] !== st.recap.roundName) recaps.push(st.recap.roundName);
  // 8 → 5 → 3 → 2 : 3 manches éliminatoires puis le coup fatal
  assert.deepStrictEqual(recaps, ['Le Coup de Midi', 'Coup par coup · manche 2', 'Coup par coup · manche 3', 'Le Coup Fatal']);
  // la correction de l'hôte est visible en direct par un autre joueur et compte dans le récap
  const lv = bots[0].lastValidate;
  assert.strictEqual(lv.error, null);
  const seen = bots[5].states.filter((x) => x.phase === 'validation' && x.validation.roundName === 'Le Coup de Midi');
  assert.ok(seen.length >= 2, 'les joueurs voient la correction');
  const lastSeen = seen[seen.length - 1].validation.questions[0].answers.find((a) => a.playerId === lv.playerId);
  assert.strictEqual(lastSeen.correct, lv.ok);
  const firstRecap = bots[0].states.find((x) => x.phase === 'recap').recap;
  const row = firstRecap.rows.find((x) => x.id === lv.playerId);
  assert.strictEqual(row.answers[0].correct, lv.ok);
  assert.ok(firstRecap.rows.some((x) => x.answers.some((a) => typeof a.text === 'string')));
  assert.strictEqual(typeof firstRecap.questions[0].reponse, 'string');
  const denied = await bots[1].emit('validate', { qi: 0, playerId: lv.playerId, ok: true });
  assert.ok(denied.error, 'seul l\'hôte corrige');
  assert.strictEqual(firstRecap.eliminatedNames.length, 3);
  assert.strictEqual(firstRecap.rows.length, 8);
  assert.ok(all.some((x) => x.phase === 'etoile' && x.etoile.isMaitre));
  assert.ok(all.some((x) => x.phase === 'etoile' && !x.etoile.isMaitre), 'les spectateurs voient l\'étoile');
  assert.ok(all.filter((x) => x.phase === 'etoile' && x.etoile.sub !== 'end').every((x) => x.etoile.cells.every((c) => c.revealed || c.clue === undefined)), 'indices cachés non envoyés');
  assert.strictEqual(final.podium.ranking.length, 8);
  assert.strictEqual(final.podium.ranking[0].label, 'Maître de Midi');
  assert.strictEqual(final.podium.ranking[1].label, 'Finaliste');

  await bots[0].emit('restart');
  await waitFor(bots[3], (s) => s.phase === 'lobby' && s.players.every((p) => p.status === 'candidat'));
  bots.forEach((b) => b.s.close());
  await close();
});

test('2 joueurs : directement le coup fatal ; un déconnecté devient spectateur et l\'autre gagne', async () => {
  const { url, close } = await setup();
  const a = bot(url, 'Alice');
  const b = bot(url, 'Bob', { answer: false });
  const { code } = await a.emit('create', { name: 'Alice', playerId: a.playerId });
  await b.emit('join', { code, name: 'Bob', playerId: b.playerId });
  await waitFor(a, (s) => s.players.length === 2);
  await a.emit('start');
  const intro = await waitFor(a, (s) => s.phase === 'intro');
  assert.strictEqual(intro.round.type, 'duel');
  await waitFor(a, (s) => s.phase === 'question');
  b.s.close();
  const rc = await waitFor(a, (s) => s.phase === 'recap' || s.phase === 'etoile');
  if (rc.phase === 'recap') assert.strictEqual(rc.recap.maitre, 'Alice');
  const pod = await waitFor(a, (s) => s.phase === 'podium', 20000);
  assert.strictEqual(pod.podium.ranking[0].name, 'Alice');
  assert.match(pod.podium.ranking[1].label, /Déconnecté/);
  a.s.close();
  await close();
});

test('arrivée en cours de partie = spectateur ; reconnexion rapide conserve la place', async () => {
  const { url, close } = await setup();
  const bots = ['A', 'B', 'C'].map((n) => bot(url, n));
  const { code } = await bots[0].emit('create', { name: 'A', playerId: bots[0].playerId });
  for (const b of bots.slice(1)) await b.emit('join', { code, name: b.name, playerId: b.playerId });
  await waitFor(bots[0], (s) => s.players.length === 3);
  await bots[0].emit('start');
  await waitFor(bots[0], (s) => s.phase === 'question');
  const late = bot(url, 'Late', { answer: false });
  const r = await late.emit('join', { code, name: 'Late', playerId: late.playerId });
  assert.strictEqual(r.status, 'spectateur');
  const st = await waitFor(late, (s) => s.phase === 'question');
  assert.strictEqual(st.round.isParticipant, false);

  bots[2].s.close();
  const again = bot(url, 'C');
  again.playerId = bots[2].playerId;
  const rj = await again.emit('join', { code, playerId: again.playerId });
  assert.strictEqual(rj.status, 'candidat');
  [bots[0], bots[1], again, late].forEach((b) => b.s.close());
  await close();
});
