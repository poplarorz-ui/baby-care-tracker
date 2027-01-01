/* 首页右上角的“锻炼打卡”按钮：显示今天的进度，点开进入 fitness.html。 */
(() => {
  "use strict";

  const core = window.FitnessCore;
  const hint = document.getElementById("fitnessEntryHint");
  const badge = document.getElementById("fitnessEntryBadge");
  if (!core || !hint || !badge) return;

  function render() {
    const data = core.loadCache();
    const ready = Boolean(core.token());
    badge.hidden = !(ready && data?.work?.on);
    badge.textContent = "上班";
    if (!ready) { hint.textContent = "开启云同步后可用"; return; }
    if (!data) { hint.textContent = "点开查看"; return; }
    const today = core.dayText(new Date());
    const todays = core.records(data).filter((r) => r.day === today);
    const water = core.waterOn(data, today);
    hint.textContent = `微运动 ${todays.filter(core.isMicro).length} 次${todays.some(core.isMain) ? " · 已练" : ""}${water ? ` · 水 ${water < 1000 ? `${water}ml` : `${Number((water / 1000).toFixed(2))}L`}` : ""}`;
  }

  function refresh() {
    render();
    if (core.token()) core.read().then(render).catch(() => {});
  }

  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  window.addEventListener("pageshow", (event) => { if (event.persisted) refresh(); });
  refresh();
})();
