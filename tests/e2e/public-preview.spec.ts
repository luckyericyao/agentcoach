import { readFile } from "node:fs/promises";
import { execFile, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { industries } from "../../src/lib/industries-data";
import { publicSiteOrigin } from "../../src/lib/public-site";
import type { RecipeWorkedExample } from "../../src/lib/recipe-examples";
import { createRecipeMarkdown } from "../../src/lib/recipe-markdown";
import { agentRecipes } from "../../src/lib/recipes-data";
import { recipeShareImagePath } from "../../src/lib/recipe-share-image";
import { createRecipeSample, recipeSampleFilename } from "../../src/lib/recipe-sample";
import { fixtureReleaseRevision } from "../fixtures/release-revision";

const recipe = "biotech-bd-meeting-prep-agent";

test("the release check requires the exact deployed revision", async ({ request, baseURL }) => {
  const check = (sha: string, ...flags: string[]) => spawnSync(process.execPath, ["scripts/check-release.mjs", baseURL!, sha, ...flags], {
    encoding: "utf8", timeout: 15_000,
  });
  const matching = check(fixtureReleaseRevision);
  expect(matching.status).toBe(0);
  expect(matching.stdout).toContain(`PASS /recipes: HTTP 200, revision ${fixtureReleaseRevision}.`);
  const fullCatalog = check(fixtureReleaseRevision, "--catalog");
  expect(fullCatalog.status, fullCatalog.stderr).toBe(0);
  expect(fullCatalog.stdout.split("\n").filter((line) => line.startsWith("PASS ")))
    .toHaveLength(2 + industries.length + 4 * agentRecipes.length);
  for (const { slug } of industries) {
    expect(fullCatalog.stdout).toContain(`PASS /industries/${slug}: HTTP 200, revision ${fixtureReleaseRevision}.`);
  }
  for (const sample of agentRecipes.map(createRecipeSample)) {
    expect(fullCatalog.stdout).toContain(`PASS ${sample.sourcePath}: HTTP 200, revision ${fixtureReleaseRevision}.`);
  }
  const mismatching = check("f".repeat(40));
  expect(mismatching.status).toBe(1);
  expect(mismatching.stderr).toContain("FAIL /recipes: HTTP 200");
  for (const path of ["/login", "/account"]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.headers()["x-agentcoach-revision"], path).toBeUndefined();
  }
});

test("the release check rejects public header, preview, and attachment regressions", async ({ baseURL }) => {
  const [nonPng, wrongSize, truncated, oversized, indexedImage] = agentRecipes.map(({ slug }) => recipeShareImagePath(slug));
  const untaggedSample = `/recipes/samples/${agentRecipes[0].slug}`;
  const cookie = "fixture-session=not-a-real-session";
  const stalePreview = createRecipeSample(agentRecipes[0]).sourcePath;
  const staleRevision = "f".repeat(40);
  const missingExample = "/recipes/samples/biotech-bd-meeting-prep-agent";
  const changedExample = "/recipes/samples/enterprise-workflow-architect-agent";
  const unexpectedExample = "/recipes/samples/finance-earnings-call-analyst";
  let variant: "headers-and-images" | "stale-preview" | "worked-examples" = "headers-and-images";
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(baseURL!);
      const requested = new URL(request.url ?? "/", url);
      url.pathname = requested.pathname;
      url.search = requested.search;
      const upstream = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(3000) });
      for (const header of ["content-type", "content-disposition", "x-agentcoach-revision", "x-robots-tag"]) {
        const value = upstream.headers.get(header);
        if (value) response.setHeader(header, value);
      }
      let body = Buffer.from(await upstream.arrayBuffer());
      if (variant === "stale-preview") {
        if (`${url.pathname}${url.search}` === stalePreview) response.setHeader("x-agentcoach-revision", staleRevision);
        response.writeHead(upstream.status).end(body);
        return;
      }
      if (variant === "worked-examples") {
        if ([missingExample, changedExample, unexpectedExample].includes(url.pathname)) {
          const sample = JSON.parse(body.toString("utf8"));
          if (url.pathname === missingExample) delete sample.workedExample;
          if (url.pathname === changedExample) sample.workedExample.output.handoff = "Incorrect approval.";
          if (url.pathname === unexpectedExample) sample.workedExample = { kind: "synthetic", title: "Unpublished example" };
          body = Buffer.from(JSON.stringify(sample));
        }
        if ([missingExample, changedExample, unexpectedExample].some((path) => `${path}/brief` === url.pathname)) {
          let text = body.toString("utf8");
          if (url.pathname === `${missingExample}/brief`) text = text.split("\n## Worked example (synthetic data)")[0];
          if (url.pathname === `${changedExample}/brief`) text = text.replace(/(### Human review\n\n)[^\n]+/, "$1Incorrect approval.");
          if (url.pathname === `${unexpectedExample}/brief`) text += "\n## Worked example (synthetic data)\n\n### Unpublished example\n";
          body = Buffer.from(text);
        }
        response.writeHead(upstream.status).end(body);
        return;
      }
      if (url.pathname === "/") response.setHeader("content-type", "application/json");
      if (url.pathname === "/recipes" && !url.search) response.setHeader("set-cookie", cookie);
      if (url.pathname === untaggedSample) response.removeHeader("x-robots-tag");
      if (url.pathname === indexedImage) response.setHeader("x-robots-tag", "index");
      if (url.pathname === nonPng) body = Buffer.from("Not a PNG");
      if (url.pathname === wrongSize) body.writeUInt32BE(1199, 16);
      if (url.pathname === truncated) body = body.subarray(0, -12);
      if (url.pathname === oversized) body = Buffer.alloc(200_001);
      response.writeHead(upstream.status).end(body);
    } catch {
      response.writeHead(502).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing local verification address");
    const check = () => promisify(execFile)(process.execPath, ["scripts/check-release.mjs", `http://127.0.0.1:${address.port}`,
      fixtureReleaseRevision, "--catalog"], { encoding: "utf8", timeout: 15_000 }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
    );
    const result = await check();
    expect(result.code).toBe(1);
    const failures = result.stderr.split("\n").filter((line: string) => line.startsWith("FAIL "));
    expect(failures).toEqual([
      "FAIL /: expected Content-Type text/html.",
      "FAIL /recipes: unexpected Set-Cookie on a public response.",
      `FAIL ${untaggedSample}: expected X-Robots-Tag to include noindex.`,
      ...[nonPng, wrongSize, truncated].map((path) => `FAIL ${path}: expected a 1200x630 PNG with a complete envelope.`),
      `FAIL ${oversized}: share image exceeds 200000 bytes.`,
      `FAIL ${indexedImage}: expected X-Robots-Tag to include noindex.`,
    ]);
    expect(result.stdout + result.stderr).not.toContain(cookie);
    expect(result.stdout.split("\n").filter((line: string) => line.startsWith("PASS ")))
      .toHaveLength(2 + industries.length + 4 * agentRecipes.length - failures.length);

    variant = "stale-preview";
    const staleResult = await check();
    expect(staleResult.code).toBe(1);
    expect(staleResult.stdout).toContain(`PASS /recipes: HTTP 200, revision ${fixtureReleaseRevision}.`);
    expect(staleResult.stderr.split("\n").filter((line: string) => line.startsWith("FAIL "))).toEqual([
      `FAIL ${stalePreview}: HTTP 200, expected ${fixtureReleaseRevision}, revision ${staleRevision}.`,
    ]);

    variant = "worked-examples";
    const workedResult = await check();
    expect(workedResult.code).toBe(1);
    expect(workedResult.stderr.split("\n").filter((line: string) => line.startsWith("FAIL "))).toEqual(
      [missingExample, unexpectedExample, changedExample].flatMap((path) => [path, `${path}/brief`])
        .map((path) => `FAIL ${path}: attachment does not match the published worked example.`),
    );
    expect(workedResult.stdout + workedResult.stderr).not.toContain("Incorrect approval.");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("public sample URLs return only the published JSON attachments", async ({ request }) => {
  for (const recipe of agentRecipes) {
    const response = await request.get(`/recipes/samples/${recipe.slug}?q=not-part-of-the-export`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(response.headers()["content-disposition"]).toBe(`attachment; filename="${recipeSampleFilename(recipe)}"`);
    expect(response.headers()["x-robots-tag"]).toBe("noindex");
    expect(response.headers()["set-cookie"]).toBeUndefined();
    expect(await response.json()).toEqual(createRecipeSample(recipe));
  }
  expect((await request.get("/recipes/samples/unknown-sample")).status()).toBe(404);
});

test("review briefs are public Markdown attachments that only contain catalog data", async ({ request }) => {
  for (const recipe of agentRecipes) {
    const response = await request.get(`/recipes/samples/${recipe.slug}/brief?q=not-part-of-the-export`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("text/markdown; charset=utf-8");
    expect(response.headers()["content-disposition"]).toBe(`attachment; filename="${recipeSampleFilename(recipe, "markdown")}"`);
    expect(response.headers()["x-robots-tag"]).toBe("noindex");
    expect(response.headers()["set-cookie"]).toBeUndefined();
    expect(await response.text()).toBe(createRecipeMarkdown(recipe));
  }
  expect((await request.get("/recipes/samples/unknown-sample/brief")).status()).toBe(404);
});

async function expectPainted(target: Locator) {
  await expect(target).toBeVisible();
  expect(await target.evaluate((element) => {
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      if (getComputedStyle(ancestor).opacity === "0") return false;
    }
    return true;
  })).toBe(true);
}

test("public preview exposes the catalog and no personal-data forms", async ({ page }, testInfo) => {
  for (const path of ["/", "/become-a-client", `/become-a-client?recipe=${recipe}`, "/become-a-coach", "/login", "/account"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("form, input[type=email], textarea")).toHaveCount(0);
    await expect(page.locator('a[href="/login"], a[href="/account"]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path).toBe(true);
  }
  await expect(page.getByRole("heading", { name: "Sign-in is not open yet." })).toBeVisible();

  await page.goto("/");
  const library = page.locator("#waitlist");
  await expect(library.getByText("Early access requests are not open yet.", { exact: false })).toBeAttached();
  await library.getByRole("link", { name: "Explore Recipes", exact: true }).click();
  await expect(page).toHaveURL(/\/recipes$/);
  await page.goto(`/recipes?recipe=${recipe}`);
  const dialog = page.getByRole("dialog", { name: "Biotech BD Meeting Prep Agent" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-recipe-module]")).toHaveCount(8);
  await expect(dialog.getByRole("link", { name: "Request this workflow" })).toHaveCount(0);
  const download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Download sample JSON" }).click();
  expect((await download).suggestedFilename()).toBe(`agentcoach-${recipe}-sample-v1.json`);
  await expectReviewBriefDownload(dialog, page);
  await page.screenshot({ path: testInfo.outputPath("catalog-only.png") });
});

async function expectReviewBriefDownload(preview: Locator, page: Page) {
  const originalUrl = page.url();
  const briefLink = preview.getByRole("link", { name: "Download Markdown review brief" });
  await expect(briefLink).toHaveAttribute("href", `/recipes/samples/${recipe}/brief`);
  const downloaded = page.waitForEvent("download");
  await briefLink.press("Enter");
  const brief = await downloaded;
  expect(brief.suggestedFilename()).toBe(`agentcoach-${recipe}-sample-v1.md`);
  const markdown = await readFile((await brief.path())!, "utf8");
  expect(markdown).toContain("## Worked example (synthetic data)");
  expect(markdown).toContain("### Partnering meeting brief");
  expect(markdown).toContain("**Working hypothesis (S1, S2):**");
  expect(markdown).toContain("**Open question:**");
  expect(markdown).toBe(createRecipeMarkdown(agentRecipes.find(({ slug }) => slug === recipe)!));
  await expect(page).toHaveURL(originalUrl);
  await expect(preview).toBeVisible();
}

test("production preview rejects intake and email credential work before reaching configured fixtures", async ({ request, baseURL }) => {
  const fixture = "http://127.0.0.1:4319";
  await request.post(`${fixture}/__control`, { data: { reset: true } });
  const readState = async () => (await (await request.get(`${fixture}/__state`)).json());
  const before = await readState();
  const intake = await request.post("/api/leads", {
    data: { lead_type: "waitlist", email: "no-collection@example.test" },
  });
  expect(intake.status()).toBe(503);
  expect(await intake.json()).toMatchObject({ code: "early-access-closed" });
  expect(intake.headers()["cache-control"]).toContain("no-store");
  for (const url of ["/auth/callback?token_hash=fixture-token-hash&type=email", "/auth/callback?code=fixture-code"]) {
    const callback = await request.get(url, { maxRedirects: 0 });
    expect(callback.headers().location).toBe("/login");
    expect(callback.headers()["set-cookie"]).toBeUndefined();
  }
  const confirmation = await request.post("/auth/callback", { headers: { origin: baseURL! }, maxRedirects: 0 });
  expect(confirmation.headers().location).toBe("/login");
  expect(await readState()).toEqual(before);
});

test("keyboard focus stays clear of the recipe dialog header on a short screen", { tag: "@webkit-public" }, async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto(`/recipes?recipe=${recipe}`);
  const dialog = page.getByRole("dialog", { name: "Biotech BD Meeting Prep Agent" });
  const close = dialog.getByRole("button", { name: "Close recipe preview" });
  await expect(close).toBeFocused();
  const worked = dialog.locator("summary");
  const brief = dialog.getByRole("link", { name: "Download Markdown review brief" });
  const sample = dialog.getByRole("link", { name: "Download sample JSON" });
  const copy = dialog.getByRole("button", { name: "Copy recipe link" });
  // macOS WebKit includes links in sequential focus with Option+Tab.
  const tabModifier = browserName === "webkit" && process.platform === "darwin" ? "Alt+" : "";
  for (const [key, control] of [
    ["Shift+Tab", worked], ["Shift+Tab", brief], ["Shift+Tab", sample], ["Shift+Tab", copy],
    ["Tab", sample], ["Tab", brief], ["Tab", worked], ["Tab", close], ["Tab", copy],
  ] as const) {
    await page.keyboard.press(`${tabModifier}${key}`);
    await expect(control).toBeFocused();
    if (control === close) continue;
    expect(await control.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const dialog = element.closest("dialog")!;
      const header = dialog.querySelector("header")!.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return rect.top >= header.bottom && rect.bottom <= dialog.getBoundingClientRect().bottom && element.contains(hit);
    }), `${key}: ${await control.getAttribute("aria-label") ?? await control.textContent()}`).toBe(true);
  }
});

test("the worked meeting brief is keyboard-readable and matches the public download", async ({ page }, testInfo) => {
  await page.goto(`/recipes?recipe=${recipe}`);
  const dialog = page.getByRole("dialog", { name: "Biotech BD Meeting Prep Agent" });
  const toggle = dialog.locator("summary");
  const heading = dialog.getByRole("heading", { name: "Partnering meeting brief" });
  await expect(dialog.getByRole("button", { name: "Close recipe preview" })).toBeFocused();
  await expect(heading).toBeHidden();
  await page.keyboard.press("Shift+Tab");
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading).toBeVisible();
  await expect(dialog.getByText("Synthetic data", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Working hypothesis", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Open question", { exact: true })).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await heading.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("worked-example.png") });

  const downloadEvent = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Download sample JSON" }).click();
  const download = await downloadEvent;
  const { workedExample } = JSON.parse(await readFile((await download.path())!, "utf8")) as {
    workedExample: RecipeWorkedExample;
  };
  expect(workedExample.kind).toBe("synthetic");
  await expect(heading).toHaveText(workedExample.title);
  await expect(dialog.getByText(workedExample.scenario, { exact: true })).toBeVisible();
  for (const { excerpt } of workedExample.sources) {
    await expect(dialog.getByText(excerpt, { exact: true })).toBeVisible();
  }
  for (const { text } of workedExample.output.findings) {
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(dialog.getByText(workedExample.output.handoff, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("each industry opens its matching recipe and preserves navigation context", async ({ page }) => {
  for (const { slug, name, industrySlug } of agentRecipes) {
    const industryPath = `/industries/${industrySlug}`;
    await page.goto(industryPath);
    await page.getByRole("link", { name: "See sample recipes", exact: true }).click();
    await expect(page).toHaveURL(/#recipe-previews$/);
    const link = page.locator("#recipe-previews").getByRole("link", { name: `Preview ${name}`, exact: true });
    await link.click();
    const dialog = page.getByRole("dialog", { name, exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("[data-recipe-module]")).toHaveCount(8);
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ industry: industrySlug, recipe: slug });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(`/recipes?industry=${industrySlug}`);
    await expect(page.getByLabel("Industry", { exact: true })).toHaveValue(industrySlug);
    await page.goBack();
    await expect(page).toHaveURL(`${industryPath}#recipe-previews`);
  }
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(`public section navigation with JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
    test.use({ javaScriptEnabled });

    test("Explore focuses Industry Channels and keeps the first industry entry in view", async ({ page }, testInfo) => {
      const mobile = testInfo.project.name === "mobile";
      const paths = mobile && !javaScriptEnabled ? ["/recipes"] : ["/", "/recipes"];
      for (const path of paths) {
        await page.goto(path);
        if (mobile) await page.locator('summary[aria-label="Navigation menu"]').press("Enter");
        const nav = page.getByRole("navigation", { name: mobile ? "Mobile navigation" : "Main navigation", exact: true });
        const link = nav.getByRole("link", { name: "Explore", exact: true });
        await expect(link).toHaveAttribute("href", "/#channels");
        await link.press("Enter");
        await expect(page).toHaveURL((url) => url.pathname === "/" && url.hash === "#channels");
        const name = "A strategic map for where agent workflows will be deployed.";
        const channels = page.getByRole("region", { name, exact: true });
        await expect(channels, path).toBeFocused();
        await expect(channels, path).toHaveCSS("outline-style", "solid");
        if (mobile) await expect(nav, path).toBeHidden();
        const inView = (element: Element, minHeight?: number) => {
          const bounds = element.getBoundingClientRect();
          const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
          return bounds.top >= headerBottom && bounds.top + (minHeight ?? bounds.height) <= innerHeight;
        };
        expect(await channels.getByRole("heading", { name, exact: true }).evaluate(inView), path).toBe(true);
        await page.keyboard.press("Tab");
        const industry = channels.getByRole("link", { name: "Biotech & Pharma", exact: true });
        await expect(industry, path).toBeFocused();
        expect(await industry.evaluate(inView, 44), path).toBe(true);
      }

      if (mobile && !javaScriptEnabled) {
        for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 670 }]) {
          await page.setViewportSize(viewport);
          await page.goto("/");
          await page.locator('summary[aria-label="Navigation menu"]').press("Enter");
          const menu = page.getByRole("navigation", { name: "Mobile navigation", exact: true });
          await menu.getByRole("link", { name: "Explore", exact: true }).press("Enter");
          const channels = page.getByRole("region", { name: "A strategic map for where agent workflows will be deployed." });
          await expect(channels).toBeFocused();
          await expect(menu).toBeVisible();
          const belowMenu = (element: Element) => {
            const bounds = element.getBoundingClientRect();
            const menuBottom = document.getElementById("mobile-navigation")!.getBoundingClientRect().bottom;
            return { top: bounds.top, menuBottom, bottom: bounds.bottom, height: innerHeight };
          };
          const assertBelowMenu = ({ top, menuBottom, bottom, height }: ReturnType<typeof belowMenu>, name: string) => {
            expect(top, name).toBeGreaterThanOrEqual(menuBottom);
            expect(bottom, name).toBeLessThanOrEqual(height);
          };
          assertBelowMenu(await channels.getByRole("heading", { level: 2 }).evaluate(belowMenu), `${viewport.width}px heading`);
          await page.keyboard.press("Tab");
          const industry = channels.getByRole("link", { name: "Biotech & Pharma", exact: true });
          await expect(industry).toBeFocused();
          assertBelowMenu(await industry.evaluate(belowMenu), `${viewport.width}px industry entry`);
        }
      }
    });

    test("the Enterprise footer link focuses the section and exposes its next action", async ({ page }) => {
      for (const path of ["/", "/recipes"]) {
        await page.goto(path);
        const enterpriseLink = page.getByRole("contentinfo").getByRole("link", { name: "Enterprise", exact: true });
        await enterpriseLink.focus();
        await enterpriseLink.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL((url) => url.pathname === "/" && url.hash === "#enterprise");
        const name = "From public recipes to private enterprise agents.";
        const section = page.getByRole("region", { name, exact: true });
        const inView = (element: Element) => {
          const bounds = element.getBoundingClientRect();
          return bounds.top >= (document.querySelector("header")?.getBoundingClientRect().bottom ?? 0) && bounds.bottom <= innerHeight;
        };
        expect(await section.getByRole("heading", { name, exact: true }).evaluate(inView), path).toBe(true);
        await expect(section, path).toBeFocused();
        await expect(section, path).toHaveCSS("outline-style", "solid");
        await page.keyboard.press("Tab");
        const next = section.getByRole("link", { name: "Explore sample workflows", exact: true });
        expect(await next.evaluate(inView), path).toBe(true);
        await expect(next, path).toBeFocused();
      }
    });

    test("the Enterprise example opens a human review workflow and returns to its channel", async ({ page, isMobile }) => {
      if (isMobile) await page.setViewportSize({ width: 320, height: 670 });
      await page.goto("/#enterprise");
      const section = page.getByRole("region", { name: "From public recipes to private enterprise agents.", exact: true });
      await expect(section).toContainText("Planned capabilities, not a live deployment service.");

      await section.getByRole("link", { name: "Explore sample workflows", exact: true }).focus();
      await page.keyboard.press("Tab");
      const exampleLink = section.getByRole("link", { name: "View access review example", exact: true });
      await expect(exampleLink).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.keyboard.press("Enter");

      const name = "Enterprise Workflow Architect Agent";
      const preview = javaScriptEnabled
        ? page.getByRole("dialog", { name, exact: true })
        : page.locator("#recipe-preview").and(page.getByRole("article", { name, exact: true }));
      await expect(page).toHaveURL("/recipes?industry=enterprise-operations&recipe=enterprise-workflow-architect-agent#recipe-preview");
      await expect(preview).toBeVisible();
      if (javaScriptEnabled) {
        await expect(preview.getByRole("button", { name: "Close recipe preview" })).toBeFocused();
      } else {
        await expect(preview).toBeFocused();
      }
      await preview.locator("summary").filter({ hasText: "Worked example" }).press("Enter");
      await expect(preview.getByRole("heading", { name: "Access request review", exact: true })).toBeVisible();
      await expect(preview.getByRole("heading", { name: "Decision gates", exact: true })).toBeVisible();
      await expect(preview.getByText("Synthetic data", { exact: true })).toBeVisible();

      if (javaScriptEnabled) {
        await page.keyboard.press("Escape");
      } else {
        await preview.getByRole("link", { name: "Back to results", exact: true }).press("Enter");
      }
      await expect(page).toHaveURL((url) => url.pathname === "/recipes" && url.search === "?industry=enterprise-operations");
      await expect(page.getByLabel("Industry", { exact: true })).toHaveValue("enterprise-operations");
      await expect(preview).toBeHidden();
    });

    test("the homepage shortcut focuses the worked example results", { tag: "@webkit-public" }, async ({ page, isMobile, browserName }) => {
      if (isMobile) await page.setViewportSize({ width: 320, height: 670 });
      await page.goto("/#featured-recipes");
      const shortcut = page.locator("#featured-recipes").getByRole("link", { name: "Browse worked examples", exact: true });
      await expect(shortcut).toHaveAttribute("href", "/recipes?examples=1#recipe-results");
      expect(await shortcut.evaluate((link) => {
        const bounds = link.getBoundingClientRect();
        return bounds.height >= 44 && bounds.left >= 0 && bounds.right <= innerWidth;
      })).toBe(true);
      await shortcut.press("Enter");
      await expect(page).toHaveURL("/recipes?examples=1#recipe-results");
      const results = page.getByRole("region", { name: "Recipe results", exact: true });
      await expect(results).toBeFocused();
      await expect(results.getByRole("status")).toHaveText("3 sample recipes");
      await expect(results.getByRole("status")).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("checkbox", { name: "Worked examples only", exact: true })).toBeChecked();
      await expect(page.getByRole("article").getByText("Worked example", { exact: true })).toHaveCount(3);

      await page.keyboard.press(browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab");
      const first = page.getByRole("link", { name: "Preview Biotech BD Meeting Prep Agent", exact: true });
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
      await page.goBack();
      await expect(page).toHaveURL("/#featured-recipes");
      await expect(shortcut).toBeVisible();
    });

    test("worked examples filter survives preview and recovers without losing the industry", { tag: "@webkit-public" }, async ({ page, isMobile }) => {
      if (isMobile) await page.setViewportSize({ width: 320, height: 670 });
      await page.goto("/recipes");
      const filter = page.getByRole("checkbox", { name: "Worked examples only", exact: true });
      const results = page.getByRole("region", { name: "Recipe results", exact: true });
      const count = results.getByRole("status");
      await filter.press("Space");
      if (!javaScriptEnabled) {
        await expect(count).toHaveText("6 sample recipes");
        await page.getByRole("button", { name: "Show results", exact: true }).press("Enter");
        await expect(results).toBeFocused();
      }
      await expect(page).toHaveURL((url) => url.searchParams.get("examples") === "1");
      await expect(count).toHaveText("3 sample recipes");
      await page.reload();
      await expect(filter).toBeChecked();
      await expect(count).toHaveText("3 sample recipes");
      await expect(page.getByRole("article").getByText("Worked example", { exact: true })).toHaveCount(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      const name = "Codex Full-Stack Builder Agent";
      await page.getByRole("link", { name: `Preview ${name}`, exact: true }).press("Enter");
      const preview = javaScriptEnabled
        ? page.getByRole("dialog", { name, exact: true })
        : page.locator("#recipe-preview").and(page.getByRole("article", { name, exact: true }));
      await expect(preview).toBeVisible();
      await expect(page).toHaveURL((url) => url.searchParams.get("examples") === "1" &&
        url.searchParams.get("recipe") === "codex-full-stack-builder-agent");
      if (javaScriptEnabled) {
        await preview.getByRole("button", { name: "Close recipe preview" }).press("Enter");
      } else {
        await preview.getByRole("link", { name: "Back to results", exact: true }).press("Enter");
      }
      await expect(preview).toBeHidden();
      await expect(filter).toBeChecked();
      await expect(count).toHaveText("3 sample recipes");

      await page.goto("/recipes?industry=finance-market-research&examples=1");
      await expect(count).toHaveText("0 sample recipes");
      await page.getByRole("link", { name: "Include recipes without examples (1)", exact: true }).press("Enter");
      await expect(page).toHaveURL("/recipes?industry=finance-market-research#recipe-results");
      await expect(results).toBeFocused();
      await expect(count).toHaveText("1 sample recipe");
      await expect(filter).not.toBeChecked();
      await expect(page.getByRole("heading", { name: "Finance Earnings Call Analyst", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Reset filters", exact: true }).press("Enter");
      await expect(page).toHaveURL((url) => url.searchParams.size === 0);
      await expect(count).toHaveText("6 sample recipes");
    });

    test("the sample shortcut brings the recipe section and next Tab into view", async ({ page }) => {
      await page.goto("/industries/biotech-pharma");
      const shortcut = page.getByRole("link", { name: "See sample recipes", exact: true });
      await shortcut.focus();
      await shortcut.evaluate((element) => element.scrollIntoView({ block: "end", behavior: "instant" }));
      await page.keyboard.press("Enter");
      const samples = page.getByRole("region", { name: "Recipe previews for Biotech.", exact: true });
      const inView = (element: Element) => {
        const title = element.getBoundingClientRect();
        return title.top >= (document.querySelector("header")?.getBoundingClientRect().bottom ?? 0) && title.bottom <= innerHeight;
      };
      expect(new URL(page.url()).hash).toBe("#recipe-previews");
      expect(await samples.getByRole("heading", { level: 2 }).evaluate(inView)).toBe(true);
      await expect(samples).toBeFocused();
      await expect(samples).toHaveCSS("outline-style", "solid");
      await page.keyboard.press("Tab");
      const preview = samples.getByRole("link", { name: "Preview Biotech BD Meeting Prep Agent", exact: true });
      expect(await preview.evaluate(inView)).toBe(true);
      await expect(preview).toBeFocused();
    });

    test("the return link restores the matching channel and keyboard order", async ({ page }) => {
      await page.goto("/industries/finance-market-research");
      await page.getByRole("link", { name: "Back to industry channels", exact: true }).press("Enter");
      await expect(page).toHaveURL((url) => url.pathname === "/" && url.hash === "#industry-channel-finance-market-research");
      const main = page.getByRole("main");
      const card = main.getByRole("link", { name: "Finance & Market Research", exact: true });
      await expect(card).toBeFocused();
      const title = card.getByRole("heading", { name: "Finance & Market Research", exact: true });
      await expect(title).toBeInViewport({ ratio: 1 });
      expect(await title.evaluate((element) => element.getBoundingClientRect().top >=
        (document.querySelector("header")?.getBoundingClientRect().bottom ?? 0))).toBe(true);
      await page.keyboard.press("Tab");
      await expect(main.getByRole("link", { name: "Coding & Automation", exact: true })).toBeFocused();
    });
  });
}

test("catalog GET filters work when JavaScript is enabled but app scripts fail", async ({ page }) => {
  let blockedScripts = 0;
  await page.route("**/_next/static/**", (route) => {
    if (route.request().resourceType() !== "script") return route.continue();
    blockedScripts += 1;
    return route.abort();
  });
  await page.goto("/recipes");
  expect(blockedScripts).toBeGreaterThan(0);

  const search = page.getByRole("search", { name: "Recipe filters" });
  const results = page.getByRole("region", { name: "Recipe results" });
  await search.getByLabel("Industry", { exact: true }).selectOption("finance-market-research");
  await expect(results.getByRole("status")).toHaveText("6 sample recipes");
  const submitted = page.waitForRequest((request) => request.isNavigationRequest() &&
    new URL(request.url()).searchParams.get("industry") === "finance-market-research");
  await search.getByRole("button", { name: "Show results", exact: true }).press("Enter");
  expect((await submitted).method()).toBe("GET");
  await expect(page).toHaveURL((url) => url.hash === "#recipe-results");
  await expect(results.getByRole("status")).toHaveText("1 sample recipe");
  await expect(page.getByRole("heading", { name: "Finance Earnings Call Analyst", exact: true })).toBeVisible();
  await search.getByRole("button", { name: "Reset filters", exact: true }).click();
  await expect(page).toHaveURL((url) => !url.searchParams.size && url.hash === "#recipe-results");
  await expect(results.getByRole("status")).toHaveText("6 sample recipes");
});

test("an inline recipe already in use survives delayed hydration", async ({ page }) => {
  let resume = () => {};
  const hold = new Promise<void>((resolve) => { resume = resolve; });
  let delayedScripts = 0;
  await page.route("**/_next/static/**", async (route) => {
    if (route.request().resourceType() === "script") {
      delayedScripts += 1;
      await hold;
    }
    await route.continue();
  });

  const name = "Biotech BD Meeting Prep Agent";
  const preview = page.locator("#recipe-preview");
  const share = preview.locator("summary").filter({ hasText: "Share recipe" });
  const link = preview.getByRole("textbox", { name: "Recipe link", exact: true });
  const dialog = page.getByRole("dialog", { name, exact: true });
  try {
    await page.goto(`/recipes?recipe=${recipe}&q=meeting&industry=biotech-pharma`, { waitUntil: "commit" });
    await share.press("Enter");
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await page.keyboard.press("ControlOrMeta+A");
    expect(delayedScripts).toBeGreaterThan(0);
  } finally {
    resume();
  }

  await page.waitForLoadState("networkidle");
  await expect(link).toBeFocused({ timeout: 1500 });
  await expect(share.locator("..")).toHaveAttribute("open", "");
  const value = `${publicSiteOrigin}/recipes?recipe=${recipe}`;
  await expect(link).toHaveValue(value);
  expect(await link.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, value.length]);
  await expect(dialog).toBeHidden();

  await preview.getByRole("link", { name: "Back to results", exact: true }).press("Enter");
  await expect(page).toHaveURL((url) => url.hash === "#recipe-results" && !url.searchParams.has("recipe"));
  await expect(page.getByRole("searchbox", { name: "Search recipes" })).toHaveValue("meeting");
  await expect(page.getByLabel("Industry", { exact: true })).toHaveValue("biotech-pharma");
  await page.getByRole("link", { name: `Preview ${name}`, exact: true }).click();
  await expect(dialog).toBeVisible();
});

test("a catalog search by decision gate opens the matching worked example", async ({ page }) => {
  const name = "Enterprise Workflow Architect Agent";
  const query = "Stop before execution.";
  await page.goto("/recipes");
  await page.getByRole("searchbox", { name: "Search recipes" }).fill(query);
  await expect(page).toHaveURL((url) => url.searchParams.get("q") === query);
  const card = page.getByRole("article", { name, exact: true });
  await expect(card.getByText("Worked example", { exact: true })).toBeVisible();
  await expect(card.getByText("Access request review", { exact: true })).toBeVisible();
  await card.getByRole("link", { name: `Preview ${name}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name, exact: true });
  await dialog.locator("summary").filter({ hasText: "Worked example" }).press("Enter");
  await expect(dialog.getByText("Stop before execution", { exact: true })).toBeVisible();
});

test.describe("public first render without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("missing pages stay non-indexed 404s with working catalog and home links", async ({ page }) => {
    for (const [path, name, destination] of [
      ["/unavailable-public-page", "Browse Agent Recipes", "/recipes"],
      ["/industries/unavailable-channel", "Return home", "/"],
    ]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
      expect(response?.headers()["set-cookie"], path).toBeUndefined();
      expect(await page.locator('meta[name="robots"][content*="noindex"]').count(), path).toBeGreaterThan(0);
      const main = page.getByRole("main");
      await expectPainted(main.getByRole("heading", { name: "Page not found.", exact: true }));
      await expect(main).not.toContainText(path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path).toBe(true);
      await main.getByRole("link", { name, exact: true }).press("Enter");
      await expect(page).toHaveURL(destination);
      expect((await page.request.head(destination)).status()).toBe(200);
    }
  });

  test("the homepage, industry links and catalog are painted and navigable", async ({ page }, testInfo) => {
    await page.goto("/");
    const hero = page.locator("#hero");
    await expectPainted(hero.getByRole("heading", { level: 1 }));
    await expectPainted(hero.getByRole("link", { name: "Explore Recipes", exact: true }));
    await expectPainted(page.getByRole("link", { name: "AgentCoach home", exact: true }));
    await page.screenshot({ path: testInfo.outputPath("first-render.png") });

    const industry = page.locator('#channels a[href="/industries/biotech-pharma"]');
    await expectPainted(industry);
    await industry.locator("..").getByText("Explore industry", { exact: true }).click({ force: true });
    await expect(page).toHaveURL(/\/industries\/biotech-pharma$/);
    await expectPainted(page.getByRole("heading", { name: "Biotech BD Meeting Prep Agent", exact: true }));

    if (testInfo.project.name === "mobile") {
      const menu = page.getByRole("navigation", { name: "Mobile navigation", exact: true });
      await expect(menu).toBeHidden();
      const trigger = page.locator('summary[aria-label="Navigation menu"]');
      await trigger.focus();
      await page.keyboard.press("Enter");
      const link = menu.getByRole("link", { name: "Agent Recipes", exact: true });
      await expectPainted(link);
      await link.click();
    } else {
      await page.getByRole("navigation", { name: "Main navigation", exact: true })
        .getByRole("link", { name: "Agent Recipes", exact: true }).click();
    }
    await expect(page).toHaveURL(/\/recipes$/);
    await expectPainted(page.getByRole("heading", { name: "Biotech BD Meeting Prep Agent", exact: true }));
  });

  test("the skip link brings public content into view from the page bottom without JavaScript", async ({ page }) => {
    for (const path of ["/", "/recipes", "/industries/biotech-pharma"]) {
      await page.goto(path);
      const main = page.getByRole("main");
      await expect(page.getByRole("banner"), path).toHaveCount(1);
      await expect(page.getByRole("contentinfo"), path).toHaveCount(1);
      await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
      expect(await page.evaluate(() => scrollY), path).toBeGreaterThan(100);
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Skip to content", exact: true }), path).toBeFocused();
      await page.keyboard.press("Enter");
      expect(await page.evaluate(() => scrollY), path).toBeLessThanOrEqual(1);
      await expect(main, path).toBeFocused();
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => {
        const element = document.activeElement;
        const bounds = element?.getBoundingClientRect();
        const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
        return !!bounds && !!element?.closest("main") && bounds.top >= headerBottom && bounds.bottom <= innerHeight;
      }), path).toBe(true);
    }
  });

  test("current page is identified in server-rendered navigation", async ({ page }, testInfo) => {
    const mobile = testInfo.project.name === "mobile";
    const navigation = page.getByRole("navigation", { name: mobile ? "Mobile navigation" : "Main navigation", exact: true });
    const current = navigation.getByRole("link").and(page.locator('a[aria-current="page"]'));
    const toggle = page.locator('summary[aria-label="Navigation menu"]');
    for (const [path, label] of [
      ["/#channels", mobile ? "Home" : null],
      ["/recipes?q=workflow", "Agent Recipes"],
      ["/become-a-client", "For Clients"],
      ["/become-a-coach", "For Coaches"],
      ["/industries/biotech-pharma", null],
    ] as const) {
      await page.goto(path);
      if (mobile) await toggle.press("Enter");
      await expect(navigation.getByRole("link", { name: "Explore", exact: true })).not.toHaveAttribute("aria-current");
      if (label) {
        await expect(current).toHaveText(label);
        await expect(current).toHaveCSS("text-decoration-line", "underline");
      } else {
        await expect(current).toHaveCount(0);
      }
      await expect(navigation.getByRole("link", { name: "Login", exact: true })).toHaveCount(0);
    }
  });

  test("native search submits catalog filters and clears empty results", async ({ page }) => {
    await page.goto("/recipes");
    const search = page.getByRole("search", { name: "Recipe filters" });
    await search.getByLabel("Search recipes", { exact: true }).fill("earnings call");
    await search.getByLabel("Industry", { exact: true }).selectOption("finance-market-research");
    await search.getByLabel("Maturity", { exact: true }).selectOption("preview");
    await search.getByLabel("Featured", { exact: true }).check();
    const submission = page.waitForRequest((request) => request.isNavigationRequest() &&
      new URL(request.url()).searchParams.get("q") === "earnings call");
    await search.getByRole("button", { name: "Show results", exact: true }).click();
    expect((await submission).method()).toBe("GET");
    await expect(page.getByRole("status")).toHaveText("1 sample recipe");
    await expect(page.getByRole("heading", { name: "Finance Earnings Call Analyst", exact: true })).toBeVisible();
    await expect(search.getByLabel("Featured", { exact: true })).toBeChecked();
    await search.getByLabel("Verified", { exact: true }).check();
    await search.getByRole("button", { name: "Show results", exact: true }).click();
    await expect(page.getByRole("heading", { name: "No verified recipes available yet.", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Clear all filters", exact: true }).press("Enter");
    await expect(page).toHaveURL((url) =>
      url.pathname === "/recipes" && url.searchParams.size === 0 && url.hash === "#recipe-results");
    await expect(page.getByRole("status")).toHaveText("6 sample recipes");
    await expect(page.getByRole("region", { name: "Recipe results" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Preview Biotech BD Meeting Prep Agent", exact: true })).toBeFocused();
    await expect(search.getByRole("button", { name: "Reset filters", exact: true })).toBeDisabled();
  });

  test("empty results links recover matches while preserving the other filters", async ({ page }) => {
    await page.goto("/recipes?q=earnings&industry=biotech-pharma&featured=1");
    await expect(page.getByRole("status")).toHaveText("0 sample recipes");
    await expect(page.getByRole("link", { name: /Include non-featured samples/ })).toHaveCount(0);
    await page.getByRole("link", { name: "Any industry (1)", exact: true }).press("Enter");
    await expect(page.getByRole("status")).toHaveText("1 sample recipe");
    await expect(page.getByRole("heading", { name: "Finance Earnings Call Analyst", exact: true })).toBeVisible();
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ q: "earnings", featured: "1" });
    await page.goBack();
    await page.getByRole("link", { name: "Clear search (1)", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("1 sample recipe");
    await expect(page.getByRole("heading", { name: "Biotech BD Meeting Prep Agent", exact: true })).toBeVisible();
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ industry: "biotech-pharma", featured: "1" });
  });

  test("pasted punctuation does not hide a matching sample before JavaScript", async ({ page }) => {
    await page.goto("/recipes");
    const search = page.getByLabel("Search recipes", { exact: true });
    for (const query of ["earnings, call", "10-Q/10-K", "metric comparison table."]) {
      await search.fill(query);
      await page.getByRole("button", { name: "Show results", exact: true }).press("Enter");
      await expect(page.getByRole("status")).toHaveText("1 sample recipe");
      await expect(page.getByRole("heading", { name: "Finance Earnings Call Analyst", exact: true })).toBeVisible();
      await expect(search).toHaveValue(query);
      expect(new URL(page.url()).searchParams.get("q")).toBe(query);
    }
  });

  test("full title matches appear first on a shared search URL before JavaScript", async ({ page }) => {
    await page.goto("/recipes?q=workflow");
    const first = page.getByRole("article").first().getByRole("heading");
    await expect(first).toHaveText("Enterprise Workflow Architect Agent");
    await expect(page.getByRole("status")).toHaveText("5 sample recipes");
    const search = page.getByRole("search", { name: "Recipe filters" });
    await search.getByLabel("Featured", { exact: true }).check();
    await search.getByRole("button", { name: "Show results", exact: true }).press("Enter");
    await expect(first).toHaveText("Finance Earnings Call Analyst");
    await expect(page.getByRole("status")).toHaveText("3 sample recipes");
    expect(new URL(page.url()).searchParams.get("q")).toBe("workflow");
  });

  test("a no-script search finds a documented deliverable and retains its query", async ({ page }) => {
    const query = "ownership matrix";
    await page.goto("/recipes");
    const search = page.getByRole("search", { name: "Recipe filters" });
    await search.getByRole("searchbox", { name: "Search recipes" }).fill(query);
    await search.getByRole("button", { name: "Show results", exact: true }).press("Enter");
    await expect(page).toHaveURL((url) => url.searchParams.get("q") === query && url.hash === "#recipe-results");
    await expect(page.getByRole("status")).toHaveText("1 sample recipe");
    const name = "Enterprise Workflow Architect Agent";
    await page.getByRole("link", { name: `Preview ${name}`, exact: true }).press("Enter");
    await expect(page.getByRole("article", { name, exact: true }).locator('[data-recipe-module="output"]')).toContainText(query);
    await expect(page).toHaveURL((url) => url.searchParams.get("q") === query && url.hash === "#recipe-preview");
  });

  test("catalog cards expose example inputs and outputs without JavaScript at every layout width", async ({ page }, testInfo) => {
    for (const [width, columns] of [[320, 1], [900, 2], [1440, 3]]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/recipes");
      const cards = page.getByRole("article");
      await expect(cards).toHaveCount(agentRecipes.length);
      expect(await cards.first().evaluate((card) =>
        getComputedStyle(card.parentElement!).gridTemplateColumns.split(" ").length)).toBe(columns);
      if (width === 1440) await expect(cards.first().getByRole("heading")).toBeInViewport({ ratio: 1 });

      for (const recipe of agentRecipes) {
        const card = page.getByRole("article", { name: recipe.name, exact: true });
        await expect(card.locator("dt")).toHaveText(["Input", "Output"]);
        await expect(card.locator("dd")).toHaveText([recipe.inputExamples[0], recipe.outputExamples[0]]);
        const fits = await card.evaluate((element) => {
          const controls = Array.from(element.querySelectorAll("a"), (link) => link.getBoundingClientRect());
          const [preview, download] = controls;
          const clip = element.getBoundingClientRect();
          return element.scrollWidth <= element.clientWidth
            && Array.from(element.querySelectorAll("h2, dt, dd"), (node) =>
              node.scrollWidth <= node.clientWidth + 1).every(Boolean)
            && controls.every((control) => control.width >= 44 && control.height >= 44
              && control.left >= clip.left && control.right <= clip.right)
            && (preview.right <= download.left || preview.bottom <= download.top);
        });
        expect(fits, `${recipe.name} at ${width}px`).toBe(true);
      }
      if (width === 320) await cards.first().screenshot({ path: testInfo.outputPath("catalog-card-320.png") });
      if (width === 1440) await page.screenshot({ path: testInfo.outputPath("catalog-1440.png"), fullPage: true });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/recipes");
    await expect(page.getByRole("status")).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath("catalog-390.png") });
  });

  test("catalog cards download the matching v1 sample without leaving filtered results", async ({ page }) => {
    const match = agentRecipes.find(({ slug }) => slug === "finance-earnings-call-analyst")!;
    await page.goto("/recipes?q=earnings&featured=1");
    const originalUrl = page.url();
    const link = page.getByRole("link", { name: `Download sample JSON for ${match.name}`, exact: true });
    await expect(link).toHaveAttribute("href", `/recipes/samples/${match.slug}`);
    const downloaded = page.waitForEvent("download");
    await link.press("Enter");
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe(recipeSampleFilename(match));
    expect(JSON.parse(await readFile((await download.path())!, "utf8"))).toEqual(createRecipeSample(match));
    await expect(page).toHaveURL(originalUrl);
    await expect(page.getByRole("status")).toHaveText("1 sample recipe");
    await expect(page.locator("[data-recipe-module]")).toHaveCount(0);
  });

  test("an unavailable preview returns to filtered results without JavaScript", async ({ page }) => {
    await page.goto("/recipes?q=earnings&featured=1&recipe=retired-sample");
    const notice = page.getByRole("region", { name: "Recipe preview unavailable", exact: true });
    await expect(notice).toBeVisible();
    await expect(notice).not.toContainText("retired-sample");
    await expect(page.locator("#recipe-preview")).toHaveCount(0);
    const link = notice.getByRole("link", { name: "Go to results", exact: true });
    await expect(link).toHaveAttribute("href", "/recipes?q=earnings&featured=1#recipe-results");
    await link.press("Enter");
    await expect(page).toHaveURL((url) => url.hash === "#recipe-results" && !url.searchParams.has("recipe"));
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ q: "earnings", featured: "1" });
    await expect(page.getByRole("region", { name: "Recipe results", exact: true })).toBeFocused();
    await expect(page.getByRole("status")).toHaveText("1 sample recipe");
    await expect(notice).toHaveCount(0);
  });

  test("worked example titles are visible on matching cards without JavaScript", { tag: "@webkit-public" }, async ({ page, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 670 });
    await page.goto("/recipes");
    const cards = page.getByRole("article");
    const label = "Worked example";
    await expect(cards.getByText(label, { exact: true })).toHaveCount(3);
    const biotech = page.getByRole("article", { name: "Biotech BD Meeting Prep Agent", exact: true });
    await expect(biotech.getByText("Partnering meeting brief", { exact: true })).toBeVisible();

    const query = "Access request review";
    await page.goto(`/recipes?q=${encodeURIComponent(query)}`);
    await expect(page.getByRole("searchbox", { name: "Search recipes" })).toHaveValue(query);
    const first = cards.first();
    await expect(first).toHaveAccessibleName("Enterprise Workflow Architect Agent");
    await expect(first.getByText(label, { exact: true })).toBeVisible();
    await expect(first.getByText(query, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test("the coding review packet distinguishes unrun checks in the preview and downloads", { tag: "@webkit-public" }, async ({ page, request }) => {
    await page.setViewportSize({ width: 320, height: 670 });
    const title = "Keyboard filter review packet";
    const slug = "codex-full-stack-builder-agent";
    const recipeName = "Codex Full-Stack Builder Agent";
    await page.goto(`/recipes?industry=coding-automation&q=${encodeURIComponent(title)}`);
    const card = page.getByRole("article", { name: recipeName, exact: true });
    await expect(card.getByText(title, { exact: true })).toBeVisible();
    await card.getByRole("link", { name: `Preview ${recipeName}`, exact: true }).press("Enter");
    await expect(page).toHaveURL((url) => url.hash === "#recipe-preview" && url.searchParams.get("recipe") === slug);

    const preview = page.locator("#recipe-preview");
    await expect(preview).toBeFocused();
    await preview.locator("summary").filter({ hasText: "Worked example" }).press("Enter");
    await expect(preview.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(preview.getByRole("heading", { name: "Draft review packet", exact: true })).toBeVisible();
    await expect(preview.getByText("Synthetic data", { exact: true })).toBeVisible();

    const sampleResponse = await request.get((await preview.getByRole("link", { name: "Download sample JSON" }).getAttribute("href"))!);
    const briefResponse = await request.get((await preview.getByRole("link", { name: "Download Markdown review brief" }).getAttribute("href"))!);
    expect(sampleResponse.ok()).toBe(true);
    expect(briefResponse.ok()).toBe(true);
    const sample = await sampleResponse.json();
    expect(sample.review).toMatchObject({ status: "unverified", humanReviewRequired: true, executionAvailable: false });
    const example = sample.workedExample as RecipeWorkedExample;
    expect(example).toMatchObject({ kind: "synthetic", title });
    const brief = await briefResponse.text();
    for (const content of [example.output.summary, example.output.handoff, ...example.output.gates!.map(({ rule }) => rule)]) {
      await expect(preview.getByText(content, { exact: true })).toBeVisible();
      expect(brief).toContain(content);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test("enterprise decision gates and the human handoff match both downloads without JavaScript", async ({ page, request }) => {
    const slug = "enterprise-workflow-architect-agent";
    await page.setViewportSize({ width: 320, height: 670 });
    await page.goto(`/recipes?recipe=${slug}`);
    const preview = page.locator("#recipe-preview");
    await preview.locator("summary").filter({ hasText: "Worked example" }).press("Enter");
    await expect(preview.getByRole("heading", { name: "Access request review", exact: true })).toBeVisible();
    await expect(preview.getByText("Synthetic data", { exact: true })).toBeVisible();
    await expect(preview.getByRole("heading", { name: "Decision gates", exact: true })).toBeVisible();
    await expect(preview.getByText("Illustrative scenario. No real company, live run, or expert verification.")).toBeVisible();
    await expect(preview.locator("[data-recipe-module]")).toHaveCount(8);

    const json = preview.getByRole("link", { name: "Download sample JSON" });
    const markdown = preview.getByRole("link", { name: "Download Markdown review brief" });
    const raw = await request.get((await json.getAttribute("href"))!);
    const brief = await request.get((await markdown.getAttribute("href"))!);
    expect(raw.ok()).toBe(true);
    expect(brief.ok()).toBe(true);
    const sample = await raw.json();
    expect(sample.review).toMatchObject({ status: "unverified", humanReviewRequired: true, executionAvailable: false });
    const example = sample.workedExample as RecipeWorkedExample;
    expect(example.kind).toBe("synthetic");
    const text = await brief.text();
    expect(text).toContain("### Decision gates");
    expect(example.output.gates).toHaveLength(3);
    for (const { title, rule } of example.output.gates!) {
      await expect(preview.getByText(title, { exact: true })).toBeVisible();
      await expect(preview.getByText(rule, { exact: true })).toBeVisible();
      expect(text).toContain(`- **${title}:** ${rule}`);
    }
    await expect(preview.getByText(example.output.handoff, { exact: true })).toBeVisible();
    expect(text).toContain(example.output.handoff);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test("a shared recipe title is in the first viewport without JavaScript", { tag: "@webkit-public" }, async ({ page, isMobile }) => {
    const viewports = isMobile
      ? [{ width: 320, height: 670 }, { width: 390, height: 670 }]
      : [{ width: 1440, height: 900 }];
    const name = "Biotech BD Meeting Prep Agent";
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto(`/recipes?recipe=${recipe}`);
      const heading = page.locator("#recipe-preview").getByRole("heading", { name, exact: true });
      const inView = await heading.evaluate((element) => {
        const title = element.getBoundingClientRect();
        const header = document.querySelector("header")!.getBoundingClientRect();
        return scrollY === 0 && title.top >= header.bottom && title.bottom <= innerHeight;
      });
      expect(inView, `${viewport.width}px first viewport`).toBe(true);
      await expect(page.getByRole("search", { name: "Recipe filters" })).toBeAttached();
    }
  });

  test("native recipe links open a readable sample and return to the filtered results", async ({ page }) => {
    const name = "Biotech BD Meeting Prep Agent";
    const previewLink = page.getByRole("link", { name: `Preview ${name}`, exact: true });
    const preview = page.getByRole("article", { name, exact: true }).and(page.locator("#recipe-preview"));

    await page.goto("/recipes?q=meeting&industry=biotech-pharma&featured=1");
    await previewLink.press("Enter");
    await expect(page).toHaveURL((url) => url.searchParams.get("recipe") === recipe && url.hash === "#recipe-preview");
    await expect(preview).toBeFocused();
    await page.keyboard.press("Tab");
    const back = preview.getByRole("link", { name: "Back to results", exact: true });
    await expect(back).toBeFocused();
    await expect(preview.getByRole("heading", { name, exact: true })).toBeInViewport();
    await expect(preview.locator("[data-recipe-module]")).toHaveCount(8);
    await expect(preview.getByText("Human review required", { exact: true })).toBeVisible();
    await expect(preview.getByRole("button", { name: "Copy recipe link" })).toHaveCount(0);
    const previewUrl = page.url();
    const shareField = preview.getByRole("textbox", { name: "Recipe link", exact: true });
    await expect(shareField).toBeHidden();
    await preview.locator("summary").filter({ hasText: "Share recipe" }).press("Enter");
    await page.keyboard.press("Tab");
    await expect(shareField).toBeFocused();
    await expect(shareField).toHaveAttribute("readonly", "");
    await expect(shareField).toHaveValue(`${publicSiteOrigin}/recipes?recipe=${recipe}`);
    await page.keyboard.press("ControlOrMeta+A");
    expect(await shareField.evaluate((input: HTMLInputElement) =>
      [input.selectionStart, input.selectionEnd])).toEqual([0, (await shareField.inputValue()).length]);
    await expect(page).toHaveURL(previewUrl);
    await preview.locator("summary").filter({ hasText: "Worked example" }).press("Enter");
    await expect(preview.getByRole("heading", { name: "Partnering meeting brief" })).toBeVisible();

    const downloaded = page.waitForEvent("download");
    const downloadLink = preview.getByRole("link", { name: "Download sample JSON" });
    await expect(downloadLink).toHaveAttribute("href", `/recipes/samples/${recipe}`);
    await downloadLink.click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe(`agentcoach-${recipe}-sample-v1.json`);
    expect(Object.keys(JSON.parse(await readFile((await download.path())!, "utf8")).modules)).toHaveLength(8);
    await expectReviewBriefDownload(preview, page);

    await back.press("Enter");
    await expect(page).toHaveURL((url) => url.hash === "#recipe-results" && !url.searchParams.has("recipe"));
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
      q: "meeting", industry: "biotech-pharma", featured: "1",
    });
    await expect(page.getByRole("status")).toHaveText("1 sample recipe");
    await expect(page.getByRole("region", { name: "Recipe results" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(previewLink).toBeFocused();
    await expect(preview).toHaveCount(0);

    for (const path of ["/", "/industries/biotech-pharma"]) {
      await page.goto(path);
      await previewLink.click();
      await expect(preview.getByRole("heading", { name, exact: true })).toBeInViewport();
      await expect(preview).toBeFocused();
    }
    await page.goto(`/recipes?recipe=${recipe}`);
    await expect(preview).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
