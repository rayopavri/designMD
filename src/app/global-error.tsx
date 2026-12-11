"use client";

// Shown when the root layout itself fails. It replaces the whole document, so
// it carries its own <html>, <body> and inline styles (no global CSS here).
import { BG, INK, SUB } from "@/lib/ui-data/tokens";
import { sans } from "./fonts";

// No global CSS here, so name the loaded faces directly instead of var(--sans).
const SANS = sans.style.fontFamily;

export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, background: BG, color: INK, fontFamily: SANS }}>
        <title>Something went wrong · UIUXskills</title>
        <main style={{ maxWidth: 560, margin: "0 auto", padding: "128px 24px", textAlign: "center" }}>
          <h1 style={{ fontSize: 28, fontWeight: 500, margin: 0 }}>Something went wrong.</h1>
          <p style={{ marginTop: 12, fontSize: 14, lineHeight: 1.6, color: SUB }}>
            UIUXskills hit an error loading this page. Try again, or come
            back in a few minutes.
          </p>
          <div style={{ marginTop: 24, display: "flex", gap: 16, justifyContent: "center", fontSize: 13 }}>
            <button
              type="button"
              onClick={() => retry()}
              style={{ background: INK, color: BG, border: 0, borderRadius: 999, padding: "8px 18px", cursor: "pointer" }}
            >
              Try again
            </button>
            {/* A plain link: the app's router may be what failed. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" style={{ color: SUB, alignSelf: "center" }}>
              Go to the home page
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
