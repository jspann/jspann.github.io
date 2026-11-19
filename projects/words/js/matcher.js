/*
 * Deterministic checks that run before any model is consulted:
 * is each target word present (in any common inflection), is it used rather
 * than quoted or defined, and is the sentence a sensible length.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Matcher = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_WORDS = 60;

  // Optional English dictionary (a Set of lowercased words), supplied by the page via
  // setDictionary(window.ENGLISH_WORDS). When absent, the spelling check is simply skipped.
  let DICT = null;
  function setDictionary(set) {
    if (set && typeof set.has === 'function') DICT = set;
    else if (Array.isArray(set)) DICT = new Set(set);
    else DICT = null;
  }

  function inflect(token) {
    const w = token.toLowerCase();
    const out = new Set([w]);
    const add = (...xs) => xs.forEach((x) => out.add(x));
    add(w + 's', w + 'es', w + 'ed', w + 'ing', w + 'er', w + 'ers', w + 'est', w + 'ly', w + 'ness', w + 'd');
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) {
      // The target may itself be plural ("dog days"), so accept its singular too.
      add(w.slice(0, -1));
      if (w.endsWith('ies')) add(w.slice(0, -3) + 'y');
    }
    if (w.endsWith('e')) {
      const s = w.slice(0, -1);
      add(s + 'ing', s + 'er', s + 'ers');
    }
    if (/[^aeiou]y$/.test(w)) {
      const s = w.slice(0, -1);
      add(s + 'ies', s + 'ied', s + 'ier', s + 'iest', s + 'ily', s + 'iness');
    }
    if (/[^aeiou][aeiou][^aeiouwxy]$/.test(w)) {
      const l = w.slice(-1);
      add(w + l + 'ed', w + l + 'ing', w + l + 'er', w + l + 'ers');
    }
    return out;
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function phraseRegex(word) {
    const tokens = word.trim().split(/[\s-]+/).filter(Boolean);
    const parts = tokens.map(
      (t) => '(?:' + [...inflect(t)].sort((a, b) => b.length - a.length).map(escapeRe).join('|') + ')'
    );
    return new RegExp('(?<![\\p{L}])' + parts.join('[\\s-]+') + '(?![\\p{L}])', 'giu');
  }

  function findMatches(text, word) {
    return [...text.matchAll(phraseRegex(word))].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  }

  function insideQuotes(text, index) {
    let open = false;
    for (let i = 0; i < index; i++) {
      const c = text[i];
      if (c === '“') open = true;
      else if (c === '”') open = false;
      else if (c === '"') open = !open;
    }
    return open;
  }

  function countWords(text) {
    return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
  }

  function minWordsFor(n) {
    return 5 + 3 * (n - 1);
  }

  const ABBREV = new Set([
    'mr', 'mrs', 'ms', 'dr', 'st', 'vs', 'etc', 'eg', 'ie', 'jr', 'sr', 'prof',
    'inc', 'ltd', 'no', 'vol', 'fig', 'approx', 'dept', 'gen', 'sen', 'gov', 'am', 'pm',
  ]);

  // Roughly how many sentences the text is. A new sentence = end punctuation, then a space, then
  // more words. Decimals (3.14), ellipses (...), initials (J. Smith) and common abbreviations
  // (Mr., etc.) are not counted as breaks. Used to hold players to one sentence at a time.
  function sentenceCount(text) {
    const t = String(text).trim();
    if (!t) return 0;
    let breaks = 0;
    const re = /([.!?]+)(["')\]”’]*)\s+(?=[\p{L}\p{N}])/gu;
    let m;
    while ((m = re.exec(t)) !== null) {
      const term = m[1];
      if (/^\.{2,}$/.test(term)) continue; // ellipsis, not a sentence end
      if (term === '.') {
        const wm = t.slice(0, m.index).match(/([\p{L}]+)$/u);
        const tok = wm ? wm[1].toLowerCase() : '';
        if (tok.length === 1 || ABBREV.has(tok)) continue; // an initial or a known abbreviation
      }
      breaks++;
    }
    return breaks + 1;
  }

  const AFTER_DEFINING = /^\W{0,2}(?:means|is defined as|refers to|is when|is a (?:word|term)|is the (?:act|state|process) of)\b/i;
  const BEFORE_DEFINING = /\b(?:the (?:word|term|verb|noun|adjective)|definition of)\W*$/i;

  function isDefining(text, m) {
    return AFTER_DEFINING.test(text.slice(m.end, m.end + 40)) || BEFORE_DEFINING.test(text.slice(Math.max(0, m.start - 24), m.start));
  }

  // Determiners that, right before a bare verb, turn it into a noun slot ("the upbraid").
  const DETERMINERS = new Set([
    'a', 'an', 'the', 'this', 'that', 'these', 'those',
    'my', 'your', 'his', 'her', 'its', 'our', 'their',
    'no', 'another', 'each', 'every', 'some', 'any', 'one',
  ]);

  function precededByDeterminer(text, start) {
    const m = text.slice(0, start).match(/([\p{L}']+)\s*$/u);
    return !!m && DETERMINERS.has(m[1].toLowerCase());
  }

  // A verb pressed into service as a noun: "the upbraid", "a defer". Flags ONLY when every
  // occurrence is the bare dictionary form sitting right after a determiner, so inflected and
  // genuinely verbal uses ("upbraided", "will defer") are never caught. High precision on purpose:
  // a false reject in a game is worse than letting the model handle a subtler case.
  function usedAsNoun(text, word, matches) {
    const lemma = word.toLowerCase();
    return matches.length > 0 && matches.every((m) =>
      text.slice(m.start, m.end).toLowerCase() === lemma && precededByDeterminer(text, m.start)
    );
  }

  /** Which target words appear at all (used for live highlighting). */
  function findWords(text, words) {
    const found = {};
    for (const w of words) found[w] = findMatches(text, w).length > 0;
    return found;
  }

  // Words in the sentence that aren't in the dictionary (likely typos). Skips capitalized tokens
  // (names, acronyms, sentence starts), single letters, numbers, and anything in `allow` (the
  // target words and their inflections). Returns [] when no dictionary is loaded.
  function findNonWords(text, allow) {
    if (!DICT) return [];
    const bad = [];
    for (const m of String(text).matchAll(/[\p{L}][\p{L}'’-]*/gu)) {
      const raw = m[0];
      if (/^[\p{Lu}]/u.test(raw)) continue; // capitalized: assume a name/acronym/sentence start
      if (/['’]/u.test(raw)) continue;      // contraction or possessive (don't, doesn't, boss's): skip
      for (const part of raw.split('-')) {  // check each half of a hyphenated compound
        if (part.length < 2) continue;      // single letters are fine
        const lower = part.toLowerCase();
        if ((allow && allow.has(lower)) || DICT.has(lower)) continue;
        bad.push(lower);
        break;
      }
    }
    return [...new Set(bad)];
  }

  // `targets` may be plain word strings or {word, pos} objects; pos (when given) lets us catch a
  // verb used as a noun without a model.
  function checkSentence(text, targets) {
    const list = targets.map((t) => (typeof t === 'string' ? { word: t } : t));
    const words = list.map((t) => t.word);
    const problems = [];
    const found = findWords(text, words);
    const count = countWords(text);
    const min = minWordsFor(words.length);

    if (count < min) problems.push({ code: 'short', message: `Write a fuller sentence (at least ${min} words).` });
    else if (count > MAX_WORDS) problems.push({ code: 'long', message: `Keep it under ${MAX_WORDS} words.` });
    if (sentenceCount(text) > 1) problems.push({ code: 'multi', message: 'Write just one sentence — this reads like more than one.' });

    if (DICT) {
      const allow = new Set();
      for (const t of list) for (const tok of t.word.toLowerCase().split(/[\s-]+/)) for (const f of inflect(tok)) allow.add(f);
      const nonWords = findNonWords(text, allow);
      if (nonWords.length) problems.push({ code: 'spelling', message: `This doesn't look like a word: ${nonWords.join(', ')}. Check the spelling.` });
    }

    for (const t of list) {
      const w = t.word;
      const pos = t.pos ? String(t.pos).toLowerCase() : '';
      const ms = findMatches(text, w);
      if (!ms.length) {
        problems.push({ code: 'missing', word: w, message: `Include "${w}" (any form of it works).` });
      } else if (ms.every((m) => insideQuotes(text, m.start))) {
        problems.push({ code: 'quoted', word: w, message: `Use "${w}" in the sentence itself, not inside quotation marks.` });
      } else if (ms.every((m) => isDefining(text, m))) {
        problems.push({ code: 'defining', word: w, message: `Use "${w}" in a real situation instead of defining it.` });
      } else if (pos === 'verb' && usedAsNoun(text, w, ms)) {
        problems.push({ code: 'pos-noun', word: w, message: `Here "${w}" reads like a noun ("the ${w}"). Use it as a verb.` });
      }
    }
    return { ok: problems.length === 0, found, problems, count };
  }

  return { inflect, findMatches, findWords, checkSentence, usedAsNoun, sentenceCount, findNonWords, setDictionary, countWords, minWordsFor, MAX_WORDS };
});
