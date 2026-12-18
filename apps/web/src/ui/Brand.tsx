import { useLayoutEffect, useState } from "react";
import { MoonIcon, SunIcon } from "./icons";

export function Wordmark() {
  return (
    <span className="wordmark">
      <img src="/icon.svg?v=3" alt="" width="32" height="32" />
      <span>Kaizen</span>
    </span>
  );
}

export function ThemeSwitch() {
  const [light, setLight] = useState(() => document.documentElement.dataset.theme === "light");
  useLayoutEffect(() => {
    const theme = light ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#f4ead5" : "#101818");
    try {
      localStorage.setItem("josh-os:theme", theme);
    } catch {
      // The switch still works for this session when storage is disabled.
    }
  }, [light]);

  return (
    <div className="theme-switch" role="group" aria-label="Theme">
      <button type="button" aria-pressed={!light} aria-label="Dark" onClick={() => setLight(false)}>
        <MoonIcon size={16} /><span>Dark</span>
      </button>
      <button type="button" aria-pressed={light} aria-label="Light" onClick={() => setLight(true)}>
        <SunIcon size={16} /><span>Light</span>
      </button>
    </div>
  );
}
