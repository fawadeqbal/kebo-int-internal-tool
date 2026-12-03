import { expect, test, type Page } from "@playwright/test";
import { watchErrors } from "./check";
import { newOrder } from "./orders";

/**
 * Share on a phone (Fawad, 3 Dec): the PDF was made and downloaded out of sight, then the share sheet just appeared,
 * or did not. Now a window shows it being made, then downloaded, then the phone's share sheet opens with the file.
 * The phone's share sheet is stood in for here: what it is given is kept to look at.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

type Given = { names: string[]; sizes: number[]; text?: string };
const given = (page: Page) => page.evaluate(() => (window as unknown as { given: Given[] }).given);

test("on a phone Share shows the PDF being made and downloaded, then opens the share sheet with it", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  await page.addInitScript(() => {
    const w = window as unknown as { given: Given[] };
    w.given = [];
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (d: ShareData) => {
        w.given.push({ names: (d.files ?? []).map((f) => f.name), sizes: (d.files ?? []).map((f) => f.size), text: d.text });
      },
    });
  });
  const id = await newOrder(page);
  await page.goto(`/orders/${id}/papers/quotation?back=/orders/${id}/documents`);
  const share = page.getByRole("button", { name: /^Share$/ });
  await expect(share).toBeVisible();

  // The PDF is held back a moment, as on a slow day, so the window can be seen saying so.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/pdf/**", async (route) => {
    const res = await route.fetch({ timeout: 90_000 });
    await held;
    await route.fulfill({ response: res });
  });
  await share.click();
  const win = page.getByRole("dialog", { name: "Getting it ready to share", exact: true });
  await expect(win).toBeVisible();
  await expect(win.getByText("Making the PDF…")).toBeVisible();
  await expect(win.getByRole("progressbar")).toBeVisible();
  await expect(win.getByRole("button", { name: "Stop" })).toBeInViewport();
  expect(await given(page)).toEqual([]);
  release();

  // Within the tap the share sheet opens by itself; past it, the window says Ready and Share takes one more tap.
  const ready = page.getByRole("dialog", { name: "Ready to share", exact: true });
  // The PDF is made by the server's Chrome: on a busy runner that takes longer than an expect's usual 15 seconds.
  await expect.poll(async () => (await given(page)).length || (await ready.isVisible()) || false, { timeout: 90_000 }).toBeTruthy();
  if (!(await given(page)).length) await ready.getByRole("button", { name: /Share/ }).click();
  await expect.poll(async () => (await given(page)).length, { timeout: 30_000 }).toBe(1);
  const [sheet] = await given(page);
  expect(sheet!.names).toHaveLength(1);
  expect(sheet!.names[0]).toMatch(/\.pdf$/);
  expect(sheet!.sizes[0]).toBeGreaterThan(1000);
  await expect(page.getByRole("dialog", { name: /^(Getting it ready to share|Ready to share|Opening the share sheet…)$/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});
