import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { industries } from "@/lib/industries-data";
import { publicSiteOrigin } from "@/lib/public-site";
import { createRecipeMarkdown } from "@/lib/recipe-markdown";
import { createRecipeSample } from "@/lib/recipe-sample";
import { agentRecipes } from "@/lib/recipes-data";

const exec = promisify(execFile);

it.each([
  { failure: "connection interruption", disconnects: 1, status: 200, wrongSha: false, attempts: 2, error: "" },
  { failure: "persistent connection interruption", disconnects: 2, status: 200, wrongSha: false, attempts: 2, error: "no HTTP response after two attempts" },
  { failure: "HTTP 503", disconnects: 0, status: 503, wrongSha: false, attempts: 1, error: "HTTP 503" },
  { failure: "wrong revision", disconnects: 0, status: 200, wrongSha: true, attempts: 1, error: `revision ${"b".repeat(40)}` },
])("checks the response contract after $failure", async ({ disconnects, status, wrongSha, attempts, error }) => {
  const revision = "a".repeat(40);
  let homeRequests = 0;
  const server = createServer((request, response) => {
    const home = request.url === "/";
    if (home && ++homeRequests <= disconnects) {
      response.destroy();
      return;
    }
    response.writeHead(home ? status : 200, {
      "Content-Type": "text/html; charset=utf-8",
      "X-AgentCoach-Revision": home && wrongSha ? "b".repeat(40) : revision,
    });
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture did not bind to TCP");
    const args = ["scripts/check-release.mjs", `http://127.0.0.1:${address.port}`, revision];
    const check = exec(process.execPath, args, { timeout: 8000 });
    if (error) {
      await expect(check).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(error) });
    } else {
      await expect(check).resolves.toMatchObject({
        stdout: expect.stringContaining(`PASS /: HTTP 200, revision ${revision}.`),
        stderr: expect.stringContaining("retrying once"),
      });
    }
    expect(homeRequests).toBe(attempts);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("fails a catalog check for mismatched pages, attachments, and public sample links", async () => {
  const revision = "a".repeat(40);
  const [biotech, finance, coding, healthcare, sales] = agentRecipes;
  const broken = `/recipes/share-image/${biotech.slug}`;
  const wrongFilename = `/recipes/samples/${biotech.slug}/brief`;
  const wrongJson = `/recipes/samples/${finance.slug}`;
  const wrongMarkdown = `/recipes/samples/${coding.slug}/brief`;
  const oversized = `/recipes/samples/${healthcare.slug}/brief`;
  const missingReview = `/recipes/samples/${sales.slug}`;
  const filteredJsonLink = `/recipes/samples/${biotech.slug}`;
  const previewBriefLink = `/recipes/samples/${finance.slug}/brief`;
  const mismatchedBriefLink = `/recipes/samples/${sales.slug}/brief`;
  const staleIndustry = `/industries/${industries[0].slug}`;
  const stalePreview = createRecipeSample(biotech).sourcePath;
  const wrongIndustryType = `/industries/${industries[1].slug}`;
  const staleRevision = "b".repeat(40);
  const methods = new Set<string>();
  const server = createServer((request, response) => {
    if (request.method) methods.add(request.method);
    const path = request.url ?? "";
    const sample = path.startsWith("/recipes/samples/");
    const brief = sample && path.endsWith("/brief");
    const image = path.startsWith("/recipes/share-image/");
    response.setHeader("X-AgentCoach-Revision", path === staleIndustry || path === stalePreview ? staleRevision : revision);
    const type = brief ? "text/markdown" : sample ? "application/json" : image && path !== broken ? "image/png" : "text/html";
    response.setHeader("Content-Type", path === wrongIndustryType ? "text/plain" : type);
    if (sample || image) response.setHeader("X-Robots-Tag", "noindex");
    if (sample) {
      const slug = path.split("/")[3];
      const extension = brief && path !== wrongFilename ? "md" : "json";
      response.setHeader("Content-Disposition", `attachment; filename="agentcoach-${slug}-sample-v1.${extension}"`);
      const recipe = agentRecipes.find((item) => item.slug === slug)!;
      if (path === oversized) {
        response.write(createRecipeMarkdown(recipe));
        response.end(" ".repeat(64 * 1024));
        return;
      }
      const item = createRecipeSample(path === wrongJson ? biotech : recipe);
      let body;
      if (brief) {
        body = createRecipeMarkdown(path === wrongMarkdown ? biotech : recipe);
        if (path === previewBriefLink) body = body.replace(publicSiteOrigin, "https://preview.example.test");
        if (path === mismatchedBriefLink) body = body.replace(item.sourcePath, createRecipeSample(finance).sourcePath);
      } else {
        body = JSON.stringify({
          ...item,
          ...(path === missingReview ? { review: undefined } : {}),
          ...(path === filteredJsonLink ? { sourcePath: `${item.sourcePath}&q=fixture-search` } : {}),
        });
      }
      response.end(body);
      return;
    }
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture did not bind to TCP");
    const args = ["scripts/check-release.mjs", `http://127.0.0.1:${address.port}`, revision];
    await expect(exec(process.execPath, args, { timeout: 8000 })).resolves.toMatchObject({
      stdout: expect.stringContaining(`PASS /recipes: HTTP 200, revision ${revision}.`),
    });
    const failedCheck = exec(process.execPath, [...args, "--catalog"], { timeout: 8000 });
    await expect(failedCheck).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(`FAIL ${broken}: expected Content-Type image/png.`),
    });
    await expect(failedCheck).rejects.toMatchObject({
      stderr: expect.stringContaining(`FAIL ${wrongFilename}: expected the catalog attachment filename.`),
    });
    for (const path of [wrongJson, wrongMarkdown, missingReview]) {
      await expect(failedCheck).rejects.toMatchObject({
        stderr: expect.stringContaining(`FAIL ${path}: attachment body does not match the public sample contract.`),
      });
    }
    for (const path of [filteredJsonLink, previewBriefLink, mismatchedBriefLink]) {
      await expect(failedCheck).rejects.toMatchObject({
        stderr: expect.stringContaining(`FAIL ${path}: attachment does not point to its published sample permalink.`),
      });
    }
    await expect(failedCheck).rejects.toMatchObject({
      stderr: expect.not.stringMatching(/fixture-search|preview\.example\.test/),
    });
    await expect(failedCheck).rejects.toMatchObject({
      stderr: expect.stringContaining(`FAIL ${oversized}: attachment exceeds 64 KiB.`),
    });
    await expect(failedCheck).rejects.toMatchObject({
      stderr: expect.stringContaining(`FAIL ${staleIndustry}: HTTP 200, expected ${revision}, revision ${staleRevision}.`),
    });
    await expect(failedCheck).rejects.toMatchObject({
      stderr: expect.stringContaining(`FAIL ${stalePreview}: HTTP 200, expected ${revision}, revision ${staleRevision}.`),
    });
    await expect(failedCheck).rejects.toMatchObject({
      stderr: expect.stringContaining(`FAIL ${wrongIndustryType}: expected Content-Type text/html.`),
    });
    expect([...methods]).toEqual(["GET"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
