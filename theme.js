/* 深色 / 浅色切换。没手动选过时跟随系统；选过之后记在本机浏览器里。
 * 首屏的主题由 index.html <head> 里的内联脚本先设好，避免打开时闪一下白。
 */
(() => {
  "use strict";

  const STORE_KEY = "baby-care-theme";
  const THEME_COLORS = { light: "#fff8f3", dark: "#141211" };
  const root = document.documentElement;
  const button = document.getElementById("themeToggle");
  const media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function stored() {
    try {
      const value = localStorage.getItem(STORE_KEY);
      return value === "dark" || value === "light" ? value : null;
    } catch {
      return null;
    }
  }

  function apply(theme) {
    root.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = meta.dataset[theme] || THEME_COLORS[theme];
    if (button) {
      const label = theme === "dark" ? "切换到浅色模式" : "切换到深色模式";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.setAttribute("aria-pressed", String(theme === "dark"));
    }
  }

  apply(stored() || (media && media.matches ? "dark" : "light"));

  if (button) {
    button.addEventListener("click", () => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      try { localStorage.setItem(STORE_KEY, next); } catch { /* 存不下就只在本次生效 */ }
      apply(next);
    });
  }
  // 没手动选过时，系统切换深浅色就跟着变
  if (media && media.addEventListener) media.addEventListener("change", (event) => { if (!stored()) apply(event.matches ? "dark" : "light"); });
  // 其他标签页切换后保持一致
  window.addEventListener("storage", (event) => { if (event.key === STORE_KEY) apply(stored() || (media && media.matches ? "dark" : "light")); });
})();
