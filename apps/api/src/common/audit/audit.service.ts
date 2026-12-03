import { Injectable } from "@nestjs/common";
import { STORED } from "@kebo/shared";
import type { Prisma } from "@kebo/database";
import type { Tx } from "../../database/prisma.service";

export interface AuditEntry {
  userId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  oldValues?: Record<string, unknown>;
  newValues?: Record<string, unknown>;
  /** Why it was changed (see ./reason.ts). */
  reason?: string | null;
}

/**
 * A history row's values as stored: the step and the edited card the history reads back (STEP_OF_ACTION) are written
 * the old way until R3b of the rename, so the version before reads them (a "supplier" step from a paper, a card).
 */
function stored(values: object | null | undefined) {
  if (!values || Array.isArray(values)) return values;
  const v = values as Record<string, unknown>;
  if (typeof v.step !== "string" && typeof v.card !== "string") return values;
  return {
    ...v,
    ...(typeof v.step === "string" ? { step: STORED.step.write(v.step) } : {}),
    ...(typeof v.card === "string" ? { card: STORED.editCard.write(v.card) } : {}),
  };
}

/** Writes the audit trail inside the caller's transaction, so the change and its record are saved together. */
@Injectable()
export class AuditService {
  async record(tx: Tx, e: AuditEntry) {
    await tx.auditLog.create({
      data: {
        userId: e.userId,
        // A history row is classified the old way until R3b of the rename ("factory_quote", "flow.factory_order").
        action: STORED.auditAction.write(e.action),
        entityType: STORED.entityType.write(e.entityType),
        entityId: e.entityId ?? null,
        summary: e.summary,
        oldValues: (stored(e.oldValues) ?? undefined) as Prisma.InputJsonValue | undefined,
        newValues: (stored(e.newValues) ?? undefined) as Prisma.InputJsonValue | undefined,
        reason: e.reason?.trim() || null,
      },
    });
  }
}
