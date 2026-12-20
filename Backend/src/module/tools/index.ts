import type { ToolImplementation } from "../contract";
import { Budget } from "../budget";
import { listInboxSummary, searchMessages } from "./inbox";
import { createDraft, suggestReplyTool } from "./reply";
import { applyLabel, archiveMessage } from "./mutate";

export interface ToolDeps {
  /** Counts reply suggestions per person; createModule owns one and resets it on shutdown. */
  budget: Budget;
}

// Exactly these tools. There is no send tool and no delete tool: Shiori sends nothing and deletes no message, and no code
// behind these tools calls a send method of any mailbox. Writes are two-phase (propose writes nothing).
export function buildTools(d: ToolDeps): Record<string, ToolImplementation> {
  return {
    "shiori.list_inbox_summary": listInboxSummary,
    "shiori.search_messages": searchMessages,
    "shiori.suggest_reply": suggestReplyTool(d.budget),
    "shiori.create_draft": createDraft,
    "shiori.apply_label": applyLabel,
    "shiori.archive_message": archiveMessage,
  };
}
