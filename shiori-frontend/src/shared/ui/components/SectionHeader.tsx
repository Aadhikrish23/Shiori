import type { ReactNode } from "react";

interface Props {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  /** Heading level. Use "h1" for the page title. */
  as?: "h1" | "h2";
}

/** Page or section title with an optional line of context and controls on the right. */
const SectionHeader = ({ title, subtitle, right, as: Heading = "h2" }: Props) => (
  <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
    <div className="min-w-0">
      <Heading className="text-xl text-ink">{title}</Heading>
      {subtitle && <p className="mt-1 text-base text-muted">{subtitle}</p>}
    </div>
    {right}
  </div>
);

export default SectionHeader;
