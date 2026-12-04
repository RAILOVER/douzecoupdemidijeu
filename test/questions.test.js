'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { QUESTIONS, ETOILES, eliminationCount, roundsNeeded, difficultyMix, matchesEtoile } = require('../server/game');

test('banque de questions : au moins 150 questions valides', () => {
  assert.ok(QUESTIONS.length >= 150);
  const ids = new Set();
  for (const q of QUESTIONS) {
    assert.ok(!ids.has(q.id), `id dupliqué ${q.id}`);
    ids.add(q.id);
    assert.ok(['facile', 'moyen', 'difficile'].includes(q.difficulte), q.id);
    assert.ok(q.categorie && q.question, q.id);
    assert.strictEqual(q.choix.length, 4, q.id);
    assert.strictEqual(new Set(q.choix).size, 4, q.id);
    assert.ok(Number.isInteger(q.reponse) && q.reponse >= 0 && q.reponse < 4, q.id);
  }
  for (const d of ['facile', 'moyen', 'difficile']) assert.ok(QUESTIONS.filter((q) => q.difficulte === d).length >= 40, d);
});

test('étoiles : 25 indices distincts chacune', () => {
  assert.ok(ETOILES.length >= 8);
  for (const e of ETOILES) {
    assert.strictEqual(e.indices.length, 25, e.reponse);
    assert.strictEqual(new Set(e.indices).size, 25, e.reponse);
  }
});

test('élimination du dernier tiers en gardant au moins 2 joueurs', () => {
  assert.strictEqual(eliminationCount(2), 0);
  assert.strictEqual(eliminationCount(3), 1);
  assert.strictEqual(eliminationCount(4), 2);
  assert.strictEqual(eliminationCount(9), 3);
  assert.strictEqual(eliminationCount(20), 7);
  for (let n = 2; n <= 60; n++) {
    let m = n;
    for (let r = 0; r < roundsNeeded(n); r++) m -= eliminationCount(m);
    assert.strictEqual(m, 2, `n=${n}`);
  }
  assert.strictEqual(roundsNeeded(2), 0);
  assert.strictEqual(roundsNeeded(3), 1);
  assert.strictEqual(roundsNeeded(20), 5);
});

test('difficulté croissante au fil des manches', () => {
  const score = (mix) => mix.reduce((s, d) => s + { facile: 0, moyen: 1, difficile: 2 }[d], 0);
  let prev = -1;
  for (const level of [0, 0.25, 0.5, 0.75, 1]) {
    const mix = difficultyMix(6, level);
    assert.strictEqual(mix.length, 6);
    assert.ok(score(mix) > prev);
    prev = score(mix);
  }
});

test('proposition de l\'étoile tolérante (accents, articles, petite faute)', () => {
  const e = ETOILES.find((x) => x.reponse === 'Victor Hugo');
  assert.ok(matchesEtoile('victor hugo', e));
  assert.ok(matchesEtoile('Hugo', e));
  assert.ok(matchesEtoile('Victor Hugot', e));
  assert.ok(!matchesEtoile('Zola', e));
  const t = ETOILES.find((x) => x.reponse === 'La tour Eiffel');
  assert.ok(matchesEtoile('la Tour Éiffel', t));
});

test('pré-correction des réponses écrites', () => {
  const { matchesAnswer } = require('../server/game');
  assert.ok(matchesAnswer('le coeur', 'Le cœur'));
  assert.ok(matchesAnswer('Leonard de vinci', 'Léonard de Vinci'));
  assert.ok(matchesAnswer('Hugo', 'Victor Hugo'));
  assert.ok(matchesAnswer('Canbera', 'Canberra'));
  assert.ok(matchesAnswer('90', '90 minutes'));
  assert.ok(matchesAnswer('17h15', '17 h 15'));
  assert.ok(matchesAnswer('300000', '300 000 km/s'));
  assert.ok(matchesAnswer('42.195', '42,195 km'));
  assert.ok(!matchesAnswer('1788', '1789'));
  assert.ok(!matchesAnswer('Madrid', 'Lisbonne'));
  assert.ok(!matchesAnswer('', 'Rome'));
});
