import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { SitePage } from "@/components/landing/SitePage";

export default function NotFound() {
  return (
    <SitePage>
      <section className="mx-auto max-w-7xl px-5 pb-24 pt-32 sm:px-8 lg:pb-32 lg:pt-40">
        <p className="text-sm font-semibold text-ion">404</p>
        <h1 className="mt-5 text-balance text-4xl font-semibold leading-tight text-platinum sm:text-6xl">
          Page not found.
        </h1>
        <p className="mt-5 max-w-xl text-base leading-7 text-steel sm:text-lg">
          This link may be out of date or the page may have moved.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Link href="/recipes" className="inline-flex min-h-12 items-center gap-2 rounded bg-platinum px-4 text-sm font-semibold text-carbon transition hover:bg-white">
            Browse Agent Recipes<ArrowRight aria-hidden="true" className="size-4" />
          </Link>
          <Link href="/" className="inline-flex min-h-12 items-center rounded border border-white/20 px-4 text-sm font-semibold text-platinum transition hover:bg-white/10">
            Return home
          </Link>
        </div>
      </section>
    </SitePage>
  );
}
