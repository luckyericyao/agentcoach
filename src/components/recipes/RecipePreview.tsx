"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, Copy, X } from "lucide-react";
import Link from "next/link";
import { useEarlyAccessMode } from "@/components/landing/EarlyAccessMode";
import { publicSiteOrigin } from "@/lib/public-site";
import { getRecipeWorkedExample } from "@/lib/recipe-examples";
import type { AgentRecipe } from "@/lib/recipes-data";
import { recipePreviewPath } from "@/lib/recipe-sample";
import { useHydrated } from "@/lib/use-hydrated";
import { RecipeWorkedExampleSection } from "./RecipeWorkedExample";
import { RecipeDownloadLink } from "./RecipeDownloadLink";

type RecipePreviewProps = {
  recipe: AgentRecipe | null;
  onClose: () => void;
  returnToResults?: string;
};

export function RecipePreview({ recipe, onClose, returnToResults }: RecipePreviewProps) {
  const earlyAccessOpen = useEarlyAccessMode();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const example = recipe ? getRecipeWorkedExample(recipe.slug) : undefined;
  const hydrated = useHydrated();
  const slug = recipe?.slug;
  const [retainedInline, setRetainedInline] = useState<string | null>(null);
  if (retainedInline !== null && retainedInline !== slug) setRetainedInline(null);

  // The browser may already have focused a control or opened a native disclosure.
  const retainUsedPreview = useCallback((element: HTMLElement | null) => {
    if (!element || !slug) return;
    const focus = document.activeElement;
    if ((focus !== element && element.contains(focus)) || element.querySelector("details[open]")) {
      setRetainedInline(slug);
    }
  }, [slug]);
  const inline = Boolean(recipe && returnToResults && (!hydrated || retainedInline === slug));
  const Preview = inline ? "article" : "dialog";

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (recipe) {
      if (!element.open) element.showModal();
      element.scrollTop = 0;
    } else if (!recipe && element.open) {
      element.close();
    }
  }, [recipe, inline]);

  function requestClose() {
    const element = dialog.current;
    if (!element?.open) return;
    // A queued native close event must not navigate a newly reopened preview.
    element.close();
    onClose();
  }

  return (
    <Preview
      id={inline ? "recipe-preview" : undefined}
      tabIndex={inline ? -1 : undefined}
      ref={inline ? retainUsedPreview : dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); requestClose(); }}
      onKeyDown={(event) => {
        if (inline || event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          "button:not([disabled]), a[href], input:not([disabled]), details > summary:first-child",
        )).filter((element) => element.getClientRects().length > 0);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) requestClose();
      }}
      className={inline
        ? "mb-7 max-w-4xl scroll-mt-24 rounded-lg border border-white/20 bg-ink text-platinum focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ion"
        : "recipe-preview m-auto max-h-[calc(100svh_-_2rem)] w-[calc(100%_-_2rem)] max-w-4xl overflow-y-auto rounded-lg border border-white/20 bg-ink p-0 text-platinum shadow-2xl"}
    >
      {recipe ? (
        <div>
          <header className={`${inline ? "" : "sticky top-0 z-10"} flex items-center justify-between gap-4 border-b border-white/10 bg-ink/95 px-5 py-4 backdrop-blur sm:px-8`}>
            <p className="text-xs font-semibold uppercase text-ion">Sample recipe</p>
            {inline ? <a href={returnToResults}
              className="inline-flex min-h-11 items-center gap-2 rounded border border-white/15 px-3 text-sm font-medium text-platinum transition hover:bg-white/10">
              <ArrowLeft aria-hidden="true" className="size-4 shrink-0" />Back to results
            </a> : <button type="button" autoFocus onClick={requestClose}
              aria-label="Close recipe preview" title="Close recipe preview"
              className="grid size-11 shrink-0 place-items-center rounded border border-white/15 text-platinum transition hover:bg-white/10">
              <X aria-hidden="true" className="size-5" />
            </button>}
          </header>

          <div className="px-5 py-7 sm:px-8 sm:py-9">
            <p className="text-sm font-medium text-ion">{recipe.domain}</p>
            <h2 id={titleId} className="mt-3 text-balance text-2xl font-semibold leading-tight sm:text-3xl">{recipe.name}</h2>
            <p id={descriptionId} className="mt-4 max-w-3xl text-sm leading-7 text-steel">{recipe.longDescription}</p>
            <div className="mt-5 flex flex-wrap gap-2 text-xs font-medium">
              <span className="rounded border border-white/15 px-2.5 py-1 text-steel">{recipe.maturityLevel}</span>
              <span className="rounded border border-ember/25 px-2.5 py-1 text-ember">Unverified sample</span>
              <span className="rounded border border-white/15 px-2.5 py-1 text-steel">Human review required</span>
            </div>
            <RecipeSampleActions key={recipe.slug} recipe={recipe} inline={inline} />
            {example ? <RecipeWorkedExampleSection key={recipe.slug} example={example} /> : null}

            <div className="mt-9 space-y-7">
              <section data-recipe-module="instruction" className="border-t border-white/10 pt-6">
                <h3 className="text-base font-semibold">01 / System instruction</h3>
                <p className="mt-3 whitespace-pre-line text-sm leading-7 text-steel">{recipe.instruction}</p>
              </section>
              <section data-recipe-module="workflow" className="border-t border-white/10 pt-6">
                <h3 className="text-base font-semibold">02 / Workflow</h3>
                <ol className="mt-4 space-y-3">
                  {recipe.workflowSteps.map((step, index) => (
                    <li key={step} className="grid grid-cols-[1.5rem_1fr] gap-3 text-sm leading-7">
                      <span aria-hidden="true" className="font-medium text-ion">{index + 1}.</span>
                      <span className="text-steel">{step}</span>
                    </li>
                  ))}
                </ol>
              </section>
              <section data-recipe-module="input" className="border-t border-white/10 pt-6">
                <h3 className="text-base font-semibold">03 / Input template</h3>
                <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-7 text-steel">
                  {recipe.inputExamples.map((input) => <li key={input}>{input}</li>)}
                </ul>
              </section>
              <section data-recipe-module="output" className="border-t border-white/10 pt-6">
                <h3 className="text-base font-semibold">04 / Output format</h3>
                <p className="mt-3 text-sm leading-7 text-steel">{recipe.outputFormat}</p>
                <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-7 text-steel">
                  {recipe.outputExamples.map((output) => <li key={output}>{output}</li>)}
                </ul>
              </section>
              <section data-recipe-module="tools" className="border-t border-white/10 pt-6">
                <h3 className="text-base font-semibold">05 / Required tools</h3>
                <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-7 text-steel">
                  {recipe.requiredTools.map((tool) => <li key={tool}>{tool}</li>)}
                </ul>
              </section>
              <section data-recipe-module="evaluation" className="border-t border-white/10 pt-6">
                <h3 className="text-base font-semibold">06 / Evaluation criteria</h3>
                <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-7 text-steel">
                  {recipe.evaluationCriteria.map((criterion) => <li key={criterion}>{criterion}</li>)}
                </ul>
              </section>
              <section data-recipe-module="risk" className="border-t border-white/10 pt-6">
                <h3 className="text-base font-semibold">07 / Risk boundary</h3>
                <p className="mt-3 text-sm leading-7 text-ember">{recipe.riskBoundary}</p>
              </section>
              <section data-recipe-module="deployment" className="border-t border-white/10 pt-6">
                <h3 className="text-base font-semibold">08 / Deployment option</h3>
                <p className="mt-3 text-sm leading-7 text-steel">{recipe.deploymentOption}</p>
                <p className="mt-3 text-sm leading-7 text-steel">Proposed deployment path. This sample is not connected to a live agent.</p>
              </section>
            </div>
          </div>

          {earlyAccessOpen ? <footer className="flex flex-col gap-4 border-t border-white/10 bg-carbon px-5 py-6 sm:flex-row sm:items-center sm:justify-between sm:px-8">
            <p className="text-sm text-steel">Interested in adapting this workflow?</p>
            <Link href={`/become-a-client?recipe=${encodeURIComponent(recipe.slug)}#client-access`}
              className="inline-flex min-h-12 shrink-0 items-center justify-center gap-2 rounded bg-platinum px-5 text-sm font-semibold text-carbon transition hover:bg-white">
              Request this workflow<ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          </footer> : null}
        </div>
      ) : null}
    </Preview>
  );
}

function RecipeSampleActions({ recipe, inline }: { recipe: AgentRecipe; inline: boolean }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const linkId = useId();
  const linkInput = useRef<HTMLInputElement>(null);
  const shareUrl = new URL(recipePreviewPath(recipe.slug), publicSiteOrigin).href;
  const linkField = (
    <div className="mt-3 grid gap-2">
      <label htmlFor={linkId} className="text-sm font-medium text-platinum">Recipe link</label>
      <input ref={linkInput} id={linkId} type="text" inputMode="url" readOnly value={shareUrl}
        onFocus={(event) => event.currentTarget.select()}
        className="h-12 min-w-0 w-full rounded border border-white/20 bg-carbon px-3 text-sm text-platinum" />
    </div>
  );

  useEffect(() => {
    if (copyState === "manual") linkInput.current?.focus();
  }, [copyState]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyState("copied");
    } catch {
      setCopyState("manual");
      linkInput.current?.focus();
    }
  }

  return (
    <div className="mt-6">
      <div role="group" aria-label="Recipe sharing and downloads" className="flex flex-wrap items-center gap-2">
        {!inline ? <button type="button" onClick={copyLink} aria-label="Copy recipe link" title="Copy recipe link"
          className="grid size-11 place-items-center rounded border border-white/20 text-platinum transition hover:bg-white/10">
          <Copy aria-hidden="true" className="size-4" />
        </button> : null}
        <RecipeDownloadLink recipe={recipe} />
        <RecipeDownloadLink recipe={recipe} format="markdown" />
      </div>
      {!inline ? <p role="status" aria-live="polite" className="mt-2 min-h-5 text-xs leading-5 text-ion">
        {copyState === "copied" ? "Recipe link copied." : copyState === "manual" ? "Clipboard unavailable. Recipe link:" : ""}
      </p> : null}
      {inline ? (
        <details suppressHydrationWarning className="group mt-3">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded border border-white/20 px-3 text-sm font-medium text-platinum transition hover:bg-white/10 [&::-webkit-details-marker]:hidden">
            Share recipe<ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180" />
          </summary>
          {linkField}
        </details>
      ) : copyState === "manual" ? linkField : null}
    </div>
  );
}
