/* 考研背单词：间隔重复（FSRS 记忆模型）+ 主动回忆。
 * 独立于照护记录：进度单独保存在 localStorage，开启 GitHub 云同步时另存为私有仓库中的 vocab-progress.json。
 */
(() => {
  "use strict";

  const STORE_KEY = "kaoyan-vocab-progress-v1";
  const CLOUD_PATH = "vocab-progress.json";
  const WORDS_SRC = "vocab-words.js?v=20261205-01";
  const GLOSS_SRC = "vocab-gloss.js?v=20261206-01";
  const WRITING_SRC = "vocab-writing.js?v=20261206-01";
  const DRILL_KEY = "kaoyan-vocab-drill-v1";
  const MISSED_KEY = "kaoyan-vocab-missed-v1";
  const DRILL_BATCH = 20;
  const DAY_MS = 86400000;
  const DAY_START_HOUR = 4; // 凌晨 4 点前仍算前一天，夜里起来背不会被算成第二天
  // FSRS-4.5 默认参数，目标记住率 90%
  const W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755];
  const KNOWN_STABILITY = 45; // 新词直接点“太简单”：45 天后抽查一次
  const MATURE_STABILITY = 21; // 记忆稳定度 ≥ 21 天视为“已掌握”
  const MAX_INTERVAL = 365;
  const NEW_PER_DAY_CHOICES = [20, 30, 40, 60, 80, 100];
  const EXTRA_BATCH = 20;
  // 卡片数组下标
  const S = 0, D = 1, DUE = 2, LAST = 3, REPS = 4, LAPSES = 5, TS = 6, ST = 7;
  // 每日记录下标：新学、复习、复习时忘记、当天追加的新词名额、标记为熟词
  const L_NEW = 0, L_REV = 1, L_AGAIN = 2, L_EXTRA = 3, L_KNOWN = 4;
  // 拼写记录下标：拼对次数、拼错次数、连续拼对、最近一次的日期、修改时间
  const P_RIGHT = 0, P_WRONG = 1, P_STREAK = 2, P_DAY = 3, P_TS = 4;
  const SPELL_MASTERED = 2; // 连续拼对 2 次算会拼

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const round2 = (value) => Math.round(value * 100) / 100;
  const esc = (value) => String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));

  function today() {
    return Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000 - DAY_START_HOUR * 3600000) / DAY_MS);
  }
  function dayToDate(day) {
    const utc = new Date(day * DAY_MS);
    return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
  }
  function dateInputToDay(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
    return match ? Math.floor(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS) : null;
  }
  function formatDay(day) {
    const date = dayToDate(day);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return `${sameYear ? "" : `${date.getFullYear()}年`}${date.getMonth() + 1}月${date.getDate()}日`;
  }

  /* ---------- 进度存取 ---------- */

  function emptyState() {
    // fresh：[日期, 当天新学的词]，用于“今日清单”
    return { v: 1, settings: { newPerDay: 40, examDate: "", autoSpeak: true, writingFirst: false, ts: 0 }, cards: {}, log: {}, fresh: [0, []], spell: {} };
  }

  function validCard(card) {
    return Array.isArray(card) && card.length >= 8 && card.every((item) => typeof item === "number" && Number.isFinite(item)) && card[S] > 0;
  }

  function normalizeState(raw) {
    const state = emptyState();
    if (!raw || typeof raw !== "object") return state;
    const settings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
    const newPerDay = Number(settings.newPerDay);
    if (Number.isFinite(newPerDay)) state.settings.newPerDay = clamp(Math.round(newPerDay), 5, 300);
    if (dateInputToDay(settings.examDate) !== null) state.settings.examDate = settings.examDate;
    if (typeof settings.autoSpeak === "boolean") state.settings.autoSpeak = settings.autoSpeak;
    if (typeof settings.writingFirst === "boolean") state.settings.writingFirst = settings.writingFirst;
    state.settings.ts = Number(settings.ts) || 0;
    if (Array.isArray(raw.fresh) && Number.isFinite(raw.fresh[0]) && Array.isArray(raw.fresh[1])) {
      state.fresh = [raw.fresh[0], [...new Set(raw.fresh[1].filter((word) => typeof word === "string"))]];
    }
    if (raw.cards && typeof raw.cards === "object") {
      for (const [word, card] of Object.entries(raw.cards)) if (validCard(card)) state.cards[word] = card.slice(0, 8);
    }
    if (raw.log && typeof raw.log === "object") {
      for (const [day, entry] of Object.entries(raw.log)) {
        if (!/^\d+$/.test(day) || !Array.isArray(entry)) continue;
        state.log[day] = [0, 1, 2, 3, 4].map((index) => Math.max(0, Number(entry[index]) || 0));
      }
    }
    if (raw.spell && typeof raw.spell === "object") {
      for (const [word, item] of Object.entries(raw.spell)) {
        if (Array.isArray(item) && item.length >= 5 && item.every((value) => typeof value === "number" && Number.isFinite(value))) state.spell[word] = item.slice(0, 5);
      }
    }
    return state;
  }

  function loadState() {
    try {
      return normalizeState(JSON.parse(localStorage.getItem(STORE_KEY)));
    } catch {
      return emptyState();
    }
  }

  let state = loadState();
  let dirty = false; // 有尚未推送到云端的改动

  function saveState() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch {
      toast("浏览器存储空间不足，背单词进度未能保存");
    }
    dirty = true;
    renderEntry();
  }

  function logEntry(day) {
    if (!state.log[day]) state.log[day] = [0, 0, 0, 0, 0];
    return state.log[day];
  }

  /* ---------- 记忆调度（FSRS） ---------- */

  const initialDifficulty = (grade) => clamp(W[4] - (grade - 3) * W[5], 1, 10);

  function intervalFor(stability, fuzz) {
    let days = stability;
    if (fuzz && days >= 4) days *= 0.93 + Math.random() * 0.14; // 轻微打散，避免同一批词永远扎堆到期
    return clamp(Math.round(days), 1, MAX_INTERVAL);
  }

  // grade：1 忘了 / 2 模糊 / 3 认识 / 4 太简单。card 为空表示第一次见到这个词。
  function schedule(card, grade, day, fuzz) {
    const now = Math.floor(Date.now() / 1000);
    if (!card) {
      if (grade === 4) return [KNOWN_STABILITY, round2(initialDifficulty(4)), day + intervalFor(KNOWN_STABILITY, fuzz), day, 1, 0, now, 0];
      const stability = W[grade - 1];
      // 第一次没认出来的词，当天必须再回忆成功一次才算学过
      if (grade < 3) return [stability, round2(initialDifficulty(grade)), day, day, 1, 0, now, 1];
      return [stability, round2(initialDifficulty(grade)), day + intervalFor(stability, fuzz), day, 1, 0, now, 0];
    }
    const stability = card[S];
    const difficulty = card[D];
    if (card[ST] === 1) {
      // 巩固中：回忆成功才离开当天队列，不改变稳定度
      if (grade >= 3) return [stability, difficulty, day + intervalFor(stability, fuzz), day, card[REPS] + 1, card[LAPSES], now, 0];
      return [stability, difficulty, day, day, card[REPS] + 1, card[LAPSES], now, 1];
    }
    const elapsed = Math.max(0, day - card[LAST]);
    const recall = Math.pow(1 + (19 / 81) * (elapsed / stability), -0.5);
    const nextDifficulty = round2(clamp(W[7] * initialDifficulty(3) + (1 - W[7]) * (difficulty - W[6] * (grade - 3)), 1, 10));
    if (grade === 1) {
      const forgotten = W[11] * Math.pow(difficulty, -W[12]) * (Math.pow(stability + 1, W[13]) - 1) * Math.exp(W[14] * (1 - recall));
      return [round2(clamp(Math.min(forgotten, stability), 0.1, MAX_INTERVAL)), nextDifficulty, day, day, card[REPS] + 1, card[LAPSES] + 1, now, 1];
    }
    const growth = Math.exp(W[8]) * (11 - difficulty) * Math.pow(stability, -W[9]) * (Math.exp(W[10] * (1 - recall)) - 1)
      * (grade === 2 ? W[15] : 1) * (grade === 4 ? W[16] : 1);
    const nextStability = round2(clamp(stability * (1 + growth), 0.1, 3650));
    return [nextStability, nextDifficulty, day + intervalFor(nextStability, fuzz), day, card[REPS] + 1, card[LAPSES], now, 0];
  }

  function intervalLabel(card, grade, day) {
    const next = schedule(card, grade, day, false);
    if (next[ST] === 1) return "稍后再现";
    const days = next[DUE] - day;
    if (days < 30) return `${days} 天后`;
    if (days < 360) return `${Math.round(days / 30)} 个月后`;
    return "1 年后";
  }

  /* ---------- 词库 ---------- */

  let words = null; // [[单词, 音标, 释义, 例句, 例句翻译, 来源, 真题次数], ...]
  let wordIndex = null;
  let wordsPromise = null;

  function loadWords() {
    if (words) return Promise.resolve();
    if (wordsPromise) return wordsPromise;
    wordsPromise = new Promise((resolve, reject) => {
      const adopt = () => {
        words = window.KAOYAN_WORDS;
        wordIndex = new Map(words.map((entry) => [entry[0], entry]));
        resolve();
      };
      if (Array.isArray(window.KAOYAN_WORDS)) return adopt();
      const script = document.createElement("script");
      script.src = WORDS_SRC;
      script.onload = () => (Array.isArray(window.KAOYAN_WORDS) ? adopt() : reject(new Error("words-missing")));
      script.onerror = () => { script.remove(); reject(new Error("words-load-failed")); };
      document.head.appendChild(script);
    }).catch((error) => { wordsPromise = null; throw error; });
    return wordsPromise;
  }

  let writing = null; // 分组 -> 词
  let writingExtra = {}; // 大纲外的写作词 -> [音标, 释义]
  let writingAll = []; // 全部写作词，按分组顺序
  let writingFirstOrder = []; // 写作词中的大纲词，按词表顺序
  let writingPromise = null;

  function loadWriting() {
    if (writing) return Promise.resolve();
    if (writingPromise) return writingPromise;
    writingPromise = new Promise((resolve, reject) => {
      const adopt = () => {
        writing = window.KAOYAN_WRITING;
        writingExtra = window.KAOYAN_WRITING_EXTRA || {};
        writingAll = [...new Set(Object.values(writing).flat())];
        const inSyllabus = new Set(writingAll);
        writingFirstOrder = words ? words.filter((entry) => inSyllabus.has(entry[0])) : [];
        resolve();
      };
      if (window.KAOYAN_WRITING) return adopt();
      const script = document.createElement("script");
      script.src = WRITING_SRC;
      script.onload = () => (window.KAOYAN_WRITING ? adopt() : reject(new Error("writing-missing")));
      script.onerror = () => { script.remove(); reject(new Error("writing-load-failed")); };
      document.head.appendChild(script);
    }).catch((error) => { writingPromise = null; throw error; });
    return writingPromise;
  }

  // 大纲词直接取词库；大纲外的写作词只有音标和释义
  function entryOf(word) {
    const entry = wordIndex.get(word);
    if (entry) return entry;
    const extra = writingExtra[word];
    return extra ? [word, extra[0], extra[1], "", "", "", 0] : null;
  }

  function nextNewWords(count, exclude) {
    const result = [];
    if (count <= 0) return result;
    // 打开“新词优先学写作翻译词”时，先排写作词里的大纲词
    const order = state.settings.writingFirst && writingFirstOrder.length ? writingFirstOrder.concat(words) : words;
    for (const entry of order) {
      if (state.cards[entry[0]] || (exclude && exclude.has(entry[0])) || result.includes(entry[0])) continue;
      result.push(entry[0]);
      if (result.length >= count) break;
    }
    return result;
  }

  let gloss = null; // 例句中出现的词形 -> [音标, 释义, 词典词条, 原形]
  let glossPromise = null;
  let family = {}; // 大纲词 -> "派生词|派生词"

  const POS_NAMES = { a: "adj.", vt: "vt.", vi: "vi.", v: "v.", n: "n.", adv: "adv.", prep: "prep.", conj: "conj.", pron: "pron.", art: "art.", num: "num.", interj: "int.", aux: "aux.", pl: "pl." };

  // 把词典释义拆成 [词性, 释义] 行；没有词性标注的行词性为空
  function posLines(word) {
    const item = gloss && (gloss[word.toLowerCase()] || gloss[word]);
    if (!item || !item[1]) return [];
    return item[1].split("\n").map((line) => {
      const match = /^([a-z]+)\.\s*(.*)$/.exec(line);
      return match && POS_NAMES[match[1]] ? [POS_NAMES[match[1]], match[2]] : ["", line];
    });
  }

  function posTags(word) {
    return [...new Set(posLines(word).map((line) => line[0]).filter(Boolean))].join(" ");
  }

  function shortGloss(word) {
    const line = posLines(word).find((item) => item[1]);
    if (!line) return "";
    const text = line[1].replace(/\(.*?\)|（.*?）|\[.*?\]/g, "").trim();
    const parts = text.split(/[,，;；]/).map((part) => part.trim()).filter(Boolean);
    return parts.slice(0, 2).join("，").slice(0, 16);
  }

  // 卡片背面：按词性分列的释义 + 派生词
  function detailHtml(word) {
    if (!gloss) return "";
    const lines = posLines(word).filter((line) => line[0]);
    const members = (family[word] || "").split("|").filter(Boolean);
    const posHtml = lines.length ? `<ul class="vocab-pos">${lines.map(([pos, text]) => `<li><i>${pos}</i>${esc(text)}</li>`).join("")}</ul>` : "";
    const familyHtml = members.length ? `<div class="vocab-family"><h4>派生词</h4>${members.map((member) => `<button data-act="speak" data-value="${esc(member)}" type="button"><b lang="en">${esc(member)}</b><i>${posTags(member)}</i><span>${esc(shortGloss(member))}</span>${wordIndex.has(member) ? "<em>大纲</em>" : ""}</button>`).join("")}</div>` : "";
    return posHtml + familyHtml;
  }

  function loadGloss() {
    if (gloss) return Promise.resolve();
    if (glossPromise) return glossPromise;
    glossPromise = new Promise((resolve, reject) => {
      const adopt = () => { gloss = window.KAOYAN_GLOSS; family = window.KAOYAN_FAMILY || {}; resolve(); };
      if (window.KAOYAN_GLOSS) return adopt();
      const script = document.createElement("script");
      script.src = GLOSS_SRC;
      script.onload = () => (window.KAOYAN_GLOSS ? adopt() : reject(new Error("gloss-missing")));
      script.onerror = () => { script.remove(); reject(new Error("gloss-load-failed")); };
      document.head.appendChild(script);
    }).catch((error) => { glossPromise = null; throw error; });
    return glossPromise;
  }

  /* ---------- 统计 ---------- */

  function dueCounts(day = today()) {
    let review = 0;
    let learning = 0;
    for (const card of Object.values(state.cards)) {
      if (card[DUE] > day) continue;
      if (card[ST] === 1) learning += 1; else review += 1;
    }
    return { review, learning };
  }

  function overview() {
    const day = today();
    const total = words ? words.length : 0;
    let learned = 0;
    let mature = 0;
    let dueTomorrow = 0;
    for (const [word, card] of Object.entries(state.cards)) {
      if (wordIndex && !wordIndex.has(word)) continue;
      learned += 1;
      if (card[ST] === 0 && card[S] >= MATURE_STABILITY) mature += 1;
      if (card[DUE] === day + 1) dueTomorrow += 1;
    }
    const unseen = Math.max(0, total - learned);
    const entry = state.log[day] || [0, 0, 0, 0, 0];
    const quotaLeft = Math.min(unseen, Math.max(0, state.settings.newPerDay + entry[L_EXTRA] - entry[L_NEW]));
    let streak = 0;
    for (let cursor = state.log[day] && state.log[day][L_NEW] + state.log[day][L_REV] > 0 ? day : day - 1; ; cursor -= 1) {
      const item = state.log[cursor];
      if (!item || item[L_NEW] + item[L_REV] <= 0) break;
      streak += 1;
    }
    let reviews = 0;
    let again = 0;
    for (let cursor = day; cursor > day - 30; cursor -= 1) {
      const item = state.log[cursor];
      if (!item) continue;
      reviews += item[L_REV];
      again += item[L_AGAIN];
    }
    return {
      day, total, learned, mature, unseen, dueTomorrow, quotaLeft, streak,
      todayNew: entry[L_NEW], todayReview: entry[L_REV],
      retention: reviews >= 10 ? Math.round((1 - again / reviews) * 100) : null,
      ...dueCounts(day),
    };
  }

  /* ---------- 学习队列 ---------- */

  let session = null;

  function buildSession() {
    const day = today();
    const learning = [];
    const reviews = [];
    for (const [word, card] of Object.entries(state.cards)) {
      if (!wordIndex.has(word) || card[DUE] > day) continue;
      (card[ST] === 1 ? learning : reviews).push(word);
    }
    reviews.sort((a, b) => state.cards[a][DUE] - state.cards[b][DUE] || state.cards[a][S] - state.cards[b][S]);
    const fresh = nextNewWords(overview().quotaLeft);
    // 新词均匀穿插在复习之间，避免复习做完才开始学新词时已经疲劳
    const main = [];
    let reviewCursor = 0;
    let freshCursor = 0;
    while (reviewCursor < reviews.length || freshCursor < fresh.length) {
      const reviewShare = reviews.length ? reviewCursor / reviews.length : 1;
      const freshShare = fresh.length ? freshCursor / fresh.length : 1;
      if (reviewShare <= freshShare) main.push({ w: reviews[reviewCursor++], k: "r" });
      else main.push({ w: fresh[freshCursor++], k: "n" });
    }
    session = { main, learn: learning.map((word) => ({ w: word, at: 0 })), tick: 0, cur: null, revealed: false, undo: null, done: 0 };
    advance();
  }

  function advance() {
    session.revealed = false;
    session.typed = "";
    session.hint = 0;
    session.result = null;
    session.learn.sort((a, b) => a.at - b.at);
    if (session.learn.length && session.learn[0].at <= session.tick) session.cur = { w: session.learn.shift().w, k: "l" };
    else if (session.main.length) session.cur = session.main.shift();
    else if (session.learn.length) session.cur = { w: session.learn.shift().w, k: "l" };
    else session.cur = null;
  }

  function freshToday(day) {
    if (state.fresh[0] !== day) state.fresh = [day, []];
    return state.fresh[1];
  }

  // 今日清单：今天新学的词和今天复习过的词（直接标“太简单”的熟词不算）
  function todayWords() {
    const day = today();
    const fresh = (state.fresh[0] === day ? state.fresh[1] : []).filter((word) => state.cards[word] && wordIndex.has(word));
    const freshSet = new Set(fresh);
    const reviewed = [];
    for (const [word, card] of Object.entries(state.cards)) {
      if (card[LAST] !== day || freshSet.has(word) || !wordIndex.has(word)) continue;
      if (card[REPS] === 1 && card[S] === KNOWN_STABILITY) continue;
      reviewed.push(word);
    }
    return { day, fresh, reviewed };
  }

  const isKnownSkip = (card) => card[REPS] === 1 && card[S] === KNOWN_STABILITY && card[ST] === 0;

  /* ---------- 随时练：不改动复习安排，可以一直反复练 ---------- */

  const DRILL_SOURCES = { today: "今天的词", week: "近 7 天", all: "全部已学", hard: "易错词", writing: "写作翻译" };
  const DRILL_MODES = { recall: "看词想义", spell: "看义拼写" };

  function loadDrillPick() {
    try {
      const raw = JSON.parse(localStorage.getItem(DRILL_KEY)) || {};
      return { src: DRILL_SOURCES[raw.src] ? raw.src : "today", mode: DRILL_MODES[raw.mode] ? raw.mode : "recall", cat: typeof raw.cat === "string" ? raw.cat : "" };
    } catch {
      return { src: "today", mode: "recall", cat: "" };
    }
  }
  let drillPick = loadDrillPick();
  let lastDrill = null;

  // 最近一组没想起来的词：当天有效，关掉页面也还在
  function loadMissed() {
    try {
      const raw = JSON.parse(localStorage.getItem(MISSED_KEY));
      if (raw && raw.day === today() && Array.isArray(raw.words) && raw.words.length) return { day: raw.day, words: raw.words.filter((word) => typeof word === "string"), mode: raw.mode === "spell" ? "spell" : "recall" };
    } catch { /* 忽略 */ }
    return null;
  }
  function saveMissed(words, mode) {
    try {
      if (words.length) localStorage.setItem(MISSED_KEY, JSON.stringify({ day: today(), words, mode }));
      else localStorage.removeItem(MISSED_KEY);
    } catch { /* 忽略 */ }
  }
  function currentMissed() {
    const missed = loadMissed();
    if (!missed || !words) return null;
    missed.words = missed.words.filter((word) => entryOf(word));
    return missed.words.length ? missed : null;
  }

  // 只练上一组没想起来的词
  function missedButtons(missed, mode, compact) {
    const other = mode === "spell" ? "recall" : "spell";
    const label = mode === "spell" ? `再拼这 ${missed.length} 个` : `只过没想起来的 ${missed.length} 个`;
    return `<div class="vocab-cram-actions${compact ? " compact" : ""}">
      <button class="vocab-primary" data-act="drill-missed" data-value="${mode}" type="button">${label}</button>
      <button class="vocab-secondary" data-act="drill-missed" data-value="${other}" type="button">${other === "spell" ? "拼写这些" : "看词想义"}</button>
    </div>`;
  }
  const drillCount = new Map(); // 本次打开页面以来每个词被练过几次，用来轮换

  function setDrillPick(patch) {
    drillPick = { ...drillPick, ...patch };
    try { localStorage.setItem(DRILL_KEY, JSON.stringify(drillPick)); } catch { /* 忽略 */ }
    renderHome();
  }

  function spellHard(word) {
    const item = state.spell[word];
    return Boolean(item && item[P_WRONG] > 0 && item[P_STREAK] < SPELL_MASTERED);
  }

  function drillPool(src, cat) {
    const day = today();
    if (src === "today") {
      const { fresh, reviewed } = todayWords();
      return [...fresh, ...reviewed];
    }
    if (src === "writing") {
      if (!writing) return [];
      return (cat && writing[cat] ? writing[cat] : writingAll).filter((word) => entryOf(word));
    }
    const pool = [];
    for (const [word, card] of Object.entries(state.cards)) {
      if (!wordIndex.has(word) || isKnownSkip(card)) continue;
      if (src === "week" && card[LAST] < day - 6) continue;
      if (src === "hard" && !(card[LAPSES] > 0 || card[ST] === 1 || card[D] >= 7 || spellHard(word))) continue;
      pool.push(word);
    }
    if (src === "hard") for (const word of Object.keys(state.spell)) if (spellHard(word) && !pool.includes(word) && entryOf(word)) pool.push(word);
    return pool;
  }

  // 越该练的越靠前：本次练得少的、拼写不熟的、快忘的
  function drillScore(word, mode, day) {
    if (mode === "spell") {
      const item = state.spell[word];
      if (!item) return 1;
      return item[P_STREAK] >= SPELL_MASTERED ? 3 + item[P_STREAK] : 2 - item[P_WRONG] / (item[P_RIGHT] + item[P_WRONG] + 1);
    }
    const card = state.cards[word];
    if (!card) return 0.5;
    return Math.pow(1 + (19 / 81) * (Math.max(0, day - card[LAST]) / card[S]), -0.5);
  }

  function shuffle(list) {
    for (let index = list.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [list[index], list[swap]] = [list[swap], list[index]];
    }
    return list;
  }

  // only：只练这些词（上一组没想起来的），base：它们来自哪一组，练完“再来一遍”回到那一组
  function startDrill(src = drillPick.src, mode = drillPick.mode, cat = drillPick.cat, only = null, base = null) {
    const day = today();
    let pool = only ? only.filter((word) => entryOf(word)) : drillPool(src, cat);
    if (!pool.length) return src === "today" ? renderList() : renderHome();
    if (!only && src !== "today") {
      const keyed = pool.map((word) => [word, drillCount.get(word) || 0, drillScore(word, mode, day), Math.random()]);
      keyed.sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
      pool = keyed.slice(0, DRILL_BATCH).map((item) => item[0]);
    }
    shuffle(pool);
    pool.forEach((word) => drillCount.set(word, (drillCount.get(word) || 0) + 1));
    session = { cram: true, src, mode, cat, only: Boolean(only), base: base || { src, mode, cat }, total: pool.length, main: pool.map((word) => ({ w: word, k: "c" })), learn: [], tick: 0, cur: null, revealed: false, undo: null, done: 0, missed: new Set(), right: 0 };
    advance();
    renderStudy();
    if (mode === "spell" && !gloss) loadGloss().catch(() => { /* 只影响英美拼写互认 */ });
  }

  function rate(grade) {
    const current = session && session.cur;
    if (!current || !session.revealed) return;
    if (session.cram) {
      session.tick += 1;
      if (grade <= 2) { session.missed.add(current.w); session.learn.push({ w: current.w, at: session.tick + 4 }); }
      else if (!session.missed.has(current.w)) session.right += 1;
      else session.done += 1;
      advance();
      return renderStudy();
    }
    const day = today();
    const word = current.w;
    const previous = state.cards[word];
    if (grade === 4 && current.k === "l") grade = 3;
    session.undo = {
      word,
      card: previous ? previous.slice() : null,
      log: state.log[day] ? state.log[day].slice() : null,
      day,
      main: session.main.slice(),
      learn: session.learn.map((item) => ({ ...item })),
      tick: session.tick,
      cur: { ...current },
      done: session.done,
      fresh: [state.fresh[0], state.fresh[1].slice()],
    };
    const next = schedule(previous, grade, day, true);
    state.cards[word] = next;
    const entry = logEntry(day);
    if (current.k === "n") {
      if (grade === 4) {
        entry[L_KNOWN] += 1;
        // 熟词不占每日新词名额，补一个真正的生词
        const queued = new Set(session.main.map((item) => item.w));
        session.learn.forEach((item) => queued.add(item.w));
        const [replacement] = nextNewWords(1, queued);
        if (replacement) session.main.push({ w: replacement, k: "n" });
      } else {
        entry[L_NEW] += 1;
        const fresh = freshToday(day);
        if (!fresh.includes(word)) fresh.push(word);
      }
    } else if (current.k === "r") {
      entry[L_REV] += 1;
      if (grade === 1) entry[L_AGAIN] += 1;
    }
    session.tick += 1;
    session.done += 1;
    if (next[ST] === 1) session.learn.push({ w: word, at: session.tick + (grade === 1 ? 3 : 7) });
    saveState();
    advance();
    renderStudy();
  }

  function undo() {
    const snapshot = session && session.undo;
    if (!snapshot) return;
    if (snapshot.card) state.cards[snapshot.word] = snapshot.card; else delete state.cards[snapshot.word];
    if (snapshot.log) state.log[snapshot.day] = snapshot.log; else delete state.log[snapshot.day];
    session.main = snapshot.main;
    session.learn = snapshot.learn;
    session.tick = snapshot.tick;
    session.cur = snapshot.cur;
    session.done = snapshot.done;
    state.fresh = snapshot.fresh;
    session.revealed = true;
    session.undo = null;
    saveState();
    renderStudy();
  }

  /* ---------- 拼写 ---------- */

  // 英式、美式拼写互认：只有词典里确实有这个拼法才算
  function spellingVariants(word) {
    const forms = new Set();
    const swaps = [[/isation$/, "ization"], [/ization$/, "isation"], [/ise$/, "ize"], [/ize$/, "ise"], [/yse$/, "yze"], [/yze$/, "yse"], [/our$/, "or"], [/or$/, "our"], [/tre$/, "ter"], [/ter$/, "tre"], [/fil$/, "fill"], [/fill$/, "fil"], [/ogue$/, "og"]];
    for (const [pattern, replacement] of swaps) if (pattern.test(word)) forms.add(word.replace(pattern, replacement));
    forms.delete(word);
    return [...forms].filter((form) => gloss && gloss[form]);
  }

  const normalizeTyped = (value) => value.trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ").toLowerCase();

  function spellingMatches(typed, word) {
    const answer = word.toLowerCase();
    return typed === answer || spellingVariants(answer).includes(typed);
  }

  // previous：这次作答之前的记录（改判时从它重新算）；hinted：看了提示才拼对，不算连续拼对
  function recordSpelling(word, right, previous, hinted) {
    const day = today();
    const item = previous ? previous.slice() : [0, 0, 0, 0, 0];
    if (right) { item[P_RIGHT] += 1; if (!hinted) item[P_STREAK] += 1; } else { item[P_WRONG] += 1; item[P_STREAK] = 0; }
    item[P_DAY] = day;
    item[P_TS] = Math.floor(Date.now() / 1000);
    state.spell[word] = item;
    saveState();
  }

  function checkSpelling() {
    const current = session && session.cur;
    if (!current || session.revealed) return;
    const typed = normalizeTyped(session.typed || "");
    if (!typed) return;
    const word = current.w;
    const right = spellingMatches(typed, word);
    const first = !session.missed.has(word) && current.k !== "l";
    const previous = state.spell[word] ? state.spell[word].slice() : null;
    session.revealed = true;
    session.result = { right, typed, previous, counted: first };
    // 同一组里重拼的不再计数
    if (first) recordSpelling(word, right, previous, session.hint > 0);
    if (right) speak(entryOf(word)[0]);
    renderStudy();
  }

  // 其实拼对了（比如另一种合理拼法）：改判为拼对
  function acceptSpelling() {
    const result = session && session.result;
    if (!result || result.right) return;
    result.right = true;
    if (result.counted) recordSpelling(session.cur.w, true, result.previous, session.hint > 0);
    renderStudy();
  }

  function nextSpelling() {
    if (!session || !session.revealed || !session.result) return;
    rate(session.result.right && !session.hint ? 3 : 1);
  }

  // 正确拼写，标出拼错的那一段
  function spellingDiff(typed, answer) {
    const lower = answer.toLowerCase();
    let start = 0;
    while (start < typed.length && start < lower.length && typed[start] === lower[start]) start += 1;
    let end = 0;
    while (end < typed.length - start && end < lower.length - start && typed[typed.length - 1 - end] === lower[lower.length - 1 - end]) end += 1;
    const mark = (text, from, to) => `${esc(text.slice(0, from))}<mark>${esc(text.slice(from, to)) || "&nbsp;"}</mark>${esc(text.slice(to))}`;
    return { answer: mark(answer, start, answer.length - end), typed: mark(typed, start, typed.length - end) };
  }

  function hintPattern(word, shown) {
    return [...word].map((char, index) => (index < shown || !/[a-z]/i.test(char) ? char : "_")).join(" ");
  }

  /* ---------- 发音 ---------- */

  function speak(text) {
    if (!("speechSynthesis" in window) || !text) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "en-GB";
      utterance.rate = 0.9;
      window.speechSynthesis.speak(utterance);
    } catch { /* 浏览器不支持朗读时静默跳过 */ }
  }

  /* ---------- 云同步（复用照护记录的 GitHub 私有仓库配置） ---------- */

  let syncing = false;
  let syncNote = "";

  function cloudConfig() {
    try {
      // syncConfig、githubRequest 等来自 app.js
      if (typeof syncConfig === "undefined" || !syncConfig || typeof githubRequest !== "function") return null;
      return syncConfig;
    } catch {
      return null;
    }
  }

  function mergeRemote(remote) {
    let changed = false;
    for (const [word, card] of Object.entries(remote.cards)) {
      const local = state.cards[word];
      if (!local || card[TS] > local[TS]) { state.cards[word] = card; changed = true; }
    }
    for (const [day, entry] of Object.entries(remote.log)) {
      const local = state.log[day];
      if (!local) { state.log[day] = entry; changed = true; continue; }
      entry.forEach((value, index) => { if (value > local[index]) { local[index] = value; changed = true; } });
    }
    for (const [word, item] of Object.entries(remote.spell)) {
      const local = state.spell[word];
      if (!local || item[P_TS] > local[P_TS]) { state.spell[word] = item; changed = true; }
    }
    if (remote.settings.ts > state.settings.ts) { state.settings = remote.settings; changed = true; }
    if (remote.fresh[0] > state.fresh[0]) { state.fresh = remote.fresh; changed = true; }
    else if (remote.fresh[0] === state.fresh[0]) {
      for (const word of remote.fresh[1]) if (!state.fresh[1].includes(word)) { state.fresh[1].push(word); changed = true; }
    }
    return changed;
  }

  function canonical(value) {
    const sortKeys = (object) => Object.keys(object).sort().map((key) => [key, object[key]]);
    return JSON.stringify([value.settings.newPerDay, value.settings.examDate, value.settings.autoSpeak, value.settings.writingFirst, sortKeys(value.cards), sortKeys(value.log), value.fresh[0], value.fresh[1].slice().sort(), sortKeys(value.spell)]);
  }

  async function cloudSync() {
    const config = cloudConfig();
    if (!config || syncing) return;
    syncing = true;
    syncNote = "正在同步背单词进度…";
    renderSyncNote();
    try {
      const url = `${githubRepositoryApi(config)}/contents/${CLOUD_PATH}`;
      let completed = false;
      for (let attempt = 0; attempt < 3 && !completed; attempt += 1) {
        const response = await githubRequest(url, config, { headers: { Accept: "application/vnd.github.object+json" }, cache: "no-store" });
        let sha = null;
        let remote = null;
        if (response.status !== 404) {
          if (!response.ok) throw new Error("github-api-error");
          const file = await response.json();
          sha = file.sha;
          remote = normalizeState(JSON.parse(new TextDecoder().decode(base64ToBytes(file.content))));
        }
        if (remote && mergeRemote(remote)) {
          localStorage.setItem(STORE_KEY, JSON.stringify(state));
          renderEntry();
          if (panelOpen() && view === "home") renderHome();
        }
        if (remote && canonical(remote) === canonical(state)) { completed = true; break; }
        if (!Object.keys(state.cards).length && !Object.keys(state.spell).length && !remote) { completed = true; break; }
        const body = {
          message: "Sync vocabulary progress",
          content: bytesToBase64(new TextEncoder().encode(JSON.stringify({ app: "考研背单词", syncedAt: new Date().toISOString(), ...state }))),
          branch: "main",
        };
        if (sha) body.sha = sha;
        const written = await githubRequest(url, config, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (written.ok) completed = true;
        else if (written.status !== 409 && written.status !== 422) throw new Error("github-api-error");
      }
      if (!completed) throw new Error("github-sync-conflict");
      dirty = false;
      syncNote = "进度已同步到 GitHub 私有仓库";
    } catch {
      syncNote = "云同步暂时失败，进度已保存在本机，下次打开会重试";
    } finally {
      syncing = false;
      renderSyncNote();
    }
  }

  /* ---------- 界面 ---------- */

  let backdrop = null;
  let panel = null;
  let view = "home";
  const panelOpen = () => Boolean(backdrop && !backdrop.hidden);

  function toast(message) {
    try { if (typeof showToast === "function") showToast(message); } catch { /* 忽略 */ }
  }

  function renderEntry() {
    const hint = document.getElementById("vocabEntryHint");
    if (!hint) return;
    const { review, learning } = dueCounts();
    const due = review + learning;
    const learned = Object.keys(state.cards).length;
    hint.textContent = due ? `今日待复习 ${due} 词` : learned ? `已学 ${learned} 词` : "考研大纲 5530 词";
    const badge = document.getElementById("vocabEntryBadge");
    if (badge) { badge.hidden = !due; badge.textContent = due > 99 ? "99+" : String(due); }
  }

  function ensurePanel() {
    if (backdrop) return;
    backdrop = document.createElement("div");
    backdrop.className = "vocab-backdrop";
    backdrop.hidden = true;
    backdrop.innerHTML = '<section class="vocab-panel" role="dialog" aria-modal="true" aria-label="考研背单词"></section>';
    document.body.appendChild(backdrop);
    panel = backdrop.firstElementChild;
    backdrop.addEventListener("click", (event) => { if (event.target === backdrop) closePanel(); });
    panel.addEventListener("click", onPanelClick);
    panel.addEventListener("change", onPanelChange);
    panel.addEventListener("input", onPanelInput);
    panel.addEventListener("submit", onPanelSubmit);
  }

  function openPanel() {
    ensurePanel();
    backdrop.hidden = false;
    document.body.style.overflow = "hidden";
    view = "home";
    panel.innerHTML = `${headerHtml()}<p class="vocab-loading">正在载入词库…</p>`;
    loadWords().then(() => loadWriting().catch(() => { /* 没有写作词表也能正常背 */ })).then(() => {
      if (!panelOpen() || view !== "home") return;
      renderHome();
      cloudSync();
      loadGloss().catch(() => { /* 点词时会再试一次 */ });
    }).catch(() => {
      if (panelOpen()) panel.innerHTML = `${headerHtml()}<p class="vocab-loading">词库载入失败，请检查网络后重试。</p><button class="vocab-primary" data-act="retry" type="button">重新载入</button>`;
    });
  }

  function closePanel() {
    if (!panelOpen()) return;
    backdrop.hidden = true;
    document.body.style.overflow = "";
    session = null;
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    renderEntry();
    if (dirty) cloudSync();
  }

  function headerHtml() {
    return `<header class="vocab-header">
      <span class="vocab-header-icon" aria-hidden="true">📖</span>
      <div><p class="eyebrow">考研英语 · 大纲 5530 词</p><h2>背单词</h2></div>
      <button class="modal-close" data-act="close" type="button" aria-label="关闭">×</button>
    </header>`;
  }

  function planHtml(info) {
    const { newPerDay, examDate } = state.settings;
    const lines = [];
    if (!info.unseen) {
      lines.push("全部新词已学完，之后每天把到期的复习清零即可。");
    } else {
      const days = Math.ceil(info.unseen / newPerDay);
      lines.push(`按每天 ${newPerDay} 个新词，最晚 <b>${formatDay(info.day + days)}</b> 学完全部新词（熟词点“太简单”不占名额，实际会更快）。`);
    }
    let adopt = "";
    const examDay = dateInputToDay(examDate);
    if (examDay !== null) {
      const left = examDay - info.day;
      if (left <= 0) {
        lines.push("考试日期已到，祝顺利！");
      } else if (info.unseen) {
        const studyDays = Math.max(1, left - Math.min(7, Math.floor(left / 4)));
        const needed = Math.ceil(info.unseen / studyDays);
        if (needed > 150) {
          lines.push(`距考试 <b>${left}</b> 天，学完全部新词需要每天 ${needed} 个，不现实。词表已把高频、偏难的词排在前面，按顺序背到哪里算哪里，优先保证每天复习清零。`);
        } else if (needed > newPerDay) {
          lines.push(`距考试 <b>${left}</b> 天。想在考前留出复习时间并学完，需要每天约 <b>${needed}</b> 个新词。`);
          adopt = `<button class="vocab-link" data-act="adopt" data-value="${needed}" type="button">改为每天 ${needed} 个</button>`;
        } else {
          lines.push(`距考试 <b>${left}</b> 天，当前节奏可以在考前学完并留出复习时间。`);
        }
      } else {
        lines.push(`距考试 <b>${left}</b> 天。`);
      }
    }
    const chips = NEW_PER_DAY_CHOICES.includes(newPerDay) ? NEW_PER_DAY_CHOICES : [...NEW_PER_DAY_CHOICES, newPerDay].sort((a, b) => a - b);
    return `<section class="vocab-block">
      <h3>学习计划</h3>
      <div class="vocab-field"><span>每天新词</span><div class="vocab-chips">${chips.map((count) => `<button class="${count === newPerDay ? "active" : ""}" data-act="pace" data-value="${count}" type="button">${count}</button>`).join("")}</div></div>
      <label class="vocab-field"><span>考试日期</span><input id="vocabExamDate" type="date" value="${esc(examDate)}" /></label>
      <p class="vocab-plan-note">${lines.join("<br>")} ${adopt}</p>
      <label class="vocab-toggle"><input id="vocabAutoSpeak" type="checkbox" ${state.settings.autoSpeak ? "checked" : ""} /><span>出现单词时自动朗读</span></label>
      ${writing ? `<label class="vocab-toggle"><input id="vocabWritingFirst" type="checkbox" ${state.settings.writingFirst ? "checked" : ""} /><span>新词优先学写作翻译高频词（${writingFirstOrder.length} 个大纲词）</span></label>` : ""}
    </section>`;
  }

  // 上一组没想起来的词还在：给个入口，不用整组重来或去清单里找
  function missedEntry() {
    const missed = currentMissed();
    if (!missed) return "";
    return `<div class="vocab-missed"><p>上一组没想起来的 <b>${missed.words.length}</b> 个：<span lang="en">${missed.words.slice(0, 8).map(esc).join("、")}${missed.words.length > 8 ? " …" : ""}</span></p>${missedButtons(missed.words, missed.mode, true)}</div>`;
  }

  function drillHtml() {
    const sources = Object.entries(DRILL_SOURCES).filter(([key]) => key !== "writing" || writing);
    const counts = Object.fromEntries(sources.map(([key]) => [key, drillPool(key, key === "writing" ? drillPick.cat : "").length]));
    const pick = drillPick;
    const size = pick.src === "today" ? counts.today : Math.min(DRILL_BATCH, counts[pick.src] || 0);
    const chip = (act, value, label, active) => `<button class="${active ? "active" : ""}" data-act="${act}" data-value="${esc(value)}" type="button">${label}</button>`;
    let extra = "";
    if (pick.src === "writing" && writing) {
      const spelled = writingAll.filter((word) => state.spell[word] && state.spell[word][P_STREAK] >= SPELL_MASTERED).length;
      extra = `<div class="vocab-cats">${chip("drill-cat", "", "全部", !pick.cat)}${Object.keys(writing).map((cat) => chip("drill-cat", cat, cat, pick.cat === cat)).join("")}</div>
        <p class="vocab-drill-note">作文、翻译里最常用来表达观点、因果和社会话题的词，共 ${writingAll.length} 个，会拼 ${spelled} 个。写作要能拼出来，建议多用“看义拼写”。</p>`;
    }
    const empty = { today: "今天还没有背过单词", week: "近 7 天没有背过的词", all: "还没有学过的词", hard: "暂时没有易错词：复习时忘过、拼写拼错过的词会出现在这里", writing: "写作词表载入失败" }[pick.src];
    return `<section class="vocab-block vocab-drill">
      <h3>随时练 <small>不影响复习安排，可以一直练</small></h3>
      ${missedEntry()}
      <div class="vocab-field"><span>练哪些</span><div class="vocab-chips vocab-chips-wrap">${sources.map(([key, label]) => chip("drill-src", key, `${label}<small>${counts[key]}</small>`, pick.src === key)).join("")}</div></div>
      ${extra}
      <div class="vocab-field"><span>怎么练</span><div class="vocab-chips">${Object.entries(DRILL_MODES).map(([key, label]) => chip("drill-mode", key, label, pick.mode === key)).join("")}</div></div>
      ${size ? `<button class="vocab-secondary" data-act="drill" type="button">开始${DRILL_MODES[pick.mode]} · ${size} 词${pick.src === "today" ? "" : "一组，练完可以接着练"}</button>` : `<p class="vocab-drill-note">${empty}</p>`}
    </section>`;
  }

  function renderHome() {
    const oldBody = view === "home" && panel.querySelector(".vocab-body");
    const scroll = oldBody ? oldBody.scrollTop : 0;
    view = "home";
    const info = overview();
    const pending = info.review + info.learning + info.quotaLeft;
    const learningCount = info.learned - info.mature;
    const percent = (count) => (info.total ? (count / info.total) * 100 : 0);
    const todayList = todayWords();
    const listed = todayList.fresh.length + todayList.reviewed.length;
    let action;
    if (pending) {
      action = `<button class="vocab-primary" data-act="start" type="button">${info.todayNew + info.todayReview ? "继续学习" : "开始今天的学习"} · ${pending} 词</button>`;
    } else {
      action = `<p class="vocab-done-note">✓ 今天的任务已完成${info.dueTomorrow ? `，明天有 ${info.dueTomorrow} 词到期` : ""}</p>
        ${info.unseen ? `<button class="vocab-secondary" data-act="extra" type="button">还有精力，再学 ${Math.min(EXTRA_BATCH, info.unseen)} 个新词</button>` : ""}`;
    }
    panel.innerHTML = `${headerHtml()}
      <div class="vocab-body">
        <section class="vocab-today">
          <div class="vocab-today-counts">
            <div><strong>${info.review + info.learning}</strong><small>待复习</small></div>
            <div><strong>${info.quotaLeft}</strong><small>今日新词</small></div>
            <div><strong>${info.todayNew + info.todayReview}</strong><small>今天已背</small></div>
          </div>
          ${action}
          ${listed ? `<button class="vocab-secondary vocab-list-entry" data-act="list" type="button">今日清单 · ${listed} 词，可以再过一遍</button>` : ""}
        </section>
        <section class="vocab-block">
          <h3>总进度 <small>${info.learned} / ${info.total}</small></h3>
          <div class="vocab-progress" role="img" aria-label="已掌握 ${info.mature} 词，学习中 ${learningCount} 词，未学 ${info.unseen} 词">
            <i class="mature" style="width:${percent(info.mature)}%"></i><i class="learning" style="width:${percent(learningCount)}%"></i>
          </div>
          <div class="vocab-legend"><span><i class="mature"></i>已掌握 ${info.mature}</span><span><i class="learning"></i>学习中 ${learningCount}</span><span><i></i>未学 ${info.unseen}</span></div>
          <div class="vocab-stats">
            <div><strong>${info.streak}</strong><small>连续天数</small></div>
            <div><strong>${info.retention === null ? "--" : `${info.retention}%`}</strong><small>近 30 天复习记住率</small></div>
            <div><strong>${info.dueTomorrow}</strong><small>明天到期</small></div>
          </div>
        </section>
        ${drillHtml()}
        ${planHtml(info)}
        <details class="vocab-method">
          <summary>这套背法是怎么安排的</summary>
          <ul>
            <li><b>先回忆再看答案。</b>看到单词先自己想中文意思，再翻面核对——主动回忆比反复看释义记得牢得多。考研主要考阅读中认词，所以只练“见词知义”。</li>
            <li><b>快忘的时候才复习。</b>按记忆曲线给每个词单独排下次复习时间：记得越稳间隔越长（1 天 → 几天 → 几周 → 几个月），忘了就缩短并在当天再出现，直到想起来为止。</li>
            <li><b>先背最值的词。</b>词表按“真题词频 × 难度 × 学术词”排序，高频又容易丢分的词排在前面；早就认识的词点“太简单”直接跳过，不占每日名额。</li>
            <li><b>每天先把复习清零，</b>再学新词。复习堆积比少学几个新词损失大得多；实在忙的那天只做复习也可以。</li>
            <li><b>随时练</b>可以一直反复练今天的词、近 7 天的词、全部已学、易错词或写作翻译高频词，每组 20 个，优先出本次练得少、快忘、拼错过的词；它只加深印象，不改变上面的复习安排。</li>
            <li><b>看义拼写</b>看中文和例句拼出单词，作文和翻译要用的词光认识不够。拼错的词这一组里会再出现，也会进入“易错词”；英式、美式拼法都算对。</li>
            <li>如实评分：<b>忘了</b> = 想不起来或想错；<b>模糊</b> = 想了很久才对；<b>认识</b> = 很快想起；<b>太简单</b> = 不用想。</li>
          </ul>
        </details>
        <p class="vocab-footnote"><span id="vocabSyncNote"></span>词库来自 <a href="https://github.com/exam-data/NETEMVocabulary" target="_blank" rel="noreferrer">exam-data/NETEMVocabulary</a>（CC BY-NC-SA 4.0），例句多取自考研真题，译文为机器翻译；词性、点词释义来自 <a href="https://github.com/skywind3000/ECDICT" target="_blank" rel="noreferrer">ECDICT</a>（MIT），写作翻译词表为手工整理，派生关系来自 <a href="https://wordnet.princeton.edu/" target="_blank" rel="noreferrer">WordNet</a>。</p>
      </div>`;
    if (scroll) panel.querySelector(".vocab-body").scrollTop = scroll;
    renderSyncNote();
  }

  function renderSyncNote() {
    const node = document.getElementById("vocabSyncNote");
    if (!node) return;
    const text = cloudConfig() ? syncNote : "进度保存在当前浏览器；在“数据管理”开启 GitHub 云同步后可多设备续背。";
    node.textContent = text ? `${text} ` : "";
  }

  // 例句拆成可点的单词；当前背的词（含词形变化）高亮
  function sentenceHtml(sentence, word) {
    const stem = (word.length > 4 ? word.replace(/(e|y)$/i, "") : word).toLowerCase();
    const token = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;
    let html = "";
    let last = 0;
    let match;
    while ((match = token.exec(sentence))) {
      const key = match[0].replace(/’/g, "'").toLowerCase();
      html += esc(sentence.slice(last, match.index));
      html += `<span class="vocab-tok${key.startsWith(stem) ? " target" : ""}" data-act="gloss" data-value="${esc(key)}">${esc(match[0])}</span>`;
      last = match.index + match[0].length;
    }
    return html + esc(sentence.slice(last));
  }

  function glossHtml(key) {
    if (!gloss) return '<p class="vocab-gloss-empty">正在载入释义…</p>';
    const base = key.replace(/'s$/, "").replace(/s'$/, "s");
    const item = gloss[key] || gloss[base];
    const syllabus = wordIndex.get(key) || wordIndex.get(base) || (item && (wordIndex.get(item[3]) || wordIndex.get(item[2])));
    if (!item && !syllabus) return `<p class="vocab-gloss-empty"><b lang="en">${esc(key)}</b> 暂无释义（多为人名、地名或原文拼写）</p>`;
    const shown = (item && item[2]) || (gloss[key] || !item ? key : base);
    const lemma = item && item[3] && item[3].toLowerCase() !== shown.toLowerCase() ? item[3] : "";
    const lemmaItem = lemma ? gloss[lemma.toLowerCase()] : null;
    const phonetic = syllabus && syllabus[0].toLowerCase() === shown.toLowerCase() ? syllabus[1] : item && item[0] ? `/${item[0]}/` : "";
    const lines = (text) => esc(text).split("\n").join("<br>");
    return `<p class="vocab-gloss-head"><b lang="en">${esc(shown)}</b>${phonetic ? `<span lang="en">${esc(phonetic)}</span>` : ""}<button data-act="speak" data-value="${esc(shown)}" type="button" aria-label="朗读 ${esc(shown)}">🔊</button></p>
      ${item && item[1] ? `<p>${lines(item[1])}</p>` : ""}
      ${lemma ? `<p class="vocab-gloss-lemma">原形 <b lang="en">${esc(lemma)}</b>${lemmaItem && lemmaItem[1] ? `<br>${lines(lemmaItem[1])}` : ""}</p>` : ""}
      ${syllabus ? `<p class="vocab-gloss-syllabus"><i>大纲词</i><span lang="en">${esc(syllabus[0])}</span> ${esc(syllabus[2])}</p>` : ""}`;
  }

  function showGloss(target) {
    const box = panel.querySelector(".vocab-gloss");
    if (!box) return;
    const wasActive = target.classList.contains("active");
    panel.querySelectorAll(".vocab-tok.active").forEach((node) => node.classList.remove("active"));
    if (wasActive) { box.hidden = true; box.innerHTML = ""; return; }
    target.classList.add("active");
    const key = target.dataset.value;
    box.hidden = false;
    box.innerHTML = glossHtml(key);
    if (!gloss) {
      loadGloss().then(() => {
        if (target.isConnected && target.classList.contains("active")) box.innerHTML = glossHtml(key);
      }).catch(() => {
        if (target.isConnected && target.classList.contains("active")) box.innerHTML = '<p class="vocab-gloss-empty">释义载入失败，请检查网络后再点一次。</p>';
      });
    }
  }

  function renderStudy() {
    view = "study";
    const current = session.cur;
    if (!current) return session.cram ? renderCramDone() : renderFinished();
    const cram = Boolean(session.cram);
    if (cram && session.mode === "spell") return renderSpell();
    const entry = entryOf(current.w);
    const card = state.cards[current.w];
    const day = today();
    const remaining = { r: 0, n: 0, c: 0 };
    session.main.forEach((item) => { remaining[item.k] += 1; });
    if (current.k !== "l") remaining[current.k] += 1;
    const learnLeft = session.learn.length + (current.k === "l" ? 1 : 0);
    const kind = cram ? ["重温", "learn"] : { n: ["新词", "new"], r: ["复习", "review"], l: ["巩固", "learn"] }[current.k];
    const grades = cram ? [[1, "没记住", "again", "稍后再现"], [3, "记住了", "good", "下一个"]] : [[1, "忘了", "again"], [2, "模糊", "hard"], [3, "认识", "good"]];
    if (!cram && current.k !== "l") grades.push([4, "太简单", "easy"]);
    if (session.revealed && !gloss) {
      // 词性和派生词数据还没到：到了以后补上
      loadGloss().then(() => {
        if (view === "study" && session && session.cur === current && session.revealed && !panel.querySelector(".vocab-tok.active")) renderStudy();
      }).catch(() => { /* 没有这部分数据也不影响背词 */ });
    }
    const back = session.revealed ? `
      <div class="vocab-answer">
        <p class="vocab-meaning">${esc(entry[2])}</p>
        ${detailHtml(entry[0])}
        ${entry[3] ? `<blockquote><p lang="en">${sentenceHtml(entry[3], entry[0])}</p><div class="vocab-gloss" hidden aria-live="polite"></div><p class="vocab-translation">${esc(entry[4])}</p><p class="vocab-source">${esc(entry[5])}${entry[6] ? ` · 考研真题出现 ${entry[6]} 次` : ""} · 点例句里的单词看释义</p></blockquote>` : ""}
      </div>` : `<p class="vocab-prompt">先在心里说出中文意思，再看答案</p>`;
    const footer = session.revealed
      ? `<div class="vocab-grades" style="grid-template-columns:repeat(${grades.length},1fr)">${grades.map(([grade, label, tone, note]) => `<button class="${tone}" data-act="rate" data-value="${grade}" type="button"><b>${label}</b><small>${note || intervalLabel(card, grade, day)}</small></button>`).join("")}</div>`
      : `<button class="vocab-primary" data-act="reveal" type="button">显示答案</button>`;
    panel.innerHTML = `
      <header class="vocab-study-bar">
        <button class="vocab-link" data-act="home" type="button">‹ 返回</button>
        ${cram
    ? `<p><span class="learn">${drillTitle()} · 剩余 ${remaining.c + session.learn.length + (current.k === "l" ? 1 : 0)}</span></p><span class="vocab-bar-spacer"></span>`
    : `<p><span class="review">复习 ${remaining.r}</span><span class="new">新词 ${remaining.n}</span><span class="learn">巩固 ${learnLeft}</span></p>
        <button class="vocab-link" data-act="undo" type="button" ${session.undo ? "" : "disabled"}>撤销</button>`}
      </header>
      <div class="vocab-card" ${session.revealed ? "" : 'data-act="reveal"'}>
        <span class="vocab-kind ${kind[1]}">${kind[0]}</span>
        <h3 class="vocab-word" lang="en">${esc(entry[0])}</h3>
        <button class="vocab-speak" data-act="speak" type="button" aria-label="朗读单词"><span lang="en">${esc(entry[1])}</span> 🔊</button>
        ${back}
      </div>
      <div class="vocab-study-footer">${footer}</div>`;
    if (!session.revealed && state.settings.autoSpeak) speak(entry[0]);
  }

  function drillTitle() {
    const source = session.only ? "没想起来的词" : session.src === "writing" && session.cat ? session.cat : DRILL_SOURCES[session.src];
    return `${source} · ${session.mode === "spell" ? "拼写" : "重温"}`;
  }

  function renderSpell() {
    const current = session.cur;
    const entry = entryOf(current.w);
    const word = entry[0];
    const result = session.result;
    const left = session.main.length + session.learn.length + 1;
    // 大纲外的写作词释义里已带词性
    const tags = gloss && !/^[a-z]+\./.test(entry[2]) ? posTags(word) : "";
    const letters = [...word].filter((char) => /[a-z]/i.test(char)).length;
    const blanked = entry[3] ? sentenceHtml(entry[3], word).replace(/<span class="vocab-tok target"[^>]*>[^<]*<\/span>/g, '<span class="vocab-blank">＿＿＿</span>') : "";
    let body;
    if (!result) {
      body = `<p class="vocab-spell-meaning">${esc(entry[2])}${tags ? ` <i>${tags}</i>` : ""}</p>
        ${blanked ? `<blockquote class="vocab-spell-example"><p lang="en">${blanked}</p><p class="vocab-translation">${esc(entry[4])}</p></blockquote>` : ""}
        <p class="vocab-spell-hint" lang="en">${esc(hintPattern(word, session.hint))}<small>${letters} 个字母</small></p>
        <form class="vocab-spell-form" data-act="spell-form"><input id="vocabSpellInput" type="text" lang="en" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="拼出这个单词" value="${esc(session.typed || "")}" /></form>
        <div class="vocab-spell-tools"><button class="vocab-link" data-act="speak" type="button">🔊 听发音</button><button class="vocab-link" data-act="hint" type="button" ${session.hint >= word.length - 1 ? "disabled" : ""}>提示一个字母</button></div>`;
    } else {
      const diff = result.right ? null : spellingDiff(result.typed, word);
      body = `<p class="vocab-spell-result ${result.right ? "right" : "wrong"}">${result.right ? (session.hint ? "✓ 拼对了（用了提示）" : "✓ 拼对了") : "✗ 拼错了"}</p>
        <h3 class="vocab-word" lang="en">${diff ? diff.answer : esc(word)}</h3>
        ${diff ? `<p class="vocab-spell-typed">你拼的：<s lang="en">${diff.typed}</s></p>` : ""}
        <button class="vocab-speak" data-act="speak" type="button" aria-label="朗读单词"><span lang="en">${esc(entry[1])}</span> 🔊</button>
        <div class="vocab-answer">
          <p class="vocab-meaning">${esc(entry[2])}</p>
          ${detailHtml(word)}
          ${entry[3] ? `<blockquote><p lang="en">${sentenceHtml(entry[3], word)}</p><div class="vocab-gloss" hidden aria-live="polite"></div><p class="vocab-translation">${esc(entry[4])}</p></blockquote>` : ""}
        </div>`;
    }
    const footer = !result
      ? `<button class="vocab-primary" data-act="check" type="button">检查</button>`
      : `<div class="vocab-grades" style="grid-template-columns:repeat(${result.right ? 1 : 2},1fr)">${result.right ? "" : `<button class="hard" data-act="accept" type="button"><b>算我对</b><small>另一种正确拼法</small></button>`}<button class="${result.right ? "good" : "again"}" data-act="next" type="button"><b>下一个</b><small>${result.right && !session.hint ? "回车继续" : "稍后再拼一次"}</small></button></div>`;
    panel.innerHTML = `
      <header class="vocab-study-bar">
        <button class="vocab-link" data-act="home" type="button">‹ 返回</button>
        <p><span class="learn">${drillTitle()} · 剩余 ${left}</span></p>
        <span class="vocab-bar-spacer"></span>
      </header>
      <div class="vocab-card vocab-spell">
        <span class="vocab-kind learn">拼写</span>
        ${body}
      </div>
      <div class="vocab-study-footer">${footer}</div>`;
    const input = panel.querySelector("#vocabSpellInput");
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  function listRows(list, day) {
    return list.map((word) => {
      const entry = entryOf(word);
      const card = state.cards[word];
      const status = card[ST] === 1 ? "巩固中" : `${card[DUE] - day} 天后复习`;
      return `<li><button data-act="speak" data-value="${esc(word)}" type="button" aria-label="朗读 ${esc(word)}"><b lang="en">${esc(word)}</b><i>${posTags(word)}</i></button><span>${esc(entry[2])}</span><em class="${card[ST] === 1 ? "pending" : ""}">${status}</em></li>`;
    }).join("");
  }

  function renderList() {
    view = "list";
    session = null;
    const { day, fresh, reviewed } = todayWords();
    const total = fresh.length + reviewed.length;
    const section = (title, list) => (list.length ? `<section class="vocab-block vocab-list"><h3>${title} <small>${list.length} 词</small></h3><ul>${listRows(list, day)}</ul></section>` : "");
    panel.innerHTML = `
      <header class="vocab-study-bar">
        <button class="vocab-link" data-act="home" type="button">‹ 返回</button>
        <p><span>今日清单 · ${formatDay(day)}</span></p>
        <span class="vocab-bar-spacer"></span>
      </header>
      <div class="vocab-body">
        ${total ? `<section class="vocab-today">
          <div class="vocab-cram-actions">
            <button class="vocab-primary" data-act="cram" type="button">再来一遍 · ${total} 词</button>
            <button class="vocab-secondary" data-act="cram-spell" type="button">拼写一遍</button>
          </div>
          <p class="vocab-cram-note">把今天背过的词再过一遍，只加深印象，不改变之后的复习安排，可以反复来。</p>
          ${missedEntry()}
        </section>` : `<p class="vocab-loading">今天还没有背过单词，先去完成今天的学习吧。</p>`}
        ${section("今天新学", fresh)}
        ${section("今天复习", reviewed)}
      </div>`;
    if (!gloss) loadGloss().then(() => { if (panelOpen() && view === "list") renderList(); }).catch(() => { /* 没有词性也能看清单 */ });
  }

  function renderCramDone() {
    view = "finished";
    const { total, missed: missedSet, right, mode, only, base } = session;
    const missed = [...missedSet];
    const spell = mode === "spell";
    const src = base.src;
    session = null;
    saveMissed(missed, mode);
    const more = src === "today" ? drillPool("today", "").length : Math.min(DRILL_BATCH, drillPool(src, base.cat).length);
    const title = only ? `没想起来的 ${total} 词又${spell ? "拼" : "过"}了一遍`
      : src === "today" ? `今天的 ${total} 词又${spell ? "拼" : "过"}了一遍` : `这一组 ${total} 词${spell ? "拼" : "练"}完了`;
    const again = src === "today" ? `今天的 ${more} 词再来一遍` : only ? `回到${DRILL_SOURCES[src]}，练下一组` : `接着练下一组 · ${more} 词`;
    panel.innerHTML = `${headerHtml()}
      <div class="vocab-body vocab-finished">
        <p class="vocab-finished-mark" aria-hidden="true">${missed.length ? "👍" : "🎉"}</p>
        <h3>${title}</h3>
        <p>${spell ? `一次拼对 <b>${right}</b> 个。` : ""}${missed.length ? `${spell ? "拼错或用了提示" : "没马上想起来"}的 <b>${missed.length}</b> 个：<span lang="en">${missed.map(esc).join("、")}</span>` : spell ? "全部一次拼对。" : only ? "这些词这次全部想起来了。" : "这一遍全部记住了。"}</p>
        ${missed.length ? missedButtons(missed, mode) : ""}
        ${more ? `<button class="vocab-secondary" data-act="drill-again" type="button">${again}</button>` : ""}
        <button class="vocab-${missed.length || more ? "link vocab-finished-back" : "primary"}" data-act="${src === "today" ? "list" : "home"}" type="button">${src === "today" ? "返回今日清单" : "返回"}</button>
      </div>`;
    lastDrill = { src, mode: base.mode, cat: base.cat, missed, missedMode: mode };
    if (dirty) cloudSync();
  }

  function renderFinished() {
    view = "finished";
    const info = overview();
    const { fresh, reviewed } = todayWords();
    const listed = fresh.length + reviewed.length;
    panel.innerHTML = `${headerHtml()}
      <div class="vocab-body vocab-finished">
        <p class="vocab-finished-mark" aria-hidden="true">🎉</p>
        <h3>今天的任务完成了</h3>
        <p>今天新学 <b>${info.todayNew}</b> 词，复习 <b>${info.todayReview}</b> 词，已连续 <b>${info.streak}</b> 天。${info.dueTomorrow ? `明天有 ${info.dueTomorrow} 词到期。` : ""}</p>
        ${info.unseen ? `<button class="vocab-secondary" data-act="extra" type="button">还有精力，再学 ${Math.min(EXTRA_BATCH, info.unseen)} 个新词</button>` : ""}
        ${listed ? `<button class="vocab-secondary" data-act="list" type="button">今日清单 · 把今天的 ${listed} 词再过一遍</button>` : ""}
        <button class="vocab-primary" data-act="home" type="button">返回</button>
      </div>`;
    if (dirty) cloudSync();
  }

  function updateSettings(patch) {
    state.settings = { ...state.settings, ...patch, ts: Math.floor(Date.now() / 1000) };
    saveState();
    renderHome();
  }

  // 返回上一层：重温中回到今日清单，其余回到首页
  function leaveView() {
    if (view === "study" && session && session.cram && session.src === "today") return renderList();
    session = null;
    renderHome();
    if (dirty) cloudSync();
  }

  function onPanelClick(event) {
    const target = event.target.closest("[data-act]");
    if (!target || target.disabled) return;
    const act = target.dataset.act;
    if (act === "close") closePanel();
    else if (act === "retry") openPanel();
    else if (act === "start") { buildSession(); renderStudy(); }
    else if (act === "extra") { logEntry(today())[L_EXTRA] += EXTRA_BATCH; saveState(); buildSession(); renderStudy(); }
    else if (act === "home") leaveView();
    else if (act === "list") renderList();
    else if (act === "cram") startDrill("today", "recall", "");
    else if (act === "cram-spell") startDrill("today", "spell", "");
    else if (act === "drill") startDrill();
    else if (act === "drill-again") { if (lastDrill) startDrill(lastDrill.src, lastDrill.mode, lastDrill.cat); else renderHome(); }
    else if (act === "drill-missed") {
      const mode = target.dataset.value === "spell" ? "spell" : "recall";
      const fromDone = view === "finished" && lastDrill && lastDrill.missed.length;
      const missed = fromDone ? { words: lastDrill.missed } : currentMissed();
      if (!missed) renderHome();
      else startDrill(fromDone ? lastDrill.src : "today", mode, fromDone ? lastDrill.cat : "", missed.words, fromDone ? { src: lastDrill.src, mode: lastDrill.mode, cat: lastDrill.cat } : { src: "today", mode, cat: "" });
    }
    else if (act === "drill-src") setDrillPick({ src: target.dataset.value });
    else if (act === "drill-mode") setDrillPick({ mode: target.dataset.value });
    else if (act === "drill-cat") setDrillPick({ cat: target.dataset.value });
    else if (act === "check") checkSpelling();
    else if (act === "accept") acceptSpelling();
    else if (act === "next") nextSpelling();
    else if (act === "hint") { if (session && session.cur && !session.revealed) { session.hint += 1; renderStudy(); } }
    else if (act === "pace" || act === "adopt") updateSettings({ newPerDay: clamp(Number(target.dataset.value) || 40, 5, 300) });
    else if (act === "speak") { event.stopPropagation(); if (target.dataset.value) speak(target.dataset.value); else if (session && session.cur) speak(session.cur.w); }
    else if (act === "gloss") showGloss(target);
    else if (act === "reveal") { if (session && session.cur && !session.revealed) { session.revealed = true; renderStudy(); } }
    else if (act === "rate") rate(Number(target.dataset.value));
    else if (act === "undo") undo();
  }

  function onPanelChange(event) {
    if (event.target.id === "vocabExamDate") updateSettings({ examDate: dateInputToDay(event.target.value) === null ? "" : event.target.value });
    else if (event.target.id === "vocabAutoSpeak") updateSettings({ autoSpeak: event.target.checked });
    else if (event.target.id === "vocabWritingFirst") updateSettings({ writingFirst: event.target.checked });
  }

  function onPanelInput(event) {
    if (event.target.id === "vocabSpellInput" && session) session.typed = event.target.value;
  }

  function onPanelSubmit(event) {
    event.preventDefault();
    if (event.target.dataset.act === "spell-form") checkSpelling();
  }

  document.addEventListener("keydown", (event) => {
    if (!panelOpen() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") {
      if (view === "study" || view === "list") leaveView(); else closePanel();
      return;
    }
    if (view !== "study" || !session || !session.cur) return;
    if (session.cram && session.mode === "spell") {
      // 输入框里的回车由表单提交处理；检查之后回车进入下一个
      if (session.revealed && event.key === "Enter" && !event.isComposing) { event.preventDefault(); nextSpelling(); }
      return;
    }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
    if (!session.revealed) {
      if (event.key === " " || event.key === "Enter") { event.preventDefault(); session.revealed = true; renderStudy(); }
      return;
    }
    if (["1", "2", "3", "4"].includes(event.key)) { event.preventDefault(); rate(Number(event.key)); }
    else if (event.key === " " || event.key === "Enter") { event.preventDefault(); rate(3); }
    else if (event.key.toLowerCase() === "z" && !session.cram) undo();
  });

  window.addEventListener("storage", (event) => {
    if (event.key !== STORE_KEY || panelOpen()) return;
    state = loadState();
    renderEntry();
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) renderEntry(); });

  const entryButton = document.getElementById("vocabButton");
  if (entryButton) entryButton.addEventListener("click", openPanel);
  renderEntry();
})();
