import SidebarNav from "./SidebarNav";

/** Desktop navigation rail (768 px and up). Under 768 px the same navigation opens from the top bar as a drawer. */
const Sidebar = () => (
  <aside className="sticky top-0 hidden h-screen w-58 shrink-0 border-r border-line bg-rail md:block">
    <SidebarNav />
  </aside>
);

export default Sidebar;
