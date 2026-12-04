import "server-only";
import { api } from "@/lib/api";
import type { MailSettingsView, TranslationView, TranslatorStatus } from "@kebo/shared";
import type { BooksView } from "@/lib/types-money";

/* What the settings pages read: each read written once. */

type Query = Parameters<typeof api.get>[1];

/** How the company sends mail (its own address or ours) and how it stands. */
export const mailSettings = () => api.get<MailSettingsView>("/mail-settings");
/** Whether the translator is on, and its limits. */
export const translatorStatus = () => api.get<TranslatorStatus>("/translations/status");
/** The translations kept, a page of them. */
export const translationPage = (query: Query) => api.get<{ total: number; rows: TranslationView[]; pageSize: number }>("/translations", query);
/** The books closed through a month, and the latest month there is. */
export const booksView = () => api.get<BooksView>("/books/close");
