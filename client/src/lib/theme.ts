/**
 * Theme state: light is the default; the stored preference wins, otherwise
 * the system preference is honored on first visit. Imported once from
 * main.tsx so the attribute lands on <html> before first paint (no FOUC).
 */
import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark";

const STORAGE_KEY = "openchat.theme.v1";

type Listener = () => void;
const listeners = new Set<Listener>();

function stored(): ThemeMode | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null; // private mode etc. — fall through to system
  }
}

function system(): ThemeMode {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

let mode: ThemeMode = stored() ?? system();

function apply(next: ThemeMode) {
  document.documentElement.dataset.theme = next;
}

apply(mode); // module side effect: set before React renders

export function getTheme(): ThemeMode {
  return mode;
}

export function setTheme(next: ThemeMode) {
  mode = next;
  apply(next);
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* storage unavailable — session-only theme still works */
  }
  for (const listener of listeners) listener();
}

export function toggleTheme() {
  setTheme(mode === "dark" ? "light" : "dark");
}

/** React binding: re-renders every useTheme consumer on toggle. */
export function subscribeTheme(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Current theme for components that render theme-aware affordances. */
export function useTheme(): { theme: ThemeMode; toggle: () => void } {
  useSyncExternalStore(subscribeTheme, getTheme, () => "light" as ThemeMode);
  return { theme: getTheme(), toggle: toggleTheme };
}