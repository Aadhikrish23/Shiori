import Button from "./Button";

/**
 * "Dismiss" for a Notice. A ghost button has 12 px of padding the eye does not see, so it is pulled out by that much:
 * under the text on phones its label lines up with the text above (left edge), beside it from 640 px it lines up with the
 * notice's right padding. One component, so every Notice dismisses the same way.
 */
const DismissButton = ({ onClick }: { onClick: () => void }) => (
  <Button size="sm" variant="ghost" className="-ml-3 sm:ml-0 sm:-mr-3" onClick={onClick}>
    Dismiss
  </Button>
);

export default DismissButton;
