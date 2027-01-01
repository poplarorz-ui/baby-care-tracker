/* 锻炼打卡页：今天的训练和目标、点选后确认打卡、动作做法、按周/月看记录、体重趋势。 */
(() => {
  "use strict";

  const core = window.FitnessCore;
  const { WATER, STRENGTH, CARDIO, dayText, timeText, isMicro, isMain } = core;
  const WEEKDAYS = "一二三四五六日";
  const DUMBBELL = '<path d="M3 10v4M6 7v10M18 7v10M21 10v4M6 12h12"/>';
  const KINDS = [
    { kind: "微运动A", label: "微运动 A", sub: "放松 4 分钟", icon: '<circle cx="12" cy="4.5" r="2"/><path d="M12 9v6M5.5 5.5 12 9.500l6.500-4M12 15l-3.500 6M12 15l3.500 6"/>' },
    { kind: "微运动B", label: "微运动 B", sub: "激活 4 分钟", icon: '<path d="M13 3 5 13.500h6L10 21l9-11h-6.500L13 3Z"/>' },
    { kind: "起身活动", label: "起身活动", sub: "走动一下", icon: '<circle cx="13" cy="4" r="1.800"/><path d="m12.500 8-2 5 3 3v5M10.500 13 8 20.500M12.500 8l2.500 3.500 3 .5M12.500 8 8.500 9.500 7.500 13"/>' },
    { kind: WATER, label: "喝水", sub: "还没喝", tone: "cardio", icon: '<path d="M12 3s6.500 7 6.500 11.500a6.500 6.500 0 0 1-13 0C5.500 10 12 3 12 3Z"/>' },
    { kind: "力量A", label: "力量 A", tone: "strength", icon: DUMBBELL },
    { kind: "力量B", label: "力量 B", tone: "strength", icon: DUMBBELL },
    { kind: "快走", label: "快走", tone: "cardio", icon: '<path d="M3 16V8.500l3 1.500c1.200.7 2.300.5 3-.7l4.500 4.200 5 1.200c1.600.4 2.500 1.400 2.500 3V19H3v-3ZM3 16h18"/>' },
    { kind: "户外有氧", label: "户外有氧", tone: "cardio", icon: '<path d="m12 3-6 8h3l-4 6h14l-4-6h3l-6-8ZM12 17v4"/>' },
  ];
  const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>';

  const el = (id) => document.getElementById(id);
  const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const weekdayIndex = (d) => (d.getDay() + 6) % 7; // 0 = 周一
  const parseDay = (day) => new Date(`${day}T00:00:00`);
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${k.icon}</svg>`;
  const findKind = (kind) => KINDS.find((k) => k.kind === kind);
  const newId = () => `${Date.now()}-${Math.random().toString(16).slice(2, 12)}`;
  const byAt = (a, b) => String(a.at).localeCompare(String(b.at));

  let data = core.loadCache();
  let saving = false;
  let version = 0; // 每次写入加一：写入期间返回的旧读取结果直接丢掉
  let view = "week";
  let selectedDay = dayText(new Date());
  let cursor = new Date(); // 正在看的周 / 月
  let currentDay = selectedDay;
  let sheet = null; // { type: "check", kind } 或 { type: "delete", list, id, title }
  let planDay = selectedDay; // 正在看哪天的安排
  let toastTimer = 0;
  const openDetails = new Set(); // 重新渲染时保持展开

  const records = () => core.records(data);
  const plan = () => data?.plan || {};
  const cupMl = () => Number(plan().cupMl) || 250;
  const waterTarget = () => Number(plan().waterTarget) || 2000;
  // 阶段表（从松到紧）在管家的 fitness.py 里维护，同步到 plan.phases；没同步过时用完整强度
  const DEFAULT_PHASE = { name: "", sets: 3, micro: 2, strength: 2, slots: [], train: "35", walk: "30", outdoor: "40", tip: "", week: { 0: "力量", 1: "快走", 2: "力量", 3: "快走", 4: "力量", 5: "户外", 6: "休息" } };

  function phaseOn(day) {
    const start = plan().start;
    const phases = plan().phases;
    if (!start || !Array.isArray(phases) || !phases.length) return { ...DEFAULT_PHASE, number: 0 };
    const number = Math.max(1, Math.floor(Math.round((parseDay(day) - parseDay(start)) / 86400000) / 7) + 1);
    let last = 0;
    const phase = phases.find((p) => number <= (last += p.weeks)) || phases[phases.length - 1];
    return { ...DEFAULT_PHASE, ...phase, number };
  }
  const isStartDay = (day) => day === plan().start; // 开始那天是准备日，不用练

  function bodyList() {
    const deleted = data?.deleted || {};
    return (data?.body || []).filter((b) => b && b.day && !(b.id && deleted[b.id]));
  }

  function toast(text) {
    clearTimeout(toastTimer);
    el("toast").textContent = text;
    el("toast").classList.add("show");
    toastTimer = setTimeout(() => el("toast").classList.remove("show"), 3200);
  }

  /* ---------- 读写 ---------- */

  async function refresh({ silent = false } = {}) {
    if (!core.token() || saving) return;
    const started = version;
    el("refresh").classList.add("loading");
    try {
      const fresh = await core.read();
      if (started === version) { data = fresh; render(); }
      if (!silent) toast("已是最新");
    } catch (error) {
      toast(`读取失败：${core.errorText(error)}`);
    } finally {
      el("refresh").classList.remove("loading");
    }
  }

  // 成功返回空字符串，失败返回原因
  async function save(change) {
    if (saving) return "上一次操作还没完成";
    saving = true;
    version += 1;
    try {
      data = await core.update(change);
      return "";
    } catch (error) {
      return core.errorText(error);
    } finally {
      saving = false;
      version += 1;
      render();
    }
  }

  const remove = (list, id) => save((payload) => {
    payload[list] = payload[list].filter((r) => r.id !== id);
    payload.deleted[id] = Date.now();
  });

  /* ---------- 今天 ---------- */

  function planFor(now) {
    const day = dayText(now);
    const phase = phaseOn(day);
    if (isStartDay(day)) return { day, title: "准备日，今天不用练", short: "准备", kind: "", phase };
    const key = phase.week[weekdayIndex(now)];
    if (key === "力量") {
      // 今天练过就显示练的那套；没练过就和上一次交替
      const last = records().filter((r) => STRENGTH.includes(r.kind) && r.day >= (plan().start || "")).sort(byAt).pop();
      let letter = last ? (last.day === day ? last.kind.slice(-1) : last.kind === "力量A" ? "B" : "A") : "A";
      // 看以后的安排：中间每有一个还没练的力量日就换一次
      for (let d = parseDay(dayText(new Date())); dayText(d) < day; d = addDays(d, 1)) {
        const key2 = dayText(d);
        if (last?.day !== key2 && !isStartDay(key2) && phaseOn(key2).week[weekdayIndex(d)] === "力量") letter = letter === "A" ? "B" : "A";
      }
      return { day, title: `力量训练 ${letter}`, short: `力量${letter}`, letter, kind: `力量${letter}`, phase };
    }
    if (key === "快走") return { day, title: `快走 ${phase.walk} 分钟`, short: "快走", kind: "快走", phase };
    if (key === "户外") return { day, title: `户外有氧 ${phase.outdoor} 分钟`, short: "户外", kind: "户外有氧", phase };
    return { day, title: "休息日", short: "休息", kind: "", phase };
  }

  // 某一天几点做什么，按阶段表排；管家没开也能看，和管家 schedule_for 的排法一致
  function scheduleOf(today) {
    const { phase } = today;
    const items = [{ time: "23:00", what: "准备睡觉，睡够 7～8 小时" }];
    const workday = weekdayIndex(parseDay(today.day)) < 5;
    if (workday) items.push({ time: "12:30", what: "午饭后走 10～15 分钟" });
    if (workday && !isStartDay(today.day)) {
      phase.slots.forEach(([time, letter]) => items.push({ time, kind: `微运动${letter}`, what: `工间微运动 ${letter}（约 4 分钟）`, moves: plan().routines?.[letter]?.steps }));
    }
    if (today.letter) {
      const moves = [...(plan().warmup || []).map((x) => `热身 · ${x}`), ...(plan().strength?.[today.letter] || []).map((x) => x.replace(" × ", ` ${phase.sets} 组 × `)), ...(plan().cooldown || []).map((x) => `拉伸 · ${x}`)];
      items.push({ time: plan().trainTime || "19:30", kind: today.kind, what: `力量训练 ${today.letter}（约 ${phase.train} 分钟，每个动作 ${phase.sets} 组）`, detail: "组间休息 45～75 秒；每组做完还能再做 2～3 个刚好", moves });
    } else if (today.kind) {
      items.push({ time: (today.kind === "快走" ? plan().trainTime : plan().weekendTime) || "19:30", kind: today.kind, what: today.title, detail: today.kind === "户外有氧" ? "快走、慢跑、骑行、爬山、打球任选" : "微喘但还能说完整句子的速度" });
    }
    items.push({ time: "全天", kind: WATER, what: `喝水 ${waterTarget()} 毫升` });
    if (phase.steps) items.push({ time: "全天", what: `走 ${phase.steps + 2000} 步（最低 ${phase.steps}）` });
    return items.sort((a, b) => (a.time === "全天") - (b.time === "全天") || a.time.localeCompare(b.time));
  }

  function ring(ratio, value, label, sub) {
    const length = 2 * Math.PI * 35;
    const fill = Math.max(0, Math.min(1, ratio));
    return `<div class="goal"><div class="ring"><svg viewBox="0 0 78 78" aria-hidden="true"><circle class="track" cx="39" cy="39" r="35"/>${fill ? `<circle class="fill" cx="39" cy="39" r="35" stroke-dasharray="${length}" stroke-dashoffset="${length * (1 - fill)}"/>` : ""}</svg><b class="num">${value}</b></div><strong>${label}</strong><small>${sub}</small></div>`;
  }

  function renderHero(now, todays, today) {
    const micro = todays.filter(isMicro).length;
    const { phase } = today;
    const microGoal = phase.micro;
    const free = weekdayIndex(now) > 4 || isStartDay(today.day);
    const water = core.waterOn(data, today.day);
    const main = todays.filter(isMain);
    const done = main.filter((r) => r.kind === today.kind).pop();
    const work = data?.work?.on ? `<p class="work">上班模式${data.work.next ? ` · 下次提醒 ${esc(String(data.work.next).slice(11))}` : ""}</p>` : "";
    const button = !today.kind ? "" : done
      ? `<button class="go done" type="button" data-kind="${today.kind}">✓ ${esc(done.at.slice(11))} 已完成</button>`
      : `<button class="go" type="button" data-kind="${today.kind}">练完了，打卡</button>`;
    el("hero").innerHTML = `<p class="when">${now.getMonth() + 1} 月 ${now.getDate()} 日 星期${WEEKDAYS[weekdayIndex(now)]}${phase.number ? ` · 第 ${phase.number} 周 ${esc(phase.name)}` : ""}</p>
      <h2>${esc(today.title)}</h2>${phase.tip ? `<p class="phase-tip">${esc(phase.tip)}</p>` : ""}${work}${button}
      <div class="goals">
        ${ring(main.length ? 1 : 0, main.length ? "✓" : today.kind ? "0" : "休", "训练", main.length ? esc(main.map((r) => r.kind).join("、")) : today.kind ? "还没练" : "今天休息")}
        ${ring(micro / microGoal, micro, "微运动", free ? "今天随意" : `至少 ${microGoal} 次`)}
        ${ring(water / waterTarget(), water, "喝水", `目标 ${waterTarget()} 毫升`)}
      </div>`;
  }

  function renderKinds(todays, today) {
    el("kinds").innerHTML = KINDS.map((k) => {
      const count = todays.filter((r) => r.kind === k.kind).length;
      const minutes = k.kind.startsWith("力量") ? `约 ${today.phase.train} 分钟` : k.kind === "快走" ? `${today.phase.walk} 分钟` : k.kind === "户外有氧" ? `${today.phase.outdoor} 分钟` : k.sub;
      const text = !count ? minutes : k.kind === WATER ? `${core.waterOn(data, today.day)} 毫升` : `今天 ${count} 次`;
      return `<button type="button" data-kind="${k.kind}" class="${k.tone ? `tone-${k.tone}` : ""}${count ? " done" : ""}${k.kind === today.kind && !count ? " suggested" : ""}"><span class="icon">${svg(k)}</span><strong>${k.label}</strong><small>${text}</small></button>`;
    }).join("");
  }

  /* ---------- 安排和动作做法 ---------- */

  const details = (key, summary, content, className = "") => `<details class="${className}" data-key="${esc(key)}"${openDetails.has(key) ? " open" : ""}><summary>${summary}</summary>${content}</details>`;

  // 动作指南：管家把方案里的“动作标准教程”同步到 plan.guides，这里按动作名匹配
  function findGuide(text) {
    const clean = (value) => String(value || "").replace(/\s/g, "");
    const t = clean(text);
    return (plan().guides || []).find((g) => [...(g.keys || []), g.name].some((k) => clean(k) && t.includes(clean(k))));
  }

  function movesHtml(moves, prefix) {
    return `<ol class="moves">${moves.map((move, i) => {
      const g = findGuide(move);
      if (!g) return `<li>${esc(move)}</li>`;
      const rows = [["做法", g.how], ["感受", g.feel], ["常见错误", g.wrong], ["发力", g.force], ["呼吸", g.breath], ["降阶", g.easier], ["注意", g.note]]
        .filter(([, text]) => text).map(([name, text]) => `<dt${name === "常见错误" ? ' class="warn"' : ""}>${name}</dt><dd>${esc(text)}</dd>`).join("");
      return `<li>${details(`${prefix}/${i}`, esc(move), `<div class="guide"><p>${esc(g.name)}${g.tag ? ` · ${esc(g.tag)}` : ""}</p><dl>${rows}</dl></div>`)}</li>`;
    }).join("")}</ol>`;
  }

  function renderPlan(now, todays) {
    const days = Array.from({ length: 7 }, (_, i) => addDays(now, i));
    el("planDays").innerHTML = days.map((d, i) => `<button type="button" data-plan="${dayText(d)}" aria-pressed="${dayText(d) === planDay}">${["今天", "明天", "后天"][i] || `周${WEEKDAYS[weekdayIndex(d)]}`}<small>${planFor(d).short}</small></button>`).join("");
    const date = parseDay(planDay);
    const today = planFor(date);
    const future = planDay > dayText(now);
    const tips = plan().principles || [];
    const hm = timeText(now);
    const seen = {};
    const rows = scheduleOf(today).map((it) => {
      const time = String(it.time || "");
      const timed = /^\d/.test(time);
      let done = false;
      if (it.kind === WATER) done = core.waterOn(data, today.day) >= waterTarget();
      else if (it.kind) {
        seen[it.kind] = (seen[it.kind] || 0) + 1;
        done = todays.filter((r) => r.kind === it.kind).length >= seen[it.kind];
      }
      return { it, time, state: future ? "" : done ? "done" : timed && it.kind && time <= hm ? "missed" : timed && time > hm ? "later" : "" };
    });
    // 到点没做的只有最近一项算“该做了”，更早的算错过
    const due = rows.map((r) => r.state).lastIndexOf("missed");
    if (due >= 0) rows[due].state = "due";
    const next = rows.find((r) => r.state === "later");
    if (next) next.state = "next";
    const html = `<ul class="schedule">${rows.map(({ it, time, state }, i) => {
      const moves = Array.isArray(it.moves) ? it.moves : [];
      const content = `${it.detail ? `<p class="detail">${esc(it.detail)}</p>` : ""}${moves.length ? movesHtml(moves, `${today.day}/${i}`) : ""}`;
      const action = state === "done" ? '<span class="state">✓ 完成</span>'
        : !future && findKind(it.kind) && state !== "later" ? `<button class="act" type="button" data-kind="${esc(it.kind)}">${state === "missed" ? "补打卡" : "打卡"}</button>` : "";
      return `<li class="${state}"><time>${esc(time)}</time><div>${content ? details(`${today.day}/${i}`, esc(it.what), content) : esc(it.what)}</div>${action}</li>`;
    }).join("")}</ul>`;
    el("planHint").textContent = html.includes("<details") ? "点开看动作和做法" : "";
    el("plan").innerHTML = (future ? `<h3 class="plan-title">${date.getMonth() + 1} 月 ${date.getDate()} 日 周${WEEKDAYS[weekdayIndex(date)]} · ${esc(today.title)}</h3>` : "") + html
      + (tips.length ? details("principles", "所有动作通用的发力原则", `<ul>${tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`, "principles") : "");
  }

  /* ---------- 记录 ---------- */

  function renderLog(now) {
    const todayKey = dayText(now);
    const all = records();
    const monday = addDays(cursor, -weekdayIndex(cursor));
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const days = view === "week" ? Array.from({ length: 7 }, (_, i) => addDays(monday, i))
      : Array.from({ length: new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate() }, (_, i) => addDays(first, i));
    const lead = view === "week" ? 0 : weekdayIndex(first);
    const last = days[days.length - 1];
    const title = view === "month" ? `${cursor.getFullYear()} 年 ${cursor.getMonth() + 1} 月`
      : days.some((d) => dayText(d) === todayKey) ? "本周" : `${monday.getMonth() + 1} 月 ${monday.getDate()} 日 – ${last.getMonth() + 1} 月 ${last.getDate()} 日`;

    let strength = 0;
    let microDays = 0;
    let workdays = 0;
    const cells = days.map((d) => {
      const key = dayText(d);
      const items = all.filter((r) => r.day === key);
      const micro = items.filter(isMicro).length;
      strength += items.filter((r) => STRENGTH.includes(r.kind)).length;
      if (weekdayIndex(d) < 5 && key <= todayKey && (!plan().start || key > plan().start)) {
        workdays += 1;
        if (micro >= phaseOn(key).micro) microDays += 1;
      }
      const marks = [...new Set(items.filter(isMain).map((r) => r.kind))].slice(0, 2)
        .map((kind) => `<span class="mark${CARDIO.includes(kind) ? " cardio" : ""}">${kind === "快走" ? "走" : kind === "户外有氧" ? "外" : kind.slice(-1)}</span>`).join("");
      const label = `${d.getMonth() + 1} 月 ${d.getDate()} 日，${items.length ? `${items.length} 条记录` : "没有记录"}`;
      return `<button type="button" data-day="${key}" aria-label="${label}" aria-pressed="${key === selectedDay}" class="${items.length ? "has" : ""}${key === todayKey ? " today" : ""}"${key > todayKey ? " disabled" : ""}><b class="num">${d.getDate()}</b><span class="marks">${marks}</span><span class="dots">${"<i></i>".repeat(Math.min(micro, 4))}</span></button>`;
    }).join("");

    const goal = phaseOn(dayText(last) < todayKey ? dayText(last) : todayKey);
    const items = all.filter((r) => r.day === selectedDay).sort(byAt);
    const date = parseDay(selectedDay);
    const steps = Math.max(0, ...bodyList().filter((b) => b.day === selectedDay).map((b) => Number(b.steps) || 0));
    const water = core.waterOn(data, selectedDay);
    const facts = [water ? `喝水 ${water} 毫升` : "", steps ? `${steps} 步` : ""].filter(Boolean).join(" · ");
    document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
    el("log").innerHTML = `<div class="pager"><button class="round" type="button" data-move="-1" aria-label="往前"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.500 6-6 6 6 6"/></svg></button><strong>${title}</strong><button class="round" type="button" data-move="1" aria-label="往后"${dayText(last) >= todayKey ? " disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.500 6 6 6-6 6"/></svg></button></div>
      <div class="days">${[...WEEKDAYS].map((w) => `<small>${w}</small>`).join("")}${"<i></i>".repeat(lead)}${cells}</div>
      <div class="legend"><span><i class="mark" style="font-style:normal">A</i>力量</span><span><i class="mark cardio" style="font-style:normal">走</i>快走 / 户外</span><span class="dots" style="height:auto"><i></i>微运动</span></div>
      <div class="week-stats"><div>力量训练 <b class="num">${strength}</b>次<small>${view === "week" ? goal.strength ? `每周至少 ${goal.strength} 次` : `${goal.name}不作要求` : "这个月合计"}</small></div><div>微运动达标 <b class="num">${microDays}/${workdays}</b>天<small>工作日每天至少 ${goal.micro} 次</small></div></div>
      <div class="day-head"><h3>${selectedDay === todayKey ? "今天" : `${date.getMonth() + 1} 月 ${date.getDate()} 日 周${WEEKDAYS[weekdayIndex(date)]}`}</h3><p>${facts}</p></div>
      ${items.length ? `<ul class="rows">${items.map((r) => `<li><time>${esc(r.at.slice(11))}</time><span>${esc(r.kind)}${r.ml ? ` ${esc(r.ml)} 毫升` : ""}${r.note ? `<small>${esc(r.note)}</small>` : ""}</span><em>${r.source === "网页" ? "网页" : "管家"}</em><button type="button" data-delete="records" data-id="${esc(r.id)}" aria-label="删除 ${esc(r.at.slice(11))} ${esc(r.kind)}">${TRASH}</button></li>`).join("")}</ul>` : `<p class="empty">${selectedDay === todayKey ? "今天还没有记录，从一次微运动开始。" : "这天没有记录。"}</p>`}`;
  }

  /* ---------- 体重 ---------- */

  let points = []; // 图上的点，给悬停提示用

  function chartHtml(list) {
    const W = 440, H = 170, L = 34, R = 12, T = 22, B = 24;
    const daily = new Map(list.map((b) => [b.day, Number(b.weight)])); // 同一天取最后一次
    const values = [...daily.values()];
    const lo = Math.floor(Math.min(...values) - 0.5);
    const hi = Math.ceil(Math.max(...values) + 0.5);
    const from = parseDay(list[0].day).getTime();
    const span = parseDay(list[list.length - 1].day).getTime() - from;
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    points = [...daily].map(([day, weight]) => ({ day, weight, x: L + ((parseDay(day).getTime() - from) / span) * (W - L - R), y: y(weight) }));
    const end = points[points.length - 1];
    const grid = [lo, (lo + hi) / 2, hi].map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("");
    return `<div class="chart" id="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="体重走势，从 ${points[0].weight} 到 ${end.weight} 公斤">${grid}
      <polyline class="line" points="${points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}"/>
      <line class="hair" y1="${T}" y2="${H - B}" visibility="hidden"/><circle class="dot" cx="${end.x}" cy="${end.y}" r="5"/>
      <text x="${L}" y="${H - 5}">${points[0].day.slice(5)}</text><text x="${W - R}" y="${H - 5}" text-anchor="end">${end.day.slice(5)}</text></svg><div class="tip" hidden></div></div>`;
  }

  function showPoint(clientX) {
    const chart = el("chart");
    if (!chart) return;
    const box = chart.getBoundingClientRect();
    const scale = box.width / 440;
    const point = clientX === null ? points[points.length - 1]
      : points.reduce((best, p) => (Math.abs(p.x * scale - (clientX - box.left)) < Math.abs(best.x * scale - (clientX - box.left)) ? p : best));
    const dot = chart.querySelector(".dot");
    dot.setAttribute("cx", point.x);
    dot.setAttribute("cy", point.y);
    const hair = chart.querySelector(".hair");
    hair.setAttribute("x1", point.x);
    hair.setAttribute("x2", point.x);
    hair.setAttribute("visibility", clientX === null ? "hidden" : "visible");
    const tip = chart.querySelector(".tip");
    tip.hidden = clientX === null;
    tip.textContent = `${point.day.slice(5)}  ${point.weight} kg`;
    tip.style.left = `${Math.max(60, Math.min(box.width - 60, point.x * scale))}px`;
  }

  function renderWeight() {
    const list = bodyList().filter((b) => b.weight || b.waist).sort((a, b) => a.day.localeCompare(b.day));
    const weights = list.filter((b) => b.weight);
    const last = weights[weights.length - 1];
    const waist = list.filter((b) => b.waist).pop();
    if (!list.length) { el("weight").innerHTML = '<p class="empty">还没有体重记录。记两天以上就能看到走势。</p>'; return; }
    let html = "";
    if (last) {
      const height = Number(plan().heightCm) / 100;
      const bmi = height > 0 ? Number(last.weight) / (height * height) : 0;
      const word = bmi < 18.5 ? "偏瘦" : bmi < 24 ? "正常" : bmi < 28 ? "偏胖" : "肥胖";
      const change = Math.round((Number(last.weight) - Number(weights[0].weight)) * 10) / 10;
      html = `<div class="weight-now"><b class="num">${esc(last.weight)}<small>kg</small></b>${bmi ? `<span class="bmi${word === "正常" ? "" : " off"}">体重指数 ${bmi.toFixed(1)} ${word}</span>` : ""}
        <p>${esc(last.day.slice(5))} 记录${weights.length > 1 ? ` · 比 ${esc(weights[0].day.slice(5))} ${change ? `${change > 0 ? "多" : "少"} ${Math.abs(change)} kg` : "持平"}` : ""}${waist ? ` · 腰围 ${esc(waist.waist)} cm` : ""}</p></div>`;
      html += last.day !== weights[0].day ? chartHtml(weights) : "";
    }
    // 管家把步数也记在 body 里：带步数的那条不在这里删，免得连步数一起没了
    const rows = list.slice(-30).reverse().map((b) => `<li><time>${esc(b.day.slice(5))}</time><span>${[b.weight ? `${esc(b.weight)} kg` : "", b.waist ? `腰围 ${esc(b.waist)} cm` : ""].filter(Boolean).join(" · ")}</span>${b.id && !b.steps ? `<button type="button" data-delete="body" data-id="${esc(b.id)}" aria-label="删除 ${esc(b.day)} 的体重记录">${TRASH}</button>` : ""}</li>`).join("");
    el("weight").innerHTML = html + details("weight-log", list.length > 30 ? "最近 30 条记录" : "全部记录", `<ul class="rows">${rows}</ul>`, "weight-log");
  }

  function render() {
    const ready = Boolean(core.token());
    el("setup").hidden = ready;
    el("app").hidden = !ready;
    el("refresh").hidden = !ready;
    if (!ready) return;
    const now = new Date();
    const day = dayText(now);
    if (day !== currentDay) { // 页面开着过了零点
      if (selectedDay === currentDay) { selectedDay = day; cursor = now; }
      if (planDay < day || planDay === currentDay) planDay = day;
      currentDay = day;
    }
    const todays = records().filter((r) => r.day === day).sort(byAt);
    const today = planFor(now);
    renderHero(now, todays, today);
    renderKinds(todays, today);
    renderPlan(now, todays);
    renderLog(now);
    renderWeight();
  }

  /* ---------- 确认面板 ---------- */

  const lastOf = (kind) => records().filter((r) => r.day === dayText(new Date()) && r.kind === kind).sort(byAt).pop();

  function openCheck(kind) {
    const k = findKind(kind);
    if (!k) return;
    const now = timeText(new Date());
    const last = lastOf(kind);
    sheet = { type: "check", kind, openedAt: now, lastId: last?.id };
    const cups = [...new Set([150, cupMl(), 350, 500])].sort((a, b) => a - b);
    const sizes = cups.length < 4 ? [...new Set([...cups, 200])].sort((a, b) => a - b) : cups;
    el("sheetForm").innerHTML = `<div class="sheet-head"><span class="icon${k.tone ? ` tone-${k.tone}` : ""}">${svg(k)}</span><div><h2 id="sheetTitle">${k.label}</h2><p>${last ? `今天 ${esc(last.at.slice(11))} 打过卡` : "今天还没打卡"}</p></div></div>
      ${kind === WATER ? `<fieldset class="chips" aria-label="喝了多少毫升">${sizes.map((ml) => `<label><input type="radio" name="ml" value="${ml}"${ml === cupMl() ? " checked" : ""}><span>${ml}</span></label>`).join("")}</fieldset>` : ""}
      <label class="field">${kind === WATER ? "什么时候喝的" : "什么时候做完的"}<input name="time" type="time" value="${now}" required></label>
      <p class="sheet-error" role="alert" hidden></p>
      <div class="sheet-actions"><button class="primary" value="ok">${last ? "再打一次卡" : "确认打卡"}</button>
        ${last ? `<button class="plain danger" value="undo" formnovalidate>取消 ${esc(last.at.slice(11))} 的打卡</button>` : ""}
        <button class="plain" value="close" formnovalidate>算了</button></div>`;
    el("sheet").showModal();
    el("sheetForm").querySelector('[value="ok"]').focus();
  }

  function openDelete(list, id) {
    const item = (list === "body" ? bodyList() : records()).find((r) => r.id === id);
    if (!item) return;
    sheet = { type: "delete", list, id };
    const title = list === "body" ? `${item.day.slice(5)} 的体重记录` : `${item.at.slice(5)} ${item.kind}`;
    el("sheetForm").innerHTML = `<div class="sheet-head"><div><h2 id="sheetTitle">删除这条记录？</h2><p>${esc(title)}</p></div></div><p class="sheet-error" role="alert" hidden></p>
      <div class="sheet-actions"><button class="plain danger" value="ok">删除</button><button class="plain" value="close">算了</button></div>`;
    el("sheet").showModal();
  }

  async function submitSheet(action) {
    const current = sheet;
    const form = el("sheetForm");
    const error = form.querySelector(".sheet-error");
    const fail = (text) => { error.textContent = text; error.hidden = false; };
    let change;
    let success;
    if (current.type === "delete") {
      change = () => remove(current.list, current.id);
      success = "已删除";
    } else if (action === "undo") {
      change = () => remove("records", current.lastId);
      success = `已取消${current.kind}打卡`;
    } else {
      const now = new Date();
      const values = new FormData(form);
      // 没改过时间就按点确认的这一刻算
      const time = values.get("time") === current.openedAt ? timeText(now) : String(values.get("time")).slice(0, 5);
      if (time > timeText(now)) { fail("这个时间还没到，只能补今天已经过去的时间。"); return; }
      const day = dayText(now);
      const record = { id: newId(), day, at: `${day} ${time}`, kind: current.kind, note: "", source: "网页" };
      if (current.kind === WATER) record.ml = Number(values.get("ml")) || cupMl();
      change = () => save((payload) => { payload.records.push(record); });
      success = `已打卡：${current.kind}${record.ml ? ` ${record.ml} 毫升` : ""}`;
    }
    const buttons = [...form.querySelectorAll("button")];
    const pressed = buttons.find((b) => b.value === action);
    const label = pressed.textContent;
    error.hidden = true;
    buttons.forEach((b) => { b.disabled = true; });
    pressed.textContent = "正在保存…";
    const problem = await change();
    if (sheet !== current) { toast(problem ? `没保存上：${problem}` : success); return; } // 等待时面板已被关掉
    if (problem) {
      buttons.forEach((b) => { b.disabled = false; });
      pressed.textContent = label;
      fail(`没保存上：${problem}`);
      return;
    }
    el("sheet").close();
    toast(success);
  }

  /* ---------- 事件 ---------- */

  el("sheetForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const action = event.submitter?.value || "ok";
    if (action === "close") el("sheet").close();
    else submitSheet(action);
  });
  el("sheet").addEventListener("click", (event) => { if (event.target === event.currentTarget) el("sheet").close(); });
  el("sheet").addEventListener("close", () => {
    // 背后的按钮已经重新渲染过，把焦点还给同一个打卡格子
    if (sheet?.type === "check") el("kinds").querySelector(`[data-kind="${sheet.kind}"]`)?.focus({ preventScroll: true });
    sheet = null;
  });

  el("app").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { kind, day, move, id } = button.dataset;
    if (kind) openCheck(kind);
    else if (button.dataset.delete) openDelete(button.dataset.delete, id);
    else if (button.dataset.plan) { planDay = button.dataset.plan; render(); el("planDays").querySelector(`[data-plan="${planDay}"]`)?.focus({ preventScroll: true }); }
    else if (day) { selectedDay = day; renderLog(new Date()); el("log").querySelector(`[data-day="${day}"]`)?.focus({ preventScroll: true }); }
    else if (button.dataset.view) { view = button.dataset.view; cursor = parseDay(selectedDay); renderLog(new Date()); }
    else if (move) {
      cursor = view === "week" ? addDays(cursor, 7 * Number(move)) : new Date(cursor.getFullYear(), cursor.getMonth() + Number(move), 1);
      renderLog(new Date());
      el("log").querySelector(`[data-move="${move}"]`)?.focus({ preventScroll: true });
    }
  });
  el("app").addEventListener("toggle", (event) => {
    const key = event.target.dataset?.key;
    if (key) openDetails[event.target.open ? "add" : "delete"](key);
  }, true);

  function toggleWeight(open) {
    el("weightForm").hidden = !open;
    el("weightToggle").textContent = open ? "收起" : "记体重";
    el("weightToggle").setAttribute("aria-expanded", String(open));
    if (open) el("weightForm").elements.weight.focus();
  }
  el("weightToggle").addEventListener("click", () => toggleWeight(el("weightForm").hidden));
  el("weightForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const number = (name) => Math.round(Number(form.elements[name].value) * 10) / 10;
    const entry = { id: newId(), day: dayText(new Date()), source: "网页", weight: number("weight") };
    if (number("waist")) entry.waist = number("waist");
    const button = form.querySelector("button");
    button.disabled = true;
    button.textContent = "正在保存…";
    const problem = await save((payload) => { payload.body.push(entry); });
    button.disabled = false;
    button.textContent = "保存";
    if (problem) { toast(`没保存上：${problem}`); return; }
    form.reset();
    toggleWeight(false);
    toast(`已记：体重 ${entry.weight} kg`);
  });

  el("weight").addEventListener("pointermove", (event) => { if (event.target.closest("#chart")) showPoint(event.clientX); });
  el("weight").addEventListener("pointerdown", (event) => { if (event.target.closest("#chart")) showPoint(event.clientX); });
  el("weight").addEventListener("pointerleave", () => showPoint(null));

  el("refresh").addEventListener("click", () => refresh());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { render(); refresh({ silent: true }); } });
  // “该做了 / 下一项”跟着时间走；正在用键盘操作或填写时不打断
  setInterval(() => { if (!document.hidden && !document.activeElement?.matches(":focus-visible") && !el("sheet").open) render(); }, 60000);

  render();
  refresh({ silent: true });
})();
