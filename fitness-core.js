/* 锻炼打卡的公共部分：读写私有仓库里的「锻炼打卡记录.json」。
 * 家里的机器人管家（语音）也读写这个文件。首页按钮（fitness.js）和打卡页（fitness-page.js）共用这里。
 * 令牌用的是首页“数据管理 → GitHub 私有云同步”里存在本机的那一个。
 */
window.FitnessCore = (() => {
  "use strict";

  const CLOUD_PATH = "锻炼打卡记录.json";
  const CACHE_KEY = "fitness-checkin-cache-v1";
  const SYNC_CONFIG_KEY = "baby-care-tracker-github-sync-v1"; // 和 app.js 一致
  const FILE_URL = `https://api.github.com/repos/poplarorz-ui/baby-care-data/contents/${encodeURIComponent(CLOUD_PATH)}`;
  const WATER = "喝水";
  const STRENGTH = ["力量A", "力量B"];
  const CARDIO = ["快走", "爬楼梯", "户外有氧"];

  const pad = (n) => String(n).padStart(2, "0");
  const dayText = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timeText = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const isMicro = (r) => r.kind.startsWith("微运动");
  const isMain = (r) => STRENGTH.includes(r.kind) || CARDIO.includes(r.kind);

  function token() {
    try { return JSON.parse(localStorage.getItem(SYNC_CONFIG_KEY))?.token || ""; } catch { return ""; }
  }

  function loadCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || null; } catch { return null; }
  }

  function saveCache(data) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* 存储满了也不影响使用 */ }
  }

  function bytesToBase64(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(binary);
  }

  function base64ToBytes(value) {
    return Uint8Array.from(atob(String(value).replace(/\s/g, "")), (c) => c.charCodeAt(0));
  }

  async function request(options = {}) {
    let response;
    try {
      // no-store：管家刚写过的内容也要马上读到，不用浏览器缓存
      response = await fetch(FILE_URL, {
        cache: "no-store",
        ...options,
        headers: { Accept: "application/vnd.github.object+json", Authorization: `Bearer ${token()}`, "X-GitHub-Api-Version": "2022-11-28", ...(options.headers || {}) },
      });
    } catch {
      throw new Error("network");
    }
    if (response.status === 401) throw new Error("unauthorized");
    if (response.status === 403) throw new Error("forbidden");
    return response;
  }

  async function readFile() {
    const response = await request();
    if (response.status === 404) return { payload: { app: "锻炼打卡", version: 1, records: [], body: [], deleted: {} }, sha: null };
    if (!response.ok) throw new Error("api");
    const file = await response.json();
    let payload;
    try { payload = JSON.parse(new TextDecoder().decode(base64ToBytes(file.content))); } catch { throw new Error("invalid"); }
    if (!payload || typeof payload !== "object") throw new Error("invalid");
    if (!Array.isArray(payload.records)) payload.records = [];
    if (!Array.isArray(payload.body)) payload.body = [];
    if (!payload.deleted || typeof payload.deleted !== "object") payload.deleted = {};
    return { payload, sha: file.sha };
  }

  async function read() {
    const { payload } = await readFile();
    saveCache(payload);
    return payload;
  }

  // 读最新的文件、改一下、写回去；刚好管家也在写（409/422）就重来
  async function update(change) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { payload, sha } = await readFile();
      change(payload);
      payload.updatedAt = Date.now();
      const body = { message: "Fitness check-in from web", content: bytesToBase64(new TextEncoder().encode(JSON.stringify(payload, null, 2))), branch: "main" };
      if (sha) body.sha = sha;
      const response = await request({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (response.status === 409 || response.status === 422) continue;
      if (!response.ok) throw new Error("api");
      saveCache(payload);
      return payload;
    }
    throw new Error("conflict");
  }

  function errorText(error) {
    return {
      network: "连不上 GitHub，请检查网络后重试",
      unauthorized: "令牌无效或已过期",
      forbidden: "GitHub 拒绝访问，请确认令牌的 Contents 权限为 Read and write",
      api: "GitHub 返回异常，请稍后重试",
      invalid: "云端的打卡文件格式不对",
      conflict: "云端刚被管家更新，请再试一次",
    }[error?.message] || "网络或 GitHub 服务暂时不可用";
  }

  function records(data) {
    const deleted = data?.deleted || {};
    return (data?.records || []).filter((r) => r && r.id && r.kind && r.at && !deleted[r.id]);
  }

  const waterOn = (data, day) => records(data).filter((r) => r.day === day && r.kind === WATER).reduce((sum, r) => sum + (Number(r.ml) || 0), 0);

  return { WATER, STRENGTH, CARDIO, dayText, timeText, isMicro, isMain, token, loadCache, read, update, errorText, records, waterOn };
})();
