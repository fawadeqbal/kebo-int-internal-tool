import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import known from "./guards.known.json";

/**
 * Habits the design rules and the engineering standards ask us to drop (review 27 Nov 2026), counted in the
 * source. Today's counts are in guards.known.json and may only go down, as with the API's module boundaries:
 * a change that adds one fails here and is told what to use instead; a change that removes some lowers the
 * number in the same change, so the next one cannot bring them back.
 */
const SRC = resolve(process.cwd(), "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = walk(SRC)
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => ({ name: relative(SRC, f), source: readFileSync(f, "utf8") }));

interface Guard {
  /** What is counted, as the failure says it. */
  what: string;
  /** What to write instead. */
  use: string;
  /** How many of them one file holds. */
  count: (file: { name: string; source: string }) => number;
}

const times = (pattern: RegExp) => (file: { source: string }) => file.source.match(pattern)?.length ?? 0;

/** A page, a layout or a component (shared, or a feature's): it draws, and asks the API through a data file, not by itself. */
const draws = (name: string) =>
  name.startsWith("components/") ||
  /^features\/[^/]+\/(components|sections)\//.test(name) ||
  /^features\/.+\.tsx$/.test(name) ||
  /^app\/.*\/(page|layout)\.tsx$/.test(name);

const GUARDS: Record<keyof typeof known.counts, Guard> = {
  rawButton: {
    what: "hand-written <button>",
    use: "Button or ButtonLink from @kebo/ui",
    count: times(/<button\b/g),
  },
  rawTable: {
    what: "hand-written <table>",
    use: "ListTable (components/lists), or Table from @kebo/ui",
    count: times(/<table\b/g),
  },
  pixelText: {
    what: "text size in pixels or rem",
    use: "a size of the type scale (text-2xs … text-2xl, packages/ui theme.css)",
    count: times(/\btext-\[[0-9.]+(?:px|rem)\]/g),
  },
  hiddenFailure: {
    what: "failure dropped without its error (.catch(() => …))",
    use: "part() for a read the person relies on (the page says Could not load), optional() for a page's main read (lib/part.ts), or ignore, bestEffort or bodyOf (lib/quiet.ts) for a step whose failure changes nothing, each naming why",
    // Every catch that does not look at its error, whatever it puts in its place (null, [], {}, "", a default).
    count: times(/\.catch\(\(\) =>/g),
  },
  handWiredWindow: {
    what: 'window wired by hand (role="dialog")',
    use: "SidePanel, Modal or BottomSheet (components/common): they keep Tab inside and give the focus back",
    // (An attribute in the markup, not the same words in a selector: '[role="dialog"]'.)
    count: times(/(?<!\[)role="(?:dialog|alertdialog)"/g),
  },
  handDate: {
    what: "date worked out by hand (.setUTCMonth, .setMonth, Date.UTC)",
    use: "addDays, addMonths, monthStart, monthEnd, monthOf, lastMonths or monthsBetween from @kebo/utils: each rule is written once, and tested for month ends and leap years (a new rule about dates goes there too)",
    count: times(/\.set(?:UTC)?Month\(|\bDate\.UTC\(/g),
  },
  apiOutsideData: {
    what: "page, layout or component that calls the API client itself",
    use: "a data file of its feature (features/orders/data.ts, features/deals/data.ts…), so each read is written once",
    count: (file) => (draws(file.name) && /from "(?:@\/|(?:\.\.?\/)+)lib\/api"/.test(file.source) ? 1 : 0),
  },
};

const LONG = 1000;

describe("guards: the counts only go down", () => {
  for (const [key, guard] of Object.entries(GUARDS) as [keyof typeof known.counts, Guard][]) {
    const per = files.map((f) => ({ name: f.name, n: guard.count(f) })).filter((f) => f.n > 0);
    const now = per.reduce((sum, f) => sum + f.n, 0);
    const most = per
      .sort((a, b) => b.n - a.n)
      .slice(0, 5)
      .map((f) => `${f.name} ×${f.n}`)
      .join(", ");

    it(`adds no ${guard.what}`, () => {
      expect(now, `${now} now, ${known.counts[key]} allowed. Use ${guard.use}. Most are in: ${most}`).toBeLessThanOrEqual(
        known.counts[key],
      );
    });

    it(`keeps the count true: ${key}`, () => {
      expect(now, `Fewer than before: set "${key}" to ${now} in test/guards.known.json`).toBeGreaterThanOrEqual(known.counts[key]);
    });
  }

  const long = files
    .filter((f) => f.source.split("\n").length > LONG)
    .map((f) => f.name)
    .sort();

  it(`adds no file of more than ${LONG} lines`, () => {
    expect(
      long.filter((f) => !known.longFiles.includes(f)),
      "Split it by what each part does (a component draws one thing; its data and its rules live beside it)",
    ).toEqual([]);
  });

  it("keeps the long files true: a file that got shorter is taken off the list", () => {
    expect(known.longFiles.filter((f) => !long.includes(f))).toEqual([]);
  });
});

describe("guards: shared code stays shared", () => {
  // What more than one area uses lives in components/ and lib/, so it never reaches into one area's folder or into
  // a route's; an area's code (features/) never reaches into a route's folder either (routes import them, not back).
  // lib/titles and lib/exports gather every area's records and sheets, so they read the areas' data on purpose.
  const reach = (into: string) => new RegExp(`(?:from\\s*|import\\s*\\(?\\s*)["'\`](?:@\\/|(?:\\.\\.\\/)+)${into}\\/`);
  const GATHERS_AREAS = ["lib/titles.ts", "lib/exports.ts"];
  const shared = files.filter((f) => /^(components|lib)\//.test(f.name));

  it("components/ and lib/ import nothing from features/", () => {
    expect(
      shared.filter((f) => reach("features").test(f.source) && !GATHERS_AREAS.includes(f.name)).map((f) => f.name),
      "Move the piece both areas use into components/ (or lib/), or the shared file into the area",
    ).toEqual([]);
  });

  it("components/, lib/ and features/ import nothing from a route's folder (app/)", () => {
    expect(
      files.filter((f) => /^(components|lib|features)\//.test(f.name) && reach("app").test(f.source)).map((f) => f.name),
      "Move what the route shares (its actions, its types) into the area's folder or lib/",
    ).toEqual([]);
  });

  // A route's area is the first folder under app/ (or app/(app)/), except where an area's pages sit under another
  // name; files at those roots (the layouts) belong to no area.
  const ROUTE_AREAS: [RegExp, string][] = [
    [/^app\/(?:\(app\)\/finance|print)\/ledger\//, "ledger"],
    [/^app\/\(app\)\/(?:payments|finance|@window\/\(\.\)payments)\//, "money"],
    [/^app\/\(app\)\/inquiries\//, "deals"],
    [/^app\/\(app\)\/operations\/purchase-orders\//, "orders"],
    [/^app\/(?:site|sign-up|request-a-demo)\//, "site"],
  ];
  const areaOf = (name: string) =>
    ROUTE_AREAS.find(([where]) => where.test(name))?.[1] ?? /^app\/(?:\(app\)\/)?([^/()]+)\//.exec(name)?.[1];
  /** Where each import of a file points, from src/ (aliases and relative paths alike). */
  const targets = (f: { name: string; source: string }) =>
    [...f.source.matchAll(/(?:from\s*|import\s*\(?\s*)["'`]((?:@\/|\.\.?\/)[^"'`]+)["'`]/g)].map((m) =>
      m[1]!.startsWith("@/") ? m[1]!.slice(2) : join(dirname(f.name), m[1]!).replace(/\\/g, "/"),
    );

  it("a route imports from features/ only its own area's folder", () => {
    const crossing = files.flatMap((f) => {
      if (!f.name.startsWith("app/")) return [];
      const area = areaOf(f.name);
      return targets(f).flatMap((to) => {
        const other = /^features\/([^/]+)\//.exec(to)?.[1];
        return other && other !== area ? [`${f.name} → ${to}`] : [];
      });
    });
    expect(crossing, "Move what both areas use into components/ or lib/, or name the route's area in ROUTE_AREAS").toEqual([]);
  });

  it("a route imports nothing from another area's routes (what two areas' pages use is shared)", () => {
    const crossing = files.flatMap((f) => {
      const area = areaOf(f.name);
      if (!area) return [];
      return targets(f).flatMap((to) => {
        const other = to.startsWith("app/") ? areaOf(to) : undefined;
        return other && other !== area ? [`${f.name} → ${to}`] : [];
      });
    });
    expect(crossing, "Move what both areas' pages use into components/, lib/ or the area's features/ folder").toEqual([]);
  });

  it("an area imports nothing from another area (what two areas use is shared)", () => {
    const crossing = files.flatMap((f) => {
      const area = /^features\/([^/]+)\//.exec(f.name)?.[1];
      if (!area) return [];
      // By alias (@/features/x/…) or by a relative path that climbs into another area (../../x/…, ../features/x/…).
      const byAlias = [...f.source.matchAll(/(?:from\s*|import\s*\(?\s*)["'`]@\/features\/([^/"'`]+)\//g)].map((m) => m[1]);
      const byPath = [...f.source.matchAll(/(?:from\s*|import\s*\(?\s*)["'`]((?:\.\.\/)+[^"'`]+)["'`]/g)].flatMap((m) => {
        const to = /^features\/([^/]+)\//.exec(join(dirname(f.name), m[1]!).replace(/\\/g, "/"))?.[1];
        return to ? [to] : [];
      });
      const others = [...byAlias, ...byPath];
      return others.filter((o) => o !== area).map((o) => `${f.name} → features/${o}`);
    });
    expect(crossing, "Move what both areas use into components/ or lib/").toEqual([]);
  });
});
