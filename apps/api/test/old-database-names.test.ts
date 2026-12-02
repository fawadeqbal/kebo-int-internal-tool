import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIRST_COMPANY_ID } from "@kebo/database";
import { startApp } from "./app";
import { PrismaService } from "../src/database/prisma.service";

/**
 * Rename R2a (migration 20270126000000_supplier_names): the database says "supplier", and the version before keeps
 * working against it, for the moments of a deploy and for the deploy's fallback. Until R2b drops them: a view under
 * each old table name (with the old column names, under the tables' row-level security), a shadow column under each
 * old column name on the tables that keep their names (kept the same both ways), and the old type name. Everything
 * here runs on a company's own connection, as the API does.
 */
describe("the version before, on the renamed database", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const db = () => prisma.company(FIRST_COMPANY_ID);
  const tag = Date.now().toString(36);
  const one = async <T>(sql: string, ...values: unknown[]) => (await db().$queryRawUnsafe<T[]>(sql, ...values))[0]!;

  beforeAll(async () => {
    app = await startApp();
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await app?.close();
  });

  it("reads each renamed table under its old name, with its old column names", async () => {
    const tables: [old: string, now: string, key: string, oldCol: string, newCol: string][] = [
      ["factory_quotes", "supplier_quotes", "id", "factory_id", "supplier_id"],
      ["factory_quote_lines", "supplier_quote_lines", "id", "factory_quote_id", "supplier_quote_id"],
      ["factory_requests", "supplier_requests", "id", "factory_id", "supplier_id"],
      ["order_factories", "order_suppliers", "id", "factory_id", "supplier_id"],
      ["factory_order_facts", "supplier_order_facts", "order_id", "factory_id", "supplier_id"],
    ];
    for (const [old, now, key, oldCol, newCol] of tables) {
      const before = await db().$queryRawUnsafe<{ k: string; p: string }[]>(
        `select ${key}::text as k, ${oldCol}::text as p from "${old}" order by 1, 2`,
      );
      const after = await db().$queryRawUnsafe<{ k: string; p: string }[]>(
        `select ${key}::text as k, ${newCol}::text as p from "${now}" order by 1, 2`,
      );
      expect(before, old).toEqual(after);
      if (old === "factory_quotes" || old === "order_factories") expect(before.length, `${old}: the demo has some`).toBeGreaterThan(0);
    }
  });

  it("writes there: a price request asked the old way is the new table's, in the old type name", async () => {
    const { inquiry } = await one<{ inquiry: string }>(`select inquiry_id::text as inquiry from supplier_quotes limit 1`);
    // Three suppliers not asked on it yet (one request per inquiry and supplier).
    const [supplier, s2, s3] = (
      await db().$queryRawUnsafe<{ id: string }[]>(
        `select p.id::text from parties p where not exists (select 1 from supplier_requests r where r.inquiry_id = $1::uuid and r.supplier_id = p.id) order by p.created_at limit 3`,
        inquiry,
      )
    ).map((r) => r.id);
    const { user } = await one<{ user: string }>(`select id::text as user from users limit 1`);
    const { id } = await one<{ id: string }>(
      `insert into factory_requests (id, inquiry_id, factory_id, status, sent_on, created_by, updated_at)
       values (gen_random_uuid(), $1::uuid, $2::uuid, 'sent'::"FactoryRequestStatus", current_date, $3::uuid, now()) returning id::text`,
      inquiry,
      supplier,
      user,
    );
    // Several at once without a status, as Prisma's createMany: each gets the default, in the new table.
    const many = await db().$queryRawUnsafe<{ id: string; status: string }[]>(
      `insert into factory_requests (id, inquiry_id, factory_id, sent_on, created_by, updated_at)
       values (gen_random_uuid(), $1::uuid, $2::uuid, current_date, $4::uuid, now()), (gen_random_uuid(), $1::uuid, $3::uuid, current_date, $4::uuid, now())
       returning id::text, status::text`,
      inquiry,
      s2,
      s3,
      user,
    );
    expect(many.map((r) => r.status)).toEqual(["sent", "sent"]);
    await db().$executeRawUnsafe(
      `delete from factory_requests where id = any($1::uuid[])`,
      many.map((r) => r.id),
    );
    try {
      expect(
        await one(`select supplier_id::text as s, status::text, company_id::text as c from supplier_requests where id = $1::uuid`, id),
      ).toEqual({
        s: supplier,
        status: "sent",
        c: FIRST_COMPANY_ID,
      });
      await db().$executeRawUnsafe(`update factory_requests set status = 'quoted'::"FactoryRequestStatus" where id = $1::uuid`, id);
      expect(await one(`select status::text from supplier_requests where id = $1::uuid`, id)).toEqual({ status: "quoted" });
    } finally {
      await db().$executeRawUnsafe(`delete from factory_requests where id = $1::uuid`, id);
    }
    expect(await db().$queryRawUnsafe(`select 1 from supplier_requests where id = $1::uuid`, id)).toEqual([]);
  });

  it("an upsert the old way (the facts writer's) lands on the new table's row", async () => {
    const row = await one<{ o: string; s: string; status: string }>(
      `select order_id::text as o, supplier_id::text as s, status from supplier_order_facts limit 1`,
    );
    const back = await one<{ o: string; s: string; status: string }>(
      // The whole row again, as the facts writer sends it: the row there is updated, no second one is made.
      `insert into factory_order_facts select * from factory_order_facts where order_id = $1::uuid and factory_id = $2::uuid
       on conflict (order_id, factory_id) do update set status = excluded.status
       returning order_id::text as o, factory_id::text as s, status`,
      row.o,
      row.s,
    );
    expect(back).toEqual(row);
    expect(
      Number(
        (
          await one<{ n: bigint }>(
            `select count(*) as n from supplier_order_facts where order_id = $1::uuid and supplier_id = $2::uuid`,
            row.o,
            row.s,
          )
        ).n,
      ),
    ).toBe(1);
  });

  it("a table that keeps its name: the old column and the new one stay the same, whichever is written", async () => {
    const line = await one<{ id: string; price: string; incl: boolean }>(
      `select id::text, supplier_unit_price::text as price, supplier_tax_included as incl from order_lines where supplier_unit_price is not null limit 1`,
    );
    const both = () =>
      one<{ old: string; now: string; oldIncl: boolean; nowIncl: boolean }>(
        `select factory_unit_price::text as old, supplier_unit_price::text as now,
                factory_tax_included as "oldIncl", supplier_tax_included as "nowIncl" from order_lines where id = $1::uuid`,
        line.id,
      );
    try {
      // The version before writes the old column: the new one follows.
      await db().$executeRawUnsafe(
        `update order_lines set factory_unit_price = factory_unit_price + 1, factory_tax_included = not factory_tax_included where id = $1::uuid`,
        line.id,
      );
      const plusOne = (Number(line.price) + 1).toFixed(2);
      expect(await both()).toEqual({ old: plusOne, now: plusOne, oldIncl: !line.incl, nowIncl: !line.incl });
      // This version writes the new one: the old one follows.
      await db().$executeRawUnsafe(
        `update order_lines set supplier_unit_price = $2::numeric, supplier_tax_included = $3 where id = $1::uuid`,
        line.id,
        line.price,
        line.incl,
      );
      expect(await both()).toEqual({ old: line.price, now: line.price, oldIncl: line.incl, nowIncl: line.incl });
    } finally {
      await db().$executeRawUnsafe(
        `update order_lines set supplier_unit_price = $2::numeric, supplier_tax_included = $3 where id = $1::uuid`,
        line.id,
        line.price,
        line.incl,
      );
    }

    // A new row, written either way.
    const { supplier } = await one<{ supplier: string }>(`select supplier_id::text as supplier from supplier_quotes limit 1`);
    const { user } = await one<{ user: string }>(`select id::text as user from users limit 1`);
    const made: string[] = [];
    try {
      for (const col of ["factory_id", "supplier_id"]) {
        const { id } = await one<{ id: string }>(
          `insert into notes (id, kind, body, author_id, ${col}) values (gen_random_uuid(), 'note', $1, $2::uuid, $3::uuid) returning id::text`,
          `old names ${tag} ${col}`,
          user,
          supplier,
        );
        made.push(id);
        expect(await one(`select factory_id::text as old, supplier_id::text as now from notes where id = $1::uuid`, id), col).toEqual({
          old: supplier,
          now: supplier,
        });
      }
    } finally {
      for (const id of made) await db().$executeRawUnsafe(`delete from notes where id = $1::uuid`, id);
    }
  });

  it("the company checks hold for the version before: its old columns and old tables point inside its company only", async () => {
    const other = await prisma.platform.company.create({ data: { slug: `r2a-${tag}`.slice(0, 30), name: `Old names ${tag}` } });
    const [{ id: theirs }] = await prisma.platform.$queryRawUnsafe<{ id: string }[]>(
      `insert into parties (id, name, updated_at, company_id) values (gen_random_uuid(), $1, now(), $2::uuid) returning id::text`,
      `Their supplier ${tag}`,
      other.id,
    );
    try {
      const line = await one<{ id: string }>(`select id::text from order_lines where supplier_id is not null limit 1`);
      await expect(
        db().$executeRawUnsafe(`update order_lines set factory_id = $2::uuid where id = $1::uuid`, line.id, theirs),
      ).rejects.toThrow(/another company/);
      const { inquiry } = await one<{ inquiry: string }>(`select inquiry_id::text as inquiry from supplier_quotes limit 1`);
      const { user } = await one<{ user: string }>(`select id::text as user from users limit 1`);
      await expect(
        db().$executeRawUnsafe(
          `insert into factory_requests (id, inquiry_id, factory_id, sent_on, created_by, updated_at)
         values (gen_random_uuid(), $1::uuid, $2::uuid, current_date, $3::uuid, now())`,
          inquiry,
          theirs,
          user,
        ),
      ).rejects.toThrow(/another company/);
      // Read through the views, the other company sees none of ours (security_invoker: the tables' row-level security).
      const seen = await prisma
        .company(other.id)
        .$queryRawUnsafe<{ n: bigint }[]>(
          `select (select count(*) from factory_quotes) + (select count(*) from order_factories) + (select count(*) from factory_order_facts) as n`,
        );
      expect(Number(seen[0]!.n)).toBe(0);
    } finally {
      await prisma.platform.$executeRawUnsafe(`delete from parties where id = $1::uuid`, theirs);
      await prisma.platform.company.delete({ where: { id: other.id } });
    }
  });
});
