import { useHostedRoot } from "../../../plugin/useHostedRoot";
import SidebarNav from "./SidebarNav";

/**
 * Desktop navigation rail (768 px and up; 1024 px inside a host page). Under that the same navigation opens from the top bar as a drawer.
 * Standalone it is as tall as the window and stays put. Inside a host page the rail is as tall as the app (its colour and
 * border run the whole way down) and its content is sticky: it stays in view while the page, or the host's content area,
 * scrolls, and never grows past the window (the app's area may be much taller than the window).
 */
const Sidebar = () => {
  const hosted = useHostedRoot() !== undefined;
  if (hosted) {
    return (
      <aside className="hidden w-58 shrink-0 border-r border-line bg-rail lg:block">
        <div className="sticky top-0 max-h-screen overflow-y-auto">
          <SidebarNav />
        </div>
      </aside>
    );
  }
  return (
    <aside className="sticky top-0 hidden h-screen w-58 shrink-0 border-r border-line bg-rail md:block">
      <SidebarNav />
    </aside>
  );
};

export default Sidebar;
