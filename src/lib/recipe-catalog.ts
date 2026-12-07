import { getRecipeWorkedExample } from "./recipe-examples";
import type { AgentRecipe } from "./recipes-data";

export type RecipeFilters = {
  query: string;
  industry: string;
  maturity: string;
  featured: boolean;
  verified: boolean;
  examples: boolean;
};

export const defaultRecipeFilters: RecipeFilters = {
  query: "", industry: "all", maturity: "all", featured: false, verified: false, examples: false,
};

export function readRecipeSelection(params: Pick<URLSearchParams, "getAll">, recipes: AgentRecipe[]) {
  const slugs = params.getAll("recipe");
  return slugs.length === 1 ? recipes.find((recipe) => recipe.slug === slugs[0]) ?? null : null;
}

export function readRecipeFilters(params: Pick<URLSearchParams, "get">, recipes: AgentRecipe[]): RecipeFilters {
  const industry = params.get("industry");
  const maturity = params.get("maturity");
  return {
    query: (params.get("q") || "").slice(0, 120),
    industry: recipes.some((recipe) => recipe.industrySlug === industry) ? industry! : "all",
    maturity: recipes.some((recipe) => recipe.maturityLevel.toLowerCase() === maturity) ? maturity! : "all",
    featured: params.get("featured") === "1",
    verified: params.get("verified") === "1",
    examples: params.get("examples") === "1",
  };
}

export function recipeFiltersQuery(filters: RecipeFilters) {
  const params = new URLSearchParams();
  if (filters.query.trim()) params.set("q", filters.query);
  if (filters.industry !== "all") params.set("industry", filters.industry);
  if (filters.maturity !== "all") params.set("maturity", filters.maturity);
  if (filters.featured) params.set("featured", "1");
  if (filters.verified) params.set("verified", "1");
  if (filters.examples) params.set("examples", "1");
  return params.toString();
}

function normalizeRecipeSearch(value: string) {
  return value.normalize("NFKC").toLowerCase()
    .replace(/[\p{Pd},;:()"\u201c\u201d/!?]+/gu, " ")
    .replace(/\.+(?=\s|$)/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ").trim();
}

export function filterRecipes(recipes: AgentRecipe[], filters: RecipeFilters) {
  const query = filters.query.trim();
  const phrase = normalizeRecipeSearch(query);
  if (query && !phrase) return [];
  const scoped = recipes.filter((recipe) => {
    if (filters.industry !== "all" && recipe.industrySlug !== filters.industry) return false;
    if (filters.maturity !== "all" && recipe.maturityLevel.toLowerCase() !== filters.maturity) return false;
    if (filters.featured && !recipe.featured) return false;
    if (filters.verified && !recipe.verified) return false;
    if (filters.examples && !getRecipeWorkedExample(recipe.slug)) return false;
    return true;
  });
  if (!phrase) return scoped;

  const terms = phrase.split(" ");
  const titleMatches: AgentRecipe[] = [];
  const exampleMatches: AgentRecipe[] = [];
  const otherMatches: AgentRecipe[] = [];
  for (const recipe of scoped) {
    const name = normalizeRecipeSearch(recipe.name);
    if (terms.every((term) => name.includes(term))) {
      titleMatches.push(recipe);
      continue;
    }
    const example = getRecipeWorkedExample(recipe.slug);
    const labels = example ? [example.title, ...(example.output.gates?.map(({ title }) => title) ?? [])] : [];
    if (labels.some((label) => normalizeRecipeSearch(label) === phrase)) {
      exampleMatches.push(recipe);
      continue;
    }
    const details = normalizeRecipeSearch([recipe.domain, recipe.useCase, recipe.shortDescription, recipe.outputFormat,
      ...recipe.inputExamples, ...recipe.outputExamples, ...recipe.requiredTools, ...labels, example?.output.summary].join(" "));
    if (terms.every((term) => name.includes(term) || details.includes(term))) otherMatches.push(recipe);
  }
  return [...titleMatches, ...exampleMatches, ...otherMatches];
}

export function recipeFilterRecoveries(recipes: AgentRecipe[], filters: RecipeFilters) {
  const keys = ["query", "industry", "maturity", "featured", "verified", "examples"] as const;
  return keys.flatMap((key) => {
    if (filters[key] === defaultRecipeFilters[key]) return [];
    const relaxed = { ...filters, [key]: defaultRecipeFilters[key] };
    const query = recipeFiltersQuery(relaxed);
    if (!query) return []; // Clear all filters already reaches the same results.
    const count = filterRecipes(recipes, relaxed).length;
    return count > 0 ? [{ key, query, count }] : [];
  });
}
