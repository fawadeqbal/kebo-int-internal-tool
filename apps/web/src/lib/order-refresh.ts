import "server-only";
import { revalidatePath } from "next/cache";

/** After a change to an order: its pages, the board and the payments lists show it now. */
export function refreshOrder(orderId: string) {
  revalidatePath(`/orders/${orderId}`, "layout");
  revalidatePath("/orders");
  revalidatePath("/payments", "layout");
}
