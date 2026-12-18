/* 锻炼打卡：读写私有仓库里的「锻炼打卡记录.json」。
 * 家里的机器人管家（语音）也读写这个文件：它提醒工间活动和锻炼、记录完成情况；这里可以看记录，也可以直接打卡。
 * 只在开启了“GitHub 私有云同步”时可用（用同一个仓库、同一个令牌）。本机缓存一份，没网时也能看上次的数据。
 */
(() => {
  "use strict";

  const CLOUD_PATH = "锻炼打卡记录.json";
  const CACHE_KEY = "fitness-checkin-cache-v1";
  const WEEKDAYS = "一二三四五六日";
  const KINDS = [
    { kind: "微运动A", icon: "🧘", label: "微运动 A", sub: "放松拉伸 4 分钟" },
    { kind: "微运动B", icon: "💪", label: "微运动 B", sub: "激活强化 4 分钟" },
    { kind: "起身活动", icon: "🚶", label: "起身活动", sub: "走动、喝水" },
    { kind: "力量A", icon: "🏋️", label: "力量 A", sub: "约 35 分钟" },
    { kind: "力量B", icon: "🏋️", label: "力量 B", sub: "约 35 分钟" },
    { kind: "快走", icon: "👟", label: "快走", sub: "30 分钟" },
    { kind: "户外有氧", icon: "🌳", label: "户外有氧", sub: "40 分钟" },
    { kind: "喝水", icon: "💧", label: "喝水", sub: "" },
  ];
  const WATER = "喝水";
  const STRENGTH = ["力量A", "力量B"];
  const CARDIO = ["快走", "户外有氧"];

  let data = loadCache();
  let busy = false;
  let message = "";

  const el = (id) => document.getElementById(id);
  const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const pad = (n) => String(n).padStart(2, "0");
  const dayText = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const nowText = (d = new Date()) => `${dayText(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const weekdayIndex = (d) => (d.getDay() + 6) % 7; // 0 = 周一

  function loadCache() {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY)) || null;
    } catch {
      return null;
    }
  }

  function saveCache() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* 存储满了也不影响使用 */ }
  }

  function config() {
    return typeof syncConfig !== "undefined" && syncConfig ? syncConfig : null;
  }

  function fileUrl(cfg) {
    return `${githubRepositoryApi(cfg)}/contents/${encodeURIComponent(CLOUD_PATH)}`;
  }

  function emptyPayload() {
    return { app: "锻炼打卡", version: 1, records: [], body: [], deleted: {} };
  }

  async function readCloud(cfg) {
    const response = await githubRequest(fileUrl(cfg), cfg, { headers: { Accept: "application/vnd.github.object+json" } });
    if (response.status === 404) return { payload: emptyPayload(), sha: null };
    if (!response.ok) throw new Error("github-api-error");
    const file = await response.json();
    let payload;
    try {
      payload = JSON.parse(new TextDecoder().decode(base64ToBytes(file.content)));
    } catch {
      throw new Error("invalid-cloud-data");
    }
    if (!Array.isArray(payload.records)) payload.records = [];
    if (!Array.isArray(payload.body)) payload.body = [];
    if (!payload.deleted || typeof payload.deleted !== "object") payload.deleted = {};
    return { payload, sha: file.sha };
  }

  // 读最新的文件、改一下、写回去；刚好管家也在写（409/422）就重来
  async function updateCloud(change) {
    const cfg = config();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { payload, sha } = await readCloud(cfg);
      change(payload);
      payload.updatedAt = Date.now();
      const body = {
        message: "Fitness check-in from web",
        content: bytesToBase64(new TextEncoder().encode(JSON.stringify(payload, null, 2))),
        branch: "main",
      };
      if (sha) body.sha = sha;
      const response = await githubRequest(fileUrl(cfg), cfg, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (response.status === 409 || response.status === 422) continue;
      if (!response.ok) throw new Error("github-api-error");
      data = payload;
      saveCache();
      return;
    }
    throw new Error("github-sync-conflict");
  }

  async function refresh() {
    const cfg = config();
    if (!cfg || busy) return;
    busy = true;
    message = "正在读取…";
    render();
    try {
      data = (await readCloud(cfg)).payload;
      saveCache();
      message = "";
    } catch (error) {
      message = `读取失败：${typeof cloudErrorMessage === "function" ? cloudErrorMessage(error) : error.message}`;
    } finally {
      busy = false;
      render();
    }
  }

  async function checkIn(kind) {
    if (busy || !config()) return;
    busy = true;
    message = "正在打卡…";
    render();
    try {
      const at = nowText();
      const record = { id: `${Date.now()}-${Math.random().toString(16).slice(2, 12)}`, day: at.slice(0, 10), at, kind, note: "", source: "网页" };
      if (kind === WATER) record.ml = cupMl();
      await updateCloud((payload) => { payload.records.push(record); });
      message = kind === WATER ? `已记：喝水 ${record.ml} 毫升` : `已打卡：${kind}`;
    } catch (error) {
      message = `打卡失败：${typeof cloudErrorMessage === "function" ? cloudErrorMessage(error) : error.message}`;
    } finally {
      busy = false;
      render();
    }
  }

  async function removeRecord(id) {
    const record = records().find((r) => r.id === id);
    if (!record || busy) return;
    if (!window.confirm(`删除这条打卡？\n${record.at.slice(5)} ${record.kind}`)) return;
    busy = true;
    message = "正在删除…";
    render();
    try {
      await updateCloud((payload) => {
        payload.records = payload.records.filter((r) => r.id !== id);
        payload.deleted[id] = Date.now();
      });
      message = "已删除";
    } catch (error) {
      message = `删除失败：${typeof cloudErrorMessage === "function" ? cloudErrorMessage(error) : error.message}`;
    } finally {
      busy = false;
      render();
    }
  }

  function records() {
    const deleted = (data && data.deleted) || {};
    return ((data && data.records) || []).filter((r) => r && r.id && r.kind && r.at && !deleted[r.id]);
  }

  function cupMl() {
    return Number(data && data.plan && data.plan.cupMl) || 250;
  }

  function waterTarget() {
    return Number(data && data.plan && data.plan.waterTarget) || 2000;
  }

  function waterOn(day) {
    return records().filter((r) => r.day === day && r.kind === WATER).reduce((sum, r) => sum + (Number(r.ml) || 0), 0);
  }

  const liters = (ml) => (ml < 1000 ? `${ml}ml` : `${(ml / 1000).toFixed(2).replace(/0$/, "").replace(/\.0$/, "")}L`);

  function nextStrength() {
    const last = records().filter((r) => STRENGTH.includes(r.kind)).sort((a, b) => a.at.localeCompare(b.at)).pop();
    return last && last.kind === "力量A" ? "B" : "A";
  }

  function planWeek(today) {
    const start = data && data.plan && data.plan.start ? new Date(`${data.plan.start}T00:00:00`) : null;
    if (!start || Number.isNaN(start.getTime())) return "";
    const week = Math.floor((new Date(`${dayText(today)}T00:00:00`) - start) / 86400000 / 7) + 1;
    if (week < 1) return "";
    const phase = week <= 2 ? "适应期，每个动作 2 组" : week <= 6 ? "建立期，每个动作 3 组" : week <= 12 ? "提升期，逐步加难度" : "保持期";
    return `第 ${week} 周 · ${phase}`;
  }

  function todayPlan(today) {
    const plan = data && data.plan;
    const fallback = { 0: "力量", 1: "快走", 2: "力量", 3: "快走", 4: "力量", 5: "户外", 6: "休息" };
    const key = (plan && plan.week && plan.week[String(weekdayIndex(today))]) || fallback[weekdayIndex(today)];
    const text = (plan && plan.weekText && plan.weekText[key]) || key;
    if (key === "力量") {
      const letter = nextStrength();
      const items = (plan && plan.strength && plan.strength[letter]) || [];
      return { title: `力量训练 ${letter}（约 35 分钟）`, items, kind: `力量${letter}` };
    }
    return { title: text, items: [], kind: key === "快走" ? "快走" : key === "户外" ? "户外有氧" : "" };
  }

  function weekDays(today) {
    const monday = new Date(today);
    monday.setDate(today.getDate() - weekdayIndex(today));
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      return d;
    });
  }

  function stepsByDay() {
    const map = {};
    ((data && data.body) || []).forEach((b) => {
      if (b && b.day && b.steps) map[b.day] = Math.max(map[b.day] || 0, Number(b.steps) || 0);
    });
    return map;
  }

  function latestWeight() {
    const list = ((data && data.body) || []).filter((b) => b && b.weight).sort((a, b) => a.day.localeCompare(b.day));
    return list.length ? list[list.length - 1] : null;
  }

  function renderEntry() {
    const hint = el("fitnessEntryHint");
    const badge = el("fitnessEntryBadge");
    if (!hint) return;
    if (!config()) {
      hint.textContent = "开启云同步后可用";
      badge.hidden = true;
      return;
    }
    const today = dayText(new Date());
    const todays = records().filter((r) => r.day === today);
    const micro = todays.filter((r) => r.kind.startsWith("微运动")).length;
    const main = todays.some((r) => STRENGTH.includes(r.kind) || CARDIO.includes(r.kind));
    const water = waterOn(today);
    hint.textContent = data ? `微运动 ${micro} 次${main ? " · 已练" : ""}${water ? ` · 水 ${liters(water)}` : ""}` : "点开查看";
    badge.hidden = !(data && data.work && data.work.on);
    badge.textContent = "上班";
  }

  function render() {
    renderEntry();
    const box = el("fitnessContent");
    if (!box || el("fitnessModalBackdrop").hidden) return;
    if (!config()) {
      box.innerHTML = `<p class="fitness-empty">锻炼打卡和宝宝记录用同一个 GitHub 私有仓库。请先在“数据管理 → GitHub 私有云同步”里填好令牌，再打开这里。</p>`;
      return;
    }
    const now = new Date();
    const today = dayText(now);
    const all = records();
    const todays = all.filter((r) => r.day === today).sort((a, b) => a.at.localeCompare(b.at));
    const plan = todayPlan(now);
    const count = (kind) => todays.filter((r) => r.kind === kind).length;
    const waterToday = waterOn(today);
    const work = data && data.work && data.work.on
      ? `<p class="fitness-work">🟢 上班模式中 · ${esc((data.work.since || "").slice(11))} 开始${data.work.next ? ` · 下次提醒 ${esc(data.work.next.slice(11))}` : ""}</p>`
      : "";

    const days = weekDays(now);
    const steps = stepsByDay();
    const minLine = (data && data.plan && data.plan.minLine) || { micro_per_day: 2, strength_per_week: 2, steps_per_day: 6000 };
    let strengthWeek = 0;
    let microOkDays = 0;
    let workdaysSoFar = 0;
    const cells = days.map((d, i) => {
      const key = dayText(d);
      const items = all.filter((r) => r.day === key);
      const micro = items.filter((r) => r.kind.startsWith("微运动")).length;
      const strength = items.filter((r) => STRENGTH.includes(r.kind));
      const cardio = items.filter((r) => CARDIO.includes(r.kind));
      strengthWeek += strength.length;
      const started = !(data && data.plan && data.plan.start) || key >= data.plan.start;
      if (i < 5 && key <= today && started) {
        workdaysSoFar += 1;
        if (micro >= minLine.micro_per_day) microOkDays += 1;
      }
      const tags = [
        ...strength.map((r) => `<b class="tag strength">${esc(r.kind.slice(-1))}</b>`),
        ...cardio.map((r) => `<b class="tag cardio">${r.kind === "快走" ? "走" : "户外"}</b>`),
      ].join("");
      return `<div class="fitness-day${key === today ? " today" : ""}${key > today ? " future" : ""}">
        <small>周${WEEKDAYS[i]}</small><strong>${d.getDate()}</strong>
        <span class="dots">${"●".repeat(Math.min(micro, 4)) || "<i>·</i>"}</span>
        <span class="tags">${tags}</span>
        ${waterOn(key) ? `<em class="water">💧${liters(waterOn(key))}</em>` : ""}
        ${steps[key] ? `<em>${steps[key]} 步</em>` : ""}
      </div>`;
    }).join("");

    const weight = latestWeight();
    const week = planWeek(now);
    box.innerHTML = `
      ${work}
      <div class="fitness-today">
        <div><small>今天 · 星期${WEEKDAYS[weekdayIndex(now)]}${week ? ` · ${esc(week)}` : ""}</small><strong>${esc(plan.title)}</strong></div>
        ${plan.items.length ? `<ol>${plan.items.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>` : ""}
      </div>
      <div class="fitness-kinds">
        ${KINDS.map((k) => `<button type="button" data-kind="${k.kind}"${busy ? " disabled" : ""}${k.kind === plan.kind ? ' class="suggested"' : ""}>
          <span>${k.icon}</span><strong>${k.label}</strong><small>${k.kind === WATER ? `一杯 ${cupMl()} 毫升` : k.sub}</small>${count(k.kind) ? `<b>${count(k.kind)}</b>` : ""}
        </button>`).join("")}
      </div>
      <p class="fitness-message" role="status">${esc(message)}</p>
      <h3>今天的记录</h3>
      ${todays.length ? `<ul class="fitness-list">${todays.map((r) => `<li><time>${esc(r.at.slice(11))}</time><span>${esc(r.kind)}${r.ml ? ` ${esc(r.ml)} 毫升` : ""}${r.note ? `<small>${esc(r.note)}</small>` : ""}</span><em>${r.source === "网页" ? "网页" : "管家"}</em><button type="button" data-delete="${esc(r.id)}" aria-label="删除">×</button></li>`).join("")}</ul>` : `<p class="fitness-empty">今天还没有记录。点上面的按钮打卡，或者跟管家说“做完了”“喝水了”。</p>`}
      <h3>本周</h3>
      <div class="fitness-week">${cells}</div>
      <div class="fitness-summary">
        <span>今天喝水 <b>${waterToday}</b> 毫升<small>目标 ${waterTarget()} 毫升</small></span>
        <span>力量训练 <b>${strengthWeek}</b> 次<small>最低 ${minLine.strength_per_week} 次</small></span>
        <span>微运动达标 <b>${microOkDays}/${workdaysSoFar}</b> 天<small>每天至少 ${minLine.micro_per_day} 次</small></span>
        <span>最新体重 <b>${weight ? `${weight.weight}` : "--"}</b> kg<small>${weight ? esc(weight.day.slice(5)) : "跟管家说“记体重”"}</small></span>
      </div>
      <p class="fitness-foot">● 工间微运动　<b class="tag strength">A</b><b class="tag strength">B</b> 力量训练　<b class="tag cardio">走</b> 快走 / 户外有氧
        <button type="button" id="fitnessRefresh"${busy ? " disabled" : ""}>刷新</button></p>`;
  }

  function open() {
    el("fitnessModalBackdrop").hidden = false;
    document.body.style.overflow = "hidden";
    message = "";
    render();
    refresh();
  }

  function close() {
    el("fitnessModalBackdrop").hidden = true;
    document.body.style.overflow = "";
  }

  const backdrop = el("fitnessModalBackdrop");
  if (!backdrop) return;
  el("fitnessButton").addEventListener("click", open);
  el("fitnessModalClose").addEventListener("click", close);
  backdrop.addEventListener("click", (event) => { if (event.target === event.currentTarget) close(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !backdrop.hidden) close(); });
  el("fitnessContent").addEventListener("click", (event) => {
    const kindButton = event.target.closest("[data-kind]");
    if (kindButton) { checkIn(kindButton.dataset.kind); return; }
    const deleteButton = event.target.closest("[data-delete]");
    if (deleteButton) { removeRecord(deleteButton.dataset.delete); return; }
    if (event.target.closest("#fitnessRefresh")) refresh();
  });
  // 回到这个页面时顺便更新一下按钮上的“今天微运动几次”
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && backdrop.hidden && config()) readCloud(config()).then(({ payload }) => { data = payload; saveCache(); renderEntry(); }).catch(() => {});
  });
  renderEntry();
  if (config()) readCloud(config()).then(({ payload }) => { data = payload; saveCache(); renderEntry(); }).catch(() => {});
})();
