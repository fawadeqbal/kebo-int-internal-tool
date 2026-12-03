import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIRST_COMPANY_ID } from "@kebo/database";
import { api, signIn, startApp } from "./app";
import { PrismaService } from "../src/database/prisma.service";
import { withOldStoredValues } from "../src/common/names/old-names";

/**
 * R3c of the rename (stored values): what the API writes is stored the new way ("supplier…"), and the database holds
 * and takes only that. Old phone apps still send and read the old values (translated on the way in and out); history's
 * saved JSON is read through a translation.
 */
describe("stored values: written the new way, and only those are stored (R3c)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sana: string;
  let manager: string;
  const tag = Date.now().toString(36);
  const db = () => prisma.company(FIRST_COMPANY_ID);

  beforeAll(async () => {
    app = await startApp();
    prisma = app.get(PrismaService);
    sana = await signIn(app, "sana@example.com");
    manager = await signIn(app, "manager@example.com", "Manager@12345");
  });
  afterAll(async () => app.close());

  it("a deal lost because no supplier can supply it: stored new, an old phone reads the old value, today's web the new", async () => {
    const me = (await api(app, sana).get("/auth/me")).body.id as string;
    const customer = (
      await api(app, sana)
        .post("/customers", { name: `Stored Co ${tag}`, country: "GH", contacts: [{ name: "Ama", email: `ama-${tag}@stored.test` }] })
        .expect(201)
    ).body;
    const make = async () =>
      (
        await api(app, sana)
          .post("/inquiries", {
            customerId: customer.id,
            category: "Machinery",
            assigneeId: me,
            items: [{ description: "Pump", quantity: 1 }],
          })
          .expect(201)
      ).body.id as string;
    const today = await make();
    const oldPhone = await make();
    // Today's web sends the new value; an old phone app the old one: both mean the same.
    await api(app, sana)
      .post(`/inquiries/${today}/stage`, { to: "lost", lostReason: "supplier_cannot_supply" })
      .set("x-names", "supplier.4")
      .expect(200);
    await api(app, sana).post(`/inquiries/${oldPhone}/stage`, { to: "lost", lostReason: "factory_cannot_supply" }).expect(200);
    const stored = await db().inquiry.findMany({ where: { id: { in: [today, oldPhone] } }, select: { lostReason: true } });
    expect(stored.map((i) => i.lostReason)).toEqual(["supplier_cannot_supply", "supplier_cannot_supply"]);
    const changes = await db().inquiryStageChange.findMany({ where: { inquiryId: today, toStage: "lost" }, select: { lostReason: true } });
    expect(changes.map((c) => c.lostReason)).toEqual(["supplier_cannot_supply"]);

    // The database no longer takes the old value (R3c).
    await expect(db().$executeRaw`update inquiries set lost_reason = 'factory_cannot_supply' where id = ${today}::uuid`).rejects.toThrow(
      /invalid input value for enum/,
    );
    // A phone app (beta.7 sends no x-names, beta.8 supplier.2) and the web of the day before get the old value.
    const asOldPhone = (await api(app, sana).get(`/inquiries/${today}`).set("user-agent", "Dart/3.9 (dart:io)").expect(200)).body;
    expect(asOldPhone.lostReason).toBe("factory_cannot_supply");
    expect((await api(app, sana).get(`/inquiries/${today}`).set("x-names", "supplier.2").expect(200)).body.lostReason).toBe(
      "factory_cannot_supply",
    );
    // Today's web, and the web of the day before (supplier.3, during a deploy), get today's value.
    for (const names of ["supplier.4", "supplier.3"]) {
      const asWeb = (await api(app, sana).get(`/inquiries/${today}`).set("x-names", names).expect(200)).body;
      expect(asWeb.lostReason).toBe("supplier_cannot_supply");
    }
    // Reports say today's reason.
    const funnel = (await api(app, manager).get("/insights/facts/funnel").query({ period: "all" }).set("x-names", "supplier.4").expect(200))
      .body as {
      lostReasons: { reason: string; count: number }[];
    };
    expect(funnel.lostReasons.filter((r) => r.reason.endsWith("_cannot_supply")).map((r) => r.reason)).toEqual(["supplier_cannot_supply"]);
  });

  it("an answer for a client from before R3 says the old values, only where they changed", () => {
    const answer = {
      claims: [
        { status: "with_supplier", bearer: "supplier" },
        { status: "open", bearer: "us" },
      ],
      files: [
        { kind: "supplier_quote", step: "supplier", section: "supplier_payments", source: "supplier_payment" },
        { kind: "photo", step: "production" },
      ],
      plan: { features: ["excel", "supplier_requests"] },
      party: { kind: "supplier" },
      rows: [{ entityType: "supplier_quote", action: "flow.supplier_order" }],
    };
    expect(withOldStoredValues(answer)).toEqual({
      claims: [
        { status: "with_factory", bearer: "factory" },
        { status: "open", bearer: "us" },
      ],
      files: [
        { kind: "factory_quote", step: "factory", section: "factory_payments", source: "factory_payment" },
        { kind: "photo", step: "production" },
      ],
      plan: { features: ["excel", "factory_requests"] },
      // A key that holds other things too is left alone.
      party: { kind: "supplier" },
      rows: [{ entityType: "factory_quote", action: "flow.factory_order" }],
    });
  });

  it("a supplier's history: classified the new way, found by today's kind and by the old", async () => {
    const supplier = (
      await api(app, sana)
        .post("/suppliers", { name: `Stored Works ${tag}`, address: "Jinan" })
        .expect(201)
    ).body;
    const rows = await db().auditLog.findMany({ where: { entityId: supplier.id }, select: { entityType: true } });
    expect(rows.map((r) => r.entityType)).toEqual(["supplier"]);
    for (const type of ["supplier", "factory"]) {
      const h = (await api(app, sana).get(`/history?type=${type}&id=${supplier.id}`).expect(200)).body as {
        entityType: string;
        summary: string;
      }[];
      expect(h.map((r) => r.entityType)).toEqual(["supplier"]);
    }
  });

  it("a supplier's ledger: its account is supplier:<id>, and an address from before R3 (factory) finds the same", async () => {
    const [row] = await prisma.platform.$queryRaw<{ id: string }[]>`
      select split_part(account, ':', 2) as id from ledger_entries where company_id = ${FIRST_COMPANY_ID}::uuid and account like 'supplier:%' group by 1 order by count(*) desc limit 1`;
    expect(row, "the demo data has a supplier with ledger rows").toBeDefined();
    const before = (await api(app, manager).get(`/ledger/parties/supplier/${row!.id}`).query({ from: "2000-01-01" }).expect(200)).body;
    expect(before.rows.length).toBeGreaterThan(0);
    expect(
      (await api(app, manager).get(`/ledger/parties/factory/${row!.id}`).query({ from: "2000-01-01" }).expect(200)).body.rows,
    ).toHaveLength(before.rows.length);
    const entries = async (account: string) =>
      (await api(app, manager).get("/ledger/entries").query({ account, from: "2000-01-01", pageSize: 100 }).expect(200)).body.total as number;
    const total = await entries(`supplier:${row!.id}`);
    expect(total).toBeGreaterThan(0);
    expect(await entries(`factory:${row!.id}`)).toBe(total);
    const [stored] = await prisma.platform.$queryRaw<{ n: number }[]>`select count(*)::int as n from ledger_entries where account like 'factory:%'`;
    expect(stored!.n).toBe(0);
  });
});
