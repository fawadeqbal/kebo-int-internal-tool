import "server-only";
import { api } from "@/lib/api";
import type { Paged } from "@/lib/types";
import type { AccessRoute, RoleDetail, SecurityOverview, SessionRow, SignInRow } from "@/lib/types-people";

/* What the access pages read: each read written once. The roles list is in lib/reads.ts (People reads it too). */

type Query = Parameters<typeof api.get>[1];

/** The sign-ins, a page of them (a person's, the failed ones). */
export const signInPage = (query: Query) => api.get<Paged<SignInRow>>("/security/sign-ins", query);
/** The sessions open now, a page of them, with how many people they belong to. */
export const sessionPage = (query: Query) => api.get<Paged<SessionRow> & { people: number }>("/security/sessions", query);
/** Who can do what, in a few figures (people, roles, two-step). */
export const securityOverview = () => api.get<SecurityOverview>("/security/overview");
/** Each API route and who may call it. */
export const accessMap = () => api.get<AccessRoute[]>("/security/access-map");
/** One role, with its permissions and its people. */
export const roleOf = (key: string) => api.get<RoleDetail>(`/roles/${encodeURIComponent(key)}`);
