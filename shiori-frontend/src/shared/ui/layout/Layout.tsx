import { useEffect, useState } from "react";
import { useAuthStore } from "../../../store/authStore";
import Dialog from "../components/Dialog";
import Notice from "../components/Notice";
import Navbar from "./Navbar";
import Sidebar from "./Sidebar";
import SidebarNav from "./SidebarNav";

/**
 * App shell: skip link, navigation rail (drawer under 768 px), top bar, and one main landmark.
 * Pages render inside <main id="main">; they supply their own h1/h2.
 */
const Layout = ({ children }: { children: React.ReactNode }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const signOutError = useAuthStore((s) => s.signOutError);

  // The drawer only exists below 768 px: close it if the viewport grows past that (rotation, resizing).
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setMenuOpen(false);
    };
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);

  return (
    <div className="min-h-screen bg-bg md:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-accent focus:px-4 focus:py-2 focus:text-base focus:font-medium focus:text-accent-ink"
      >
        Skip to main content
      </a>

      <Sidebar />

      <Dialog open={menuOpen} onClose={() => setMenuOpen(false)} title="Navigation" variant="drawer" hideTitle>
        <SidebarNav onNavigate={() => setMenuOpen(false)} />
      </Dialog>

      <div className="min-w-0 flex-1">
        <Navbar onOpenMenu={() => setMenuOpen(true)} />
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1120px] px-4 py-6 outline-none md:px-6 md:py-8">
          {signOutError && (
            <Notice tone="danger" className="mb-6">
              {signOutError}
            </Notice>
          )}
          {children}
        </main>
      </div>
    </div>
  );
};

export default Layout;
