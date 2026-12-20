import { LABEL_LIMITS } from "../../services/labelService";

/** What is wrong with a name, in the backend's limits (1 to 60 characters once trimmed). */
export const nameProblem = (raw: string, otherNames: string[]): string | undefined => {
  const name = raw.trim();
  if (!name) return "Enter a name for the label.";
  if (name.length > LABEL_LIMITS.name) return `A name can be up to ${LABEL_LIMITS.name} characters.`;
  if (otherNames.includes(name.toLowerCase())) return "You already have a label with this name.";
  return undefined;
};
