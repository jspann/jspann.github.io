(function () {
  'use strict';

  const MAX_ROUNDS = 5;
  const MAX_TRIES = 3;
  const STORAGE_KEY = 'wotd-chain-v1';
  const HELP_KEY = 'wotd-chain-help-seen';
  const PREV_HIDDEN_KEY = 'wotd-chain-prev-hidden';
  const WORDS_HIDDEN_KEY = 'wotd-chain-words-hidden';

  // Today's words come from a gist, pushed daily by the LXC cron. Fetched as JSON (a <script> tag
  // can't load it: GitHub serves raw files as text/plain + nosniff, which blocks execution, but
  // fetch is allowed). Falls back to the bundled data/words.js (window.WORDS) when the fetch fails,
  // e.g. offline/file:// dev. Set to '' to always use the bundled seed.
  const WORDS_URL = 'https://gist.githubusercontent.com/jspann/fd4792778a7ac924c94d433622e1cbf6/raw/words.json';

  const params = new URLSearchParams(location.search);
  const $ = (id) => document.getElementById(id);

  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    kids.flat().forEach((c) => c != null && n.append(c));
    return n;
  };

  const state = {
    words: [],          // newest first
    round: 1,
    triesLeft: MAX_TRIES,
    runScore: 0,
    phase: 'loading',   // loading | playing | judging | won | complete | over
    judgeState: 'detecting',
    allUsed: false,     // true once every target word appears in the box
    wins: loadWins(),
  };

  const judge = Judge.createJudge({ force: params.get('judge'), model: params.get('model'), dtype: params.get('dtype') });
  let lastStatus = null;

  /* ---------- storage ---------- */
  function loadWins() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return Array.isArray(raw.wins) ? raw.wins : [];
    } catch (e) { return []; }
  }
  function saveWins() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ wins: state.wins.slice(0, 50) })); } catch (e) { /* storage unavailable */ }
  }
  function helpSeen() {
    try { return localStorage.getItem(HELP_KEY) === '1'; } catch (e) { return false; }
  }
  function rememberHelpSeen() {
    try { localStorage.setItem(HELP_KEY, '1'); } catch (e) { /* storage unavailable */ }
  }

  /* ---------- helpers ---------- */
  const maxRounds = () => Math.min(MAX_ROUNDS, state.words.length);
  const roundWords = () => state.words.slice(0, state.round);
  const pointsFor = (round, failed) => Math.max(0, round * 100 - failed * round * 25);
  // For spotting an exact repeat: case and spacing and a trailing ./!/? don't make it different.
  const normSentence = (s) => String(s).toLowerCase().trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '');

  // Short, upbeat headline shown on a win (all under 5 words). Avoids repeating the last one.
  const CHEERS = [
    'Nailed it!', 'Great job!', 'Sharp writing!', 'Nice work!', 'Well done!', 'Spot on!',
  ];
  let lastCheer = -1;
  function cheer() {
    let i = Math.floor(Math.random() * CHEERS.length);
    if (i === lastCheer) i = (i + 1) % CHEERS.length;
    lastCheer = i;
    return CHEERS[i];
  }

  function dayLabel(iso) {
    const today = new Date().toLocaleDateString('en-CA');
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (iso === today) return 'Today';
    if (iso === y.toLocaleDateString('en-CA')) return 'Yesterday';
    const d = new Date(iso + 'T12:00:00');
    return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  /* ---------- instructions panel ---------- */
  let helpOpen = false;
  let helpReturnFocus = null;

  function openHelp() {
    helpReturnFocus = document.activeElement;
    $('help').hidden = false;
    $('app').inert = true; // the page behind cannot be clicked or tabbed to
    helpOpen = true;
    $('help-close').focus();
  }

  function closeHelp() {
    $('help').hidden = true;
    $('app').inert = false;
    helpOpen = false;
    rememberHelpSeen();
    // Go back to whatever opened the panel; on first load nothing did, so land in the sentence box.
    const prev = helpReturnFocus;
    const usable = prev && prev !== document.body && prev !== document.documentElement && document.contains(prev) && !prev.disabled;
    const back = usable ? prev : $('sentence');
    if (back && !back.disabled) back.focus();
  }

  /* ---------- rendering ---------- */
  function renderTop() {
    $('round-label').textContent = `Round ${state.round} of ${maxRounds()}`;
    $('score').textContent = `${state.runScore} points`;
  }

  function renderTargets() {
    const words = roundWords();
    const box = $('targets');
    box.className = 'target-words' + (words.length === 2 ? ' n2' : words.length >= 3 ? ' n3' : '');
    box.replaceChildren(...words.map((w) => el('span', { class: 'tw', 'data-word': w.word }, w.word)));
    $('prompt').textContent = words.length === 1 ? 'Write a sentence using' : `Write a sentence using all ${words.length} words`;
  }

  function renderWordList() {
    const list = $('word-list');
    list.replaceChildren(
      ...roundWords().map((w) =>
        el('div', { class: 'word' },
          el('h3', null, el('span', { class: 'tw', 'data-word': w.word }, w.word)),
          el('p', { class: 'meta' },
            [w.pos, w.pronunciation ? `\\${w.pronunciation}\\` : null, dayLabel(w.date)]
              .filter(Boolean)
              .map((part) => el('span', null, part))
          ),
          el('p', { class: 'def' }, w.definition)
        )
      )
    );
  }

  function renderWins() {
    const box = $('wins');
    if (!state.wins.length) {
      box.replaceChildren(el('p', { class: 'empty' }, 'None yet! Try your first sentence!'));
      return;
    }
    box.replaceChildren(
      ...state.wins.slice(0, 8).map((w) =>
        el('div', { class: 'win' },
          el('div', { class: 'win-head' },
            el('span', { class: 'win-words' }, w.words.join(' + ')),
            el('span', { class: 'win-pts' }, `+${w.points}`)
          ),
          el('p', null, `“${w.sentence}”`)
        )
      )
    );
  }

  function updateLive() {
    const words = roundWords().map((w) => w.word);
    const text = $('sentence').value;
    const found = Matcher.findWords(text, words);
    document.querySelectorAll('.tw').forEach((n) => n.classList.toggle('used', !!found[n.dataset.word]));
    const used = words.filter((w) => found[w]).length;
    state.allUsed = words.length > 0 && used === words.length;
    $('tally').textContent = `${used} of ${words.length} ${words.length === 1 ? 'word' : 'words'} used`;
    syncControls();
  }

  function syncControls() {
    const ready = state.judgeState === 'ready';
    const playing = state.phase === 'playing';
    // No point checking until every word is actually in the sentence.
    $('check').disabled = !(ready && playing && state.allUsed);
    $('check').textContent = state.phase === 'judging' ? 'Judging…' : 'Check sentence';
    $('sentence').disabled = !(playing || state.phase === 'judging');
    $('sentence').readOnly = state.phase === 'judging';
    $('tries').textContent = playing || state.phase === 'judging' ? `${state.triesLeft} ${state.triesLeft === 1 ? 'try' : 'tries'} left` : '';
  }

  function setFeedback(...nodes) {
    $('feedback').replaceChildren(...nodes.filter(Boolean));
  }

  function verdictList(verdict) {
    return el('ul', { class: 'verdicts' },
      verdict.words.map((w) =>
        el('li', { class: w.correct ? 'ok' : 'no' },
          el('span', { class: 'v-word' }, w.word),
          el('span', { class: 'v-tag' }, w.correct ? 'Used correctly' : 'Not quite'),
          el('span', { class: 'v-reason' }, w.reason)
        )
      )
    );
  }

  /* ---------- judge status (footer and instructions panel share one view) ---------- */
  function onJudgeStatus(s) {
    lastStatus = s;
    state.judgeState = s.state;

    if (s.state === 'ready') console.info('[judge] ready:', s.label);

    let label = s.label || '';
    let detail = '';
    if (s.state === 'ready') {
      label = ''; // the model name belongs in the console, not on screen
    } else if (s.state === 'needs-download') {
      label = 'A model on your computer will check your sentences.';
      detail = 'It needs a one-time download, then stays on your computer.';
      if (location.protocol === 'file:') {
        detail = 'Opened as a file, it re-downloads every visit. Serve the folder over http (see the README) so it is saved after the first time.';
      }
    } else if (s.state === 'loading') detail = s.detail || '';
    else if (s.state === 'error') detail = s.message || '';

    // Once the judge is ready there is nothing to act on, so the footer status disappears.
    $('footer-judge').hidden = s.state === 'ready';

    document.querySelectorAll('[data-judge-status]').forEach((box) => {
      const inOverlay = !!box.closest('#overlay-judge');
      // In the instructions panel, keep a short human line when ready; in the footer, show nothing.
      const boxLabel = s.state === 'ready'
        ? (inOverlay ? 'Ready. Each sentence is checked locally on your computer.' : '')
        : label;
      box.querySelector('.js-label').textContent = boxLabel;
      const d = box.querySelector('.js-detail');
      d.textContent = detail;
      d.hidden = !detail;
      const bar = box.querySelector('.js-bar');
      bar.hidden = s.state !== 'loading';
      if (typeof s.progress === 'number') bar.value = s.progress;
      else bar.removeAttribute('value'); // indeterminate until the size is known
      const btn = box.querySelector('.js-btn');
      btn.hidden = !(s.state === 'needs-download' || s.state === 'error');
      btn.textContent = s.action || '';
    });
    syncControls();
  }

  /* ---------- game flow ---------- */
  function startRound(round) {
    state.round = round;
    state.triesLeft = MAX_TRIES;
    state.phase = 'playing';
    $('sentence').value = '';
    renderTop();
    renderTargets();
    renderWordList();
    setFeedback();
    updateLive();
    syncControls();
    if (!helpOpen && !$('sentence').disabled) $('sentence').focus();
  }

  function startRun() {
    state.runScore = 0;
    startRound(1);
  }

  async function submit() {
    if (state.phase !== 'playing' || state.judgeState !== 'ready') return;
    const text = $('sentence').value.trim();
    const targets = roundWords();

    const det = Matcher.checkSentence(text, targets);
    if (!det.ok) {
      setFeedback(
        el('p', { class: 'fb-head miss' }, 'Not ready to check yet.'),
        el('p', { class: 'fb-sub' }, 'This does not use up a try.'),
        el('ul', { class: 'problems' }, det.problems.map((p) => el('li', null, p.message)))
      );
      return;
    }

    // No reusing a sentence you've already won with, in this run or an earlier one.
    const used = new Set(state.wins.map((w) => normSentence(w.sentence)));
    if (used.has(normSentence(text))) {
      setFeedback(
        el('p', { class: 'fb-head miss' }, 'You’ve used that one already.'),
        el('p', { class: 'fb-sub' }, 'Write a different sentence. This does not use up a try.')
      );
      $('sentence').focus();
      return;
    }

    state.phase = 'judging';
    setFeedback(el('p', { class: 'fb-sub' }, 'The judge is reading your sentence…'));
    syncControls();

    let verdict;
    const t0 = performance.now();
    try {
      verdict = await judge.judge(text, targets);
      console.debug('[judge]', `${Math.round(performance.now() - t0)} ms`, verdict);
    } catch (err) {
      console.debug('[judge] failed', err);
      state.phase = 'playing';
      syncControls();
      setFeedback(
        el('p', { class: 'fb-head miss' }, 'The judge could not read that.'),
        el('p', { class: 'fb-sub' }, `${err && err.message ? err.message : err} This does not use up a try. Check the sentence again.`)
      );
      return;
    }

    // The model left a word unjudged (correct === null). That is its failure, not the player's,
    // so it costs no try — ask them to check again rather than marking the word wrong.
    if (verdict.words.some((w) => w.correct === null)) {
      state.phase = 'playing';
      syncControls();
      setFeedback(
        el('p', { class: 'fb-head miss' }, 'The judge didn’t finish that one.'),
        el('p', { class: 'fb-sub' }, 'It skipped a word, so this does not use up a try. Check again, or reword it slightly.')
      );
      $('sentence').focus();
      return;
    }

    const correctCount = verdict.words.filter((w) => w.correct === true).length;
    if (correctCount === targets.length && verdict.makes_sense) return win(text, targets, verdict);
    miss(targets, verdict, correctCount);
  }

  function win(text, targets, verdict) {
    const failed = MAX_TRIES - state.triesLeft;
    const points = pointsFor(state.round, failed);
    state.runScore += points;
    state.wins.unshift({ date: targets[0].date, round: state.round, words: targets.map((t) => t.word), sentence: text, points, at: Date.now() });
    saveWins();
    renderTop();
    renderWins();

    const last = state.round >= maxRounds();
    state.phase = last ? 'complete' : 'won';
    syncControls();
    setFeedback(
      el('p', { class: 'fb-head win' }, last ? 'Chain complete!' : cheer()),
      el('p', { class: 'fb-sub' }, `+${points} points${last ? `, ${state.runScore} in total.` : '.'}`),
      verdictList(verdict),
      el('div', { class: 'fb-actions' },
        last
          ? el('button', { type: 'button', class: 'btn', onclick: startRun }, 'Play again')
          : el('button', { type: 'button', class: 'btn', onclick: () => startRound(state.round + 1) }, `Start round ${state.round + 1}`)
      )
    );
  }

  function miss(targets, verdict, correctCount) {
    state.triesLeft -= 1;
    const nearMiss = targets.length > 1 ? correctCount > 0 : verdict.words[0].correct && !verdict.makes_sense;
    const headline = nearMiss ? 'So close.' : 'Not quite.';
    let sub;
    if (targets.length > 1) sub = `${correctCount} of ${targets.length} words landed.`;
    else sub = verdict.words[0].correct ? 'The word fits, but the sentence does not make sense.' : 'The word does not fit the way you used it.';

    if (state.triesLeft <= 0) {
      state.phase = 'over';
      syncControls();
      setFeedback(
        el('p', { class: 'fb-head miss' }, 'Out of tries.'),
        el('p', { class: 'fb-sub' }, `${sub} You finished with ${state.runScore} points.`),
        verdictList(verdict),
        el('div', { class: 'fb-actions' }, el('button', { type: 'button', class: 'btn', onclick: startRun }, 'Play again'))
      );
      return;
    }

    state.phase = 'playing';
    syncControls();
    setFeedback(
      el('p', { class: `fb-head ${nearMiss ? 'close' : 'miss'}` }, headline),
      el('p', { class: 'fb-sub' }, `${sub} Edit your sentence and check again.`),
      verdictList(verdict)
    );
    $('sentence').focus();
  }

  // Live words from the gist, with the bundled seed as a fallback.
  async function loadWords() {
    if (WORDS_URL) {
      try {
        const res = await fetch(WORDS_URL, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data) && data.length) return data;
        }
      } catch (e) {
        console.debug('[words] gist fetch failed; using the bundled seed.', e);
      }
    }
    return Array.isArray(window.WORDS) ? window.WORDS : [];
  }

  /* ---------- boot ---------- */
  async function boot() {
    if (window.ENGLISH_WORDS) Matcher.setDictionary(window.ENGLISH_WORDS); // enables the real-word check
    $('sentence').addEventListener('input', updateLive);
    $('sentence').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
    });
    $('entry').addEventListener('submit', (e) => { e.preventDefault(); submit(); });

    // Download / retry buttons exist in both the footer and the instructions panel.
    document.addEventListener('click', (e) => { if (e.target.closest('.js-btn')) judge.prepare(); });

    $('help-open').addEventListener('click', openHelp);
    $('help-close').addEventListener('click', closeHelp);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && helpOpen) closeHelp(); });

    // Show/hide each side panel, remembered between visits.
    const setupToggle = (btn, panel, key, defaultHidden) => {
      const apply = (hidden) => {
        panel.hidden = hidden;
        btn.setAttribute('aria-expanded', String(!hidden));
        btn.textContent = hidden ? 'Show' : 'Hide';
      };
      let hidden = defaultHidden;
      try { const v = localStorage.getItem(key); if (v !== null) hidden = v === '1'; } catch (e) { /* storage unavailable */ }
      apply(hidden);
      btn.addEventListener('click', () => {
        hidden = !hidden;
        apply(hidden);
        try { localStorage.setItem(key, hidden ? '1' : '0'); } catch (e) { /* storage unavailable */ }
      });
    };
    setupToggle($('words-toggle'), $('word-list'), WORDS_HIDDEN_KEY, false); // words shown by default
    setupToggle($('wins-toggle'), $('wins'), PREV_HIDDEN_KEY, true);         // previous sentences hidden by default

    judge.onStatus(onJudgeStatus);
    renderWins();
    if (params.get('help') === '1' || !helpSeen()) openHelp();

    state.words = await loadWords();
    if (!state.words.length) {
      $('targets').textContent = 'No words yet';
      setFeedback(el('p', { class: 'fb-sub' }, 'Could not load the word list from the gist or the local seed.'));
      return;
    }

    startRun();
    await judge.detect();
    syncControls();
    // The model was downloaded on an earlier visit, so loading it again comes from the browser cache.
    if (lastStatus && lastStatus.state === 'needs-download' && lastStatus.previouslyLoaded) judge.prepare();
  }

  boot();
})();
