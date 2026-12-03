import { test, expect, type Page, type Route } from "@playwright/test";

/**
 * Live booking embed: after status ok:true, a codcrmFormHeight postMessage
 * from the booking iframe must grow the frame so Confirm is visible.
 * Also guards that booking CTAs land on /contact#book.
 *
 * Run against a local production server:
 *   npm run build && npm run start
 *   npx playwright test --config=playwright.lead-engine.config.ts
 */

const BOOKING_IFRAME = "#book iframe[title='Book a 30-minute call']";
const MOCK_POST_SLOT_HEIGHT = 994;

const MOCK_BOOKING_HTML = `<!DOCTYPE html>
<html>
  <head><meta charset="utf-8"><title>Mock booking</title></head>
  <body style="margin:0;font-family:sans-serif;background:#fff;">
    <div id="calendar" style="padding:24px;">
      <h1 style="font-size:20px;margin:0 0 16px;">30-minute order-flow map</h1>
      <p style="margin:0 0 12px;">Pick a time</p>
      <button id="slot" type="button" style="padding:10px 16px;">9:00 AM</button>
    </div>
    <form id="details" style="display:none;padding:24px;padding-top:0;">
      <label style="display:block;margin-bottom:8px;">Name <input name="name" /></label>
      <label style="display:block;margin-bottom:8px;">Email <input name="email" type="email" /></label>
      <label style="display:block;margin-bottom:8px;">Phone <input name="phone" /></label>
      <label style="display:block;margin-bottom:12px;">Notes <textarea name="notes"></textarea></label>
      <button id="confirm" type="button" style="padding:12px 20px;font-size:16px;">
        Confirm 9:00 AM on Thu, Dec 3
      </button>
    </form>
    <script>
      function postHeight() {
        var h = Math.max(
          document.documentElement.scrollHeight,
          document.body.scrollHeight,
          200
        );
        window.parent.postMessage({ codcrmFormHeight: h }, "*");
      }
      postHeight();
      document.getElementById("slot").addEventListener("click", function () {
        document.getElementById("details").style.display = "block";
        document.body.style.minHeight = "${MOCK_POST_SLOT_HEIGHT}px";
        postHeight();
      });
    </script>
  </body>
</html>`;

async function mockLiveBooking(page: Page) {
  await page.route("**/api/codcrm-embed-status**", async (route: Route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("kind") === "booking") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true }),
      });
      return;
    }
    // Keep other embeds on their real status probe.
    await route.continue();
  });

  await page.route("**/book/codsphere/30-minute-order-flow-map**", async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body: MOCK_BOOKING_HTML,
    });
  });
}

async function assertBookingGrowsAfterSlot(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await mockLiveBooking(page);
  await page.goto("/contact#book", { waitUntil: "domcontentloaded" });

  const iframe = page.locator(BOOKING_IFRAME);
  await expect(iframe).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("#book #booking-fallback")).toHaveCount(0);

  const heightBefore = await iframe.evaluate((node) => (node as HTMLIFrameElement).getBoundingClientRect().height);
  expect(heightBefore).toBeGreaterThanOrEqual(700);
  expect(heightBefore).toBeLessThan(MOCK_POST_SLOT_HEIGHT);

  const frame = page.frameLocator(BOOKING_IFRAME);
  await frame.getByRole("button", { name: "9:00 AM" }).click();
  await expect(frame.getByRole("button", { name: /Confirm 9:00 AM/i })).toBeVisible();

  await expect
    .poll(async () => iframe.evaluate((node) => (node as HTMLIFrameElement).getBoundingClientRect().height), {
      timeout: 5_000,
    })
    .toBeGreaterThanOrEqual(MOCK_POST_SLOT_HEIGHT - 20);

  const confirmBox = await frame.getByRole("button", { name: /Confirm 9:00 AM/i }).boundingBox();
  expect(confirmBox, "Confirm must be laid out inside the grown iframe").toBeTruthy();
  expect(confirmBox!.y + confirmBox!.height).toBeLessThanOrEqual(MOCK_POST_SLOT_HEIGHT + 40);

  // Booking iframes must not force scrolling="no" (attribute absent or empty).
  const scrolling = await iframe.getAttribute("scrolling");
  expect(scrolling === null || scrolling === "" || scrolling === "auto" || scrolling === "yes").toBe(true);
}

test.describe("Live CodCRM booking embed resize", () => {
  test("grows after slot pick at 1440 so Confirm is visible", async ({ page }) => {
    test.setTimeout(60_000);
    await assertBookingGrowsAfterSlot(page, 1440, 900);
  });

  test("grows after slot pick at 390 so Confirm is visible", async ({ page }) => {
    test.setTimeout(60_000);
    await assertBookingGrowsAfterSlot(page, 390, 844);
  });

  test("/contact#book lands on the booking section below the sticky nav", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockLiveBooking(page);
    await page.goto("/contact#book", { waitUntil: "domcontentloaded" });
    const book = page.locator("#book");
    await expect(book).toBeVisible();
    // Section uses negative margin under the sticky nav; the heading must clear it.
    const heading = book.getByRole("heading", { name: /Book a 30-minute call/i });
    await expect(heading).toBeVisible();
    const top = await heading.evaluate((el) => el.getBoundingClientRect().top);
    // Sticky nav is ~88–104px on desktop; heading must clear it.
    expect(top).toBeGreaterThanOrEqual(100);
    expect(top).toBeLessThan(280);
  });
});

test.describe("Booking CTA destinations", () => {
  test("key CTAs href to /contact#book", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    const navBook = page.locator("header a[href='/contact#book'], nav a[href='/contact#book']").first();
    await expect(navBook).toHaveAttribute("href", "/contact#book");
    await expect(page.locator("a[href='/contact#book']").first()).toHaveAttribute("href", "/contact#book");

    await page.goto("/cod-crm", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("link", { name: /Request a Demo/i })).toHaveAttribute("href", "/contact#book");
    await expect(page.getByRole("link", { name: /Get a free trial or demo/i })).toHaveAttribute(
      "href",
      "/contact#book",
    );

    await page.goto("/pricing", { waitUntil: "domcontentloaded" });
    await expect(page.locator("a[href='/contact#book']").first()).toHaveAttribute("href", "/contact#book");
  });
});
