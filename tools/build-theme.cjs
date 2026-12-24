// 生成 theme.css：切换按钮样式 + 深色模式覆盖规则。
// 深色规则由 styles.css / vocab.css / fitness.css 里的颜色自动换算而来，
// 所以改了这三份样式之后要重新运行：node tools/build-theme.cjs
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SOURCES = ["styles.css", "vocab.css", "fitness.css"];
const DARK = 'html[data-theme="dark"]';

/* ---------- 颜色换算 ---------- */

function parseColor(text) {
  const value = text.trim().toLowerCase();
  if (value === "white") return { r: 255, g: 255, b: 255, a: 1 };
  if (value === "black") return { r: 0, g: 0, b: 0, a: 1 };
  if (value[0] === "#") {
    let hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((char) => char + char).join("");
    if (hex.length !== 6 && hex.length !== 8) return null;
    const number = (start) => parseInt(hex.slice(start, start + 2), 16);
    return { r: number(0), g: number(2), b: number(4), a: hex.length === 8 ? number(6) / 255 : 1 };
  }
  const match = /^rgba?\((.*)\)$/.exec(value);
  if (!match) return null;
  const parts = match[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channel = (part) => (part.endsWith("%") ? (parseFloat(part) / 100) * 255 : parseFloat(part));
  const alpha = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
  const color = { r: channel(parts[0]), g: channel(parts[1]), b: channel(parts[2]), a: alpha };
  return [color.r, color.g, color.b, color.a].every(Number.isFinite) ? color : null;
}

function toHsl({ r, g, b }) {
  const red = r / 255, green = g / 255, blue = b / 255;
  const max = Math.max(red, green, blue), min = Math.min(red, green, blue);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const delta = max - min;
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h;
  if (max === red) h = (green - blue) / delta + (green < blue ? 6 : 0);
  else if (max === green) h = (blue - red) / delta + 2;
  else h = (red - green) / delta + 4;
  return { h: h / 6, s, l };
}

function fromHsl({ h, s, l }, a) {
  const hue = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r, g, b;
  if (s === 0) r = g = b = l;
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue(p, q, h + 1 / 3); g = hue(p, q, h); b = hue(p, q, h - 1 / 3);
  }
  return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255), a };
}

function format({ r, g, b, a }) {
  const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)));
  if (a >= 1) return `#${[r, g, b].map((value) => clamp(value).toString(16).padStart(2, "0")).join("")}`;
  return `rgba(${clamp(r)},${clamp(g)},${clamp(b)},${Math.round(a * 100) / 100})`;
}

const clamp01 = (value, min, max) => Math.max(min, Math.min(max, value));
const isAccent = (hsl) => hsl.s > 0.35 && hsl.l >= 0.35 && hsl.l <= 0.82;

// 背景：浅色表面压到 8%–16% 亮度并保持原有的明暗次序；强调色保留；深色略提亮
function mapSurface(color, lift = 0) {
  const hsl = toHsl(color);
  if (isAccent(hsl)) return fromHsl({ h: hsl.h, s: hsl.s * 0.85, l: hsl.l * 0.86 }, color.a);
  if (hsl.l < 0.35) return fromHsl({ h: hsl.h, s: hsl.s, l: hsl.l + 0.1 }, color.a);
  const l = hsl.l >= 0.8 ? 0.08 + ((hsl.l - 0.8) / 0.2) * 0.08 : 0.2 + (0.8 - hsl.l) * 0.4;
  // 纯白/纯灰也带一点暖色，和整体的暖调保持一致
  if (hsl.s < 0.05) return fromHsl({ h: 0.06, s: 0.07, l: l + lift }, color.a);
  return fromHsl({ h: hsl.h, s: Math.min(hsl.s * 0.3, 0.2), l: l + lift }, color.a);
}

// 文字：深色字变浅，带色的字提亮到能在深底上看清；本来就是浅色的字不动
function mapText(color) {
  const hsl = toHsl(color);
  if (hsl.l > 0.85) return color;
  if (hsl.s < 0.25) {
    const l = hsl.l < 0.5 ? 0.9 - hsl.l * 0.45 : Math.max(hsl.l, 0.64);
    return fromHsl({ h: hsl.h, s: Math.min(hsl.s, 0.15), l }, color.a);
  }
  const l = hsl.l < 0.5 ? clamp01(0.62 + (0.5 - hsl.l) * 0.3, 0.62, 0.78) : Math.max(hsl.l, 0.66);
  return fromHsl({ h: hsl.h, s: Math.min(hsl.s, 0.7), l }, color.a);
}

// 图形描边/填充：浅色的多是轨道、底纹，按表面处理；其余按文字处理
function mapGraphic(color) {
  const hsl = toHsl(color);
  return hsl.l > 0.8 && !isAccent(hsl) ? mapSurface(color, 0.08) : mapText(color);
}

function mapBorder(color) {
  const hsl = toHsl(color);
  // 只有够深的强调色才算“选中/强调”的边框；浅粉浅黄这类装饰边一律压暗
  if (isAccent(hsl) && hsl.l <= 0.72) return fromHsl({ h: hsl.h, s: hsl.s * 0.85, l: hsl.l * 0.9 }, color.a);
  if (hsl.l < 0.35) return mapText(color);
  return mapSurface(color, 0.1);
}

function mapShadow(color) {
  const hsl = toHsl(color);
  if (hsl.l > 0.6) return { ...color, a: color.a * 0.12 };
  return { r: 0, g: 0, b: 0, a: Math.min(color.a * 2.2, 0.6) };
}

function mapperFor(prop) {
  if (prop.startsWith("--")) {
    if (/soft|cream|paper/.test(prop)) return mapSurface;
    if (/ink|muted/.test(prop)) return mapText;
    if (/line/.test(prop)) return mapBorder;
    if (/shadow/.test(prop)) return mapShadow;
    return null; // 强调色变量保持原样
  }
  if (/^(color|caret-color|-webkit-text-fill-color|text-decoration|text-decoration-color)$/.test(prop)) return mapText;
  if (/^(fill|stroke)$/.test(prop)) return mapGraphic;
  if (/^background/.test(prop)) return mapSurface;
  if (/^(border|outline)/.test(prop)) return mapBorder;
  if (/^(box-shadow|text-shadow|filter|-webkit-filter)$/.test(prop)) return mapShadow;
  return null;
}

const COLOR = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/g;

/* ---------- 极简 CSS 解析 ---------- */

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

// 找到与 open 位置的 { 配对的 }
function matchBrace(css, open) {
  let depth = 0;
  let quote = "";
  for (let index = open; index < css.length; index += 1) {
    const char = css[index];
    if (quote) { if (char === "\\") index += 1; else if (char === quote) quote = ""; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === "{") depth += 1;
    else if (char === "}") { depth -= 1; if (depth === 0) return index; }
  }
  return css.length - 1;
}

function splitTop(text, separator) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) { if (char === "\\") index += 1; else if (char === quote) quote = ""; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === separator && depth === 0) { parts.push(text.slice(start, index)); start = index + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function parse(css) {
  const nodes = [];
  let cursor = 0;
  while (cursor < css.length) {
    const open = css.indexOf("{", cursor);
    if (open < 0) break;
    const prelude = css.slice(cursor, open).trim();
    const close = matchBrace(css, open);
    const body = css.slice(open + 1, close);
    if (prelude.startsWith("@media") || prelude.startsWith("@supports")) nodes.push({ at: prelude, children: parse(body) });
    else if (!prelude.startsWith("@")) nodes.push({ selector: prelude, body });
    cursor = close + 1;
  }
  return nodes;
}

/* ---------- 生成深色规则 ---------- */

function darkSelector(selector) {
  return splitTop(selector, ",").map((part) => {
    if (part === ":root" || part === "html") return DARK;
    if (part.startsWith(":root ") || part.startsWith("html ")) return `${DARK} ${part.replace(/^\S+\s+/, "")}`;
    return `${DARK} ${part}`;
  }).join(", ");
}

function convertRule(node) {
  const declarations = splitTop(node.body, ";").map((text) => {
    const colon = text.indexOf(":");
    return colon < 0 ? null : { prop: text.slice(0, colon).trim().toLowerCase(), value: text.slice(colon + 1).trim() };
  }).filter(Boolean);
  // 强调色做底的规则（如按钮）：深色的字留在原处，否则提亮后会和底色糊在一起
  const accentBackground = declarations.some(({ prop, value }) => /^background/.test(prop) && !value.includes("url(")
    && (value.match(COLOR) || []).some((text) => { const color = parseColor(text); return color && color.a > 0.6 && isAccent(toHsl(color)); }));
  const output = [];
  for (const { prop, value } of declarations) {
    const mapper = mapperFor(prop);
    if (!mapper || value.includes("url(")) continue;
    if (accentBackground && mapper === mapText) continue;
    let changed = false;
    const next = value.replace(COLOR, (text) => {
      const color = parseColor(text);
      if (!color) return text;
      const mapped = format(mapper(color));
      if (mapped !== format(color)) changed = true;
      return mapped;
    });
    if (changed) output.push(`${prop}: ${next}`);
  }
  return output.length ? `${darkSelector(node.selector)} { ${output.join("; ")}; }` : "";
}

function convert(nodes, indent = "") {
  const lines = [];
  for (const node of nodes) {
    if (node.at) {
      const inner = convert(node.children, `${indent}  `);
      if (inner.length) lines.push(`${indent}${node.at} {`, ...inner, `${indent}}`);
    } else {
      const rule = convertRule(node);
      if (rule) lines.push(indent + rule);
    }
  }
  return lines;
}

const BASE = `/* 由 tools/build-theme.cjs 生成，请勿手改；改完 styles.css / vocab.css / fitness.css 后重新生成。 */

/* 深浅色切换按钮 */
.theme-toggle { display: grid; flex: none; place-items: center; width: 50px; height: 50px; padding: 0; border: 1px solid var(--line); border-radius: 14px; color: #a2793a; background: rgba(255,255,255,.78); cursor: pointer; transition: .2s ease; }
.theme-toggle:hover { transform: translateY(-2px); box-shadow: var(--shadow); }
.theme-toggle svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 1.7; }
.theme-toggle .theme-icon-sun { display: none; }
${DARK} .theme-toggle .theme-icon-sun { display: block; }
${DARK} .theme-toggle .theme-icon-moon { display: none; }
@media (max-width: 600px) {
  .theme-toggle { width: 42px; height: 42px; border-radius: 13px; }
  .theme-toggle svg { width: 18px; height: 18px; }
}
@media (max-width: 420px) {
  .top-actions { gap: 4px; }
  .theme-toggle { width: 38px; height: 38px; }
}
@media (max-width: 360px) {
  .brand strong { display: none; }
}

/* ===== 深色模式 ===== */
${DARK} { color-scheme: dark; }
`;

// 自动换算覆盖不到的地方
const EXTRA = `
/* 手工补充 */
${DARK} body { background: radial-gradient(circle at 5% 1%, rgba(120,70,50,.16), transparent 22rem), radial-gradient(circle at 96% 18%, rgba(50,90,110,.14), transparent 24rem), #141211; }
${DARK} #modalIcon { background: #2c2724 !important; }
${DARK} .theme-toggle { color: #e6c27a; background: rgba(44,39,36,.78); }
${DARK} input, ${DARK} select, ${DARK} textarea { color: #e2dbd6; }
${DARK} input::placeholder, ${DARK} textarea::placeholder { color: #8f8580; }
`;

const sections = SOURCES.map((file) => {
  const css = stripComments(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const lines = convert(parse(css));
  return `\n/* ${file} */\n${lines.join("\n")}\n`;
});
const result = BASE + sections.join("") + EXTRA;
fs.writeFileSync(path.join(ROOT, "theme.css"), result, "utf8");
console.log(`theme.css ${result.length} bytes, ${result.split("\n").length} lines`);
