"use server";

import { revalidatePath } from "next/cache";
import { api } from "@/lib/api";
import { attempt, type ActionState } from "@/lib/actions";

/** Where each kind keeps its file: the endpoint that removes it (customer: the payment on the order; supplier; expense). */
const FILE_PATH: Record<"customer" | "supplier" | "expense", (id: string) => string> = {
  customer: (id) => `/payments/${id}/file`,
  supplier: (id) => `/supplier-payments/${id}/file`,
  expense: (id) => `/expenses/${id}/receipt`,
};

/** Removes the file kept with a payment (bank slip, receipt photo), whatever kind of payment it is. */
export async function removeRecordFileAction(kind: "customer" | "supplier" | "expense", id: string): Promise<ActionState> {
  const r = await attempt(null, () => api.delete(FILE_PATH[kind](id)), "File removed.");
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
