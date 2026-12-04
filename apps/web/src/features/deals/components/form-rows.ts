/**
 * Small helpers the deal-work forms share (row keys, typed numbers). No React here, so the models
 * and a server can use them; the forms' error line is in form-bits.tsx.
 */

let seq = 0;
/** A client-only key for list rows (rows have no id until saved). */
export const rowKey = () => `row-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** Plain number text from what was typed ("1,200.5" → "1200.5"); the API checks the rest. */
export const numberText = (v: string) => v.replace(/,/g, "").trim();
