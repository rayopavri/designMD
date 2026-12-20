import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { getVisibleBundleBySlug } from "@/lib/db/queries/bundles";
import { redactBundleForViewer } from "@/lib/bundles/gate";
import { BORDER, BORDER_SOFT, INK, MONO, MUTED, SUB, SURFACE } from "@/lib/ui-data/tokens";
import { HOME_FAQ } from "./home-faq";

/** A real library entry, shown as the example: its captured page and the opening of its file. */
const EXAMPLE_SLUG = "linear";
const EXCERPT_LINES = 16;

const STEPS = [
  {
    title: "Paste a website address",
    body: "Or upload a screenshot if the site blocks automated visits.",
  },
  {
    title: "We measure the page",
    body: "We load it in a browser at desktop and phone width and read its colours, type and spacing. Values we can't measure are marked as inferred.",
  },
  {
    title: "Give the files to your AI tool",
    body: "Copy the DESIGN.md, or download it with its companion prompt and setup files for Claude Code, Cursor and Codex. The prompt can take a minute or two longer.",
  },
];

/** Upload timestamp in the screenshot's file name, when it has one. */
function captureDate(url: string | null | undefined): string | null {
  const ms = url?.match(/-(\d{13})\.webp$/)?.[1];
  if (!ms) return null;
  return new Date(Number(ms)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export async function HomeExample() {
  const full = await getVisibleBundleBySlug(EXAMPLE_SLUG).catch(() => null);
  // Through the content gate, like every page that shows a DESIGN.md: the
  // homepage is public, so it only ever gets the signed-out teaser.
  const example = full ? redactBundleForViewer(full, false) : null;
  const excerpt = example?.designMd
    ? example.designMd.split("\n").slice(0, EXCERPT_LINES).join("\n")
    : null;
  const host = example?.sourceDomain ?? null;
  const captured = captureDate(example?.previewImageUrl);

  return (
    <section className="border-b" style={{ borderColor: BORDER_SOFT }}>
      <div className="mx-auto max-w-6xl px-6 lg:px-8 py-20">
        <h2
          className="text-[32px] sm:text-[40px] leading-[1.08] font-medium tracking-[-0.02em] max-w-[40rem]"
          style={{ color: INK }}
        >
          What you get
        </h2>
        <p className="mt-4 max-w-[40rem] text-[15px] leading-[1.65]" style={{ color: SUB }}>
          A DESIGN.md is a text file that records how a website looks: its colours, type, spacing,
          components and the rules for using them. Give it to your AI tool before you ask for a page,
          and it has those rules to work from instead of its own defaults.
        </p>

        {example && excerpt ? (
          <figure className="mt-10 grid grid-cols-1 lg:grid-cols-2 gap-px border" style={{ background: BORDER, borderColor: BORDER }}>
            <div style={{ background: SURFACE }}>
              <div className="px-4 py-2.5 text-[12px] border-b" style={{ borderColor: BORDER, color: MUTED }}>
                The page{host ? `: ${host}` : ""}
              </div>
              {example.previewImageUrl ? (
                // Plain <img>, as on the detail page: the screenshot is already
                // a sized webp from our storage bucket.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={example.previewImageUrl}
                  alt={`The ${example.title} homepage as we captured it`}
                  loading="lazy"
                  className="block w-full aspect-[16/10] object-cover object-top"
                />
              ) : null}
            </div>
            <div style={{ background: SURFACE }}>
              <div className="px-4 py-2.5 text-[12px] border-b" style={{ borderColor: BORDER, color: MUTED }}>
                The file: {example.title.toLowerCase()} / DESIGN.md
              </div>
              <pre
                className="overflow-x-auto px-4 py-3 text-[12px] leading-[1.6]"
                style={{ fontFamily: MONO, color: SUB }}
              >
                {excerpt}
              </pre>
            </div>
            <figcaption className="lg:col-span-2 px-4 py-3 text-[12px] leading-[1.6]" style={{ background: SURFACE, color: MUTED }}>
              The first {EXCERPT_LINES} of {example.designMdLineCount ?? "its"} lines.
              {host ? ` Based on ${host}${captured ? ` as captured on ${captured}` : ""}; not an official ${example.title} file.` : ""}{" "}
              <Link href={`/library/${EXAMPLE_SLUG}`} className="underline underline-offset-2" style={{ color: INK }}>
                Open the full entry
              </Link>
            </figcaption>
          </figure>
        ) : null}

        <ol className="mt-12 grid grid-cols-1 md:grid-cols-3 gap-8">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <div className="text-[12px] tabular-nums mb-2" style={{ color: MUTED }}>
                {i + 1}
              </div>
              <div className="text-[15px] font-medium mb-1.5" style={{ color: INK }}>
                {s.title}
              </div>
              <p className="text-[13.5px] leading-[1.6]" style={{ color: SUB }}>
                {s.body}
              </p>
            </li>
          ))}
        </ol>

        <div className="mt-10">
          <Link
            href="/generate"
            className="h-11 rounded-full border px-6 text-[13px] font-medium inline-flex items-center gap-2"
            style={{ borderColor: BORDER, color: INK }}
          >
            Generate a DESIGN.md
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="mt-20">
          <h2 className="text-[22px] font-medium tracking-[-0.012em] mb-6" style={{ color: INK }}>
            Questions
          </h2>
          <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-8">
            {HOME_FAQ.map((f) => (
              <div key={f.q}>
                <dt className="text-[14.5px] font-medium mb-2" style={{ color: INK }}>
                  {f.q}
                </dt>
                <dd className="text-[13.5px] leading-[1.65]" style={{ color: SUB }}>
                  {f.a}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}
