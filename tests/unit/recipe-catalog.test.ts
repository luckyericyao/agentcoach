import { describe, expect, it } from "vitest";
import { agentRecipes } from "@/lib/recipes-data";
import { getIndustryBySlug } from "@/lib/industries-data";
import { defaultRecipeFilters, filterRecipes, readRecipeFilters, readRecipeSelection, recipeFilterRecoveries, recipeFiltersQuery } from "@/lib/recipe-catalog";

describe("sample recipe contract", () => {
  it("keeps every sample complete and explicitly unverified", () => {
    expect(new Set(agentRecipes.map((recipe) => recipe.slug)).size).toBe(agentRecipes.length);
    for (const recipe of agentRecipes) {
      expect(getIndustryBySlug(recipe.industrySlug)).toBeDefined();
      expect(recipe.modules).toEqual([
        "Instruction", "Workflow", "Input Template", "Output Format", "Required Tools", "Evaluation", "Risk Boundary", "Deployment",
      ]);
      expect(recipe.instruction.length).toBeGreaterThan(80);
      expect(recipe.workflowSteps.length).toBeGreaterThanOrEqual(5);
      expect(recipe.outputFormat.length).toBeGreaterThan(80);
      expect(recipe.inputExamples[0]?.trim()).toBeTruthy();
      expect(recipe.outputExamples[0]?.trim()).toBeTruthy();
      expect(recipe.requiredTools.length).toBeGreaterThan(0);
      expect(recipe.evaluationCriteria.length).toBeGreaterThan(0);
      expect(recipe.riskBoundary).not.toBe("");
      expect(recipe.verified).toBe(false);
    }
  });
});

describe("recipe search and URL filters", () => {
  it("opens only a known single recipe slug", () => {
    expect(readRecipeSelection(new URLSearchParams({ recipe: agentRecipes[0].slug }), agentRecipes)).toBe(agentRecipes[0]);
    for (const query of ["", "recipe=", "recipe=unknown", "recipe=biotech-bd-meeting-prep-agent&recipe=biotech-bd-meeting-prep-agent"]) {
      expect(readRecipeSelection(new URLSearchParams(query), agentRecipes)).toBeNull();
    }
  });
  it("finds source/tool context as well as recipe names", () => {
    const results = filterRecipes(agentRecipes, { ...defaultRecipeFilters, query: "  crm  " });
    expect(results.map((recipe) => recipe.slug)).toEqual(["biotech-bd-meeting-prep-agent", "sales-outreach-agent"]);
  });
  it("matches all search words without interpreting regular expressions", () => {
    expect(filterRecipes(agentRecipes, { ...defaultRecipeFilters, query: "EARNINGS transcript" })).toHaveLength(1);
    expect(filterRecipes(agentRecipes, { ...defaultRecipeFilters, query: "[.*]" })).toHaveLength(0);
  });
  it.each([
    ["metric comparison table", "finance-earnings-call-analyst"],
    ["ownership matrix", "enterprise-workflow-architect-agent"],
    ["proposed PR summary", "codex-full-stack-builder-agent"],
  ])("finds the sample that produces %s", (query, slug) => {
    const filters = { ...defaultRecipeFilters, query };
    const results = filterRecipes(agentRecipes, filters);
    expect(results.map((recipe) => recipe.slug)).toEqual([slug]);
    const [result] = results;
    expect(filterRecipes(agentRecipes, { ...filters, industry: result.industrySlug })).toEqual([result]);
    expect(filterRecipes(agentRecipes, { ...filters, industry: "biotech-pharma" })).toEqual([]);
  });
  it("promotes complete title matches while preserving the order of other matches", () => {
    const filters = { ...defaultRecipeFilters, query: "workflow" };
    expect(filterRecipes(agentRecipes, filters).map(({ slug }) => slug)).toEqual([
      "enterprise-workflow-architect-agent",
      "finance-earnings-call-analyst",
      "codex-full-stack-builder-agent",
      "healthcare-evidence-review-agent",
      "sales-outreach-agent",
    ]);
    expect(filterRecipes(agentRecipes, defaultRecipeFilters)).toEqual(agentRecipes);
    expect(filterRecipes(agentRecipes, { ...filters, featured: true }).map(({ slug }) => slug)).toEqual([
      "finance-earnings-call-analyst", "codex-full-stack-builder-agent", "healthcare-evidence-review-agent",
    ]);
  });
  it.each([
    ["Access request review", "enterprise-workflow-architect-agent"],
    ["Stop before execution.", "enterprise-workflow-architect-agent"],
    ["missing purpose", "enterprise-workflow-architect-agent"],
    ["Partnering meeting brief", "biotech-bd-meeting-prep-agent"],
    ["Keyboard filter review packet", "codex-full-stack-builder-agent"],
    ["Report unrun checks separately", "codex-full-stack-builder-agent"],
  ])("finds the worked example for %s without bypassing industry filters", (query, slug) => {
    const filters = { ...defaultRecipeFilters, query };
    expect(filterRecipes(agentRecipes, filters)[0]?.slug).toBe(slug);
    expect(filterRecipes(agentRecipes, { ...filters, industry: "finance-market-research" })
      .map((recipe) => recipe.slug)).not.toContain(slug);
  });
  it("does not index incidental synthetic source or hypothesis terms", () => {
    expect(filterRecipes(agentRecipes, { ...defaultRecipeFilters, query: "team handbook" })).toEqual([]);
    expect(filterRecipes(agentRecipes, { ...defaultRecipeFilters, query: "measured result" })).toEqual([]);
  });
  it("keeps recipe title matches ahead of worked example title matches", () => {
    const titleMatch = { ...agentRecipes[1], name: "Access Request Review" };
    const filters = { ...defaultRecipeFilters, query: "Access request review" };
    const results = filterRecipes([...agentRecipes.filter(({ slug }) => slug !== titleMatch.slug), titleMatch], filters);
    expect(results.slice(0, 2).map(({ slug }) => slug)).toEqual([titleMatch.slug, "enterprise-workflow-architect-agent"]);
  });
  it.each([
    ["earnings, call", "finance-earnings-call-analyst"],
    ["full\u2011stack", "codex-full-stack-builder-agent"],
    ["\uff45arnings\uff0c call", "finance-earnings-call-analyst"],
    ["10-Q/10-K", "finance-earnings-call-analyst"],
    ["Full-Stack Builder Agent?", "codex-full-stack-builder-agent"],
    ["ownership matrix.", "enterprise-workflow-architect-agent"],
  ])("matches pasted search text %s without changing the search URL", (query, slug) => {
    const filters = { ...defaultRecipeFilters, query };
    expect(filterRecipes(agentRecipes, filters).map((recipe) => recipe.slug)).toEqual([slug]);
    expect(new URLSearchParams(recipeFiltersQuery(filters)).get("q")).toBe(query);
  });
  it("does not treat nonempty separator-only queries as an empty search", () => {
    expect(filterRecipes(agentRecipes, { ...defaultRecipeFilters, query: ", \u2013 ()/?!..." })).toEqual([]);
    expect(filterRecipes(agentRecipes, { ...defaultRecipeFilters, query: " " })).toHaveLength(agentRecipes.length);
  });
  it("combines industry, featured, and maturity filters", () => {
    const filters = { ...defaultRecipeFilters, industry: "finance-market-research", featured: true, maturity: "preview" };
    expect(filterRecipes(agentRecipes, filters).map((recipe) => recipe.slug)).toEqual(["finance-earnings-call-analyst"]);
    expect(filterRecipes(agentRecipes, { ...filters, maturity: "concept" })).toHaveLength(0);
  });
  it("does not fabricate verified results", () => {
    expect(filterRecipes(agentRecipes, { ...defaultRecipeFilters, verified: true })).toHaveLength(0);
  });
  it("filters by worked examples without bypassing search, industry, or verification", () => {
    const filters = { ...defaultRecipeFilters, examples: true };
    expect(filterRecipes(agentRecipes, filters).map(({ slug }) => slug)).toEqual([
      "biotech-bd-meeting-prep-agent", "codex-full-stack-builder-agent", "enterprise-workflow-architect-agent",
    ]);
    expect(filterRecipes(agentRecipes, { ...filters, query: "Keyboard filter review packet", industry: "coding-automation" }))
      .toMatchObject([{ slug: "codex-full-stack-builder-agent" }]);
    expect(filterRecipes(agentRecipes, { ...filters, verified: true })).toHaveLength(0);
    const noExamples = { ...filters, industry: "finance-market-research" };
    expect(filterRecipes(agentRecipes, noExamples)).toHaveLength(0);
    expect(recipeFilterRecoveries(agentRecipes, noExamples)).toContainEqual({
      key: "examples", query: "industry=finance-market-research", count: 1,
    });
  });
  it("recommends only single-filter changes that return actual samples", () => {
    const filters = { ...defaultRecipeFilters, query: "earnings", industry: "biotech-pharma", featured: true };
    expect(recipeFilterRecoveries(agentRecipes, filters)).toEqual([
      { key: "query", query: "industry=biotech-pharma&featured=1", count: 1 },
      { key: "industry", query: "q=earnings&featured=1", count: 1 },
    ]);
    const verified = { ...filters, industry: "finance-market-research", verified: true };
    expect(recipeFilterRecoveries(agentRecipes, verified)).toEqual([
      { key: "verified", query: "q=earnings&industry=finance-market-research&featured=1", count: 1 },
    ]);
  });
  it("omits recovery links that still fail or duplicate clear-all", () => {
    expect(recipeFilterRecoveries(agentRecipes, { ...defaultRecipeFilters, query: "not a matching term" })).toEqual([]);
    expect(recipeFilterRecoveries(agentRecipes, { ...defaultRecipeFilters, query: "not a matching term", verified: true })).toEqual([]);
  });
  it("restores valid filters from a shareable URL", () => {
    const filters = { ...defaultRecipeFilters, query: "earnings call", industry: "finance-market-research", maturity: "preview", featured: true, examples: true };
    expect(readRecipeFilters(new URLSearchParams(recipeFiltersQuery(filters)), agentRecipes)).toEqual(filters);
    expect(readRecipeFilters(new URLSearchParams("examples=true"), agentRecipes).examples).toBe(false);
  });
  it("falls back safely for unknown categories and limits search length", () => {
    const filters = readRecipeFilters(new URLSearchParams({ industry: "unknown", maturity: "made-up", featured: "true", q: "x".repeat(300) }), agentRecipes);
    expect(filters).toMatchObject({ industry: "all", maturity: "all", featured: false });
    expect(filters.query).toHaveLength(120);
  });
  it("preserves spaces during multi-word input and removes defaults from URLs", () => {
    const filters = { ...defaultRecipeFilters, query: "earnings " };
    expect(readRecipeFilters(new URLSearchParams(recipeFiltersQuery(filters)), agentRecipes).query).toBe("earnings ");
    expect(recipeFiltersQuery(defaultRecipeFilters)).toBe("");
  });
});
