/** "Priya Nair <priya@example.com>" reads as "Priya Nair"; a bare address stays as it is. */
export const senderName = (from: string): string => from.replace(/<[^>]*>/, "").replace(/"/g, "").trim() || from;
