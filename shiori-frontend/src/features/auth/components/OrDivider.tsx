/** A hairline with "or" in it, between the password form and Google. */
const OrDivider = () => (
  <div className="my-5 flex items-center gap-3 text-sm text-faint" role="separator">
    <span className="h-px flex-1 bg-line" aria-hidden="true" />
    <span>or</span>
    <span className="h-px flex-1 bg-line" aria-hidden="true" />
  </div>
);

export default OrDivider;
