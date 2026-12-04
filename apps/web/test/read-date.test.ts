import { describe, expect, it, vi } from "vitest";

// A date typed into an order line's cell (received on, delivered on…): the forms people type, and the days that do
// not exist. Worked out with @kebo/utils (isISODate, addDays), not by hand.
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

const { readDate } = await import("@/features/orders/components/order-lines");

describe("readDate", () => {
  it("reads the usual ways of writing a day", () => {
    expect(readDate("2026-11-02", "2026-12-04")).toBe("2026-11-02");
    expect(readDate("2026-1-2", "2026-12-04")).toBe("2026-01-02");
    expect(readDate("2 Nov 2026", "2026-12-04")).toBe("2026-11-02");
    expect(readDate("2 november, 2026", "2026-12-04")).toBe("2026-11-02");
    expect(readDate("02/11/2026", "2026-12-04")).toBe("2026-11-02");
    expect(readDate("02.11.26", "2026-12-04")).toBe("2026-11-02");
  });

  it("today, yesterday (across a month and a year end), and empty to clear", () => {
    expect(readDate("today", "2026-12-04")).toBe("2026-12-04");
    expect(readDate("yesterday", "2026-03-01")).toBe("2026-02-28");
    expect(readDate("yesterday", "2028-03-01")).toBe("2028-02-29");
    expect(readDate("yesterday", "2027-01-01")).toBe("2026-12-31");
    expect(readDate("  ", "2026-12-04")).toBeNull();
  });

  it("refuses a day that does not exist, or words it cannot read", () => {
    expect(readDate("2026-02-30", "2026-12-04")).toBeUndefined();
    expect(readDate("31/04/2026", "2026-12-04")).toBeUndefined();
    expect(readDate("29 feb 2026", "2026-12-04")).toBeUndefined();
    expect(readDate("29 feb 2028", "2026-12-04")).toBe("2028-02-29");
    expect(readDate("2026-13-01", "2026-12-04")).toBeUndefined();
    expect(readDate("soon", "2026-12-04")).toBeUndefined();
    expect(readDate("02/11/0026", "2026-12-04")).toBeUndefined();
    expect(readDate("0026-11-02", "2026-12-04")).toBeUndefined();
  });
});
