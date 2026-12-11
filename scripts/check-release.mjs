import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { getRecipeWorkedExample, recipeExampleDisclosure } from "../src/lib/recipe-examples.ts";

const [originArg, expected, mode, ...extra] = process.argv.slice(2);

function readOrigin(value) {
  const url = URL.parse(value ?? "");
  if (!url || url.pathname !== "/" || url.username || url.password || url.search || url.hash) return null;
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return url.protocol === "https:" || (url.protocol === "http:" && loopback) ? url.origin : null;
}

const origin = readOrigin(originArg);
if (!origin || !expected || !/^[a-f0-9]{40}$/.test(expected) || (mode !== undefined && mode !== "--catalog") || extra.length) {
  console.error("Usage: npm run check:release -- <https-origin> <full-git-sha> [--catalog]");
  process.exit(1);
}

const targets = [{ path: "/", type: "text/html" }, { path: "/recipes", type: "text/html" }];
if (mode === "--catalog") {
  const { industries } = await import("../src/lib/industries-data.ts");
  const { publicSiteOrigin } = await import("../src/lib/public-site.ts");
  const { agentRecipes } = await import("../src/lib/recipes-data.ts");
  const { recipeShareImagePath, recipeShareImageSize } = await import("../src/lib/recipe-share-image.ts");
  for (const { slug } of industries) {
    targets.push({ path: `/industries/${encodeURIComponent(slug)}`, type: "text/html" });
  }
  for (const { slug, name } of agentRecipes) {
    const samplePath = `/recipes/samples/${encodeURIComponent(slug)}`;
    const sourcePath = `/recipes?recipe=${encodeURIComponent(slug)}`;
    const sample = { slug, name, sourcePath, publicUrl: new URL(sourcePath, publicSiteOrigin).href,
      workedExample: getRecipeWorkedExample(slug) };
    targets.push({
      path: sourcePath,
      type: "text/html",
    }, {
      path: samplePath,
      type: "application/json",
      disposition: `attachment; filename="agentcoach-${slug}-sample-v1.json"`,
      sample,
    }, {
      path: `${samplePath}/brief`,
      type: "text/markdown",
      disposition: `attachment; filename="agentcoach-${slug}-sample-v1.md"`,
      sample,
    }, { path: recipeShareImagePath(slug), type: "image/png", imageSize: recipeShareImageSize });
  }
}

const attachmentLimit = 64 * 1024;
const shareImageLimit = 200_000;
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");
const moduleKeys = [
  "systemInstruction", "workflow", "inputTemplate", "outputFormat",
  "requiredTools", "evaluationCriteria", "riskBoundary", "deploymentOption",
];
const sampleContractError = "attachment body does not match the public sample contract.";
const permalinkError = "attachment does not point to its published sample permalink.";
const workedExampleError = "attachment does not match the published worked example.";
const workedExampleHeading = "## Worked example (synthetic data)";

async function readBoundedBody(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function matchesPngEnvelope(body, { width, height }) {
  return body.length > 45 && body.subarray(0, 8).equals(pngSignature)
    && body.readUInt32BE(8) === 13 && body.toString("ascii", 12, 16) === "IHDR"
    && body.readUInt32BE(16) === width && body.readUInt32BE(20) === height
    && body.subarray(-pngEnd.length).equals(pngEnd);
}

function checkSampleJson(text, { slug, name, sourcePath, workedExample }) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return sampleContractError;
  }
  const matches = data?.kind === "agentcoach.sample-recipe"
    && data.schemaVersion === 1 && data.slug === slug && data.name === name
    && data.review?.status === "unverified" && data.review.humanReviewRequired === true
    && data.review.executionAvailable === false
    && data.modules && moduleKeys.every((key) => Object.hasOwn(data.modules, key))
    && data.modules.deploymentOption?.status === "proposed"
    && data.modules.deploymentOption.runtimeConnected === false;
  if (!matches) return sampleContractError;
  if (data.sourcePath !== sourcePath) return permalinkError;
  return isDeepStrictEqual(data.workedExample, workedExample) ? null : workedExampleError;
}

function checkSampleBrief(text, { name, publicUrl, workedExample }) {
  const lines = text.split(/\r?\n/);
  const matches = lines[0] === `# ${name}`
    && lines.some((line) => line.startsWith("> **Unverified sample.** ") && line.includes("human review"))
    && lines.includes("## Risk boundary")
    && lines.some((line) => line.startsWith("**Proposed only.** "));
  if (!matches) return sampleContractError;
  if (!lines.includes(`[View the sample in AgentCoach](${publicUrl})`)) return permalinkError;

  const divider = lines.indexOf(workedExampleHeading);
  if (!workedExample) return divider === -1 ? null : workedExampleError;
  if (divider === -1 || divider !== lines.lastIndexOf(workedExampleHeading)) return workedExampleError;

  const appendix = lines.slice(divider + 1);
  const { output } = workedExample;
  const checkpoints = output.agenda
    ? output.agenda.map(({ minutes, topic }) => `- ${minutes} min: ${topic}`)
    : output.gates.map(({ title, rule }) => `- **${title}:** ${rule}`);
  const boundaries = [
    `> ${recipeExampleDisclosure}`, `### ${workedExample.title}`, output.summary,
    ...checkpoints, "### Human review", output.handoff,
    ...workedExample.reviewChecklist.map((item) => `- ${item}`),
  ];
  return boundaries.every((line) => appendix.includes(line)) ? null : workedExampleError;
}

async function requestHeaders(path) {
  const request = (timeout) => fetch(new URL(path, origin), {
    redirect: "manual",
    signal: AbortSignal.timeout(timeout),
  });
  try {
    return await request(8_000);
  } catch {
    console.warn(`WARN ${path}: no HTTP response; retrying once.`);
    await delay(250);
    return request(4_000).catch(() => null);
  }
}

async function checkResponse(response, { type, disposition, sample, imageSize }) {
  const actual = response.headers.get("x-agentcoach-revision");
  if (response.status !== 200 || actual !== expected) {
    const reported = actual && /^[a-f0-9]{40}$/.test(actual) ? actual : "unavailable";
    return `HTTP ${response.status}, expected ${expected}, revision ${reported}.`;
  }

  const mediaType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type && mediaType !== type) return `expected Content-Type ${type}.`;
  if (response.headers.has("set-cookie")) return "unexpected Set-Cookie on a public response.";
  if (disposition && response.headers.get("content-disposition") !== disposition) {
    return "expected the catalog attachment filename.";
  }
  if (!sample && !imageSize) return null;
  const robots = response.headers.get("x-robots-tag")?.toLowerCase().split(",").map((rule) => rule.trim());
  if (!robots?.includes("noindex")) return "expected X-Robots-Tag to include noindex.";

  let body;
  try {
    body = await readBoundedBody(response, imageSize ? shareImageLimit : attachmentLimit);
  } catch {
    return imageSize ? "could not read the share image body." : "could not read the attachment body.";
  }
  if (imageSize) {
    if (body === null) return `share image exceeds ${shareImageLimit} bytes.`;
    return matchesPngEnvelope(body, imageSize) ? null :
      `expected a ${imageSize.width}x${imageSize.height} PNG with a complete envelope.`;
  }
  if (body === null) return "attachment exceeds 64 KiB.";
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return "could not read the UTF-8 attachment body.";
  }
  return type === "application/json" ? checkSampleJson(text, sample) : checkSampleBrief(text, sample);
}

for (const target of targets) {
  const response = await requestHeaders(target.path);
  const failure = response ? await checkResponse(response, target) : "no HTTP response after two attempts.";
  await response?.body?.cancel().catch(() => {});
  if (failure) {
    console.error(`FAIL ${target.path}: ${failure}`);
    process.exitCode = 1;
  } else {
    console.log(`PASS ${target.path}: HTTP 200, revision ${expected}.`);
  }
}
