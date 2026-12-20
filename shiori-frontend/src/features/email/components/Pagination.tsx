import Button from "../../../shared/ui/components/Button";
import type { Pagination as PageInfo } from "../../../services/emailService";

interface Props {
  pagination: PageInfo | undefined;
  onPageChange: (page: number) => void;
}

/** Page x of y, with Previous and Next. Hidden when everything fits on one page. */
const Pagination = ({ pagination, onPageChange }: Props) => {
  if (!pagination || pagination.totalPages <= 1) return null;
  const { page, totalPages, total } = pagination;
  return (
    <nav aria-label="Pages of messages" className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted">
        Page {page} of {totalPages}
        <span className="ml-2 text-faint">{total} messages</span>
      </p>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          Previous<span className="sr-only"> page</span>
        </Button>
        <Button size="sm" variant="secondary" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>
          Next<span className="sr-only"> page</span>
        </Button>
      </div>
    </nav>
  );
};

export default Pagination;
