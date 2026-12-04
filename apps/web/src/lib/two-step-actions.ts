"use server";

import QRCode from "qrcode";
import { revalidatePath } from "next/cache";
import { api } from "@/lib/api";
import { attempt, formValues, withoutValues, type ActionState } from "@/lib/actions";

/* Two-step sign-in for the signed-in person: their account page and the set-up page sign-in sends them to. */

export type TwoStepSetup = { secret: string; qr: string };

/** Start setup: a new secret, and its otpauth:// link drawn as a QR code (SVG) for the authenticator app. */
export async function startTwoStepAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const r = await attempt(null, () => api.post<{ secret: string; otpauthUrl: string }>("/me/two-step/setup"));
  if (!r.ok) return r;
  const { secret, otpauthUrl } = r.data as { secret: string; otpauthUrl: string };
  const qr = await QRCode.toString(otpauthUrl, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return { ok: true, data: { secret, qr } satisfies TwoStepSetup };
}

export async function confirmTwoStepAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const r = await attempt(
    form,
    () => api.post<{ recoveryCodes: string[] }>("/me/two-step/confirm", { code: v.code }),
    "Two-step sign-in is on.",
  );
  if (r.ok) revalidatePath("/account");
  return withoutValues(r);
}

export async function newRecoveryCodesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const r = await attempt(
    form,
    () => api.post<{ recoveryCodes: string[] }>("/me/two-step/recovery-codes", { code: v.code }),
    "New recovery codes made. The old ones no longer work.",
  );
  if (r.ok) revalidatePath("/account");
  return withoutValues(r);
}

export async function turnOffTwoStepAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const r = await attempt(form, () => api.post("/me/two-step/off", { code: v.code }), "Two-step sign-in is off.");
  if (r.ok) revalidatePath("/account");
  return withoutValues(r);
}
