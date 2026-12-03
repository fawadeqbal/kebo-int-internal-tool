import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIRST_COMPANY_ID } from "@kebo/database";
import { startApp } from "./app";
import { PrismaService } from "../src/database/prisma.service";
import { CompaniesService } from "../src/common/company/companies.service";
import { CompanyContext } from "../src/common/company/company-context";
import { SettingsService } from "../src/modules/settings/settings.service";

/**
 * A company has two connections (COMPANY_POOL_SIZE). A read inside a transaction that went through the company's
 * client needed the other one: two saves at once, each reading the settings inside its transaction, held one
 * connection each and waited for the other until both transactions expired (CI, 28 Nov and 3 Dec: "records a
 * payment in any currency", the payment's transaction past 15 s).
 */
describe("reads inside a transaction", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("two transactions at once can each read the settings: no wait for a connection they both hold", async () => {
    const company = await app.get(CompaniesService).byId(FIRST_COMPANY_ID);
    const prisma = app.get(PrismaService);
    const settings = app.get(SettingsService);
    await CompanyContext.run(company!, async () => {
      // The settings' cache empty, as it is again every 30 seconds.
      (settings as unknown as { cache: Map<string, unknown> }).cache.clear();
      // Both transactions open (one connection each) before either reads.
      let open = 0;
      let both!: () => void;
      const bothOpen = new Promise<void>((r) => (both = r));
      const save = () =>
        prisma.tx(async (tx) => {
          await tx.$queryRaw`select 1`;
          if (++open === 2) both();
          await bothOpen;
          return (await settings.get()).sales.currency;
        });
      const started = Date.now();
      const [a, b] = await Promise.all([save(), save()]);
      expect(a).toBe(b);
      expect(Date.now() - started).toBeLessThan(5_000);
      // What was read inside is not kept: a transaction may still be undone.
      expect((settings as unknown as { cache: Map<string, unknown> }).cache.has(company!.id)).toBe(false);
    });
  }, 30_000);

  it("work still running after its transaction reads as usual, not through the closed transaction", async () => {
    const company = await app.get(CompaniesService).byId(FIRST_COMPANY_ID);
    const prisma = app.get(PrismaService);
    const settings = app.get(SettingsService);
    await CompanyContext.run(company!, async () => {
      let later: Promise<string> | null = null;
      await prisma.tx(async (tx) => {
        await tx.$queryRaw`select 1`;
        expect(prisma.openTx()).toBe(tx);
        // Started inside, read after the transaction closed.
        later = new Promise<void>((r) => setTimeout(r, 50)).then(async () => {
          (settings as unknown as { cache: Map<string, unknown> }).cache.clear();
          return (await settings.get()).sales.currency;
        });
      });
      expect(prisma.openTx()).toBeUndefined();
      expect(await later!).toBeTruthy();
    });
  });
});
