// theme.js - light/dark theme. Load it in <head> so the right theme is set before the page paints.
(function () {
  const KEY = "doing-the-92-theme";
  const isDark = () => document.documentElement.dataset.theme === "dark";

  // Use the saved choice if there is one, otherwise follow the device setting.
  let saved = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch (e) {}
  const preferred = window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
  document.documentElement.dataset.theme =
    saved === "dark" || saved === "light" ? saved : preferred;

  function set(next) {
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(KEY, next);
    } catch (e) {}
    window.dispatchEvent(new Event("themechange"));
  }

  window.Theme = {
    // Builds the toggle button. Every button made this way stays in step.
    button() {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "theme-btn";
      const paint = () => {
        const dark = isDark();
        const text = dark ? "Switch to light mode" : "Switch to dark mode";
        b.textContent = dark ? "☀" : "☾";
        b.setAttribute("aria-label", text);
        b.title = text;
      };
      b.addEventListener("click", () => set(isDark() ? "light" : "dark"));
      window.addEventListener("themechange", paint);
      paint();
      return b;
    },
  };
})();
