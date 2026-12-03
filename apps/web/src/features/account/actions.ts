"use server";

import { revalidatePath } from "next/cache";
import { api } from "@/lib/api";
import { attempt, formValues, newPasswordProblems, withoutValues, type ActionState } from "@/lib/actions";

export async function changePasswordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const problems = newPasswordProblems(v);
  if (problems) return problems;
  return withoutValues(await attempt(form, () => api.post("/me/password", { current: v.current, next: v.next }), "Password changed. Your other devices are signed out."));
}

/** Sign out one of my own devices. */
export async function endMySessionAction(id: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  const r = await attempt(null, () => api.delete(`/me/sessions/${id}`), "Signed out.");
  if (r.ok) revalidatePath("/account");
  return r;
}

export async function signOutOthersAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const r = await attempt(null, () => api.post<{ ended: number }>("/me/sessions/sign-out-others"));
  if (!r.ok) return r;
  revalidatePath("/account");
  const n = (r.data as { ended: number }).ended;
  return { ok: true, message: n ? `Signed out ${n} other device${n === 1 ? "" : "s"}.` : "No other devices were signed in." };
}

/** Your own name (the Profile card). */
export async function renameSelfAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const r = await attempt(form, () => api.patch("/me", { name: v.name, phone: v.phone ?? null, language: v.language || undefined }), "Saved.");
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
