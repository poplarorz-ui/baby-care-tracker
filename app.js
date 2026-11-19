const STORAGE_KEY = "baby-care-tracker-records-v1";
const DELETED_KEY = "baby-care-tracker-deleted-v1";
const PROFILE_KEY = "baby-care-tracker-profile-v1";
const SYNC_CONFIG_KEY = "baby-care-tracker-github-sync-v1";
const CLOUD_OWNER = "poplarorz-ui";
const CLOUD_REPO = "baby-care-data";
const CLOUD_FILE_PATH = "宝宝照护记录.json";
const typeMeta = {
  feeding: { title: "记录吃奶", icon: "🍼", label: "吃奶", color: "var(--peach-soft)" },
  elimination: { title: "记录排泄", icon: "💧", label: "排泄", color: "linear-gradient(135deg, var(--yellow-soft), var(--blue-soft))" },
  poop: { title: "记录大便", icon: "💩", label: "大便", color: "var(--yellow-soft)" },
  pee: { title: "记录小便", icon: "💧", label: "小便", color: "var(--blue-soft)" },
  light: { title: "记录兰光", icon: "☀️", label: "照兰光", color: "var(--violet-soft)" },
  bath: { title: "记录洗澡", icon: "🛁", label: "洗澡", color: "#e9f7fb" },
  growth: { title: "记录身高体重", icon: "📏", label: "身高体重", color: "#eaf7f0" },
  jaundice: { title: "记录黄疸数值", icon: "🟡", label: "黄疸", color: "#fff7d9" },
  vaccine: { title: "记录疫苗", icon: "💉", label: "疫苗", color: "#edf3ff" },
};
const amountNames = { small: "小量", medium: "中量", large: "大量" };
const breastMethodNames = { direct: "亲喂", bottle: "瓶喂" };

/* 母乳记录可选 breastMethod（direct 亲喂 / bottle 瓶喂）；旧记录没有该字段时显示为“母乳”。亲喂可以不填奶量。 */
function feedingKindLabel(record) {
  if (record.feedingType !== "breast") return "奶粉";
  return breastMethodNames[record.breastMethod] ? `母乳${breastMethodNames[record.breastMethod]}` : "母乳";
}

function feedingAmountLabel(record, spaced = false) {
  const amount = Number(record.amount);
  const parts = [];
  if (amount > 0) parts.push(`${amount}${spaced ? " " : ""}ml`);
  if (Number(record.nurseMinutes) > 0) parts.push(`${record.nurseMinutes}${spaced ? " " : ""}分钟`);
  if (parts.length) return parts.join(" · ");
  return record.breastMethod === "direct" ? "未计量" : `0${spaced ? " " : ""}ml`;
}
const DEFAULT_FEEDING_INTERVAL_MS = 3 * 60 * 60 * 1000;
const FEEDING_SESSION_GAP_MS = 40 * 60 * 1000;
let feedingRhythmCache = null;
const LIGHT_MODULE_VISIBLE = false;

let records = loadRecords();
let deletedRecords = loadDeletedRecords();
let babyProfile = loadProfile();
let syncConfig = loadSyncConfig();
let selectedDate = dateKey(new Date());
let activeFilter = "all";
let timerId;
let countdownTimerId;
let autoBackupTimerId;
let cloudSyncTimerId;
let cloudSyncInFlight = false;
let cloudSyncQueued = false;
let cloudSyncState = syncConfig ? "waiting" : "off";
let cloudSyncDetail = "";
let lastCloudSyncAt = null;
let editingRecordId = null;
let statsRange = "14";
let recordIndexCache = null;
let storedRecordsSnapshot = localStorage.getItem(STORAGE_KEY) || "";
let storedDeletedSnapshot = localStorage.getItem(DELETED_KEY) || "";
let storedProfileSnapshot = localStorage.getItem(PROFILE_KEY) || "";

const EMPTY_RECORDS = Object.freeze([]);

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

function loadRecords() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function loadDeletedRecords() {
  try {
    const value = JSON.parse(localStorage.getItem(DELETED_KEY));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function normalizeProfile(value) {
  if (!value || typeof value !== "object") return null;
  const name = String(value.name || "").trim().slice(0, 30);
  const birthAt = Number(value.birthAt);
  if (!name || !Number.isFinite(birthAt) || birthAt <= 0) return null;
  return { name, birthAt, updatedAt: Number(value.updatedAt) || 0 };
}

function loadProfile() {
  try {
    return normalizeProfile(JSON.parse(localStorage.getItem(PROFILE_KEY)));
  } catch {
    return null;
  }
}

function loadSyncConfig() {
  try {
    const value = JSON.parse(localStorage.getItem(SYNC_CONFIG_KEY));
    return value?.token
      ? { owner: CLOUD_OWNER, repo: CLOUD_REPO, token: value.token }
      : null;
  } catch {
    return null;
  }
}

function saveRecords() {
  storedRecordsSnapshot = JSON.stringify(records);
  storedDeletedSnapshot = JSON.stringify(deletedRecords);
  localStorage.setItem(STORAGE_KEY, storedRecordsSnapshot);
  localStorage.setItem(DELETED_KEY, storedDeletedSnapshot);
  if (babyProfile) {
    storedProfileSnapshot = JSON.stringify(babyProfile);
    localStorage.setItem(PROFILE_KEY, storedProfileSnapshot);
  }
  scheduleAutoBackup();
  scheduleCloudSync();
}

function recordTimestamp(record) {
  return record.type === "light" ? Number(record.start) : Number(record.time);
}

function invalidateRecordIndex() {
  recordIndexCache = null;
}

function getRecordIndex() {
  if (recordIndexCache) return recordIndexCache;
  const byType = new Map();
  const byDay = new Map();
  let firstTimestamp = Infinity;
  let lastTimestamp = -Infinity;

  records.forEach((record) => {
    if (!byType.has(record.type)) byType.set(record.type, []);
    byType.get(record.type).push(record);
    const timestamp = recordTimestamp(record);
    if (!Number.isFinite(timestamp)) return;
    firstTimestamp = Math.min(firstTimestamp, timestamp);
    lastTimestamp = Math.max(lastTimestamp, timestamp);
    if (record.type === "light") return;
    const key = dateKey(new Date(timestamp));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(record);
  });

  byType.forEach((items) => items.sort((a, b) => {
    const left = recordTimestamp(a);
    const right = recordTimestamp(b);
    return (Number.isFinite(left) ? left : -Infinity) - (Number.isFinite(right) ? right : -Infinity);
  }));
  byDay.forEach((items) => items.sort((a, b) => recordTimestamp(a) - recordTimestamp(b)));

  const previousById = new Map();
  byType.forEach((items) => {
    let groupStart = 0;
    let previous = null;
    while (groupStart < items.length) {
      const timestamp = recordTimestamp(items[groupStart]);
      let groupEnd = groupStart + 1;
      while (groupEnd < items.length && recordTimestamp(items[groupEnd]) === timestamp) groupEnd += 1;
      for (let index = groupStart; index < groupEnd; index += 1) previousById.set(items[index].id, previous);
      previous = items[groupEnd - 1];
      groupStart = groupEnd;
    }
  });

  const vaccineSchedules = [...(byType.get("vaccine") || EMPTY_RECORDS)]
    .filter((record) => /^\d{4}-\d{2}-\d{2}$/.test(record.nextDate || ""))
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate));

  recordIndexCache = {
    byType,
    byDay,
    previousById,
    vaccineSchedules,
    firstTimestamp: Number.isFinite(firstTimestamp) ? firstTimestamp : null,
    lastTimestamp: Number.isFinite(lastTimestamp) ? lastTimestamp : null,
  };
  return recordIndexCache;
}

function getTypeRecords(type) {
  return getRecordIndex().byType.get(type) || EMPTY_RECORDS;
}

function getSelectedDayRecords() {
  const index = getRecordIndex();
  const daily = index.byDay.get(selectedDate) || EMPTY_RECORDS;
  if (!LIGHT_MODULE_VISIBLE) return daily;
  const { start, end } = getSelectedRange();
  const lights = getTypeRecords("light").filter((record) => recordTouchesDay(record, start, end));
  return lights.length ? [...daily, ...lights] : daily;
}

function pad(value) { return String(value).padStart(2, "0"); }
function dateKey(date) { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }
function parseLocal(value) {
  if (!value) return NaN;
  const match = String(value).trim().match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})[ T](\d{1,2}):(\d{1,2})$/);
  if (!match) return NaN;
  const [, year, month, day, hour, minute] = match.map(Number);
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute) return NaN;
  return date.getTime();
}

function parseDateTime(dateValue, timeValue) {
  return parseLocal(`${dateValue || ""} ${timeValue || ""}`);
}

function setDateTimeFields(prefix, date = new Date(), includeTime = true) {
  $(`#${prefix}DateInput`).value = dateKey(date);
  $(`#${prefix}TimeInput`).value = includeTime ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : "";
}
function formatTime(timestamp) { const d = new Date(timestamp); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function formatMonthDay(timestamp) { const d = new Date(timestamp); return `${d.getMonth() + 1}月${d.getDate()}日`; }
function weekday(date) { return ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()]; }

function formatDuration(ms, compact = false) {
  const totalMinutes = Math.max(0, Math.round(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (!hours) return compact ? `${minutes}分钟` : `${minutes} 分钟`;
  if (!minutes) return `${hours}小时`;
  return `${hours}小时${minutes}分钟`;
}

function formatClockDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

function formatInterval(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "不到1分钟";
  if (minutes < 60) return `${minutes}分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}小时${rest}分` : `${hours}小时`;
}

function getSelectedRange() {
  const start = new Date(`${selectedDate}T00:00:00`).getTime();
  return { start, end: start + 86400000 };
}

function recordTouchesDay(record, start, end) {
  if (record.type !== "light") return record.time >= start && record.time < end;
  const lightEnd = record.end || Date.now();
  return record.start < end && lightEnd > start;
}

function dailyLightMs(record, dayStart, dayEnd) {
  const end = record.end || Date.now();
  return Math.max(0, Math.min(end, dayEnd) - Math.max(record.start, dayStart));
}

const DEFAULT_LIGHT_COURSE_MINUTES = 12 * 60;

function lightCourseId(record) {
  return record.courseId || "legacy-course";
}

function getLightCourses() {
  const sorted = getTypeRecords("light");
  const courses = [];
  let course = null;
  sorted.forEach((record) => {
    // 疗程按真实时间和开始/结束边界串联。courseId 只用于保存和续接，
    // 避免编辑一条旧记录后，后续没有 courseId 的历史记录被拆散。
    if (!course || record.courseStart || course.ended) {
      course = {
        id: lightCourseId(record),
        records: [],
        startedAt: Number(record.start),
        ended: false,
        targetMinutes: DEFAULT_LIGHT_COURSE_MINUTES,
      };
      courses.push(course);
    }
    course.records.push(record);
    const target = Number(record.courseTargetMinutes);
    if (Number.isFinite(target) && target > 0) course.targetMinutes = target;
    if (record.courseEnd) course.ended = true;
  });
  courses.forEach((course, index) => {
    course.lastAt = Math.max(...course.records.map((record) => Number(record.end) || Number(record.start)));
    course.activeLight = course.records.find((record) => !record.end) || null;
    course.inferredEnded = course.ended || index < courses.length - 1;
    course.totalMs = course.records.reduce((total, record) => total + Math.max(0, (Number(record.end) || Date.now()) - Number(record.start)), 0);
  });
  return courses;
}

function getCurrentLightCourse() {
  const courses = getLightCourses();
  return courses[courses.length - 1] || null;
}

function getActiveLightCourse() {
  const course = getCurrentLightCourse();
  return course && !course.inferredEnded ? course : null;
}

function lightCourseTargetLabel(minutes) {
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours}小时` : `${hours.toFixed(1)}小时`;
}

function render() {
  renderDate();
  renderBabyProfile();
  renderFeedingCountdown();
  renderCareGuide();
  renderSummary();
  renderDayTimeline();
  renderTimeline();
  renderActiveLight();
  renderHistoryStatus();
  if (!$("#statsModalBackdrop").hidden) renderStatsDashboard();
}

function renderHistoryStatus() {
  const cloudLabel = syncConfig
    ? cloudSyncState === "synced" ? "云端已同步" : cloudSyncState === "syncing" ? "云端同步中" : cloudSyncState === "error" ? "云同步需检查" : "等待云同步"
    : "浏览器已保存";
  $("#historyStatus").textContent = records.length ? `${cloudLabel} · ${records.length}条` : (syncConfig ? cloudLabel : "浏览器存储已就绪");
  $("#dataRecordCount").textContent = records.length ? `已保存 ${records.length} 条历史记录` : "已启用浏览器自动保存";
  const { firstTimestamp, lastTimestamp } = getRecordIndex();
  $("#dataDateRange").textContent = firstTimestamp !== null
    ? `${formatMonthDay(firstTimestamp)} 至 ${formatMonthDay(lastTimestamp)} · ${syncConfig ? "本机保留并同步到私有仓库" : "自动保存在本机"}`
    : "新增记录会自动保存在当前浏览器";
}

function renderDate() {
  const selected = new Date(`${selectedDate}T12:00:00`);
  const today = dateKey(new Date());
  const diff = Math.round((new Date(`${selectedDate}T00:00:00`) - new Date(`${today}T00:00:00`)) / 86400000);
  $("#datePrimary").textContent = `${selected.getFullYear()}年${selected.getMonth() + 1}月${selected.getDate()}日`;
  $("#dateSecondary").textContent = `${formatLunarDate(selected)} · ${weekday(selected)}`;
  $("#summaryDate").textContent = `${selected.getMonth() + 1}月${selected.getDate()}日`;
  $("#timelineChartDate").textContent = `${selected.getMonth() + 1}月${selected.getDate()}日 · ${weekday(selected)}`;
  $("#datePicker").value = selectedDate;
  $("#todayButton").hidden = diff === 0;
}

function formatLunarDate(date) {
  try {
    const parts = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", { year: "numeric", month: "long", day: "numeric" }).formatToParts(date);
    const yearName = parts.find((part) => part.type === "yearName")?.value || "";
    const month = parts.find((part) => part.type === "month")?.value || "";
    const day = Number(parts.find((part) => part.type === "day")?.value);
    const digits = "一二三四五六七八九";
    const lunarDay = day <= 0 || day > 30 ? "" : day <= 10
      ? `初${day === 10 ? "十" : digits[day - 1]}`
      : day < 20 ? `十${digits[day - 11] || ""}`
      : day === 20 ? "二十"
      : day < 30 ? `廿${digits[day - 21] || ""}`
      : "三十";
    return `农历${yearName ? `${yearName}年` : ""}${month}${lunarDay}`;
  } catch {
    return "农历日期";
  }
}

function formatBabyAge(now = Date.now()) {
  if (!babyProfile?.birthAt) return "未设置出生时间";
  const elapsed = Math.max(0, now - babyProfile.birthAt);
  const totalHours = Math.floor(elapsed / 3600000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days < 60) return `${days}天${hours ? `${hours}小时` : ""}`;
  if (days < 365) return `${Math.floor(days / 30)}个月${days % 30 ? `${days % 30}天` : ""}`;
  return `${Math.floor(days / 365)}岁${Math.floor((days % 365) / 30) ? `${Math.floor((days % 365) / 30)}个月` : ""}`;
}

function latestRecordWithValue(type, field) {
  const items = getTypeRecords(type);
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const record = items[index];
    if (record[field] !== null && record[field] !== undefined && record[field] !== "") return record;
  }
  return undefined;
}

function vaccineDateLabel(dateValue) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue || "")) return "待安排";
  const date = new Date(`${dateValue}T00:00:00`);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function vaccineCountdownLabel(dateValue) {
  if (!dateValue) return "点击记录疫苗与下次时间";
  const target = new Date(`${dateValue}T00:00:00`).getTime();
  const today = new Date(`${dateKey(new Date())}T00:00:00`).getTime();
  const days = Math.round((target - today) / 86400000);
  if (days === 0) return "今天接种";
  if (days > 0) return `还有 ${days} 天`;
  return `已过 ${Math.abs(days)} 天`;
}

function renderBabyProfile() {
  $("#babyName").textContent = babyProfile?.name || "设置宝宝档案";
  $("#babyAge").textContent = formatBabyAge();
  $("#babyBirth").textContent = babyProfile
    ? `出生于 ${new Date(babyProfile.birthAt).getFullYear()}.${pad(new Date(babyProfile.birthAt).getMonth() + 1)}.${pad(new Date(babyProfile.birthAt).getDate())} ${formatTime(babyProfile.birthAt)}`
    : "点击填写姓名和出生时间";

  const heightRecord = latestRecordWithValue("growth", "height");
  const weightRecord = latestRecordWithValue("growth", "weight");
  $("#latestHeight").textContent = heightRecord ? `${heightRecord.height}cm` : "--cm";
  $("#latestWeight").textContent = weightRecord ? `${weightRecord.weight}kg` : "--kg";
  const growthTime = Math.max(Number(heightRecord?.time) || 0, Number(weightRecord?.time) || 0);
  $("#latestGrowthTime").textContent = growthTime ? `${formatMonthDay(growthTime)}记录` : "点击记录";

  const jaundice = latestRecordWithValue("jaundice", "value");
  $("#latestJaundice").textContent = jaundice ? `${jaundice.value} ${jaundice.unit}` : "待记录";
  $("#latestJaundiceTime").textContent = jaundice ? `${formatMonthDay(jaundice.time)} ${formatTime(jaundice.time)}` : "点击记录";

  const today = dateKey(new Date());
  const schedules = getRecordIndex().vaccineSchedules;
  // 手动填写的未来预约优先；没有时按国家免疫规划和已记录的疫苗自动推算
  const plannedVaccine = schedules.find((record) => record.nextDate >= today);
  const suggested = plannedVaccine ? null : nextSuggestedVaccineGroup();
  const staleVaccine = schedules[schedules.length - 1];
  if (plannedVaccine || (!suggested && staleVaccine)) {
    const shown = plannedVaccine || staleVaccine;
    $("#nextVaccineDate").textContent = vaccineDateLabel(shown.nextDate);
    $("#nextVaccineName").textContent = `${shown.vaccineName} · ${vaccineCountdownLabel(shown.nextDate)}`;
  } else if (suggested) {
    const due = vaccineCountdownLabel(suggested.dueKey);
    $("#nextVaccineDate").textContent = vaccineDateLabel(suggested.dueKey);
    $("#nextVaccineName").textContent = `建议 ${suggested.label} · ${due.startsWith("已过") ? `${due}，尽快安排` : due}`;
  } else {
    $("#nextVaccineDate").textContent = "待安排";
    $("#nextVaccineName").textContent = "点击记录疫苗与下次时间";
  }
}

function statsDayKeys(rangeValue) {
  const endDate = new Date();
  endDate.setHours(0, 0, 0, 0);
  let startDate = new Date(endDate);
  if (rangeValue === "all") {
    const timestamps = records
      .filter((record) => ["feeding", "poop", "pee", "growth", "jaundice"].includes(record.type))
      .map(recordTimestamp)
      .filter(Number.isFinite);
    if (timestamps.length) {
      startDate = new Date(Math.min(...timestamps));
      startDate.setHours(0, 0, 0, 0);
      if (startDate > endDate) startDate = new Date(endDate);
    } else {
      startDate.setDate(startDate.getDate() - 6);
    }
  } else {
    startDate.setDate(startDate.getDate() - (Math.max(1, Number(rangeValue) || 14) - 1));
  }
  const days = [];
  const cursor = new Date(startDate);
  while (cursor <= endDate) {
    days.push({ key: dateKey(cursor), date: new Date(cursor), label: `${cursor.getMonth() + 1}月${cursor.getDate()}日` });
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

function buildStatsData(rangeValue) {
  const days = statsDayKeys(rangeValue);
  const byDay = new Map(days.map((day) => [day.key, {
    ...day,
    feedingTotal: 0,
    feedingCount: 0,
    poopCount: 0,
    peeCount: 0,
    height: null,
    heightAt: 0,
    weight: null,
    weightAt: 0,
    jaundice: null,
    jaundiceAt: 0,
  }]));

  records.forEach((record) => {
    if (!["feeding", "poop", "pee", "growth", "jaundice"].includes(record.type)) return;
    const timestamp = recordTimestamp(record);
    if (!Number.isFinite(timestamp)) return;
    const day = byDay.get(dateKey(new Date(timestamp)));
    if (!day) return;
    if (record.type === "feeding") {
      const amount = Number(record.amount);
      if (Number.isFinite(amount) && amount > 0) {
        day.feedingTotal += amount;
        day.feedingCount += 1;
      }
    } else if (record.type === "poop") {
      day.poopCount += 1;
    } else if (record.type === "pee") {
      day.peeCount += 1;
    } else if (record.type === "growth") {
      const height = Number(record.height);
      const weight = Number(record.weight);
      if (Number.isFinite(height) && height > 0 && timestamp >= day.heightAt) {
        day.height = height;
        day.heightAt = timestamp;
      }
      if (Number.isFinite(weight) && weight > 0 && timestamp >= day.weightAt) {
        day.weight = weight;
        day.weightAt = timestamp;
      }
    } else if (record.type === "jaundice") {
      const value = Number(record.value);
      if (Number.isFinite(value) && value >= 0 && timestamp >= day.jaundiceAt) {
        day.jaundice = record.unit === "μmol/L" ? value / 17.1 : value;
        day.jaundiceAt = timestamp;
      }
    }
  });

  return days.map((day) => {
    const value = byDay.get(day.key);
    return {
      ...value,
      dailyFeedingTotal: value.feedingCount ? value.feedingTotal : null,
    };
  });
}

function chartNumber(value, decimals = 0) {
  if (!Number.isFinite(value)) return "--";
  const rounded = Number(value.toFixed(decimals));
  return String(rounded);
}

function latestStatsValue(days, field) {
  for (let index = days.length - 1; index >= 0; index -= 1) {
    if (Number.isFinite(days[index][field])) return days[index][field];
  }
  return null;
}

function renderStatsChart(targetSelector, days, series, options = {}) {
  const target = $(targetSelector);
  const available = series.flatMap((item) => item.values.filter(Number.isFinite));
  if (!available.length) {
    target.innerHTML = '<div class="stats-empty"><div><span>🌱</span>还没有这项记录</div></div>';
    return;
  }

  const width = Math.max(280, Math.round(target.clientWidth || 640));
  const height = Math.max(130, Math.round(target.clientHeight || 153));
  const plot = { left: 39, right: 14, top: 18, bottom: 28 };
  const plotWidth = width - plot.left - plot.right;
  const plotHeight = height - plot.top - plot.bottom;
  let minimum = options.zeroBaseline ? 0 : Math.min(...available);
  let maximum = Math.max(...available);
  if (minimum === maximum) {
    const padding = options.zeroBaseline ? Math.max(1, maximum * .2) : Math.max(options.singlePadding || 1, Math.abs(maximum) * .03);
    if (!options.zeroBaseline) minimum -= padding;
    maximum += padding;
  } else {
    const padding = (maximum - minimum) * .12;
    if (!options.zeroBaseline) minimum -= padding;
    maximum += padding;
  }
  if (options.zeroBaseline) maximum = Math.max(maximum, 1);

  const xFor = (index) => plot.left + (days.length === 1 ? plotWidth / 2 : (index / (days.length - 1)) * plotWidth);
  const yFor = (value) => plot.top + ((maximum - value) / (maximum - minimum)) * plotHeight;
  const yTicks = [maximum, (maximum + minimum) / 2, minimum];
  const grid = yTicks.map((value) => {
    const y = yFor(value);
    return `<line class="stats-grid-line" x1="${plot.left}" y1="${y.toFixed(2)}" x2="${width - plot.right}" y2="${y.toFixed(2)}"/><text class="stats-axis-label" x="${plot.left - 7}" y="${(y + 3).toFixed(2)}" text-anchor="end">${chartNumber(value, options.axisDecimals ?? 0)}</text>`;
  }).join("");
  const xIndexes = [...new Set([0, Math.round((days.length - 1) / 3), Math.round((days.length - 1) * 2 / 3), days.length - 1])];
  const xLabels = xIndexes.map((index) => `<text class="stats-axis-label" x="${xFor(index).toFixed(2)}" y="${height - 9}" text-anchor="middle">${days[index].date.getMonth() + 1}/${days[index].date.getDate()}</text>`).join("");

  const lines = series.map((item, seriesIndex) => {
    const points = item.values.map((value, index) => Number.isFinite(value) ? { value, index, x: xFor(index), y: yFor(value) } : null).filter(Boolean);
    const path = points.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
    const circles = points.map((point) => {
      const valuesAtPoint = series
        .filter((entry) => Number.isFinite(entry.values[point.index]))
        .map((entry) => `${entry.label} ${chartNumber(entry.values[point.index], entry.decimals ?? 0)}${entry.unit ? ` ${entry.unit}` : ""}`);
      const tooltip = `${days[point.index].label} · ${valuesAtPoint.join(" · ")}`;
      return `<g class="stats-point-target" tabindex="0" role="button" aria-label="${escapeHtml(tooltip)}" data-stats-tooltip="${escapeHtml(tooltip)}" data-point-x="${point.x.toFixed(2)}" data-point-y="${point.y.toFixed(2)}"><circle class="stats-point-hit" cx="${point.x.toFixed(2)}" cy="${point.y.toFixed(2)}" r="11"/><circle class="stats-point" cx="${point.x.toFixed(2)}" cy="${point.y.toFixed(2)}" r="${days.length > 30 ? 2.8 : 4}" fill="${item.color}"/><title>${escapeHtml(tooltip)}</title></g>`;
    }).join("");
    const latest = points[points.length - 1];
    const latestLabel = latest && options.showLatestLabels !== false ? `<text class="stats-point-label" x="${Math.max(plot.left + 25, latest.x - 6).toFixed(2)}" y="${Math.max(11, latest.y - 7 - seriesIndex * 10).toFixed(2)}" text-anchor="end">${chartNumber(latest.value, item.decimals ?? 0)}</text>` : "";
    return `<path class="stats-line" d="${path}" stroke="${item.color}"/>${circles}${latestLabel}`;
  }).join("");

  target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(options.ariaLabel || "每日走势折线图")}"><text class="stats-axis-label" x="3" y="11">${escapeHtml(options.unitLabel || "")}</text>${grid}${xLabels}${lines}</svg>`;
}

let statsTooltipTimer;
function showStatsPointTooltip(point) {
  const chart = point.closest(".stats-chart");
  if (!chart) return;
  $$(".stats-point-tooltip").forEach((item) => item.remove());
  const tooltip = document.createElement("div");
  tooltip.className = "stats-point-tooltip";
  tooltip.textContent = point.dataset.statsTooltip;
  const x = Number(point.dataset.pointX) || chart.clientWidth / 2;
  const y = Number(point.dataset.pointY) || chart.clientHeight / 2;
  tooltip.style.left = `${Math.min(Math.max(x, 68), Math.max(68, chart.clientWidth - 68))}px`;
  tooltip.style.top = `${Math.max(17, y - 7)}px`;
  chart.appendChild(tooltip);
  clearTimeout(statsTooltipTimer);
  statsTooltipTimer = setTimeout(() => tooltip.remove(), 2600);
}

function renderStatsDashboard() {
  const days = buildStatsData(statsRange);
  const start = days[0];
  const end = days[days.length - 1];
  $("#statsDateRange").textContent = start && end ? `${start.label}—${end.label} · 每日统计` : "每日数据走势";
  $$('[data-stats-range]').forEach((button) => button.classList.toggle("active", button.dataset.statsRange === statsRange));

  const height = latestStatsValue(days, "height");
  const weight = latestStatsValue(days, "weight");
  const dailyFeedingTotal = latestStatsValue(days, "dailyFeedingTotal");
  const jaundice = latestStatsValue(days, "jaundice");
  const today = days[days.length - 1];
  $("#statsHeightValue").textContent = height === null ? "--" : `${chartNumber(height, 1)} cm`;
  $("#statsWeightValue").textContent = weight === null ? "--" : `${chartNumber(weight, 2)} kg`;
  $("#statsFeedingValue").textContent = dailyFeedingTotal === null ? "--" : `${chartNumber(dailyFeedingTotal, 1)} ml`;
  $("#statsOutputValue").textContent = today ? `大${today.poopCount} · 小${today.peeCount}` : "--";
  $("#statsJaundiceValue").textContent = jaundice === null ? "--" : `${chartNumber(jaundice, 1)} mg/dL`;

  renderStatsChart("#heightChart", days, [{ label: "身高", values: days.map((day) => day.height), color: "#74b996", decimals: 1, unit: "cm" }], { unitLabel: "cm", axisDecimals: 1, singlePadding: .5, ariaLabel: "宝宝身高每日走势" });
  renderStatsChart("#weightChart", days, [{ label: "体重", values: days.map((day) => day.weight), color: "#8176ca", decimals: 2, unit: "kg" }], { unitLabel: "kg", axisDecimals: 2, singlePadding: .1, ariaLabel: "宝宝体重每日走势" });
  renderStatsChart("#feedingAverageChart", days, [{ label: "每日吃奶量", values: days.map((day) => day.dailyFeedingTotal), color: "#ef907d", decimals: 1, unit: "ml" }], { unitLabel: "ml", axisDecimals: 0, zeroBaseline: true, ariaLabel: "宝宝每日累计吃奶量走势" });
  renderStatsChart("#outputCountChart", days, [
    { label: "大便", values: days.map((day) => day.poopCount), color: "#e0ae3c", decimals: 0, unit: "次" },
    { label: "小便", values: days.map((day) => day.peeCount), color: "#64aeca", decimals: 0, unit: "次" },
  ], { unitLabel: "次", axisDecimals: 0, zeroBaseline: true, showLatestLabels: false, ariaLabel: "宝宝每日大小便次数走势" });
  renderStatsChart("#jaundiceChart", days, [{ label: "黄疸", values: days.map((day) => day.jaundice), color: "#dfb445", decimals: 1, unit: "mg/dL" }], { unitLabel: "mg/dL", axisDecimals: 1, singlePadding: .5, ariaLabel: "宝宝黄疸数值每日走势" });
}

function renderSummary() {
  const daily = getSelectedDayRecords();
  const feedings = daily.filter((record) => record.type === "feeding");
  const breast = feedings.filter((record) => record.feedingType === "breast");
  const formula = feedings.filter((record) => record.feedingType === "formula");
  const sumAmount = (items) => items.reduce((total, item) => total + (Number(item.amount) || 0), 0);
  const poops = daily.filter((record) => record.type === "poop");
  const pees = daily.filter((record) => record.type === "pee");
  const lightCourse = LIGHT_MODULE_VISIBLE ? getCurrentLightCourse() : null;

  $("#feedingCount").textContent = feedings.length;
  $("#feedingAmount").textContent = `${sumAmount(feedings)} ml`;
  const directCount = breast.filter((record) => record.breastMethod === "direct").length;
  const breastMl = sumAmount(breast);
  $("#breastStats").textContent = `${breast.length}次${breastMl || !directCount ? ` · ${breastMl}ml` : ""}${directCount ? `（亲喂${directCount}次）` : ""}`;
  $("#formulaStats").textContent = `${formula.length}次 · ${sumAmount(formula)}ml`;
  $("#poopCount").textContent = poops.length;
  $("#peeCount").textContent = pees.length;
  $("#lightDuration").textContent = lightCourse ? formatDuration(lightCourse.totalMs, true) : "0分钟";
  $("#lightCount").textContent = lightCourse ? `${lightCourse.records.length}段 · 目标${lightCourseTargetLabel(lightCourse.targetMinutes)}` : "0段";
  renderElapsedSummaries();
}

function latestRecord(type, timestampField = "time", predicate = () => true) {
  const items = getTypeRecords(type);
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const record = items[index];
    if (predicate(record) && Number.isFinite(Number(record[timestampField]))) return record;
  }
  return undefined;
}

function renderElapsedSummaries() {
  const now = Date.now();
  const latestPoop = latestRecord("poop");
  const latestPee = latestRecord("pee");
  const course = LIGHT_MODULE_VISIBLE ? getCurrentLightCourse() : null;
  const activeLight = course?.activeLight;
  const latestStoppedLight = course ? [...course.records].filter((record) => record.end).sort((a, b) => b.end - a.end)[0] : null;
  const stoppedAt = Number(latestStoppedLight?.end) || Number(course?.lastAt);
  $("#poopDetail").textContent = latestPoop ? `距上次 ${formatInterval(Math.max(0, now - latestPoop.time))}` : "暂无大便记录";
  $("#peeDetail").textContent = latestPee ? `距上次 ${formatInterval(Math.max(0, now - latestPee.time))}` : "暂无小便记录";
  $("#lightStopDetail").textContent = activeLight
    ? " · 正在照兰光"
    : course?.inferredEnded ? ` · 疗程已结束${Number.isFinite(stoppedAt) ? ` · ${formatInterval(Math.max(0, now - stoppedAt))}未照兰光` : ""}`
    : latestStoppedLight ? ` · 已暂停 ${formatInterval(Math.max(0, now - latestStoppedLight.end))}` : " · 暂无疗程记录";
}

function formatCountdown(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const clock = `${pad(Math.floor((total % 86400) / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return days ? `${days}天 ${clock}` : clock;
}

function relativeDayLabel(timestamp) {
  const target = dateKey(new Date(timestamp));
  const today = dateKey(new Date());
  const diff = Math.round((new Date(`${target}T00:00:00`) - new Date(`${today}T00:00:00`)) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff === -1) return "昨天";
  return formatMonthDay(timestamp);
}

function medianOf(values) {
  const sorted = [...values].sort((x, y) => x - y);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/*
 * 按宝宝最近的吃奶规律推算间隔：
 * 40 分钟内的连续几次（补奶、换边）算同一顿；只取 45 分钟到 8 小时的间隔，排除漏记造成的长空档。
 * 优先用近 7 天里“同一时段”（上一顿开始时刻前后 2 小时）的间隔中位数，夜里的长觉也会被反映出来；
 * 同时段样本不足时用近 3 天全部间隔；仍不足则用默认 3 小时。
 */
function getFeedingRhythm() {
  const index = getRecordIndex();
  if (feedingRhythmCache?.index === index) return feedingRhythmCache.value;
  const feedings = getTypeRecords("feeding").filter((record) => Number.isFinite(Number(record.time)));
  let value = null;
  if (feedings.length) {
    const latestTime = Number(feedings[feedings.length - 1].time);
    const sessionStarts = [];
    let lastTime = -Infinity;
    feedings.forEach((record) => {
      const time = Number(record.time);
      if (time < latestTime - 7 * 86400000) return;
      if (time - lastTime >= FEEDING_SESSION_GAP_MS) sessionStarts.push(time);
      lastTime = time;
    });
    const intervals = [];
    for (let i = 1; i < sessionStarts.length; i += 1) {
      const gap = sessionStarts[i] - sessionStarts[i - 1];
      if (gap >= 45 * 60000 && gap <= 8 * 3600000) intervals.push({ start: sessionStarts[i - 1], gap });
    }
    const base = sessionStarts[sessionStarts.length - 1];
    const minuteOfDay = (time) => { const date = new Date(time); return date.getHours() * 60 + date.getMinutes(); };
    const target = minuteOfDay(base);
    const sameSlot = intervals.filter(({ start }) => {
      const diff = Math.abs(minuteOfDay(start) - target);
      return Math.min(diff, 1440 - diff) <= 120;
    });
    const recent = intervals.filter(({ start }) => start >= latestTime - 3 * 86400000);
    let interval = DEFAULT_FEEDING_INTERVAL_MS;
    let basis = "default";
    let samples = 0;
    if (sameSlot.length >= 3) {
      interval = medianOf(sameSlot.map((item) => item.gap));
      basis = "slot";
      samples = sameSlot.length;
    } else if (recent.length >= 3) {
      interval = medianOf(recent.map((item) => item.gap));
      basis = "recent";
      samples = recent.length;
    }
    interval = Math.min(6 * 3600000, Math.max(3600000, Math.round(interval / 300000) * 300000));
    value = { base, interval, basis, samples };
  }
  feedingRhythmCache = { index, value };
  return value;
}

function feedingRhythmLabel(rhythm) {
  if (!rhythm || rhythm.basis === "default") return { short: "默认 3 小时", detail: "记录满几顿后会自动按宝宝的吃奶规律推算" };
  const short = `按规律约 ${formatInterval(rhythm.interval)}`;
  const detail = rhythm.basis === "slot"
    ? `按近 7 天这个时段的 ${rhythm.samples} 次间隔推算（取中位数），40 分钟内的补奶算同一顿`
    : `按近 3 天的 ${rhythm.samples} 次间隔推算（取中位数），40 分钟内的补奶算同一顿`;
  return { short, detail };
}

function renderFeedingCountdown() {
  const card = $("#feedingCountdown");
  const progress = $("#countdownProgress");
  const latest = latestRecord("feeding");
  if (!latest) {
    card.classList.remove("has-record", "overdue");
    $("#countdownTitle").textContent = "距离下次吃奶";
    $("#countdownTime").textContent = "--:--:--";
    $("#countdownLastFeed").textContent = "记录吃奶后开始倒计时，会按宝宝的吃奶规律推算";
    $("#countdownBasis").textContent = "按吃奶规律";
    $("#countdownBasis").title = "";
    $("#nextFeedingTime").textContent = "--:--";
    $("#nextFeedingDate").textContent = "等待记录";
    progress.style.strokeDashoffset = "125.66";
    card.setAttribute("aria-label", "还没有吃奶记录，记录后按吃奶规律开始倒计时");
    return;
  }

  const now = Date.now();
  const rhythm = getFeedingRhythm();
  const basisLabel = feedingRhythmLabel(rhythm);
  const next = rhythm.base + rhythm.interval;
  const remaining = next - now;
  const elapsedRatio = Math.min(1, Math.max(0, (now - rhythm.base) / rhythm.interval));
  $("#countdownBasis").textContent = basisLabel.short;
  $("#countdownBasis").title = basisLabel.detail;
  card.classList.add("has-record");
  card.classList.toggle("overdue", remaining <= 0);
  $("#countdownTitle").textContent = remaining > 0 ? "距离下次吃奶" : "已到建议吃奶时间";
  $("#countdownTime").textContent = remaining > 0 ? formatCountdown(remaining) : `已超过 ${formatCountdown(-remaining)}`;
  $("#countdownLastFeed").textContent = `上次 ${relativeDayLabel(latest.time)} ${formatTime(latest.time)} · ${feedingKindLabel(latest)} ${feedingAmountLabel(latest)}`;
  $("#nextFeedingTime").textContent = formatTime(next);
  $("#nextFeedingDate").textContent = `${relativeDayLabel(next)} · ${formatMonthDay(next)}`;
  progress.style.strokeDashoffset = String(125.66 * (1 - elapsedRatio));
  card.setAttribute("aria-label", remaining > 0 ? `距离下次吃奶还有${formatCountdown(remaining)}，预计${formatTime(next)}` : `已超过建议吃奶时间${formatCountdown(-remaining)}`);
}

function chartPosition(timestamp, dayStart, dayEnd) {
  return Math.min(100, Math.max(0, ((timestamp - dayStart) / (dayEnd - dayStart)) * 100));
}

function markerEdgeClass(position) {
  return position < 5 ? "edge-start" : position > 95 ? "edge-end" : "";
}

function renderDayTimeline() {
  const { start, end } = getSelectedRange();
  const daily = getSelectedDayRecords();
  const feedings = daily.filter((record) => record.type === "feeding").sort((a, b) => a.time - b.time);
  const outputs = daily.filter((record) => record.type === "poop" || record.type === "pee").sort((a, b) => a.time - b.time);
  const lights = LIGHT_MODULE_VISIBLE ? daily.filter((record) => record.type === "light").sort((a, b) => a.start - b.start) : [];
  const gridHours = Array.from({ length: 25 }, (_, hour) => hour);
  const axisHours = Array.from({ length: 9 }, (_, index) => index * 3);
  const grid = gridHours.map((hour) => `<i class="${hour % 6 === 0 ? "major" : hour % 3 === 0 ? "medium" : "hourly"}" style="left:${(hour / 24) * 100}%"></i>`).join("");
  const axis = axisHours.map((hour) => `<span class="${hour % 6 ? "minor-tick" : ""}" style="left:${(hour / 24) * 100}%">${pad(hour)}:00</span>`).join("");
  const now = Date.now();
  const nowIndicator = now >= start && now < end ? `<span class="now-indicator" style="left:${chartPosition(now, start, end).toFixed(3)}%"><b>现在</b></span>` : "";

  const feedingGaps = feedings.slice(1).map((record, index) => {
    const previous = feedings[index];
    const interval = record.time - previous.time;
    if (interval < 60000) return "";
    const left = chartPosition(previous.time, start, end);
    const right = chartPosition(record.time, start, end);
    const width = right - left;
    return `<span class="feeding-gap ${width < 11 ? "narrow-gap" : ""}" style="--gap-start:${left.toFixed(3)}%;--gap-width:${width.toFixed(3)}%"><i>${formatInterval(interval)}</i></span>`;
  }).join("");
  const feedingMarks = feedings.map((record) => {
    const position = chartPosition(record.time, start, end);
    const description = `${feedingKindLabel(record)} · ${feedingAmountLabel(record)} · ${formatTime(record.time)}`;
    return `<span class="chart-marker feeding-mark ${markerEdgeClass(position)}" style="--position:${position.toFixed(3)}%" role="img" tabindex="0" aria-label="${escapeHtml(description)}" data-tooltip="${escapeHtml(description)}"><span class="marker-symbol" aria-hidden="true">🍼</span></span>`;
  }).join("");
  const outputMarks = outputs.map((record) => {
    const position = chartPosition(record.time, start, end);
    const isPoop = record.type === "poop";
    const description = `${isPoop ? "大便" : "小便"} · ${amountNames[record.amount] || "中量"} · ${formatTime(record.time)}`;
    return `<span class="chart-marker ${isPoop ? "poop-mark" : "pee-mark"} ${markerEdgeClass(position)}" style="--position:${position.toFixed(3)}%" role="img" tabindex="0" aria-label="${escapeHtml(description)}" data-tooltip="${escapeHtml(description)}"><span class="marker-symbol" aria-hidden="true">${isPoop ? "💩" : "💧"}</span></span>`;
  }).join("");
  const lightPeriods = lights.map((record) => {
    const recordEnd = record.end || Date.now();
    const clippedStart = Math.max(record.start, start);
    const clippedEnd = Math.min(recordEnd, end);
    const left = chartPosition(clippedStart, start, end);
    const right = chartPosition(clippedEnd, start, end);
    const labelStart = record.start < start ? "00:00" : formatTime(record.start);
    const labelEnd = recordEnd > end ? "24:00" : formatTime(recordEnd);
    const description = `兰光 ${labelStart}至${labelEnd}，${formatDuration(clippedEnd - clippedStart)}`;
    return `<span class="light-period ${!record.end ? "active" : ""} ${left < 5 ? "edge-start" : right > 95 ? "edge-end" : ""}" style="--start:${left.toFixed(3)}%;--width:${Math.max(0, right - left).toFixed(3)}%" role="button" tabindex="0" aria-label="${escapeHtml(description)}" data-tooltip="${escapeHtml(description)}"></span>`;
  }).join("");
  const empty = `<span class="lane-empty">暂无</span>`;
  const summary = `当天吃奶${feedings.length}次，排泄${outputs.length}次${LIGHT_MODULE_VISIBLE ? `，兰光${lights.length}段` : ""}`;
  const lightLane = LIGHT_MODULE_VISIBLE ? `<div class="chart-lane light-lane"><strong class="lane-name"><span>☀</span>兰光</strong><div class="lane-track">${lightPeriods || empty}</div></div>` : "";
  $("#dayTimeline").setAttribute("aria-label", summary);
  $("#dayTimeline").innerHTML = `<div class="chart-grid" aria-hidden="true">${grid}${nowIndicator}</div>
    <div class="chart-lane feeding-lane"><strong class="lane-name"><span>🍼</span>吃奶</strong><div class="lane-track">${feedingGaps}${feedingMarks || empty}</div></div>
    <div class="chart-lane output-lane"><strong class="lane-name"><span>💧</span>排泄</strong><div class="lane-track">${outputMarks || empty}</div></div>
    ${lightLane}
    <div class="time-axis" aria-hidden="true">${axis}</div>`;
}

function getPreviousSame(record) {
  return getRecordIndex().previousById.get(record.id) || null;
}

function renderTimeline() {
  let daily = [...getSelectedDayRecords()];
  if (!LIGHT_MODULE_VISIBLE) daily = daily.filter((record) => record.type !== "light");
  if (activeFilter === "feeding") daily = daily.filter((record) => record.type === "feeding");
  if (activeFilter === "output") daily = daily.filter((record) => record.type === "poop" || record.type === "pee");
  if (activeFilter === "light") daily = daily.filter((record) => record.type === "light");
  if (activeFilter === "health") daily = daily.filter((record) => ["bath", "growth", "jaundice", "vaccine"].includes(record.type));
  daily.sort((a, b) => (b.type === "light" ? b.start : b.time) - (a.type === "light" ? a.start : a.time));

  const timeline = $("#timeline");
  if (!daily.length) {
    timeline.innerHTML = `<div class="empty-state"><div><span>🌱</span><h3>这一天还没有记录</h3><p>点击上面的快捷按钮，宝宝的每一个小日常都会整齐地留在这里。</p></div></div>`;
    return;
  }
  timeline.innerHTML = daily.map((record, index) => timelineItem(record, index)).join("");
}

function timelineItem(record, index) {
  const meta = typeMeta[record.type];
  const timestamp = record.type === "light" ? record.start : record.time;
  const previous = getPreviousSame(record);
  const previousTime = previous ? (previous.type === "light" ? previous.start : previous.time) : 0;
  let title = meta.label;
  let value = "";
  let detail = record.note || "";
  let courseBadges = "";
  if (record.type === "feeding") {
    title = feedingKindLabel(record);
    value = feedingAmountLabel(record, true);
  } else if (record.type === "poop" || record.type === "pee") {
    value = amountNames[record.amount] || "中量";
  } else if (record.type === "light") {
    value = record.end ? formatDuration(record.end - record.start) : "进行中";
    const lightCourse = getLightCourses().find((course) => course.records.some((item) => item.id === record.id));
    const isCourseStart = lightCourse?.records[0]?.id === record.id;
    const isCourseEnd = lightCourse?.inferredEnded && lightCourse.records[lightCourse.records.length - 1]?.id === record.id;
    courseBadges = [
      isCourseStart ? '<span class="course-badge start">疗程开始</span>' : "",
      isCourseEnd ? '<span class="course-badge end">疗程结束</span>' : "",
    ].filter(Boolean).join("");
    detail = `${formatTime(record.start)} 开始${record.end ? ` · ${formatTime(record.end)} 结束` : ""}${record.note ? ` · ${record.note}` : ""}`;
  } else if (record.type === "growth") {
    value = [record.height ? `${record.height}cm` : "", record.weight ? `${record.weight}kg` : ""].filter(Boolean).join(" · ");
  } else if (record.type === "jaundice") {
    value = `${record.value} ${record.unit}`;
  } else if (record.type === "vaccine") {
    title = record.vaccineName;
    value = record.dose || "已接种";
    detail = `${record.nextDate ? `下次 ${vaccineDateLabel(record.nextDate)}` : "未填写下次时间"}${record.note ? ` · ${record.note}` : ""}`;
  } else if (record.type === "bath") {
    value = record.duration ? `${record.duration} 分钟` : "已洗澡";
    detail = `${record.waterTemp ? `水温 ${record.waterTemp}℃` : ""}${record.note ? `${record.waterTemp ? " · " : ""}${record.note}` : ""}`;
  }
  const interval = previous ? `<span class="interval-pill">距上次 ${formatInterval(timestamp - previousTime)}</span>` : `<span class="interval-pill first">首次记录</span>`;
  return `<article class="timeline-item ${record.type}" style="animation-delay:${Math.min(index * 30, 180)}ms">
    <div class="timeline-dot">${meta.icon}</div>
    <div class="timeline-content"><div class="timeline-main"><strong>${escapeHtml(title)}</strong><b>${escapeHtml(value)}</b><time>${formatTime(timestamp)}</time></div>${courseBadges || detail ? `<div class="timeline-subline">${courseBadges}${detail ? `<p>${escapeHtml(detail)}</p>` : ""}</div>` : ""}</div>
    <div class="timeline-actions">${interval}<button class="edit-button" data-edit="${record.id}" type="button" aria-label="编辑这条记录" title="编辑">编辑</button><button class="delete-button" data-delete="${record.id}" type="button" aria-label="删除这条记录" title="删除">×</button></div>
  </article>`;
}

function renderActiveLight() {
  if (!LIGHT_MODULE_VISIBLE) {
    $("#activeLight").hidden = true;
    clearInterval(timerId);
    timerId = undefined;
    return;
  }
  const active = records.find((record) => record.type === "light" && !record.end);
  $("#activeLight").hidden = !active;
  $("#lightQuickSubtitle").textContent = active ? "正在计时中" : "开始 / 结束";
  if (!active) { clearInterval(timerId); timerId = undefined; return; }
  const update = () => {
    $("#activeLightDuration").textContent = formatClockDuration(Date.now() - active.start);
    $("#activeLightStart").textContent = `${formatMonthDay(active.start)} ${formatTime(active.start)} 开始`;
  };
  update();
  if (!timerId) timerId = setInterval(() => { update(); renderSummary(); }, 1000);
}

function setRadioValue(name, value) {
  const input = document.querySelector(`input[name="${name}"][value="${CSS.escape(String(value))}"]`);
  if (input) input.checked = true;
}

function updateCourseOptions() {
  const startsCourse = $("#lightCourseStartInput").checked;
  const hasEnd = Boolean($("#lightEndTimeInput").value);
  $("#lightCourseTargetField").hidden = !startsCourse;
  $("#lightCourseEndInput").disabled = !hasEnd;
  if (!hasEnd) $("#lightCourseEndInput").checked = false;
}

function updateFeedingFields() {
  const isBreast = document.querySelector('input[name="feedingType"]:checked')?.value === "breast";
  const method = document.querySelector('input[name="breastMethod"]:checked')?.value;
  const isDirect = isBreast && method === "direct";
  $("#breastMethodFields").hidden = !isBreast;
  $("#nurseMinutesField").hidden = !isDirect;
  $("#feedingAmountHint").textContent = isDirect ? "（毫升，选填，亲喂一般不用填）" : "（毫升）";
  $("#feedingAmountInput").placeholder = isDirect ? "不知道可以留空" : "例如 120";
}

function openModal(type, recordToEdit = null) {
  const meta = typeMeta[type];
  const isElimination = type === "elimination" || type === "poop" || type === "pee";
  let target = recordToEdit;
  if (!target && type === "light") target = records.find((item) => item.type === "light" && !item.end) || null;
  editingRecordId = target?.id || null;
  $("#recordForm").reset();
  $("#recordType").value = type;
  $("#modalTitle").textContent = meta.title;
  $("#modalIcon").textContent = meta.icon;
  $("#modalIcon").style.background = meta.color;
  $("#feedingFields").hidden = type !== "feeding";
  $("#eliminationTypeFields").hidden = !isElimination;
  $("#outputFields").hidden = !isElimination;
  $("#growthFields").hidden = type !== "growth";
  $("#jaundiceFields").hidden = type !== "jaundice";
  $("#vaccineFields").hidden = type !== "vaccine";
  $("#bathFields").hidden = type !== "bath";
  $("#singleTimeFields").hidden = type === "light";
  $("#lightFields").hidden = type !== "light";
  $("#eventTimeInput").required = type !== "light";
  $("#eventDateInput").required = type !== "light";
  $("#lightStartDateInput").required = type === "light";
  $("#lightStartTimeInput").required = type === "light";
  setDateTimeFields("event");
  setDateTimeFields("lightStart");
  setDateTimeFields("lightEnd", new Date(), false);
  $("#durationPreview").classList.add("ongoing");
  $("#durationPreview").innerHTML = "<span>●</span> 未填结束时间，将保存为“正在进行”";
  $("#submitButton").textContent = type === "light" ? "保存兰光记录" : "保存记录";
  if (isElimination) setRadioValue("eliminationType", target?.type || (type === "poop" ? "poop" : "pee"));

  if (type === "vaccine" && !target) {
    // 按免疫规划预填本次疫苗，下次日期取下一次就诊（同一天合打的不算）
    const pending = pendingVaccines();
    const current = pending[0];
    if (current) {
      $("#vaccineNameInput").value = current.name;
      $("#vaccineDoseInput").value = current.dose;
      $("#nextVaccineDateInput").value = pending.find((item) => item.dueKey > current.dueKey)?.dueKey || "";
    }
  }

  if (type === "feeding" && !target) {
    const lastFeeding = latestRecord("feeding");
    const lastBreast = latestRecord("feeding", "time", (record) => record.feedingType === "breast" && record.breastMethod);
    if (lastFeeding) setRadioValue("feedingType", lastFeeding.feedingType);
    setRadioValue("breastMethod", lastBreast?.breastMethod || "direct");
  }

  if (type === "light") {
    const activeCourse = getActiveLightCourse();
    $("#lightCourseStartInput").checked = !activeCourse;
    $("#lightCourseTargetInput").value = 12;
  }

  if (target) {
    $("#modalTitle").textContent = target.type === "light" && !target.end ? "结束兰光" : `编辑${meta.label}记录`;
    $("#submitButton").textContent = target.type === "light" && !target.end ? "保存结束时间" : "保存修改";
    $("#noteInput").value = target.note || "";
    if (type === "light") {
      setDateTimeFields("lightStart", new Date(target.start));
      if (target.end) setDateTimeFields("lightEnd", new Date(target.end));
      else setDateTimeFields("lightEnd");
      const course = getLightCourses().find((item) => item.records.some((record) => record.id === target.id));
      $("#lightCourseStartInput").checked = Boolean(target.courseStart);
      $("#lightCourseEndInput").checked = Boolean(target.courseEnd);
      $("#lightCourseTargetInput").value = ((Number(target.courseTargetMinutes) || course?.targetMinutes || DEFAULT_LIGHT_COURSE_MINUTES) / 60).toString();
    } else {
      setDateTimeFields("event", new Date(target.time));
      if (type === "feeding") {
        setRadioValue("feedingType", target.feedingType);
        if (target.breastMethod) setRadioValue("breastMethod", target.breastMethod);
        $("#feedingAmountInput").value = Number(target.amount) > 0 ? target.amount : "";
        $("#nurseMinutesInput").value = target.nurseMinutes ?? "";
      } else if (type === "poop" || type === "pee") setRadioValue("outputAmount", target.amount);
      else if (type === "growth") {
        $("#heightInput").value = target.height ?? "";
        $("#weightInput").value = target.weight ?? "";
      } else if (type === "jaundice") {
        $("#jaundiceValueInput").value = target.value;
        setRadioValue("jaundiceUnit", target.unit);
      } else if (type === "vaccine") {
        $("#vaccineNameInput").value = target.vaccineName || "";
        $("#vaccineDoseInput").value = target.dose || "";
        $("#nextVaccineDateInput").value = target.nextDate || "";
      } else if (type === "bath") {
        $("#bathDurationInput").value = target.duration ?? "";
        $("#bathWaterTempInput").value = target.waterTemp ?? "";
      }
    }
  }
  updateCourseOptions();
  updateFeedingFields();
  if (type === "light") updateDurationPreview();
  $("#modalBackdrop").hidden = false;
  document.body.style.overflow = "hidden";
  const focusTarget = type === "feeding" ? $("#feedingAmountInput")
    : type === "growth" ? $("#heightInput")
    : type === "jaundice" ? $("#jaundiceValueInput")
    : type === "vaccine" ? $("#vaccineNameInput")
    : type === "bath" ? $("#bathDurationInput")
    : type === "light" && target && !target.end ? $("#lightEndTimeInput")
    : type === "light" ? $("#lightStartTimeInput")
    : $("#eventTimeInput");
  setTimeout(() => focusTarget.focus(), 50);
}

function closeModal() {
  $("#modalBackdrop").hidden = true;
  document.body.style.overflow = "";
  editingRecordId = null;
}

function editRecord(id) {
  const record = records.find((item) => item.id === id);
  if (record) openModal(record.type, record);
}

function openProfileModal() {
  $("#profileForm").reset();
  $("#babyNameInput").value = babyProfile?.name || "";
  setDateTimeFields("babyBirth", babyProfile ? new Date(babyProfile.birthAt) : new Date());
  $("#profileModalBackdrop").hidden = false;
  document.body.style.overflow = "hidden";
  setTimeout(() => $("#babyNameInput").focus(), 50);
}

function closeProfileModal() {
  $("#profileModalBackdrop").hidden = true;
  document.body.style.overflow = "";
}

function submitProfile(event) {
  event.preventDefault();
  const name = $("#babyNameInput").value.trim();
  const birthAt = parseDateTime($("#babyBirthDateInput").value, $("#babyBirthTimeInput").value);
  if (!name) return showToast("请填写宝宝姓名");
  if (!Number.isFinite(birthAt)) return showToast("请正确填写出生日期和时间");
  if (birthAt > Date.now()) return showToast("出生时间不能晚于现在");
  babyProfile = { name, birthAt, updatedAt: Date.now() };
  saveRecords();
  closeProfileModal();
  render();
  showToast("宝宝档案已保存", true);
}

function submitRecord(event) {
  event.preventDefault();
  const requestedType = $("#recordType").value;
  const formData = new FormData(event.currentTarget);
  const type = ["elimination", "poop", "pee"].includes(requestedType) ? formData.get("eliminationType") || "pee" : requestedType;
  const note = $("#noteInput").value.trim();
  const now = Date.now();
  const existingRecord = editingRecordId ? records.find((item) => item.id === editingRecordId) : null;
  if (editingRecordId && !existingRecord) return showToast("未找到要编辑的记录");
  const base = { id: existingRecord?.id || `${now}-${Math.random().toString(16).slice(2)}`, type, note, createdAt: existingRecord?.createdAt || now, updatedAt: now };
  let record;
  if (type === "feeding") {
    const feedingType = formData.get("feedingType") === "breast" ? "breast" : "formula";
    const breastMethod = feedingType === "breast" ? formData.get("breastMethod") : null;
    const isDirect = breastMethod === "direct";
    const amountValue = $("#feedingAmountInput").value.trim();
    const amount = amountValue ? Number(amountValue) : null;
    const minutesValue = isDirect ? $("#nurseMinutesInput").value.trim() : "";
    const nurseMinutes = minutesValue ? Number(minutesValue) : null;
    if (amount === null && !isDirect) return showToast("请填写大于 0 的奶量");
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) return showToast("请填写大于 0 的奶量");
    if (nurseMinutes !== null && (!Number.isFinite(nurseMinutes) || nurseMinutes <= 0)) return showToast("请正确填写亲喂时长");
    const time = parseDateTime($("#eventDateInput").value, $("#eventTimeInput").value);
    if (!Number.isFinite(time)) return showToast("请正确填写发生日期和时间");
    record = {
      ...base,
      feedingType,
      amount,
      time,
      ...(breastMethod === "direct" || breastMethod === "bottle" ? { breastMethod } : {}),
      ...(nurseMinutes !== null ? { nurseMinutes } : {}),
    };
    if (existingRecord) {
      delete existingRecord.breastMethod;
      delete existingRecord.nurseMinutes;
    }
  } else if (type === "poop" || type === "pee") {
    const time = parseDateTime($("#eventDateInput").value, $("#eventTimeInput").value);
    if (!Number.isFinite(time)) return showToast("请正确填写发生日期和时间");
    record = { ...base, amount: formData.get("outputAmount"), time };
  } else if (type === "growth") {
    const time = parseDateTime($("#eventDateInput").value, $("#eventTimeInput").value);
    const heightValue = $("#heightInput").value.trim();
    const weightValue = $("#weightInput").value.trim();
    const height = heightValue ? Number(heightValue) : null;
    const weight = weightValue ? Number(weightValue) : null;
    if (!Number.isFinite(time)) return showToast("请正确填写测量日期和时间");
    if (height === null && weight === null) return showToast("身高和体重至少填写一项");
    if (height !== null && (!Number.isFinite(height) || height <= 0)) return showToast("请正确填写身高");
    if (weight !== null && (!Number.isFinite(weight) || weight <= 0)) return showToast("请正确填写体重");
    record = { ...base, time, height, weight };
  } else if (type === "jaundice") {
    const time = parseDateTime($("#eventDateInput").value, $("#eventTimeInput").value);
    const value = Number($("#jaundiceValueInput").value);
    if (!Number.isFinite(time)) return showToast("请正确填写测量日期和时间");
    if (!Number.isFinite(value) || value < 0) return showToast("请正确填写黄疸数值");
    record = { ...base, time, value, unit: formData.get("jaundiceUnit") || "mg/dL" };
  } else if (type === "vaccine") {
    const time = parseDateTime($("#eventDateInput").value, $("#eventTimeInput").value);
    const vaccineName = $("#vaccineNameInput").value.trim();
    const dose = $("#vaccineDoseInput").value.trim();
    const nextDate = $("#nextVaccineDateInput").value;
    if (!vaccineName) return showToast("请填写疫苗名称");
    if (!Number.isFinite(time)) return showToast("请正确填写接种日期和时间");
    if (nextDate && nextDate < dateKey(new Date(time))) return showToast("下次疫苗日期不能早于本次接种日期");
    record = { ...base, time, vaccineName, dose, nextDate };
  } else if (type === "bath") {
    const time = parseDateTime($("#eventDateInput").value, $("#eventTimeInput").value);
    const durationValue = $("#bathDurationInput").value.trim();
    const waterTempValue = $("#bathWaterTempInput").value.trim();
    const duration = durationValue ? Number(durationValue) : null;
    const waterTemp = waterTempValue ? Number(waterTempValue) : null;
    if (!Number.isFinite(time)) return showToast("请正确填写洗澡日期和时间");
    if (duration !== null && (!Number.isFinite(duration) || duration <= 0)) return showToast("请正确填写洗澡时长");
    if (waterTemp !== null && (!Number.isFinite(waterTemp) || waterTemp <= 0)) return showToast("请正确填写水温");
    record = { ...base, time, duration, waterTemp };
  } else {
    const start = parseDateTime($("#lightStartDateInput").value, $("#lightStartTimeInput").value);
    const endTimeValue = $("#lightEndTimeInput").value;
    const end = endTimeValue ? parseDateTime($("#lightEndDateInput").value, endTimeValue) : null;
    if (!Number.isFinite(start)) return showToast("请正确填写兰光开始时间");
    if (endTimeValue && !Number.isFinite(end)) return showToast("请正确填写兰光结束日期和时间");
    if (end && end <= start) return showToast("结束时间要晚于开始时间");
    const existingActive = records.find((item) => item.type === "light" && !item.end && item.id !== editingRecordId);
    if (!end && existingActive) return showToast("已有一段兰光正在计时，请先结束");
    let courseStart = $("#lightCourseStartInput").checked;
    const courseEnd = Boolean(end) && $("#lightCourseEndInput").checked;
    const activeCourse = getActiveLightCourse();
    let courseId;
    if (courseStart) courseId = existingRecord?.courseStart && existingRecord.courseId ? existingRecord.courseId : `course-${now}-${Math.random().toString(16).slice(2)}`;
    else courseId = existingRecord ? lightCourseId(existingRecord) : activeCourse?.id;
    if (!courseId) {
      courseStart = true;
      courseId = `course-${now}-${Math.random().toString(16).slice(2)}`;
    }
    const targetHours = Number($("#lightCourseTargetInput").value);
    if (courseStart && (!Number.isFinite(targetHours) || targetHours <= 0)) return showToast("请正确填写疗程目标时长");
    const courseTargetMinutes = courseStart
      ? Math.round(targetHours * 60)
      : Number(existingRecord?.courseTargetMinutes) || activeCourse?.targetMinutes || DEFAULT_LIGHT_COURSE_MINUTES;
    record = { ...base, start, end, courseId, courseStart, courseEnd, courseTargetMinutes };
  }
  if (existingRecord) Object.assign(existingRecord, record);
  else records.push(record);
  invalidateRecordIndex();
  saveRecords();
  selectedDate = dateKey(new Date(type === "light" ? record.start : record.time));
  closeModal();
  render();
  showToast(existingRecord ? "记录已更新并保存" : type === "light" && !record.end ? "兰光计时已开始，并已保存" : "记录已保存到历史数据", true);
}

function updateDurationPreview() {
  const start = parseDateTime($("#lightStartDateInput").value, $("#lightStartTimeInput").value);
  const endTimeValue = $("#lightEndTimeInput").value;
  const end = endTimeValue ? parseDateTime($("#lightEndDateInput").value, endTimeValue) : NaN;
  const preview = $("#durationPreview");
  preview.classList.toggle("ongoing", !endTimeValue);
  if (!endTimeValue) { preview.innerHTML = "<span>●</span> 未填结束时间，将保存为“正在进行”"; return; }
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) { preview.textContent = "结束时间需要晚于开始时间"; return; }
  preview.textContent = `本次兰光时长：${formatDuration(end - start)}`;
}

function stopActiveLight() {
  const active = records.find((record) => record.type === "light" && !record.end);
  if (!active) return;
  active.end = Date.now();
  active.updatedAt = active.end;
  invalidateRecordIndex();
  saveRecords();
  clearInterval(timerId); timerId = undefined;
  render();
  showToast(`兰光已结束并保存 · 本次 ${formatDuration(active.end - active.start)}`, true);
}

function changeDay(delta) {
  const date = new Date(`${selectedDate}T12:00:00`);
  date.setDate(date.getDate() + delta);
  selectedDate = dateKey(date);
  render();
}

function deleteRecord(id) {
  const record = records.find((item) => item.id === id);
  if (!record || !window.confirm(`确定删除这条“${typeMeta[record.type].label}”记录吗？`)) return;
  records = records.filter((item) => item.id !== id);
  deletedRecords[id] = Date.now();
  invalidateRecordIndex();
  saveRecords();
  render();
  showToast("记录已删除");
}

function buildExportPayload() {
  return { app: "宝宝照护日记", version: 3, exportedAt: new Date().toISOString(), profile: babyProfile, recordCount: records.length, records };
}

function setCloudSyncState(state, detail = "") {
  cloudSyncState = state;
  if (detail) cloudSyncDetail = detail;
  else if (state === "off" || state === "syncing") cloudSyncDetail = "";
  const status = $("#cloudSyncStatus");
  const summary = $("#cloudSyncSummary");
  if (!status || !summary) return;
  const labels = {
    off: "尚未开启",
    waiting: "等待同步",
    syncing: "正在同步…",
    synced: lastCloudSyncAt ? `已同步 · ${formatTime(lastCloudSyncAt)}` : "已同步",
    error: "同步失败",
  };
  status.textContent = labels[state] || labels.off;
  status.dataset.state = state;
  summary.textContent = detail || cloudSyncDetail || (syncConfig
    ? `私有仓库 ${syncConfig.owner}/${syncConfig.repo} · 自动合并并保存明文 JSON`
    : "连接私有 GitHub 仓库后，多台设备会自动合并记录");
}

function renderCloudSyncPanel() {
  const connected = Boolean(syncConfig);
  const panel = $("#cloudSyncPanel");
  if (!panel) return;
  $("#cloudTokenInput").value = syncConfig?.token || "";
  $("#cloudDisconnectButton").hidden = !connected;
  $("#cloudSyncNowButton").hidden = !connected;
  $("#cloudConnectButton").textContent = connected ? "更新配置并同步" : "连接并首次同步";
  setCloudSyncState(cloudSyncState, cloudSyncDetail);
}

function scheduleCloudSync(delay = 1400) {
  if (!syncConfig) return;
  clearTimeout(cloudSyncTimerId);
  setCloudSyncState("waiting", "新记录已保存在本机，等待上传到私有仓库");
  cloudSyncTimerId = setTimeout(() => syncWithCloud({ silent: true }), delay);
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(String(value).replace(/\s/g, ""));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function githubHeaders(config) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${config.token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function githubRequest(url, config, options = {}) {
  let response;
  try {
    response = await fetch(url, { ...options, headers: { ...githubHeaders(config), ...(options.headers || {}) } });
  } catch {
    throw new Error("github-network-error");
  }
  if (response.status === 401) throw new Error("github-unauthorized");
  if (response.status === 403) throw new Error("github-forbidden");
  return response;
}

function githubRepositoryApi(config) {
  return `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
}

async function verifyPrivateRepository(config) {
  const response = await githubRequest(githubRepositoryApi(config), config);
  if (response.status === 404) throw new Error("github-repository-unavailable");
  if (!response.ok) throw new Error("github-api-error");
  const repository = await response.json();
  if (!repository.private) throw new Error("github-repository-must-be-private");
}

async function readCloudSnapshot(config) {
  const response = await githubRequest(`${githubRepositoryApi(config)}/contents/${CLOUD_FILE_PATH}`, config, {
    headers: { Accept: "application/vnd.github.object+json" },
  });
  if (response.status === 404) return { sha: null, profile: null, records: [], deletedRecords: {} };
  if (!response.ok) throw new Error("github-api-error");
  const file = await response.json();
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64ToBytes(file.content)));
  } catch {
    throw new Error("invalid-cloud-data");
  }
  return {
    sha: file.sha,
    profile: normalizeProfile(payload.profile),
    records: Array.isArray(payload.records) ? payload.records : [],
    deletedRecords: payload.deletedRecords && typeof payload.deletedRecords === "object" ? payload.deletedRecords : {},
  };
}

function cloudSnapshotFingerprint(recordValues = records, deletedValues = deletedRecords, profileValue = babyProfile) {
  const normalizedRecords = recordValues
    .map(normalizeImportedRecord)
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));
  const normalizedDeleted = Object.entries(deletedValues || {})
    .map(([id, timestamp]) => [id, Number(timestamp) || 0])
    .filter(([, timestamp]) => timestamp > 0)
    .sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify({ profile: normalizeProfile(profileValue), records: normalizedRecords, deletedRecords: normalizedDeleted });
}

function mergeCloudSnapshot(remoteRecords, remoteDeletedRecords, remoteProfile) {
  const beforeFingerprint = cloudSnapshotFingerprint();
  const mergedDeleted = { ...deletedRecords };
  Object.entries(remoteDeletedRecords || {}).forEach(([id, timestamp]) => {
    const value = Number(timestamp) || 0;
    if (value > (Number(mergedDeleted[id]) || 0)) mergedDeleted[id] = value;
  });

  const merged = new Map();
  [...records, ...remoteRecords.map(normalizeImportedRecord).filter(Boolean)].forEach((record) => {
    const existing = merged.get(record.id);
    const recordVersion = Number(record.updatedAt) || Number(record.createdAt) || 0;
    const existingVersion = Number(existing?.updatedAt) || Number(existing?.createdAt) || 0;
    if (!existing) {
      merged.set(record.id, record);
    } else if (recordVersion === existingVersion) {
      merged.set(record.id, mergeEqualVersionRecord(existing, record));
    } else if (recordVersion > existingVersion) {
      merged.set(record.id, preserveMissingLightCourse(record, existing));
    } else {
      merged.set(record.id, preserveMissingLightCourse(existing, record));
    }
  });

  records = [...merged.values()].filter((record) => {
    const deletedAt = Number(mergedDeleted[record.id]) || 0;
    const updatedAt = Number(record.updatedAt) || Number(record.createdAt) || 0;
    return deletedAt < updatedAt;
  });
  deletedRecords = mergedDeleted;
  if (remoteProfile && (!babyProfile || remoteProfile.updatedAt >= (Number(babyProfile.updatedAt) || 0))) {
    babyProfile = remoteProfile;
  }
  invalidateRecordIndex();
  const changed = beforeFingerprint !== cloudSnapshotFingerprint();
  if (!changed) return false;

  storedRecordsSnapshot = JSON.stringify(records);
  storedDeletedSnapshot = JSON.stringify(deletedRecords);
  localStorage.setItem(STORAGE_KEY, storedRecordsSnapshot);
  localStorage.setItem(DELETED_KEY, storedDeletedSnapshot);
  if (babyProfile) {
    storedProfileSnapshot = JSON.stringify(babyProfile);
    localStorage.setItem(PROFILE_KEY, storedProfileSnapshot);
  }
  return true;
}

function preserveMissingLightCourse(preferred, fallback) {
  if (preferred?.type !== "light" || fallback?.type !== "light" || preferred.courseId || !fallback.courseId) return preferred;
  return {
    ...preferred,
    courseId: fallback.courseId,
    courseStart: Boolean(fallback.courseStart),
    courseEnd: Boolean(preferred.end) && Boolean(fallback.courseEnd),
    courseTargetMinutes: Number(fallback.courseTargetMinutes) || Number(preferred.courseTargetMinutes) || DEFAULT_LIGHT_COURSE_MINUTES,
  };
}

function mergeEqualVersionRecord(existing, incoming) {
  const merged = { ...existing, ...incoming };
  if (existing.type !== "light" || incoming.type !== "light") return merged;
  const courseId = incoming.courseId || existing.courseId;
  if (courseId) merged.courseId = courseId;
  merged.courseStart = Boolean(existing.courseStart || incoming.courseStart);
  merged.courseEnd = Boolean(merged.end) && Boolean(existing.courseEnd || incoming.courseEnd);
  const existingTarget = Number(existing.courseTargetMinutes);
  const incomingTarget = Number(incoming.courseTargetMinutes);
  merged.courseTargetMinutes = incoming.courseId
    ? incomingTarget || DEFAULT_LIGHT_COURSE_MINUTES
    : existing.courseId
      ? existingTarget || DEFAULT_LIGHT_COURSE_MINUTES
      : incomingTarget || existingTarget || DEFAULT_LIGHT_COURSE_MINUTES;
  return merged;
}

async function writeCloudSnapshot(config, sha) {
  const payload = JSON.stringify({
    app: "宝宝照护日记",
    version: 3,
    syncedAt: new Date().toISOString(),
    profile: babyProfile,
    recordCount: records.length,
    records,
    deletedRecords,
  }, null, 2);
  const body = {
    message: "Sync baby care records",
    content: bytesToBase64(new TextEncoder().encode(payload)),
    branch: "main",
  };
  if (sha) body.sha = sha;
  return githubRequest(`${githubRepositoryApi(config)}/contents/${CLOUD_FILE_PATH}`, config, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function cloudErrorMessage(error) {
  const messages = {
    "github-unauthorized": "令牌无效或已过期",
    "github-forbidden": "GitHub 拒绝写入，请确认令牌只选中了 baby-care-data 且 Contents 为 Read and write",
    "github-repository-unavailable": "找不到数据仓库，或令牌没有访问权限",
    "github-repository-must-be-private": "为保护隐私，数据仓库必须设为 Private",
    "github-network-error": "当前浏览器无法连接 GitHub API，请检查网络后重试",
    "github-api-error": "GitHub API 返回异常，请稍后重试",
    "github-sync-conflict": "云端刚被其他设备更新，请再次同步",
    "invalid-cloud-data": "云端数据文件不是有效的宝宝照护 JSON",
  };
  return messages[error?.message] || "网络或 GitHub 服务暂时不可用";
}

async function syncWithCloud({ silent = false } = {}) {
  if (!syncConfig) return;
  if (cloudSyncInFlight) { cloudSyncQueued = true; return; }
  cloudSyncInFlight = true;
  setCloudSyncState("syncing");
  try {
    await verifyPrivateRepository(syncConfig);
    let completed = false;
    let recordsChanged = false;
    for (let attempt = 0; attempt < 3 && !completed; attempt += 1) {
      const remote = await readCloudSnapshot(syncConfig);
      const remoteFingerprint = cloudSnapshotFingerprint(remote.records, remote.deletedRecords, remote.profile);
      recordsChanged = mergeCloudSnapshot(remote.records, remote.deletedRecords, remote.profile) || recordsChanged;
      if (cloudSnapshotFingerprint() === remoteFingerprint) {
        completed = true;
        break;
      }
      const response = await writeCloudSnapshot(syncConfig, remote.sha);
      if (response.ok) {
        completed = true;
      } else if (response.status !== 409 && response.status !== 422) {
        throw new Error("github-api-error");
      }
    }
    if (!completed) throw new Error("github-sync-conflict");
    lastCloudSyncAt = Date.now();
    if (recordsChanged) render();
    else renderHistoryStatus();
    setCloudSyncState("synced", `共 ${records.length} 条 · 已保存至 ${syncConfig.owner}/${syncConfig.repo}`);
    if (!silent) showToast(`云同步完成 · 共 ${records.length} 条记录`);
  } catch (error) {
    const message = cloudErrorMessage(error);
    setCloudSyncState("error", message);
    if (!silent) showToast(`云同步失败：${message}`);
  } finally {
    cloudSyncInFlight = false;
    if (cloudSyncQueued) {
      cloudSyncQueued = false;
      scheduleCloudSync(500);
    }
  }
}

async function connectCloudSync() {
  const token = $("#cloudTokenInput").value.trim();
  if (token.length < 20) return showToast("请填写该私有仓库的访问令牌");
  syncConfig = { owner: CLOUD_OWNER, repo: CLOUD_REPO, token };
  localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(syncConfig));
  cloudSyncState = "waiting";
  renderCloudSyncPanel();
  await syncWithCloud({ silent: false });
}

function disconnectCloudSync() {
  if (!window.confirm("关闭云同步？本机记录不会删除，之后仍可重新连接。")) return;
  clearTimeout(cloudSyncTimerId);
  localStorage.removeItem(SYNC_CONFIG_KEY);
  syncConfig = null;
  cloudSyncState = "off";
  renderCloudSyncPanel();
  renderHistoryStatus();
  showToast("云同步已关闭，本机记录仍然保留");
}

function canUseLocalBackupService() {
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
  const match = host.match(/^172\.(\d{1,2})\./);
  return Boolean(match && Number(match[1]) >= 16 && Number(match[1]) <= 31);
}

async function writeBackupToCurrentDirectory(payload) {
  if (!canUseLocalBackupService()) throw new Error("local-save-unavailable");
  const response = await fetch("/api/records", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Baby-Care-Local": "1" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("local-save-unavailable");
  return response.json();
}

function scheduleAutoBackup(delay = 700) {
  clearTimeout(autoBackupTimerId);
  autoBackupTimerId = setTimeout(async () => {
    try {
      await writeBackupToCurrentDirectory(buildExportPayload());
    } catch {
      // 浏览器存储已经完成；本地服务不可用时等待下次修改或打开页面再同步文件。
    }
  }, delay);
}

async function exportRecords() {
  if (!records.length) return showToast("还没有可以导出的记录");
  const payload = buildExportPayload();
  try {
    const result = await writeBackupToCurrentDirectory(payload);
    showToast(`已覆盖保存 ${result.recordCount} 条记录到宝宝照护记录.json`);
  } catch {
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "宝宝照护记录.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    showToast("已下载宝宝照护记录.json，请妥善保存备份");
  }
}

function openDataModal() {
  renderHistoryStatus();
  renderCloudSyncPanel();
  $("#dataModalBackdrop").hidden = false;
  document.body.style.overflow = "hidden";
}

function closeDataModal() {
  $("#dataModalBackdrop").hidden = true;
  document.body.style.overflow = "";
}

function openStatsModal() {
  $("#statsModalBackdrop").hidden = false;
  document.body.style.overflow = "hidden";
  renderStatsDashboard();
}

function closeStatsModal() {
  $("#statsModalBackdrop").hidden = true;
  document.body.style.overflow = "";
}

function normalizeImportedRecord(item, index) {
  if (!item || typeof item !== "object" || !typeMeta[item.type]) return null;
  const fallbackId = `import-${Date.now()}-${index}-${Math.random().toString(16).slice(2)}`;
  const id = typeof item.id === "string" && /^[\w-]{1,100}$/.test(item.id) ? item.id : fallbackId;
  const createdAt = Number(item.createdAt) || Date.now();
  const base = { id, type: item.type, note: String(item.note || "").slice(0, 60), createdAt, updatedAt: Number(item.updatedAt) || createdAt };

  if (item.type === "feeding") {
    const time = Number(item.time);
    const feedingType = item.feedingType === "breast" ? "breast" : "formula";
    const breastMethod = feedingType === "breast" && breastMethodNames[item.breastMethod] ? item.breastMethod : null;
    const hasAmount = item.amount !== null && item.amount !== undefined && item.amount !== "";
    const amount = hasAmount ? Number(item.amount) : null;
    const nurseMinutes = Number(item.nurseMinutes);
    if (!Number.isFinite(time)) return null;
    if (amount === null ? breastMethod !== "direct" : !Number.isFinite(amount) || amount <= 0) return null;
    return {
      ...base,
      time,
      amount,
      feedingType,
      ...(breastMethod ? { breastMethod } : {}),
      ...(breastMethod === "direct" && Number.isFinite(nurseMinutes) && nurseMinutes > 0 ? { nurseMinutes } : {}),
    };
  }
  if (item.type === "poop" || item.type === "pee") {
    const time = Number(item.time);
    if (!Number.isFinite(time)) return null;
    return { ...base, time, amount: ["small", "medium", "large"].includes(item.amount) ? item.amount : "medium" };
  }
  if (item.type === "growth") {
    const time = Number(item.time);
    const height = item.height === null || item.height === undefined || item.height === "" ? null : Number(item.height);
    const weight = item.weight === null || item.weight === undefined || item.weight === "" ? null : Number(item.weight);
    if (!Number.isFinite(time) || (height === null && weight === null)) return null;
    if ((height !== null && (!Number.isFinite(height) || height <= 0)) || (weight !== null && (!Number.isFinite(weight) || weight <= 0))) return null;
    return { ...base, time, height, weight };
  }
  if (item.type === "jaundice") {
    const time = Number(item.time);
    const value = Number(item.value);
    if (!Number.isFinite(time) || !Number.isFinite(value) || value < 0) return null;
    return { ...base, time, value, unit: item.unit === "μmol/L" ? "μmol/L" : "mg/dL" };
  }
  if (item.type === "vaccine") {
    const time = Number(item.time);
    const vaccineName = String(item.vaccineName || "").slice(0, 30);
    const dose = String(item.dose || "").slice(0, 20);
    const nextDate = /^\d{4}-\d{2}-\d{2}$/.test(item.nextDate || "") ? item.nextDate : "";
    if (!Number.isFinite(time) || !vaccineName) return null;
    return { ...base, time, vaccineName, dose, nextDate };
  }
  if (item.type === "bath") {
    const time = Number(item.time);
    const duration = item.duration === null || item.duration === undefined || item.duration === "" ? null : Number(item.duration);
    const waterTemp = item.waterTemp === null || item.waterTemp === undefined || item.waterTemp === "" ? null : Number(item.waterTemp);
    if (!Number.isFinite(time)) return null;
    if ((duration !== null && (!Number.isFinite(duration) || duration <= 0)) || (waterTemp !== null && (!Number.isFinite(waterTemp) || waterTemp <= 0))) return null;
    return { ...base, time, duration, waterTemp };
  }
  const start = Number(item.start);
  const end = item.end === null || item.end === undefined ? null : Number(item.end);
  if (!Number.isFinite(start) || (end !== null && (!Number.isFinite(end) || end <= start))) return null;
  const courseId = typeof item.courseId === "string" && /^[\w-]{1,100}$/.test(item.courseId) ? item.courseId : undefined;
  const target = Number(item.courseTargetMinutes);
  return {
    ...base,
    start,
    end,
    ...(courseId ? { courseId } : {}),
    courseStart: Boolean(item.courseStart),
    courseEnd: Boolean(item.courseEnd) && Boolean(end),
    courseTargetMinutes: Number.isFinite(target) && target > 0 ? target : DEFAULT_LIGHT_COURSE_MINUTES,
  };
}

async function importRecords(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const source = Array.isArray(parsed) ? parsed : parsed.records;
    if (!Array.isArray(source)) throw new Error("invalid-format");
    const importedProfile = Array.isArray(parsed) ? null : normalizeProfile(parsed.profile);
    const imported = source.map(normalizeImportedRecord).filter(Boolean);
    if (!imported.length) throw new Error("no-records");

    const existingIds = new Set(records.map((item) => item.id));
    const addedCount = imported.filter((item) => !existingIds.has(item.id)).length;
    const merged = new Map(records.map((item) => [item.id, item]));
    imported.forEach((item) => {
      merged.set(item.id, item);
      delete deletedRecords[item.id];
    });
    records = [...merged.values()];
    if (importedProfile && (!babyProfile || importedProfile.updatedAt >= (Number(babyProfile.updatedAt) || 0))) babyProfile = importedProfile;
    invalidateRecordIndex();
    saveRecords();
    render();
    closeDataModal();
    showToast(`导入完成 · 新增 ${addedCount} 条，共 ${records.length} 条`);
  } catch {
    showToast("导入失败，请选择本页面导出的 JSON 文件");
  } finally {
    event.target.value = "";
  }
}

function syncHistoryFromStorage(showNotice = false) {
  const nextRecordsSnapshot = localStorage.getItem(STORAGE_KEY) || "";
  const nextDeletedSnapshot = localStorage.getItem(DELETED_KEY) || "";
  const nextProfileSnapshot = localStorage.getItem(PROFILE_KEY) || "";
  if (
    nextRecordsSnapshot === storedRecordsSnapshot
    && nextDeletedSnapshot === storedDeletedSnapshot
    && nextProfileSnapshot === storedProfileSnapshot
  ) return;
  storedRecordsSnapshot = nextRecordsSnapshot;
  storedDeletedSnapshot = nextDeletedSnapshot;
  storedProfileSnapshot = nextProfileSnapshot;
  records = loadRecords();
  deletedRecords = loadDeletedRecords();
  babyProfile = loadProfile();
  invalidateRecordIndex();
  render();
  if (showNotice && records.length) showToast(`已同步 ${records.length} 条历史记录`);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));
}

let toastTimeout;
function showToast(message, offerExport = false) {
  const toast = $("#toast");
  const action = $("#toastAction");
  $("#toastMessage").textContent = message;
  action.hidden = !offerExport;
  action.onclick = offerExport ? exportRecords : null;
  toast.classList.add("show");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("show"), offerExport ? 5000 : 2600);
}

$$('[data-open]').forEach((button) => button.addEventListener("click", () => openModal(button.dataset.open)));
$("#modalClose").addEventListener("click", closeModal);
$("#modalBackdrop").addEventListener("click", (event) => { if (event.target === event.currentTarget) closeModal(); });
$("#profileEditButton").addEventListener("click", openProfileModal);
$("#profileModalClose").addEventListener("click", closeProfileModal);
$("#profileModalBackdrop").addEventListener("click", (event) => { if (event.target === event.currentTarget) closeProfileModal(); });
$("#profileForm").addEventListener("submit", submitProfile);
$("#statsButton").addEventListener("click", openStatsModal);
$("#statsModalClose").addEventListener("click", closeStatsModal);
$("#statsModalBackdrop").addEventListener("click", (event) => { if (event.target === event.currentTarget) closeStatsModal(); });
$$('[data-stats-range]').forEach((button) => button.addEventListener("click", () => { statsRange = button.dataset.statsRange; renderStatsDashboard(); }));
$("#statsGrid").addEventListener("click", (event) => {
  const point = event.target.closest("[data-stats-tooltip]");
  if (point) showStatsPointTooltip(point);
});
$("#statsGrid").addEventListener("keydown", (event) => {
  const point = event.target.closest("[data-stats-tooltip]");
  if (!point || !["Enter", " "].includes(event.key)) return;
  event.preventDefault();
  showStatsPointTooltip(point);
});
$("#dataButton").addEventListener("click", openDataModal);
$("#dataModalClose").addEventListener("click", closeDataModal);
$("#dataModalBackdrop").addEventListener("click", (event) => { if (event.target === event.currentTarget) closeDataModal(); });
$("#importButton").addEventListener("click", () => $("#importFileInput").click());
$("#importFileInput").addEventListener("change", importRecords);
$("#cloudSyncToggle").addEventListener("click", () => {
  const panel = $("#cloudSyncPanel");
  panel.hidden = !panel.hidden;
  $("#cloudSyncToggle").setAttribute("aria-expanded", String(!panel.hidden));
  if (!panel.hidden) renderCloudSyncPanel();
});
$("#cloudConnectButton").addEventListener("click", connectCloudSync);
$("#cloudSyncNowButton").addEventListener("click", () => syncWithCloud({ silent: false }));
$("#cloudDisconnectButton").addEventListener("click", disconnectCloudSync);
$("#recordForm").addEventListener("submit", submitRecord);
$("#previousDay").addEventListener("click", () => changeDay(-1));
$("#nextDay").addEventListener("click", () => changeDay(1));
$("#todayButton").addEventListener("click", () => { selectedDate = dateKey(new Date()); render(); });
$("#datePicker").addEventListener("click", (event) => {
  // 桌面浏览器点击输入框主体不会弹出日历，主动打开；手机端点按本身就会弹出系统选择器
  if (typeof event.currentTarget.showPicker !== "function") return;
  try { event.currentTarget.showPicker(); } catch { /* 已经打开或不支持时忽略 */ }
});
$("#datePicker").addEventListener("change", (event) => { if (event.target.value) { selectedDate = event.target.value; render(); } });
$("#stopLightButton").addEventListener("click", stopActiveLight);
$("#exportButton").addEventListener("click", exportRecords);
$$('#lightStartDateInput, #lightStartTimeInput, #lightEndDateInput, #lightEndTimeInput').forEach((input) => input.addEventListener("input", () => { updateDurationPreview(); updateCourseOptions(); }));
$("#lightCourseStartInput").addEventListener("change", updateCourseOptions);
$$('[data-now-for]').forEach((button) => button.addEventListener("click", () => { setDateTimeFields(button.dataset.nowFor); updateDurationPreview(); }));
$$('[data-amount]').forEach((button) => button.addEventListener("click", () => { $("#feedingAmountInput").value = button.dataset.amount; }));
$$('[data-nurse-minutes]').forEach((button) => button.addEventListener("click", () => { $("#nurseMinutesInput").value = button.dataset.nurseMinutes; }));
$$('input[name="feedingType"], input[name="breastMethod"]').forEach((input) => input.addEventListener("change", updateFeedingFields));
$$('[data-filter]').forEach((button) => button.addEventListener("click", () => { activeFilter = button.dataset.filter; $$('[data-filter]').forEach((item) => item.classList.toggle("active", item === button)); renderTimeline(); }));
$("#timeline").addEventListener("click", (event) => {
  const editButton = event.target.closest("[data-edit]");
  if (editButton) return editRecord(editButton.dataset.edit);
  const deleteButton = event.target.closest("[data-delete]");
  if (deleteButton) deleteRecord(deleteButton.dataset.delete);
});
window.addEventListener("storage", (event) => { if (event.key === STORAGE_KEY || event.key === DELETED_KEY || event.key === PROFILE_KEY) syncHistoryFromStorage(true); });
window.addEventListener("pageshow", () => syncHistoryFromStorage(false));
document.addEventListener("visibilitychange", () => { if (!document.hidden) syncHistoryFromStorage(false); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!$("#modalBackdrop").hidden) closeModal();
  if (!$("#profileModalBackdrop").hidden) closeProfileModal();
  if (!$("#statsModalBackdrop").hidden) closeStatsModal();
  if (!$("#dataModalBackdrop").hidden) closeDataModal();
});

render();
if (!countdownTimerId) countdownTimerId = setInterval(() => { renderFeedingCountdown(); renderElapsedSummaries(); }, 1000);
if (records.length) scheduleAutoBackup(1500);
if (records.length) setTimeout(() => showToast(`已同步 ${records.length} 条历史记录`), 450);
if (syncConfig) setTimeout(() => syncWithCloud({ silent: true }), 900);
