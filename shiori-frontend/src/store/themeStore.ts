import { create } from "zustand";
import { themeStorage } from "./themeStorage";

type Theme = "light" | "dark";

interface ThemeStore {
  theme: Theme;
  toggleTheme: () => void;
  setTheme: (t: Theme) => void;
}

// The storage can be unavailable (a sandboxed frame, a blocked profile): the theme then lasts for the visit only.
const readStored = (): Theme | null => {
  try {
    const saved = localStorage.getItem(themeStorage.key);
    return saved === "light" || saved === "dark" ? saved : null;
  } catch {
    return null;
  }
};

const writeStored = (theme: Theme) => {
  try {
    localStorage.setItem(themeStorage.key, theme);
  } catch {
    /* nothing to keep it in */
  }
};

// Read once, when the store is created: no listener follows the system setting afterwards.
const initialTheme = (): Theme =>
  readStored() ?? (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");

/**
 * Puts the theme's class (light or dark) on `target`: the page's <html> element when the app runs on its own, or the
 * wrapper element a host hands over, so a hosted app never styles the host's page.
 */
export const applyTheme = (theme: Theme, target: HTMLElement = document.documentElement) => {
  target.classList.remove("light", "dark");
  target.classList.add(theme);
};

// True once the person has picked a theme in this app: from then on the host's suggestion no longer overrides it.
let chosenHere = false;

export const useThemeStore = create<ThemeStore>((set) => ({
  theme: initialTheme(),

  toggleTheme: () =>
    set((state) => {
      const next = state.theme === "light" ? "dark" : "light";
      chosenHere = true;
      writeStored(next);
      return { theme: next };
    }),

  setTheme: (theme) => {
    chosenHere = true;
    writeStored(theme);
    set({ theme });
  },
}));

/**
 * A theme the host page asks for wins over the stored value and the system setting, but not over a choice the person has
 * made in this app since. It comes from a prop the host passes or, failing that, a data-theme attribute on the host's
 * <html>. Read when the app mounts, never watched. Nothing is stored: it is the host's, not the person's.
 */
export const adoptHostTheme = (theme?: string | null) => {
  const wanted = theme ?? document.documentElement.getAttribute("data-theme");
  if (chosenHere || (wanted !== "light" && wanted !== "dark")) return;
  useThemeStore.setState({ theme: wanted });
};
