import type { LucideIcon } from "lucide-react";
import { providerIcons, providerLabel } from "../../shared/ui/providerIcons";

/**
 * What the UI needs to offer a provider's "add a mailbox" flow. Only Gmail is offered today; a Microsoft entry here
 * (plus its backend start route) is all the list and the empty state need to offer it too.
 */
export interface ProviderConfig {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Path under the API base that starts the OAuth round trip (a full page navigation). */
  startPath: string;
  /** Button text: a verb and an object. */
  addLabel: string;
}

export const providers: ProviderConfig[] = [
  {
    id: "gmail",
    label: providerLabel("gmail"),
    icon: providerIcons.gmail,
    startPath: "/connections/google/start",
    addLabel: "Add Gmail mailbox",
  },
];

export const providerConfig = (id: string): ProviderConfig | undefined => providers.find((p) => p.id === id);

export const startUrl = (provider: ProviderConfig) => `${import.meta.env.VITE_API_BASE_URL}${provider.startPath}`;
