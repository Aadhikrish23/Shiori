import { useHostedRoot } from "../../../plugin/useHostedRoot";
import SidebarNav from "./SidebarNav";

/**
 * Desktop navigation rail (768 px and up; 1024 px inside a host page). Under that the same navigation opens from the top bar as a drawer.
 * Standalone it is as tall as the window and stays put; inside a host page it is as tall as the app's own area (the
 * window's height means nothing there: the host has its own bars).
 */
const Sidebar = () => {
  const hosted = useHostedRoot() !== undefined;
  return (
    <aside className={hosted ? "hidden h-full w-58 shrink-0 border-r border-line bg-rail lg:block" : "sticky top-0 hidden h-screen w-58 shrink-0 border-r border-line bg-rail md:block"}>
      <SidebarNav />
    </aside>
  );
};

export default Sidebar;
