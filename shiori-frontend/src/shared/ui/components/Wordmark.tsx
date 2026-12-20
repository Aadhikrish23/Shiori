import { cn } from "../cn";
import Bookmark from "./Bookmark";

const Wordmark = ({ className }: { className?: string }) => (
  <span className={cn("inline-flex items-center gap-2 font-serif text-xl font-semibold text-ink", className)}>
    <Bookmark className="h-4 w-2.5" />
    Shiori
  </span>
);

export default Wordmark;
