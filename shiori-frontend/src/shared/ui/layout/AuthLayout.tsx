import type { ReactNode } from "react";
import { useHostedRoot } from "../../../plugin/useHostedRoot";
import { useSkipLink } from "../../../plugin/useSkipLink";
import ThemeToggle from "../components/ThemeToggle";
import Wordmark from "../components/Wordmark";

interface Props {
  title: string;
  /** One or two plain sentences under the title. */
  intro?: string;
  children: ReactNode;
  /** Quiet line under the panel, such as a link to the other auth page. */
  footer?: ReactNode;
}

/** Frame for sign in, sign up and similar signed-out pages: brand, one panel, theme toggle. */
const AuthLayout = ({ title, intro, children, footer }: Props) => {
  const hosted = useHostedRoot() !== undefined;
  const { id: mainId, href: skipHref, onClick: onSkip, attachMain } = useSkipLink();
  return (
    <div className={hosted ? "flex min-h-screen flex-1 flex-col bg-bg" : "flex min-h-screen flex-col bg-bg"}>
      <a
        href={skipHref}
        onClick={onSkip}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-accent focus:px-4 focus:py-2 focus:text-base focus:font-medium focus:text-accent-ink"
      >
        Skip to form
      </a>
      <header className="flex h-14 items-center justify-between px-4 md:px-6">
        <Wordmark />
        <ThemeToggle />
      </header>
      <main id={mainId} ref={attachMain} tabIndex={-1} className="flex flex-1 items-start justify-center px-4 pb-12 pt-6 outline-none md:pt-[12vh]">
        <div className="w-full max-w-sm">
          <h1 className="text-2xl text-ink">{title}</h1>
          {intro && <p className="mt-2 text-md text-muted">{intro}</p>}
          <div className="mt-6 rounded-panel border border-line bg-surface p-5">{children}</div>
          {footer && <div className="mt-4 text-sm text-muted">{footer}</div>}
        </div>
      </main>
    </div>
  );
};

export default AuthLayout;
