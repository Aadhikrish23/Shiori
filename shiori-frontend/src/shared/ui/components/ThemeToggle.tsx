import { Moon, Sun } from "lucide-react";
import { useThemeStore } from "../../../store/themeStore";
import { cn } from "../cn";

/** Switches between the light and dark theme. The accessible name states what pressing it will do. */
const ThemeToggle = ({ className }: { className?: string }) => {
  const { theme, toggleTheme } = useThemeStore();
  const next = theme === "light" ? "dark" : "light";
  const Icon = theme === "light" ? Moon : Sun;
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      className={cn(
        "inline-flex size-11 items-center justify-center rounded-control border border-transparent text-muted md:size-9",
        "transition-[background-color,color] duration-[120ms] ease-out-soft",
        "hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)] hover:text-ink",
        className,
      )}
    >
      <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
};

export default ThemeToggle;
