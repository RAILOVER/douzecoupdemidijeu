'use strict';

const QUESTIONS = require('./questions.json');
const ETOILES = require('./etoiles.json');

const DEFAULTS = {
  questionTimeMs: 20000,
  betweenMs: 1500,
  introMs: 4000,
  recapMs: 45000,
  validationMs: 300000,
  etoileValidateMs: 20000,
  maxAnswerLength: 60,
  questionsPerRound: 6,
  duelQuestions: 6,
  etoileQuestionTimeMs: 20000,
  etoileChooseMs: 12000,
  etoileFeedbackMs: 2500,
  etoileFinalMs: 30000,
  etoileMaxQuestions: 20,
  etoileAttempts: 3,
  disconnectGraceMs: 10000,
  maxNameLength: 16,
};

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DIFFS = ['facile', 'moyen', 'difficile'];

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function eliminationCount(n) {
  if (n <= 2) return 0;
  return Math.min(n - 2, Math.ceil(n / 3));
}

function roundsNeeded(n) {
  let r = 0;
  while (n > 2) {
    n -= eliminationCount(n);
    r++;
  }
  return r;
}

// Répartition facile/moyen/difficile d'une manche selon sa progression (0 → 1).
function difficultyMix(count, level) {
  const nd = Math.round(count * Math.max(0, 2 * level - 1));
  const nf = Math.round(count * Math.max(0, 1 - 2 * level));
  const nm = count - nd - nf;
  return [...Array(nf).fill('facile'), ...Array(nm).fill('moyen'), ...Array(nd).fill('difficile')];
}

function normalize(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^(le|la|les|l|un|une|des) /, '')
    .trim();
}

function levenshtein(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

function matchesEtoile(guess, etoile) {
  const g = normalize(guess);
  if (!g) return false;
  return [etoile.reponse, ...etoile.alias].some((cand) => {
    const c = normalize(cand);
    return g === c || levenshtein(g, c) <= Math.floor(c.length / 7);
  });
}

function numbersIn(s) {
  return (String(s || '').replace(/(\d)[\s\u00a0\u202f](?=\d{3}\b)/g, '$1').match(/\d+(?:[.,]\d+)?/g) || [])
    .map((n) => Number(n.replace(',', '.')));
}

// Pré-correction automatique d'une réponse écrite ; l'hôte a toujours le dernier mot.
function matchesAnswer(text, expected) {
  const g = normalize(text);
  const c = normalize(expected);
  if (!g || !c) return false;
  const nc = numbersIn(expected);
  if (nc.length) {
    const ng = numbersIn(text);
    return ng.length === nc.length && ng.every((n, i) => n === nc[i]);
  }
  if (g === c || levenshtein(g, c) <= Math.floor(c.length / 6)) return true;
  const last = c.split(' ').pop();
  return c.includes(' ') && last.length >= 4 && levenshtein(g, last) <= Math.floor(last.length / 6);
}

function cleanName(name, max) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

class Room {
  constructor(code, emit, cfg = {}) {
    this.code = code;
    this.emit = emit; // (socketId, event, payload)
    this.cfg = { ...DEFAULTS, ...cfg };
    this.players = new Map();
    this.hostId = null;
    this.timer = null;
    this.lastActivity = Date.now();
    this.resetGame();
  }

  // ---------- Joueurs ----------

  addPlayer(id, name, socketId) {
    let p = this.players.get(id);
    if (p) {
      p.socketId = socketId;
      p.connected = true;
      clearTimeout(p.graceTimer);
      p.graceTimer = null;
      if (name) p.name = this.uniqueName(cleanName(name, this.cfg.maxNameLength), id);
    } else {
      const inGame = this.phase !== 'lobby';
      p = {
        id,
        name: this.uniqueName(cleanName(name, this.cfg.maxNameLength) || 'Joueur', id),
        socketId,
        connected: true,
        status: inGame ? 'spectateur' : 'candidat',
        late: inGame,
        out: null,
        graceTimer: null,
      };
      this.players.set(id, p);
    }
    if (!this.hostId || !this.players.get(this.hostId)?.connected) this.hostId = id;
    this.touch();
    this.broadcast();
    return p;
  }

  uniqueName(name, id) {
    const taken = new Set([...this.players.values()].filter((p) => p.id !== id).map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) {
      const n = `${name.slice(0, this.cfg.maxNameLength - 2)} ${i}`;
      if (!taken.has(n.toLowerCase())) return n;
    }
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    if (this.phase === 'lobby' || this.phase === 'podium' || p.status !== 'candidat') {
      if (this.phase === 'lobby') this.players.delete(id);
      else p.connected = false;
    } else {
      this.markOut(p, 'deconnecte');
    }
    this.afterLeave();
  }

  disconnect(socketId) {
    const p = [...this.players.values()].find((x) => x.socketId === socketId);
    if (!p) return;
    p.connected = false;
    p.socketId = null;
    this.touch();
    if (this.phase === 'lobby') {
      this.players.delete(p.id);
    } else if (p.status === 'candidat' && this.phase !== 'podium') {
      p.graceTimer = setTimeout(() => {
        p.graceTimer = null;
        if (!p.connected && p.status === 'candidat') {
          this.markOut(p, 'deconnecte');
          this.afterLeave();
        }
      }, this.cfg.disconnectGraceMs);
    }
    this.afterLeave();
  }

  afterLeave() {
    if (!this.players.get(this.hostId)?.connected) {
      const next = [...this.players.values()].find((x) => x.connected);
      this.hostId = next ? next.id : null;
    }
    this.checkContinuation();
    this.broadcast();
  }

  connectedCount() {
    return [...this.players.values()].filter((p) => p.connected).length;
  }

  candidates() {
    return [...this.players.values()].filter((p) => p.status === 'candidat');
  }

  markOut(p, reason, rank = null) {
    if (p.status !== 'candidat') return;
    p.status = 'spectateur';
    p.out = { reason, round: this.round ? this.round.name : null, rank };
    this.outOrder.push(p.id);
  }

  touch() {
    this.lastActivity = Date.now();
  }

  // ---------- Déroulement ----------

  resetGame() {
    clearTimeout(this.timer);
    this.phase = 'lobby';
    this.round = null;
    this.roundCount = 0;
    this.eliminationRoundsDone = 0;
    this.q = null;
    this.recap = null;
    this.etoile = null;
    this.podium = null;
    this.maitreId = null;
    this.endsAt = null;
    this.outOrder = [];
    this.used = new Set();
    for (const [id, p] of this.players) {
      if (!p.connected) {
        clearTimeout(p.graceTimer);
        this.players.delete(id);
        continue;
      }
      p.status = 'candidat';
      p.late = false;
      p.out = null;
    }
  }

  schedule(ms, fn) {
    clearTimeout(this.timer);
    this.endsAt = Date.now() + ms;
    this.durationMs = ms;
    this.timer = setTimeout(fn, ms);
  }

  start(byId) {
    if (byId !== this.hostId || this.phase !== 'lobby') return 'Seul l\'hôte peut lancer la partie.';
    if (this.candidates().length < 2) return 'Il faut au moins 2 joueurs.';
    this.startRound();
    return null;
  }

  pickQuestion(difficulte) {
    let pool = QUESTIONS.filter((q) => q.difficulte === difficulte && !this.used.has(q.id));
    if (!pool.length) pool = QUESTIONS.filter((q) => !this.used.has(q.id));
    if (!pool.length) {
      this.used.clear();
      pool = QUESTIONS.filter((q) => q.difficulte === difficulte);
    }
    const q = pool[Math.floor(Math.random() * pool.length)];
    this.used.add(q.id);
    return { id: q.id, categorie: q.categorie, difficulte: q.difficulte, question: q.question, reponse: q.choix[q.reponse] };
  }

  startRound() {
    const cands = this.candidates();
    if (cands.length <= 1) return this.crownMaitre(cands[0], true);
    const duel = cands.length === 2;
    let questions;
    let name;
    if (duel) {
      name = 'Le Coup Fatal';
      questions = Array.from({ length: this.cfg.duelQuestions }, () => this.pickQuestion('difficile'));
    } else {
      const k = this.eliminationRoundsDone;
      const total = k + roundsNeeded(cands.length);
      const level = total <= 1 ? 0.5 : k / (total - 1);
      name = k === 0 ? 'Le Coup de Midi' : `Coup par coup · manche ${k + 1}`;
      questions = difficultyMix(this.cfg.questionsPerRound, level).map((d) => this.pickQuestion(d));
    }
    this.roundCount++;
    this.round = {
      number: this.roundCount,
      type: duel ? 'duel' : 'elimination',
      name,
      estimatedTotal: duel ? null : this.eliminationRoundsDone + roundsNeeded(cands.length),
      eliminations: duel ? 1 : eliminationCount(cands.length),
      participants: cands.map((p) => p.id),
      questions,
      qi: -1,
      results: Object.fromEntries(cands.map((p) => [p.id, []])),
    };
    this.phase = 'intro';
    this.schedule(this.cfg.introMs, () => this.askQuestion());
    this.broadcast();
  }

  askQuestion() {
    const r = this.round;
    r.qi++;
    this.q = { answers: new Map(), drafts: new Map(), startedAt: Date.now() };
    this.phase = 'question';
    this.schedule(this.cfg.questionTimeMs, () => this.endQuestion());
    this.broadcast();
  }

  answering() {
    return this.round.participants.filter((id) => this.players.get(id)?.status === 'candidat');
  }

  answer(playerId, rawText) {
    if (this.phase === 'etoile') return this.etoileAnswer(playerId, rawText);
    if (this.phase !== 'question' || !this.q) return;
    if (!this.answering().includes(playerId) || this.q.answers.has(playerId)) return;
    const text = cleanName(rawText, this.cfg.maxAnswerLength);
    if (!text) return;
    this.q.answers.set(playerId, { text, time: Date.now() - this.q.startedAt });
    this.touch();
    if (this.answering().every((id) => this.q.answers.has(id))) this.endQuestion();
    else this.broadcast();
  }

  // Brouillon envoyé pendant la frappe : retenu si le temps s'écoule avant l'envoi.
  draft(playerId, rawText) {
    const text = cleanName(rawText, this.cfg.maxAnswerLength);
    if (this.phase === 'question' && this.q && this.answering().includes(playerId)) this.q.drafts.set(playerId, text);
    else if (this.phase === 'etoile' && this.etoile?.sub === 'question' && playerId === this.maitreId) this.etoile.draft = text;
  }

  endQuestion() {
    if (this.phase !== 'question') return;
    const r = this.round;
    const question = r.questions[r.qi];
    for (const id of r.participants) {
      const a = this.q.answers.get(id);
      const text = a ? a.text : this.q.drafts.get(id) || null;
      const auto = !!text && matchesAnswer(text, question.reponse);
      r.results[id].push({
        text,
        auto,
        correct: auto,
        time: a ? Math.min(a.time, this.cfg.questionTimeMs) : this.cfg.questionTimeMs,
      });
    }
    this.q = null;
    if (r.qi + 1 < r.questions.length) {
      this.phase = 'between';
      this.schedule(this.cfg.betweenMs, () => this.askQuestion());
    } else {
      this.phase = 'validation';
      this.schedule(this.cfg.validationMs, () => this.endRound());
    }
    this.broadcast();
  }

  // ---------- Correction par l'hôte ----------

  validate(byId, data) {
    if (byId !== this.hostId) return 'Seul l\'hôte corrige.';
    if (this.phase === 'etoile') return this.etoileJudge(byId, !!data.ok);
    if (this.phase !== 'validation') return 'Rien à corriger.';
    const res = this.round.results[data.playerId];
    const a = res && res[data.qi];
    if (!a) return 'Réponse introuvable.';
    a.correct = !!data.ok;
    this.touch();
    this.broadcast();
    return null;
  }

  validationView() {
    const r = this.round;
    return {
      roundName: r.name,
      type: r.type,
      questions: r.questions.map((q, qi) => ({
        question: q.question,
        reponse: q.reponse,
        categorie: q.categorie,
        answers: r.participants.map((id) => {
          const a = r.results[id][qi];
          return { playerId: id, name: this.players.get(id)?.name || '?', text: a.text, auto: a.auto, correct: a.correct };
        }),
      })),
      scores: this.rankRound().map((x) => ({ id: x.id, name: this.players.get(x.id)?.name || '?', score: x.score, out: this.players.get(x.id)?.status !== 'candidat' })),
    };
  }

  rankRound() {
    const r = this.round;
    return r.participants
      .map((id) => {
        const res = r.results[id];
        const score = res.filter((x) => x.correct).length;
        const avgTime = res.length ? res.reduce((s, x) => s + x.time, 0) / res.length : Infinity;
        return { id, score, avgTime, answers: res };
      })
      .sort((a, b) => {
        const pa = this.players.get(a.id);
        const pb = this.players.get(b.id);
        const ca = pa?.status === 'candidat' ? 0 : 1;
        const cb = pb?.status === 'candidat' ? 0 : 1;
        return ca - cb || b.score - a.score || a.avgTime - b.avgTime;
      });
  }

  endRound() {
    const r = this.round;
    const ranking = this.rankRound();
    const still = ranking.filter((x) => this.players.get(x.id)?.status === 'candidat');
    const n = still.length;
    const eliminated = [];
    if (r.type === 'duel') {
      if (n === 2) eliminated.push(still[1].id);
    } else {
      const e = eliminationCount(n);
      for (let i = n - 1; i >= n - e; i--) eliminated.push(still[i].id);
      this.eliminationRoundsDone++;
    }
    still.forEach((x, i) => {
      if (eliminated.includes(x.id)) this.markOut(this.players.get(x.id), r.type === 'duel' ? 'finaliste' : 'elimine', i + 1);
    });
    const remaining = this.candidates();
    if (r.type === 'duel' && remaining.length === 1) this.maitreId = remaining[0].id;

    this.recap = {
      roundName: r.name,
      type: r.type,
      questions: r.questions.map((q) => ({ question: q.question, reponse: q.reponse, categorie: q.categorie, difficulte: q.difficulte })),
      rows: ranking.map((x, i) => {
        const p = this.players.get(x.id);
        return {
          id: x.id,
          name: p ? p.name : '?',
          rank: i + 1,
          score: x.score,
          avgTime: Math.round(x.avgTime / 100) / 10,
          answers: x.answers.map((a) => ({ text: a.text, correct: a.correct })),
          status: eliminated.includes(x.id) ? 'elimine' : p?.status === 'candidat' ? 'qualifie' : 'deconnecte',
        };
      }),
      eliminatedNames: eliminated.map((id) => this.players.get(id)?.name),
      next: this.nextLabel(),
      maitre: this.maitreId ? this.players.get(this.maitreId)?.name : null,
    };
    this.phase = 'recap';
    this.schedule(this.cfg.recapMs, () => this.continueAfterRecap());
    this.broadcast();
  }

  nextLabel() {
    const n = this.candidates().length;
    if (this.maitreId || n <= 1) return 'L\'Étoile Mystérieuse';
    if (n === 2) return 'Le Coup Fatal';
    return `Coup par coup · manche ${this.eliminationRoundsDone + 1}`;
  }

  continue(byId) {
    if (byId !== this.hostId) return;
    if (this.phase === 'validation') this.endRound();
    else if (this.phase === 'recap') this.continueAfterRecap();
    else if (this.phase === 'etoile' && this.etoile?.sub === 'end') this.toPodium();
  }

  continueAfterRecap() {
    if (this.phase !== 'recap') return;
    this.recap = null;
    if (this.maitreId) return this.startEtoile();
    this.startRound();
  }

  crownMaitre(p, forfeit) {
    clearTimeout(this.timer);
    if (!p) return this.toPodium();
    this.maitreId = p.id;
    this.recap = {
      roundName: this.round ? this.round.name : 'Partie',
      type: 'forfait',
      questions: [],
      rows: [],
      eliminatedNames: [],
      next: 'L\'Étoile Mystérieuse',
      maitre: p.name,
      forfeit: !!forfeit,
    };
    this.phase = 'recap';
    this.schedule(this.cfg.recapMs, () => this.continueAfterRecap());
    this.broadcast();
  }

  checkContinuation() {
    if (['intro', 'question', 'between'].includes(this.phase)) {
      const cands = this.candidates();
      if (cands.length <= 1) return this.crownMaitre(cands[0], true);
      if (this.phase === 'question' && this.answering().every((id) => this.q.answers.has(id))) this.endQuestion();
    } else if (this.phase === 'recap' && !this.maitreId && this.candidates().length <= 1) {
      this.crownMaitre(this.candidates()[0], true);
    } else if (this.phase === 'etoile' && this.etoile && this.etoile.sub !== 'end') {
      const m = this.players.get(this.maitreId);
      if (!m || m.status !== 'candidat') this.endEtoile('abandon');
    }
  }

  // ---------- Étoile Mystérieuse ----------

  startEtoile() {
    const m = this.players.get(this.maitreId);
    if (!m || m.status !== 'candidat') return this.toPodium();
    const item = ETOILES[Math.floor(Math.random() * ETOILES.length)];
    this.etoile = {
      item,
      cells: shuffle(item.indices).map((clue) => ({ clue, revealed: false })),
      asked: 0,
      correct: 0,
      attemptsLeft: this.cfg.etoileAttempts,
      sub: 'intro',
      question: null,
      answer: null,
      lastResult: null,
      proposals: [],
      result: null,
    };
    this.phase = 'etoile';
    this.schedule(this.cfg.introMs, () => this.etoileNext());
    this.broadcast();
  }

  etoileNext() {
    const e = this.etoile;
    e.answer = null;
    const hidden = e.cells.some((c) => !c.revealed);
    if (e.asked >= this.cfg.etoileMaxQuestions || !hidden) {
      e.sub = 'final';
      e.question = null;
      this.schedule(this.cfg.etoileFinalMs, () => this.endEtoile('echec'));
      return this.broadcast();
    }
    e.asked++;
    e.question = this.pickQuestion(e.asked % 3 === 0 ? 'difficile' : 'moyen');
    e.questionStartedAt = Date.now();
    e.sub = 'question';
    this.schedule(this.cfg.etoileQuestionTimeMs, () => this.etoileResolve(null));
    this.broadcast();
  }

  etoileAnswer(playerId, rawText) {
    const e = this.etoile;
    if (!e || e.sub !== 'question' || playerId !== this.maitreId) return;
    const text = cleanName(rawText, this.cfg.maxAnswerLength);
    if (text) this.etoileResolve(text);
  }

  etoileResolve(text) {
    const e = this.etoile;
    if (e.sub !== 'question') return;
    const given = text || e.draft || null;
    e.draft = null;
    if (!given) {
      e.answer = { text: null, correct: false, reponse: e.question.reponse };
      return this.etoileApply(false, 'temps');
    }
    const auto = matchesAnswer(given, e.question.reponse);
    e.answer = { text: given, auto, correct: auto, reponse: e.question.reponse };
    e.sub = 'validate';
    this.schedule(this.cfg.etoileValidateMs, () => this.etoileJudge(this.hostId, e.answer.auto));
    this.touch();
    this.broadcast();
  }

  etoileJudge(byId, ok) {
    const e = this.etoile;
    if (!e || e.sub !== 'validate' || byId !== this.hostId) return 'Rien à valider.';
    e.answer.correct = ok;
    this.etoileApply(ok, ok ? 'correct' : 'faux');
    return null;
  }

  etoileApply(correct, result) {
    const e = this.etoile;
    e.lastResult = result;
    this.touch();
    if (correct) {
      e.correct++;
      e.sub = 'choose';
      this.schedule(this.cfg.etoileChooseMs, () => this.etoilePick(this.maitreId, null));
    } else {
      e.sub = 'feedback';
      this.schedule(this.cfg.etoileFeedbackMs, () => this.etoileNext());
    }
    this.broadcast();
  }

  etoilePick(playerId, cell) {
    const e = this.etoile;
    if (!e || e.sub !== 'choose' || playerId !== this.maitreId) return;
    const hidden = e.cells.map((c, i) => (c.revealed ? -1 : i)).filter((i) => i >= 0);
    if (!hidden.length) return this.etoileNext();
    const idx = hidden.includes(cell) ? cell : hidden[Math.floor(Math.random() * hidden.length)];
    e.cells[idx].revealed = true;
    e.lastRevealed = idx;
    e.sub = 'feedback';
    this.schedule(this.cfg.betweenMs, () => this.etoileNext());
    this.broadcast();
  }

  etoilePropose(playerId, text) {
    const e = this.etoile;
    if (!e || playerId !== this.maitreId || !['question', 'validate', 'choose', 'feedback', 'final'].includes(e.sub)) return;
    const guess = cleanName(text, 60);
    if (!guess) return;
    const ok = matchesEtoile(guess, e.item);
    e.proposals.push({ text: guess, correct: ok });
    this.touch();
    if (ok) return this.endEtoile('trouve');
    e.attemptsLeft--;
    if (e.attemptsLeft <= 0) return this.endEtoile('echec');
    this.broadcast();
  }

  endEtoile(result) {
    const e = this.etoile;
    e.result = result;
    e.sub = 'end';
    e.question = null;
    this.schedule(this.cfg.recapMs, () => this.toPodium());
    this.broadcast();
  }

  toPodium() {
    clearTimeout(this.timer);
    this.endsAt = null;
    const order = [];
    if (this.maitreId) order.push(this.maitreId);
    order.push(...this.outOrder.slice().reverse().filter((id) => id !== this.maitreId));
    const roles = { finaliste: 'Finaliste', elimine: 'Éliminé(e)', deconnecte: 'Déconnecté(e)' };
    this.podium = {
      ranking: order
        .map((id) => this.players.get(id))
        .filter(Boolean)
        .map((p, i) => ({
          rank: i + 1,
          name: p.name,
          label: p.id === this.maitreId ? 'Maître de Midi' : `${roles[p.out?.reason] || ''}${p.out?.round && p.out.reason !== 'finaliste' ? ` · ${p.out.round}` : ''}`,
        })),
      etoile: this.etoile
        ? {
            result: this.etoile.result,
            reponse: this.etoile.item.reponse,
            revealed: this.etoile.cells.filter((c) => c.revealed).length,
          }
        : null,
      maitre: this.maitreId ? this.players.get(this.maitreId)?.name : null,
    };
    this.phase = 'podium';
    for (const p of this.players.values()) clearTimeout(p.graceTimer);
    this.broadcast();
  }

  restart(byId) {
    if (byId !== this.hostId || this.phase !== 'podium') return;
    this.resetGame();
    this.broadcast();
  }

  // ---------- Vue envoyée aux clients ----------

  viewFor(p) {
    const players = [...this.players.values()].map((x) => ({
      id: x.id,
      name: x.name,
      connected: x.connected,
      status: x.status,
      out: x.out ? x.out.reason : null,
      isHost: x.id === this.hostId,
      isMaitre: x.id === this.maitreId,
    }));
    const view = {
      code: this.code,
      phase: this.phase,
      serverNow: Date.now(),
      endsAt: this.endsAt,
      durationMs: this.durationMs || 0,
      me: { id: p.id, name: p.name, status: p.status, isHost: p.id === this.hostId, late: p.late },
      hostId: this.hostId,
      players,
      cfg: { questionTimeMs: this.cfg.questionTimeMs, etoileQuestionTimeMs: this.cfg.etoileQuestionTimeMs, maxAnswerLength: this.cfg.maxAnswerLength },
    };
    if (this.round && ['intro', 'question', 'between'].includes(this.phase)) {
      const r = this.round;
      view.round = {
        name: r.name,
        type: r.type,
        number: r.number,
        estimatedTotal: r.estimatedTotal,
        eliminations: r.eliminations,
        participants: r.participants.length,
        questionCount: r.questions.length,
        qi: r.qi,
        isParticipant: this.answering().includes(p.id),
      };
      if (this.phase === 'question') {
        const q = r.questions[r.qi];
        const mine = this.q.answers.get(p.id);
        view.question = {
          num: r.qi + 1,
          total: r.questions.length,
          categorie: q.categorie,
          difficulte: q.difficulte,
          question: q.question,
          answered: this.q.answers.size,
          expected: this.answering().length,
          myAnswer: mine ? mine.text : null,
        };
      }
    }
    if (this.phase === 'validation') view.validation = this.validationView();
    if (this.phase === 'recap') view.recap = this.recap;
    if (this.phase === 'etoile' && this.etoile) {
      const e = this.etoile;
      const end = e.sub === 'end';
      view.etoile = {
        sub: e.sub,
        type: e.item.type,
        maitre: this.players.get(this.maitreId)?.name,
        isMaitre: p.id === this.maitreId,
        cells: e.cells.map((c) => (c.revealed || end ? { revealed: c.revealed, clue: c.clue } : { revealed: false })),
        asked: e.asked,
        maxQuestions: this.cfg.etoileMaxQuestions,
        attemptsLeft: e.attemptsLeft,
        correct: e.correct,
        lastResult: e.lastResult,
        lastRevealed: e.lastRevealed ?? null,
        proposals: e.proposals,
        question: e.question ? { question: e.question.question, categorie: e.question.categorie, difficulte: e.question.difficulte } : null,
        answer: e.answer,
        result: e.result,
        reponse: end ? e.item.reponse : null,
      };
    }
    if (this.phase === 'podium') view.podium = this.podium;
    return view;
  }

  broadcast() {
    for (const p of this.players.values()) {
      if (p.connected && p.socketId) this.emit(p.socketId, 'state', this.viewFor(p));
    }
  }

  destroy() {
    clearTimeout(this.timer);
    for (const p of this.players.values()) clearTimeout(p.graceTimer);
  }
}

function makeCode(existing) {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    if (!existing.has(c)) return c;
  }
}

module.exports = { Room, DEFAULTS, makeCode, eliminationCount, roundsNeeded, difficultyMix, normalize, matchesEtoile, matchesAnswer, QUESTIONS, ETOILES };
