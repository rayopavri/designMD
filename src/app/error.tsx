"use client";

// Shown when a page fails to render. The site header and footer (root layout)
// stay in place around it.
import Link from "next/link";
import { BG, INK, INK_ON_LIGHT, MONO, SUB } from "@/lib/ui-data/tokens";

export default function Error({ retry }: { error: unknown; retry: () => void }) {
  return (
    <section className="flex-1" style={{ background: BG }}>
      <div className="mx-auto max-w-3xl px-6 lg:px-8 py-32 text-center">
        <h1 className="text-[28px] font-medium" style={{ color: INK }}>
          Something went wrong.
        </h1>
        <p className="mt-3 text-[14px] leading-[1.6]" style={{ color: SUB }}>
          This page hit an error. Try again, or come back in a few minutes.
        </p>
        <div className="mt-6 inline-flex items-center gap-4 text-[13px]" style={{ fontFamily: MONO }}>
          <button
            type="button"
            onClick={() => retry()}
            className="h-9 rounded-full px-5 font-medium"
            style={{ background: INK, color: INK_ON_LIGHT }}
          >
            Try again
          </button>
          <Link href="/" style={{ color: SUB }}>
            Go to the home page
          </Link>
        </div>
      </div>
    </section>
  );
}
