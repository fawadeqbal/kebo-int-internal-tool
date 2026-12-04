import "server-only";
import { api } from "@/lib/api";
import type { SessionRow } from "@/lib/types-people";

/* What the account page reads about the person signed in. Two-step's status is in lib/reads.ts (sign-in reads it). */

/** Where this person is signed in. */
export const mySessions = () => api.get<SessionRow[]>("/me/sessions");
/** This person's phone and language. */
export const myProfile = () => api.get<{ phone: string | null; language: string }>("/me/profile");
