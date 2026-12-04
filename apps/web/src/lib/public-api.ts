import "server-only";
import type { LeadOrigin } from "@kebo/shared";
import { apiFetch } from "./api";

/* The API's public answers (no one signed in): the marketing site, a visit, a domain's check, the links people get
 * by email. Each returns the response as it came, for the page to read or to say why not. */

/** The published marketing site (its words and plans). */
export const publicSite = () => apiFetch("/platform/public/site", { auth: false });
/** Counts a visit to the site (bots left out by the API). */
export const recordVisit = (visit: { path: string; userAgent: string | null; origin?: LeadOrigin | null }) =>
  apiFetch("/platform/public/visit", { method: "POST", auth: false, body: JSON.stringify(visit) });
/** Whether a domain can point at a company, and what it lacks. */
export const connectCheck = (domain: string) => apiFetch("/platform/public/connect-check", { auth: false, query: { domain } });
/** Whose a set-password link is (none: it expired or was used). */
export const passwordLinkOf = (token: string) => apiFetch(`/platform/public/set-password?token=${encodeURIComponent(token)}`, { auth: false });
/** Confirms a sign-up's email, which makes the trial company. */
export const confirmSignUp = (token: string) => apiFetch("/platform/public/sign-up/confirm", { method: "POST", auth: false, body: JSON.stringify({ token }) });
