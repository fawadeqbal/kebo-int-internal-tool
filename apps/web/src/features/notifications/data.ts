import "server-only";
import { api } from "@/lib/api";
import type { NotificationItem } from "@/lib/types-people";

/* What the Alerts pages read, and the one change a page makes as it opens: each written once. The menu's unread
 * count is in lib/reads.ts (the frame reads it). */

type Query = Parameters<typeof api.get>[1];

/** This person's alerts, with how many are unread and (`counts`) how many in each group. */
export const myAlerts = (query: Query) =>
  api.get<{ unread: number; total: number; items: NotificationItem[]; counts?: Record<string, number> }>("/notifications", query);
/** Marks alerts read (opening one marks it read). */
export const markAlertsRead = (ids: string[]) => api.post("/notifications/read", { ids });
