import "server-only";
import { api } from "@/lib/api";
import type { UserRow } from "@/lib/types-people";
import type { PersonSpending } from "@/lib/types-money";

/* What the people pages read that no other area does: each read written once. */

/** The company's people, with their roles. */
export const userList = () => api.get<UserRow[]>("/users");
/** What a person spent (their costs), by month and kind. */
export const personSpendingOf = (id: string, query?: { from: string; to: string }) => api.get<PersonSpending>(`/people/${id}/spending`, query);
