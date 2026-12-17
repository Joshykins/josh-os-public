import { useLayoutEffect, useState } from "react";
import { MoonIcon, SunIcon } from "./icons";

export function Wordmark() {
  return (
    <span className="wordmark">
      <svg aria-hidden viewBox="0 0 64 64">
        <defs>
          <linearGradient id="signalInk" x1="0" y1=".32" x2="1" y2=".68">
            <stop stopColor="#48E5AC" />
            <stop offset=".52" stopColor="#39CEF2" />
            <stop offset="1" stopColor="#6695FF" />
          </linearGradient>
        </defs>
        <path fill="currentColor" d="M25 4H62L47 45Q41 60 25 60H3L8 46H25Q31 46 34 39L41.6 18H20Z" />
        <path className="j-accent" d="M7 4H20L15 18H2Z" />
      </svg>
      <span>Josh <span>OS</span></span>
    </span>
  );
}

export function ThemeSwitch() {
  const [light, setLight] = useState(() => document.documentElement.dataset.theme === "light");
  useLayoutEffect(() => {
    const theme = light ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#f7f7f5" : "#08090a");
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
