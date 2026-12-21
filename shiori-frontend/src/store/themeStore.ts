import { create } from "zustand";

type Theme = "light" | "dark";

interface ThemeStore {
  theme: Theme;
  toggleTheme: () => void;
  setTheme: (t: Theme) => void;
}

const initialTheme = (): Theme => {
  const saved = localStorage.getItem("theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

/**
 * Puts the theme's class (light or dark) on `target`: the page's <html> element when the app runs on its own, or the
 * wrapper element a host hands over, so a hosted app never styles the host's page.
 */
export const applyTheme = (theme: Theme, target: HTMLElement = document.documentElement) => {
  target.classList.remove("light", "dark");
  target.classList.add(theme);
};

export const useThemeStore = create<ThemeStore>((set) => ({
  theme: initialTheme(),

  toggleTheme: () =>
    set((state) => {
      const next = state.theme === "light" ? "dark" : "light";
      localStorage.setItem("theme", next);
      return { theme: next };
    }),

  setTheme: (theme) => {
    localStorage.setItem("theme", theme);
    set({ theme });
  },
}));
