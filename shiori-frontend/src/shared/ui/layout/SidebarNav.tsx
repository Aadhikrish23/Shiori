import { NavLink } from "react-router-dom";
import { cn } from "../cn";
import Bookmark from "../components/Bookmark";
import Wordmark from "../components/Wordmark";
import { navItems } from "./navItems";
import { useAppPath } from "../../../plugin/useAppPath";

/** The brand and the main navigation. Shared by the desktop rail and the phone drawer. */
const SidebarNav = ({ onNavigate }: { onNavigate?: () => void }) => {
  const appPath = useAppPath();
  return (
    <div className="flex h-full flex-col gap-6 p-4">
      <div className="px-2 pt-1">
        <Wordmark />
      </div>
      <nav aria-label="Main">
        <ul className="flex flex-col gap-1">
          {navItems.map(({ name, path, icon: Icon }) => (
            <li key={path}>
              <NavLink
                to={appPath(path)}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    "relative flex h-11 items-center gap-3 rounded-control pl-6 pr-3 text-base font-medium md:h-9",
                    "transition-[background-color,color] duration-[120ms] ease-out-soft",
                    isActive
                      ? "bg-accent-soft text-ink"
                      : "text-muted hover:bg-[color-mix(in_srgb,var(--text)_7%,transparent)] hover:text-ink",
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && <Bookmark className="absolute left-2 top-1/2 h-3.5 w-2 -translate-y-1/2" />}
                    <Icon size={18} strokeWidth={1.75} aria-hidden="true" className={cn("shrink-0", isActive && "text-accent")} />
                    <span>{name}</span>
                  </>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
};

export default SidebarNav;
