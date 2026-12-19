import type { ReactNode } from "react";
import { useId } from "react";
import { cn } from "../cn";

interface Props {
  title: string;
  description?: string;
  /** Controls aligned to the right of the title row. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** A Card with a titled header row. The title is a real h2 and labels the region. */
const Panel = ({ title, description, actions, children, className }: Props) => {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("rounded-panel border border-line bg-surface", className)}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id={id} className="text-lg">
            {title}
          </h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </header>
      <div className="p-5">{children}</div>
    </section>
  );
};

export default Panel;
