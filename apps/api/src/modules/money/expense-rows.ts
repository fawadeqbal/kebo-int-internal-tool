import { liveFile, type Prisma } from "@kebo/database";
import {
} from "@kebo/shared";

export const person = { select: { id: true, name: true } } as const;

/** Lines of an order with the supplier price frozen on them when it was made (for what we owe each supplier). */
export const linesWithSupplier = {
  orderBy: { sortOrder: "asc" },
  include: { supplier: { select: { id: true, name: true, owner: person } } },
} satisfies Prisma.Order$linesArgs;

export type SupplierRow = { id: string; name: string; owner: { id: string; name: string } | null };

export const expenseInclude = {
  paidBy: person,
  order: { select: { id: true, refNo: true } },
  customer: { select: { id: true, name: true } },
  inquiry: { select: { id: true, refNo: true, title: true, stage: true } },
  supplier: { select: { id: true, name: true } },
  account: { select: { id: true, name: true } },
  repaidAccount: { select: { id: true, name: true } },
  /** Its receipt or ticket (one live file). */
  files: liveFile,
} satisfies Prisma.ExpenseInclude;

export type ExpenseRow = Prisma.ExpenseGetPayload<{ include: typeof expenseInclude }>;
