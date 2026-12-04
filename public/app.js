'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const RING = 276.46;
  const SCREENS = ['home', 'lobby', 'intro', 'question', 'between', 'validation', 'recap', 'etoile', 'podium'];

  const store = {
    get pid() {
      let id = localStorage.getItem('qz_pid');
      if (!id) {
        id = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^a-zA-Z0-9-]/g, '');
        localStorage.setItem('qz_pid', id);
      }
      return id;
    },
    get room() { return localStorage.getItem('qz_room'); },
    set room(v) { v ? localStorage.setItem('qz_room', v) : localStorage.removeItem('qz_room'); },
    get name() { return localStorage.getItem('qz_name') || ''; },
    set name(v) { localStorage.setItem('qz_name', v); },
  };

  const socket = io();
  let state = null;
  let clockOffset = 0;
  let renderedQuestionKey = null;
  let renderedEtoileKey = null;
  let lastVal = {};

  // ---------- Utilitaires ----------

  function show(name) {
    for (const s of SCREENS) $(`screen-${s}`).classList.toggle('hidden', s !== name);
    $('topbar').classList.toggle('hidden', name === 'home');
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  const remainingMs = () => (state && state.endsAt ? Math.max(0, state.endsAt - (Date.now() + clockOffset)) : 0);

  function roundsNeeded(n) {
    let r = 0;
    while (n > 2) { n -= Math.min(n - 2, Math.ceil(n / 3)); r++; }
    return r;
  }

  const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

  // ---------- Accueil ----------

  $('in-name').value = store.name;
  const urlCode = new URLSearchParams(location.search).get('r');
  if (urlCode) $('in-code').value = urlCode.toUpperCase();

  function requireName() {
    const name = $('in-name').value.trim();
    if (!name) { $('home-error').textContent = 'Choisis un pseudo.'; $('in-name').focus(); return null; }
    store.name = name;
    return name;
  }

  function onEnter(res) {
    if (!res || !res.ok) {
      $('home-error').textContent = (res && res.error) || 'Impossible de rejoindre.';
      store.room = null;
      show('home');
      return;
    }
    store.room = res.code;
    history.replaceState(null, '', `?r=${res.code}`);
    if (res.status === 'spectateur') toast('Partie en cours : tu la suis en spectateur.');
  }

  $('btn-create').onclick = () => {
    const name = requireName();
    if (name) socket.emit('create', { name, playerId: store.pid }, onEnter);
  };
  $('btn-join').onclick = () => {
    const name = requireName();
    const code = $('in-code').value.trim().toUpperCase();
    if (!name) return;
    if (code.length !== 4) { $('home-error').textContent = 'Le code fait 4 caractères.'; return; }
    socket.emit('join', { name, code, playerId: store.pid }, onEnter);
  };
  $('in-code').addEventListener('keydown', (e) => e.key === 'Enter' && $('btn-join').click());
  $('in-name').addEventListener('keydown', (e) => e.key === 'Enter' && ($('in-code').value ? $('btn-join') : $('btn-create')).click());

  $('btn-leave').onclick = () => {
    if (!confirm('Quitter la salle ?')) return;
    socket.emit('leave');
    store.room = null;
    state = null;
    history.replaceState(null, '', location.pathname);
    show('home');
  };

  $('btn-copy').onclick = async () => {
    const link = `${location.origin}${location.pathname}?r=${state.code}`;
    try { await navigator.clipboard.writeText(link); toast('Lien copié !'); } catch { prompt('Lien à partager :', link); }
  };
  $('btn-start').onclick = () => socket.emit('start', (res) => { $('lobby-error').textContent = (res && res.error) || ''; });
  $('btn-continue').onclick = () => socket.emit('continue');
  $('btn-et-continue').onclick = () => socket.emit('continue');
  $('btn-restart').onclick = () => socket.emit('restart');
  $('btn-val-done').onclick = () => socket.emit('continue');

  let draftTimer;
  const sendDraft = (input) => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => socket.emit('draft', { text: input.value }), 250);
  };
  $('q-input').addEventListener('input', () => sendDraft($('q-input')));
  $('et-ans').addEventListener('input', () => sendDraft($('et-ans')));
  $('q-form').onsubmit = (e) => {
    e.preventDefault();
    const text = $('q-input').value.trim();
    if (text) socket.emit('answer', { text });
  };
  $('et-ans-form').onsubmit = (e) => {
    e.preventDefault();
    const text = $('et-ans').value.trim();
    if (text) socket.emit('answer', { text });
  };
  $('et-form').onsubmit = (e) => {
    e.preventDefault();
    const text = $('et-guess').value.trim();
    if (!text) return;
    socket.emit('etoile:propose', { text });
    $('et-guess').value = '';
  };

  socket.on('connect', () => {
    if (store.room) socket.emit('join', { code: store.room, playerId: store.pid, name: store.name }, onEnter);
    else show('home');
  });
  socket.on('disconnect', () => toast('Connexion perdue, reconnexion…'));

  socket.on('state', (s) => {
    clockOffset = s.serverNow - Date.now();
    state = s;
    render();
  });

  // ---------- Rendu ----------

  function render() {
    const s = state;
    $('tb-code').textContent = `Salle ${s.code}`;
    const cands = s.players.filter((p) => p.status === 'candidat').length;
    const specs = s.players.length - cands;
    $('tb-counts').textContent = s.phase === 'lobby' ? plural(s.players.length, 'joueur') : `${plural(cands, 'candidat')} · ${plural(specs, 'spectateur')}`;
    const role = $('tb-role');
    const isMaitre = s.players.find((p) => p.id === s.me.id)?.isMaitre;
    role.textContent = isMaitre ? 'Maître de Midi' : s.me.status === 'candidat' ? (s.phase === 'lobby' ? (s.me.isHost ? 'Hôte' : 'Candidat') : 'En lice') : 'Spectateur';
    role.classList.toggle('pill-spec', s.me.status !== 'candidat' && !isMaitre);

    const r = {
      lobby: renderLobby, intro: renderIntro, question: renderQuestion, between: renderBetween, validation: renderValidation,
      recap: renderRecap, etoile: renderEtoile, podium: renderPodium,
    }[s.phase];
    show(s.phase);
    r(s);
  }

  function renderLobby(s) {
    $('lobby-code').textContent = s.code;
    $('lobby-count').textContent = s.players.length;
    $('lobby-players').innerHTML = s.players
      .map((p) => `<li class="${p.id === s.me.id ? 'me' : ''}">${esc(p.name)}${p.isHost ? '<span class="crown" title="Hôte">♛</span>' : ''}</li>`)
      .join('');
    const n = s.players.length;
    const r = roundsNeeded(n);
    $('lobby-plan').textContent = n < 2
      ? 'En attente d\'au moins un autre joueur…'
      : `${n} candidats → ${r ? plural(r, 'manche') + ' éliminatoire' + (r > 1 ? 's' : '') + ', puis ' : ''}le Coup Fatal et l'Étoile Mystérieuse.`;
    $('btn-start').classList.toggle('hidden', !s.me.isHost);
    $('btn-start').disabled = n < 2;
    const host = s.players.find((p) => p.isHost);
    $('lobby-wait').textContent = s.me.isHost ? '' : `En attente du lancement par ${host ? host.name : 'l\'hôte'}…`;
  }

  function renderIntro(s) {
    const r = s.round;
    if (r.type === 'duel') {
      $('intro-kicker').textContent = 'Duel final';
      $('intro-sub').textContent = `${r.questionCount} questions difficiles. Le gagnant devient Maître de Midi.`;
    } else {
      $('intro-kicker').textContent = `Manche ${r.number}${r.estimatedTotal ? ' / ' + r.estimatedTotal : ''}`;
      $('intro-sub').textContent = `${r.questionCount} questions · ${plural(r.participants, 'candidat')} · ${r.eliminations} seront éliminés`;
    }
    $('intro-title').textContent = r.name;
    if (!r.isParticipant) $('intro-sub').textContent += ' · tu regardes en spectateur';
  }

  function renderQuestion(s) {
    const q = s.question;
    const r = s.round;
    $('q-round').textContent = r.name;
    $('q-num').textContent = `Question ${q.num} / ${q.total}`;
    $('q-cat').textContent = q.categorie;
    $('q-diff').textContent = q.difficulte;
    const key = `${r.number}-${q.num}`;
    const fresh = key !== renderedQuestionKey;
    if (fresh) {
      renderedQuestionKey = key;
      $('q-text').textContent = q.question;
      $('q-input').value = '';
    }
    const can = r.isParticipant && q.myAnswer === null;
    $('q-form').classList.toggle('hidden', !can);
    $('q-mine').classList.toggle('hidden', q.myAnswer === null);
    $('q-mine').textContent = q.myAnswer !== null ? `Ta réponse : « ${q.myAnswer} »` : '';
    if (can && fresh) setTimeout(() => $('q-input').focus(), 50);
    $('q-status').textContent = !r.isParticipant
      ? 'Mode spectateur'
      : q.myAnswer !== null ? 'Réponse enregistrée. Correction en fin de manche !' : '';
    $('q-answered').textContent = `${q.answered}/${q.expected} ont répondu`;
  }

  function renderBetween(s) {
    $('between-round').textContent = s.round.name;
    $('between-progress').textContent = `${s.round.qi + 1} / ${s.round.questionCount} questions jouées`;
  }

  function renderValidation(s) {
    const v = s.validation;
    const host = s.players.find((p) => p.isHost);
    const isHost = s.me.isHost;
    $('val-title').textContent = v.roundName;
    $('val-hint').textContent = isHost
      ? 'Clique sur une réponse pour la valider ou la refuser. Tout le monde voit tes choix en direct. Les réponses proches de la bonne sont pré-validées.'
      : `${host ? host.name : 'L\'hôte'} corrige les réponses en direct…`;
    $('val-scores').innerHTML = v.scores
      .map((x) => `<li class="${x.out ? 'out' : ''}">${esc(x.name)}<b>${x.score}</b></li>`)
      .join('');
    const now = {};
    $('val-list').innerHTML = v.questions
      .map((q, qi) => `<div class="val-q"><h3>Q${qi + 1}. ${esc(q.question)}</h3><p class="expected">Réponse attendue : <b>${esc(q.reponse)}</b></p><div class="val-rows">${q.answers
        .map((a) => {
          const k = `${qi}:${a.playerId}`;
          now[k] = a.correct;
          const cls = `val-row ${a.correct ? 'ok' : 'ko'} ${a.text ? '' : 'empty'} ${k in lastVal && lastVal[k] !== a.correct ? 'flash' : ''}`;
          const inner = `<span class="who">${esc(a.name)}</span><span class="txt">${a.text ? esc(a.text) : '<i>pas de réponse</i>'}</span><span class="verdict">${a.correct ? '✔' : '✘'}</span>`;
          return isHost
            ? `<button type="button" class="${cls}" data-qi="${qi}" data-pid="${esc(a.playerId)}" data-ok="${a.correct ? 1 : 0}" title="Cliquer pour ${a.correct ? 'refuser' : 'valider'}">${inner}</button>`
            : `<div class="${cls}">${inner}</div>`;
        })
        .join('')}</div></div>`)
      .join('');
    lastVal = now;
    if (isHost) {
      $('val-list').querySelectorAll('button.val-row').forEach((b) => {
        b.onclick = () => socket.emit('validate', { qi: Number(b.dataset.qi), playerId: b.dataset.pid, ok: b.dataset.ok !== '1' });
      });
    }
    $('btn-val-done').classList.toggle('hidden', !isHost);
    $('val-wait').textContent = isHost ? '' : 'Les éliminations seront annoncées quand l\'hôte aura terminé.';
  }

  function renderRecap(s) {
    const rc = s.recap;
    $('recap-title').textContent = rc.roundName;
    const elim = $('recap-elim');
    if (rc.type === 'forfait') {
      elim.className = 'elim-board win';
      elim.innerHTML = `<h3>Plus d'adversaire en lice</h3><div class="names"><span>${esc(rc.maitre || '')} devient Maître de Midi</span></div>`;
    } else if (rc.type === 'duel' && rc.maitre) {
      elim.className = 'elim-board win';
      elim.innerHTML = `<h3>Nouveau Maître de Midi</h3><div class="names"><span>👑 ${esc(rc.maitre)}</span></div>`;
    } else if (rc.eliminatedNames.length) {
      elim.className = 'elim-board';
      elim.innerHTML = `<h3>${rc.eliminatedNames.length > 1 ? 'Éliminés' : 'Éliminé(e)'}</h3><div class="names">${rc.eliminatedNames.map((n) => `<span>${esc(n)}</span>`).join('')}</div>`;
    } else {
      elim.className = 'elim-board win';
      elim.innerHTML = '<h3>Personne n\'est éliminé</h3>';
    }

    const table = $('recap-table');
    table.parentElement.parentElement.classList.toggle('hidden', !rc.rows.length);
    $('recap-answers-box').classList.toggle('hidden', !rc.questions.length);
    if (rc.rows.length) {
      const head = `<tr><th>#</th><th style="text-align:left">Candidat</th>${rc.questions.map((_, i) => `<th>Q${i + 1}</th>`).join('')}<th>Score</th><th>Temps moy.</th><th></th></tr>`;
      const labels = { qualifie: 'Qualifié', elimine: 'Éliminé', deconnecte: 'Déconnecté' };
      if (rc.type === 'duel') labels.qualifie = 'Maître';
      const body = rc.rows
        .map((row) => `<tr class="${row.status} ${row.id === s.me.id ? 'me' : ''}">
          <td>${row.rank}</td><td class="name">${esc(row.name)}</td>
          ${row.answers.map((a) => `<td><span class="mark txt ${a.text === null ? 'none' : a.correct ? 'ok' : 'ko'}" title="${esc(a.text || '')}">${a.text === null ? '–' : esc(a.text)}</span></td>`).join('')}
          ${rc.questions.slice(row.answers.length).map(() => '<td><span class="mark none">–</span></td>').join('')}
          <td><b>${row.score}</b>/${rc.questions.length}</td><td>${row.avgTime.toFixed(1)} s</td>
          <td><span class="status-tag ${row.status}">${labels[row.status]}</span></td></tr>`)
        .join('');
      table.innerHTML = head + body;
      $('recap-answers').innerHTML = rc.questions
        .map((q) => `<li>${esc(q.question)}<br>→ <b>${esc(q.reponse)}</b></li>`)
        .join('');
    }
    $('btn-continue').classList.toggle('hidden', !s.me.isHost);
    $('btn-continue').textContent = `Continuer : ${rc.next}`;
    updateRecapWait();
  }

  function updateRecapWait() {
    if (!state || state.phase !== 'recap') return;
    const sec = Math.ceil(remainingMs() / 1000);
    $('recap-wait').textContent = `Suite automatique dans ${sec} s${state.me.isHost ? '' : ' (ou quand l\'hôte continue)'}`;
  }

  function renderEtoile(s) {
    const e = s.etoile;
    const typeLabel = { 'personnalité': 'une personnalité', personnage: 'un personnage', lieu: 'un lieu', objet: 'un objet ou une œuvre' }[e.type] || e.type;
    $('et-title').textContent = e.isMaitre ? 'À toi de jouer, Maître de Midi !' : `${e.maitre} joue pour l'Étoile`;
    $('et-sub').textContent = `L'étoile cache ${typeLabel}.`;
    $('et-asked').textContent = `${e.asked}/${e.maxQuestions}`;
    $('et-revealed').textContent = `${e.cells.filter((c) => c.revealed).length}/25`;
    $('et-attempts').textContent = e.attemptsLeft;

    const pickable = e.isMaitre && e.sub === 'choose';
    $('et-grid').innerHTML = e.cells
      .map((c, i) => {
        if (c.revealed) return `<div class="cell revealed ${e.lastRevealed === i ? 'last' : ''}">${esc(c.clue)}</div>`;
        if (e.sub === 'end') return `<div class="cell unrevealed-end">${esc(c.clue)}</div>`;
        return `<div class="cell hidden-cell ${pickable ? 'pickable' : ''}" data-i="${i}"></div>`;
      })
      .join('');
    if (pickable) {
      $('et-grid').querySelectorAll('.pickable').forEach((el) => {
        el.onclick = () => socket.emit('etoile:pick', { cell: Number(el.dataset.i) });
      });
    }

    const status = $('et-status');
    const qText = $('et-q-text');
    const form = $('et-ans-form');
    const judge = $('et-judge');
    form.classList.add('hidden');
    judge.classList.add('hidden');
    const qKey = e.question ? `${e.asked}` : null;
    if (e.sub === 'intro') {
      status.textContent = 'Présentation de l\'Étoile…';
      qText.textContent = 'Chaque bonne réponse permet de dévoiler une case-indice.';
      renderedEtoileKey = null;
    } else if (e.sub === 'final') {
      status.textContent = 'Dernière chance !';
      qText.textContent = e.isMaitre ? 'Plus de questions : fais ta proposition finale.' : `${e.maitre} doit faire une proposition finale.`;
      renderedEtoileKey = null;
    } else if (e.sub === 'end') {
      const msg = { trouve: `Bravo ! ${e.maitre} a trouvé l'Étoile Mystérieuse !`, echec: 'L\'Étoile reste mystérieuse…', abandon: 'Le Maître a quitté la partie.' }[e.result];
      status.textContent = msg;
      qText.innerHTML = `<div class="et-reveal">${esc(e.reponse)}</div>`;
      renderedEtoileKey = null;
    } else if (e.question) {
      if (qKey !== renderedEtoileKey) {
        renderedEtoileKey = qKey;
        qText.textContent = e.question.question;
        $('et-ans').value = '';
        if (e.isMaitre) setTimeout(() => $('et-ans').focus(), 50);
      }
      const a = e.answer;
      if (e.sub === 'question' && e.isMaitre) form.classList.remove('hidden');
      if (a && e.sub !== 'question') {
        judge.classList.remove('hidden');
        const given = a.text ? `« ${esc(a.text)} »` : '<i>pas de réponse</i>';
        const expected = `<p class="expected">Réponse attendue : <b>${esc(a.reponse)}</b></p>`;
        if (e.sub === 'validate') {
          judge.innerHTML = `<p class="given">${given}</p>${expected}${s.me.isHost
            ? `<div class="row"><button type="button" class="btn btn-ok" data-ok="1">✔ Correct</button><button type="button" class="btn btn-ko" data-ok="0">✘ Faux</button></div><p class="suggest">Suggestion automatique : ${a.auto ? 'correct' : 'faux'}</p>`
            : `<p class="suggest">${esc(s.players.find((p) => p.isHost)?.name || 'L\'hôte')} valide la réponse…</p>`}`;
          judge.querySelectorAll('button').forEach((b) => {
            b.onclick = () => socket.emit('validate', { ok: b.dataset.ok === '1' });
          });
        } else {
          judge.innerHTML = `<p class="given">${a.correct ? '✔' : '✘'} ${given}</p>${expected}`;
        }
      }
      const who = e.isMaitre ? 'Choisis une case à dévoiler !' : `${e.maitre} choisit une case…`;
      status.textContent = e.sub === 'question'
        ? `Question ${e.asked}`
        : e.sub === 'validate' ? 'Validation par l\'hôte…'
        : e.sub === 'choose' ? `Bonne réponse ! ${who}`
          : e.lastResult === 'correct' ? 'Case dévoilée !' : e.lastResult === 'temps' ? 'Temps écoulé…' : 'Mauvaise réponse…';
    } else {
      status.textContent = e.lastResult === 'correct' ? 'Case dévoilée !' : '';
    }

    const canPropose = e.isMaitre && ['question', 'validate', 'choose', 'feedback', 'final'].includes(e.sub);
    $('et-form').classList.toggle('hidden', !canPropose);
    $('et-proposals').innerHTML = e.proposals
      .map((p) => `<li class="${p.correct ? 'ok' : ''}">${p.correct ? '✔' : '✘'} « ${esc(p.text)} »</li>`)
      .join('');
    $('btn-et-continue').classList.toggle('hidden', !(e.sub === 'end' && s.me.isHost));
    $('et-timer').classList.toggle('hidden', !['question', 'validate', 'choose', 'final'].includes(e.sub));
  }

  function renderPodium(s) {
    const pd = s.podium;
    $('pod-title').textContent = pd.maitre ? `${pd.maitre}, Maître de Midi` : 'Partie terminée';
    const et = pd.etoile;
    $('pod-etoile').textContent = et
      ? et.result === 'trouve'
        ? `Étoile Mystérieuse trouvée : « ${et.reponse} » avec ${plural(et.revealed, 'case')} dévoilée${et.revealed > 1 ? 's' : ''} !`
        : `L'Étoile Mystérieuse cachait « ${et.reponse} ».`
      : '';
    const top = pd.ranking.slice(0, 3);
    const order = [top[1], top[0], top[2]].map((p, k) => p && { ...p, cls: ['p2', 'p1', 'p3'][k] }).filter(Boolean);
    $('pod-blocks').innerHTML = order
      .map((p) => `<div class="step ${p.cls}"><div class="who">${esc(p.name)}</div><div class="block">${p.rank}</div></div>`)
      .join('');
    $('pod-list').innerHTML = pd.ranking.map((p) => `<li><b>${esc(p.name)}</b><span>${esc(p.label)}</span></li>`).join('');
    $('btn-restart').classList.toggle('hidden', !s.me.isHost);
    $('pod-wait').textContent = s.me.isHost ? '' : 'L\'hôte peut relancer une partie dans cette salle.';
  }

  // ---------- Minuteurs ----------

  function setRing(ringId, textId, wrapId, ms, total) {
    const ratio = total ? Math.min(1, ms / total) : 0;
    $(ringId).style.strokeDashoffset = String(RING * (1 - ratio));
    $(textId).textContent = Math.ceil(ms / 1000);
    $(wrapId).classList.toggle('urgent', ms < 5000);
  }

  function tick() {
    if (state) {
      const ms = remainingMs();
      if (state.phase === 'question') setRing('q-timer-ring', 'q-timer-text', 'q-timer', ms, state.durationMs);
      else if (state.phase === 'intro') $('intro-count').textContent = Math.max(1, Math.ceil(ms / 1000));
      else if (state.phase === 'recap') updateRecapWait();
      else if (state.phase === 'etoile') setRing('et-timer-ring', 'et-timer-text', 'et-timer', ms, state.durationMs);
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
