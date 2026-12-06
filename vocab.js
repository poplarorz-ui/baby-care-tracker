/* 考研背单词：间隔重复（FSRS 记忆模型）+ 主动回忆。
 * 独立于照护记录：进度单独保存在 localStorage，开启 GitHub 云同步时另存为私有仓库中的 vocab-progress.json。
 */
(() => {
  "use strict";

  const STORE_KEY = "kaoyan-vocab-progress-v1";
  const CLOUD_PATH = "vocab-progress.json";
  const WORDS_SRC = "vocab-words.js?v=20261205-01";
  const GLOSS_SRC = "vocab-gloss.js?v=20261206-01";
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
    return { v: 1, settings: { newPerDay: 40, examDate: "", autoSpeak: true, ts: 0 }, cards: {}, log: {}, fresh: [0, []] };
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

  function nextNewWords(count, exclude) {
    const result = [];
    if (count <= 0) return result;
    for (const entry of words) {
      if (state.cards[entry[0]] || (exclude && exclude.has(entry[0]))) continue;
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

  // 重温：把今天的词再过一遍，只加深印象，不改动复习安排，可以反复来
  function startCram() {
    const { fresh, reviewed } = todayWords();
    const pool = [...fresh, ...reviewed];
    for (let index = pool.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [pool[index], pool[swap]] = [pool[swap], pool[index]];
    }
    if (!pool.length) return renderList();
    session = { cram: true, total: pool.length, main: pool.map((word) => ({ w: word, k: "c" })), learn: [], tick: 0, cur: null, revealed: false, undo: null, done: 0, missed: new Set() };
    advance();
    renderStudy();
  }

  function rate(grade) {
    const current = session && session.cur;
    if (!current || !session.revealed) return;
    if (session.cram) {
      session.tick += 1;
      if (grade <= 2) { session.missed.add(current.w); session.learn.push({ w: current.w, at: session.tick + 4 }); }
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
    if (remote.settings.ts > state.settings.ts) { state.settings = remote.settings; changed = true; }
    if (remote.fresh[0] > state.fresh[0]) { state.fresh = remote.fresh; changed = true; }
    else if (remote.fresh[0] === state.fresh[0]) {
      for (const word of remote.fresh[1]) if (!state.fresh[1].includes(word)) { state.fresh[1].push(word); changed = true; }
    }
    return changed;
  }

  function canonical(value) {
    const sortKeys = (object) => Object.keys(object).sort().map((key) => [key, object[key]]);
    return JSON.stringify([value.settings.newPerDay, value.settings.examDate, value.settings.autoSpeak, sortKeys(value.cards), sortKeys(value.log), value.fresh[0], value.fresh[1].slice().sort()]);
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
        if (!Object.keys(state.cards).length && !remote) { completed = true; break; }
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
  }

  function openPanel() {
    ensurePanel();
    backdrop.hidden = false;
    document.body.style.overflow = "hidden";
    view = "home";
    panel.innerHTML = `${headerHtml()}<p class="vocab-loading">正在载入词库…</p>`;
    loadWords().then(() => {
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
    </section>`;
  }

  function renderHome() {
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
        ${planHtml(info)}
        <details class="vocab-method">
          <summary>这套背法是怎么安排的</summary>
          <ul>
            <li><b>先回忆再看答案。</b>看到单词先自己想中文意思，再翻面核对——主动回忆比反复看释义记得牢得多。考研主要考阅读中认词，所以只练“见词知义”。</li>
            <li><b>快忘的时候才复习。</b>按记忆曲线给每个词单独排下次复习时间：记得越稳间隔越长（1 天 → 几天 → 几周 → 几个月），忘了就缩短并在当天再出现，直到想起来为止。</li>
            <li><b>先背最值的词。</b>词表按“真题词频 × 难度 × 学术词”排序，高频又容易丢分的词排在前面；早就认识的词点“太简单”直接跳过，不占每日名额。</li>
            <li><b>每天先把复习清零，</b>再学新词。复习堆积比少学几个新词损失大得多；实在忙的那天只做复习也可以。</li>
            <li>如实评分：<b>忘了</b> = 想不起来或想错；<b>模糊</b> = 想了很久才对；<b>认识</b> = 很快想起；<b>太简单</b> = 不用想。</li>
          </ul>
        </details>
        <p class="vocab-footnote"><span id="vocabSyncNote"></span>词库来自 <a href="https://github.com/exam-data/NETEMVocabulary" target="_blank" rel="noreferrer">exam-data/NETEMVocabulary</a>（CC BY-NC-SA 4.0），例句多取自考研真题，译文为机器翻译；词性、点词释义来自 <a href="https://github.com/skywind3000/ECDICT" target="_blank" rel="noreferrer">ECDICT</a>（MIT），派生关系来自 <a href="https://wordnet.princeton.edu/" target="_blank" rel="noreferrer">WordNet</a>。</p>
      </div>`;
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
    const entry = wordIndex.get(current.w);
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
    ? `<p><span class="learn">重温今天的词 · 剩余 ${remaining.c + session.learn.length + (current.k === "l" ? 1 : 0)}</span></p><span class="vocab-bar-spacer"></span>`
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

  function listRows(list, day) {
    return list.map((word) => {
      const entry = wordIndex.get(word);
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
          <button class="vocab-primary" data-act="cram" type="button">再来一遍 · ${total} 词</button>
          <p class="vocab-cram-note">把今天背过的词再过一遍，只加深印象，不改变之后的复习安排，可以反复来。</p>
        </section>` : `<p class="vocab-loading">今天还没有背过单词，先去完成今天的学习吧。</p>`}
        ${section("今天新学", fresh)}
        ${section("今天复习", reviewed)}
      </div>`;
    if (!gloss) loadGloss().then(() => { if (panelOpen() && view === "list") renderList(); }).catch(() => { /* 没有词性也能看清单 */ });
  }

  function renderCramDone() {
    view = "finished";
    const total = session.total;
    const missed = [...session.missed];
    session = null;
    panel.innerHTML = `${headerHtml()}
      <div class="vocab-body vocab-finished">
        <p class="vocab-finished-mark" aria-hidden="true">👍</p>
        <h3>今天的 ${total} 词又过了一遍</h3>
        <p>${missed.length ? `这一遍有 <b>${missed.length}</b> 个没马上想起来：<span lang="en">${missed.map(esc).join("、")}</span>` : "这一遍全部记住了。"}</p>
        <button class="vocab-secondary" data-act="cram" type="button">再来一遍</button>
        <button class="vocab-primary" data-act="list" type="button">返回今日清单</button>
      </div>`;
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
    if (view === "study" && session && session.cram) return renderList();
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
    else if (act === "cram") startCram();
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
  }

  document.addEventListener("keydown", (event) => {
    if (!panelOpen() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") {
      if (view === "study" || view === "list") leaveView(); else closePanel();
      return;
    }
    if (view !== "study" || !session || !session.cur) return;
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
