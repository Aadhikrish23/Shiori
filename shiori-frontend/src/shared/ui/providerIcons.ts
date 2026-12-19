import { Hash, Mail, MessageCircle, MessageSquare, Send, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/** One drawn icon per provider. Phase 1 only has gmail; the rest are reserved for the chat providers. */
export const providerIcons: Record<string, LucideIcon> = {
  gmail: Mail,
  telegram: Send,
  slack: Hash,
  teams: Users,
  whatsapp: MessageCircle,
  sms: MessageSquare,
};

export const providerLabels: Record<string, string> = {
  gmail: "Gmail",
  telegram: "Telegram",
  slack: "Slack",
  teams: "Teams",
  whatsapp: "WhatsApp",
  sms: "SMS",
};

export const providerLabel = (provider: string) => providerLabels[provider] ?? provider;

