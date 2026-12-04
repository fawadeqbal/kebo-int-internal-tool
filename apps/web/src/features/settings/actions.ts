"use server";

import { revalidatePath } from "next/cache";
import { CURRENCIES, type Settings, type SettingsKey } from "@kebo/shared";
import { api } from "@/lib/api";
import { attempt, formValues, reasonOf, type ActionState } from "@/lib/actions";
import { SETTING_GROUPS } from "@/features/settings/groups";

const lines = (v: string | undefined, splitCommas = false) =>
  (v ?? "")
    .split(splitCommas ? /[\r\n,;]+/ : /\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Looks like an email address (the API checks it properly). */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The schema's built-in messages, in plainer words. */
const plain = (m: string) =>
  m
    .replace(/^Too big: expected number to be <=?\s*(\S+)$/, "Use at most $1")
    .replace(/^Too small: expected number to be >=?\s*(\S+)$/, "Use at least $1")
    // Any short or long text (review 24 Nov: an empty company name said "Use a three-letter code, e.g. USD").
    .replace(/^Too small: expected string to have >=?\s*1 characters?$/, "This is needed")
    .replace(/^Too small: expected string to have >=?\s*(\d+) characters?$/, "Use at least $1 characters")
    .replace(/^Too big: expected string to have <=?\s*(\d+) characters?$/, "Use at most $1 characters")
    .replace(/^Invalid email address$/, "One of these is not a valid email address")
    .replace(/^Invalid input: expected int, received number$/, "Use a whole number");

/**
 * Turn a settings form into its group's object and save it (PUT /settings/:key).
 * A card's panel (or one switch) sends only its own fields, named in `_fields`:
 * the rest of the group goes as it is stored, since the API takes the whole group.
 */
export async function saveSettingsAction(key: SettingsKey, _prev: ActionState, form: FormData): Promise<ActionState> {
  const group = SETTING_GROUPS.find((g) => g.key === key);
  if (!group) return { ok: false, message: "Unknown settings group." };
  const v = formValues(form);
  const only = v._fields ? new Set(v._fields.split(",")) : null;
  const body: Record<string, unknown> = {};
  const errors: Record<string, string[]> = {};
  if (only) {
    const stored = (await api.get<Settings>("/settings"))[key] as Record<string, unknown>;
    for (const f of group.fields) {
      if (only.has(f.name)) continue;
      if (f.kind === "currencies") {
        body.currency = stored.currency;
        body.exchangeRates = stored.exchangeRates;
      } else body[f.name] = stored[f.name];
    }
  }
  for (const f of group.fields.filter((x) => !only || only.has(x.name))) {
    const raw = v[f.name];
    switch (f.kind) {
      case "bool":
        body[f.name] = raw === "on";
        break;
      case "number":
        if (!raw?.trim()) errors[f.name] = ["Enter a number"];
        else body[f.name] = raw.trim();
        break;
      case "lines": {
        body[f.name] = lines(raw, f.name === "emails");
        // Name the address that is wrong, not "one of these" (review 24 Nov, A-20).
        const bad = f.name === "emails" ? (body[f.name] as string[]).filter((x) => !EMAIL.test(x)) : [];
        if (bad.length) errors[f.name] = [`${bad.map((x) => `"${x}"`).join(", ")} ${bad.length === 1 ? "is not an email address" : "are not email addresses"}.`];
        break;
      }
      case "currencies": {
        // The main currency, and a rate for each of the others (how many of it 1 main buys).
        const main = (raw ?? "USD").toUpperCase();
        body.currency = main;
        const rates: Record<string, number> = {};
        const missing: string[] = [];
        for (const c of CURRENCIES.filter((x) => x !== main)) {
          const n = Number((v[`rate_${c}`] ?? "").replace(/,/g, "").trim());
          if (!(n > 0) || !Number.isFinite(n)) missing.push(c);
          else rates[c] = n;
        }
        if (missing.length) errors[f.name] = [`Enter how many ${missing.join(" and ")} one ${main} buys (more than 0).`];
        body.exchangeRates = rates;
        break;
      }
      default:
        body[f.name] = raw ?? "";
    }
  }
  if (Object.keys(errors).length) return { ok: false, message: "Some values need fixing.", errors, values: v };
  body.reason = reasonOf(form);
  const card = only ? group.cards.find((c) => c.fields.every((n) => only.has(n)) && c.fields.length === only.size) : null;
  const r = await attempt(form, () => api.put(`/settings/${key}`, body), `${card?.title ?? group.title} saved.`);
  if (!r.ok && r.errors) r.errors = Object.fromEntries(Object.entries(r.errors).map(([k, ms]) => [k, ms?.map(plain)]));
  if (!r.ok && r.message) r.message = plain(r.message);
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
