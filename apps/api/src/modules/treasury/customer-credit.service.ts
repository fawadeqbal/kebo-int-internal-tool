import { Injectable } from "@nestjs/common";
import { isCustomer } from "@kebo/database";
import { formatMinor, toMinor, type Minor } from "@kebo/money";
import {
  can,
  type CreditRefundInput,
  type UseCreditInput,
} from "@kebo/shared";
import { DomainError, ForbiddenError, NotFoundError, type ISODate } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { OrdersService } from "../orders/orders.service";
import { checkAccount } from "./account-check";
import { LimitsService } from "../../common/company/limits.service";
import { LedgerPosting } from "../ledger/posting.service";
import { creditOf, fromCredit, refund, voidMovement } from "./customer-money";
import { settledOf } from "./payment-parts";
import { CustomerPaymentsService } from "./customer-payments.service";

/** A customer's credit: used on an order, refunded, or voided. */
@Injectable()
export class CustomerCreditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly orders: OrdersService,
    private readonly limits: LimitsService,
    private readonly ledger: LedgerPosting,
    private readonly payments: CustomerPaymentsService,
  ) {}

  /** Pays (part of) an order from the customer's credit: allocations of their money in that pays nothing yet (oldest first). */
  async useCredit(user: SessionUser, orderId: string, input: UseCreditInput) {
    if (!can(user, "payments.record")) throw new ForbiddenError("Only accounts (managers) can record payments.");
    const on = input.on ?? this.clock.today();
    this.payments.checkDate(on);
    await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from orders where id = ${orderId}::uuid for update`;
      const o = await this.orders.load(user, orderId, tx);
      if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
      await tx.$queryRaw`select id from parties where id = ${o.customerId}::uuid for update`;
      const amountMinor = toMinor(input.amount);
      const pos = settledOf(o, o.allocations, await this.payments.fx());
      const balance = (await creditOf(tx, o.customerId))[o.currency] ?? 0;
      if (amountMinor > balance) throw new DomainError(`The customer has ${formatMinor(balance, o.currency)} of credit.`);
      if (amountMinor > pos.dueMinor) throw new DomainError(`That is more than is still due (${formatMinor(pos.dueMinor, o.currency)}).`);
      await fromCredit(tx, {
        partyId: o.customerId,
        currency: o.currency,
        amountMinor,
        target: "order",
        orderId,
        kind: pos.depositOutstandingMinor > 0 ? "deposit" : "balance",
        on,
        recordedById: user.id,
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: "payment_credit",
        entityType: "order",
        entityId: orderId,
        summary: `${o.refNo}: paid ${formatMinor(amountMinor, o.currency)} from the customer's credit`,
      });
      await this.ledger.post(tx, [{ type: "order_all", id: orderId }], { userId: user.id });
    });
    return this.payments.forOrder(user, orderId);
  }

  /** Pays the customer's credit back (from an account, on a day). */
  async refundCredit(user: SessionUser, customerId: string, input: CreditRefundInput) {
    if (!can(user, "payments.record")) throw new ForbiddenError("Only accounts (managers) can record payments.");
    this.payments.checkDate(input.on);
    const customer = await this.prisma.db.party.findFirst({ where: { ...isCustomer, id: customerId } });
    if (!customer) throw new NotFoundError("Customer");
    const cashBook = await this.limits.allows("cash_book");
    await this.prisma.tx(async (tx) => {
      await this.refundIn(
        tx,
        user,
        customerId,
        toMinor(input.amount),
        input.currency,
        input.on,
        await checkAccount(tx, input.accountId, input.currency, null, cashBook),
        input.note,
        null,
      );
    });
    return this.payments.creditView(user, customerId);
  }

  /** Money out paying the credit back (inside the caller's transaction), after checking the credit covers it. */
  async refundIn(
    tx: Tx,
    user: SessionUser,
    customerId: string,
    amountMinor: Minor,
    currency: string,
    on: ISODate,
    accountId: string | null,
    note: string | null,
    orderId: string | null,
    prefer: string[] = [],
  ) {
    await tx.$queryRaw`select id from parties where id = ${customerId}::uuid for update`;
    const id = await refund(tx, {
      partyId: customerId,
      currency,
      amountMinor,
      accountId,
      on,
      note,
      recordedById: user.id,
      prefer,
      orderId,
    });
    await this.ledger.post(tx, [{ type: "movement", id }], { userId: user.id });
    await this.audit.record(tx, {
      userId: user.id,
      action: "credit_refund",
      entityType: orderId ? "order" : "customer",
      entityId: orderId ?? customerId,
      summary: `Refunded ${formatMinor(amountMinor, currency)} of the customer's credit`,
    });
  }

  /** A refund recorded by mistake (managers): it stays listed, crossed out, and the credit is back. */
  async voidCredit(user: SessionUser, id: string, reason: string) {
    if (!can(user, "orders.manage")) throw new ForbiddenError("Only a manager can remove a refund.");
    const m = await this.prisma.db.moneyMovement.findUnique({ where: { id } });
    if (!m || m.direction !== "out" || m.partyRole !== "customer") {
      if (m || (await this.prisma.db.allocation.findUnique({ where: { id } })))
        throw new DomainError("Only a refund is removed here; remove the payment or the transfer it belongs to.");
      throw new NotFoundError("Credit entry");
    }
    if (m.voidedAt) throw new DomainError("This entry was already removed.");
    await this.prisma.tx(async (tx) => {
      await voidMovement(tx, id, reason);
      await this.audit.record(tx, {
        userId: user.id,
        action: "credit_refund_void",
        entityType: "customer",
        entityId: m.partyId!,
        summary: `Removed the refund of ${formatMinor(toMinor(m.amount), m.currency)}`,
        reason,
      });
      await this.ledger.post(tx, [{ type: "movement", id }], { userId: user.id, reason });
    });
    return this.payments.creditView(user, m.partyId!);
  }
}
