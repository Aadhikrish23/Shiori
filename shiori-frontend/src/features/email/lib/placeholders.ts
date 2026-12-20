/** A short phrase in square brackets, such as `[your answer]`: where the assistant left a gap only the person can fill. */
const PLACEHOLDER = /\[[^\]\n]{1,80}\]/;

export const hasPlaceholders = (text: string): boolean => PLACEHOLDER.test(text);
