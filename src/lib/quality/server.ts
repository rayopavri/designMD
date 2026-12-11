/**
 * Server glue for the Jev quality checks: the env-configured client, the
 * brand facts the rewrite model gets, and the reviewer-facing summary.
 */
import { env } from '@/lib/env';
import type { ExtractedBrand } from '@/lib/ai/gemini';
import { createJevClient, type JevClient } from './jev-client';
import type { QualityReport } from './evaluate-design-md';
import type { RoundLog } from './refine-loop';
import type { TokenChange } from './verify-tokens';
import type { AuthorFacts } from '@/lib/generator/measure-analysis';

function withoutSectionList(facts: AuthorFacts): Omit<AuthorFacts, 'sections'> {
  const { sections: _sections, ...rest } = facts;
  void _sections;
  return rest;
}

/** Null when no TYPESAFE_API_KEY is configured: callers fall back silently. */
export function jevClientFromEnv(timeoutMs = 20_000): JevClient | null {
  if (!env.TYPESAFE_API_KEY) return null;
  return createJevClient({ apiKey: env.TYPESAFE_API_KEY, model: env.TYPESAFE_MODEL, timeoutMs });
}

/** Facts the rewrite model may use, so it doesn't invent an audience or states. */
export function brandFacts(
  brand: ExtractedBrand | null | undefined,
  measured?: AuthorFacts | null,
): Record<string, unknown> {
  if (!brand) return measured ? { measuredOnPage: withoutSectionList(measured) } : {};
  return {
    ...(measured ? { measuredOnPage: withoutSectionList(measured) } : {}),
    name: brand.name,
    tagline: brand.tagline,
    overview: brand.overview,
    audience: brand.audience ?? null,
    primaryJob: brand.primaryJob ?? null,
    brandTone: brand.brandTone,
    layoutNotes: brand.layoutNotes,
    shapesNotes: brand.shapesNotes,
    pagePatterns: brand.pagePatterns ?? null,
    voiceAndContent: brand.voiceAndContent ?? null,
    imageryStyle: brand.imageryStyle ?? null,
    components: brand.components.map((c) => ({ name: c.name, usage: c.usage ?? null })),
  };
}

const LABEL: Record<string, string> = {
  overview: 'Overview',
  colors: 'Colors',
  typography: 'Typography',
  layout: 'Layout',
  elevation: 'Elevation',
  shapes: 'Shapes',
  components: 'Components',
  dosDonts: "Do's & Don'ts",
  contentStyle: 'Content Style',
  imagery: 'Imagery',
  motion: 'Motion',
  responsive: 'Responsive',
  accessibility: 'Accessibility',
  brandAssets: 'Brand Assets',
};

/** Plain-text report appended to review_notes after the lint summary. */
export function renderQualitySummary(input: {
  report: QualityReport;
  initialScore?: number;
  rounds?: RoundLog[];
  stoppedBecause?: string;
  tokenChanges?: TokenChange[];
}): string {
  const { report } = input;
  const lines = [
    `Quality: ${report.score}/100 (${report.model})${
      input.initialScore !== undefined && input.initialScore !== report.score ? `, up from ${input.initialScore}` : ''
    }`,
    `Sections: ${report.sections.map((s) => `${LABEL[s.key] ?? s.key} ${Math.round(s.quality * 100)}`).join(' · ')}`,
  ];
  if (input.rounds && input.rounds.length > 0) {
    lines.push('Rewrite rounds:');
    for (const r of input.rounds) {
      lines.push(
        `  ${r.round}. ${r.sections.map((k) => LABEL[k] ?? k).join(', ')}: ${r.scoreBefore} → ${r.scoreAfter ?? '—'} (${r.kept ? 'kept' : r.reason}, ${Math.round(r.ms / 1000)}s)`,
      );
    }
    if (input.stoppedBecause) lines.push(`  stopped: ${input.stoppedBecause}`);
  } else if (input.stoppedBecause && input.stoppedBecause !== 'target reached') {
    lines.push(`Not rewritten: ${input.stoppedBecause}`);
  }
  if (input.tokenChanges && input.tokenChanges.length > 0) {
    lines.push('Tokens corrected from the screenshot:');
    for (const c of input.tokenChanges) lines.push(`  - ${describeTokenChange(c)}`);
  }
  const open = report.sections
    .flatMap((s) => s.checks.filter((c) => c.verdict === 'fail').map((c) => `[${LABEL[s.key] ?? s.key}] ${c.fix}`))
    .concat(report.codeFindings.map((f) => `[${LABEL[f.section] ?? f.section}] ${f.fix}`));
  if (open.length > 0) {
    lines.push('Still open:');
    for (const o of open.slice(0, 12)) lines.push(`  - ${o}`);
    if (open.length > 12) lines.push(`  … and ${open.length - 12} more`);
  }
  return lines.join('\n').slice(0, 3000);
}

export function describeTokenChange(c: TokenChange): string {
  switch (c.kind) {
    case 'primary-color':
      return `primary ${c.from} → ${c.to} (${c.toName}, the main button's colour; from ${c.source})`;
    case 'on-primary-color':
      return `on-primary ${c.from} → ${c.to} (readable on the new primary)`;
    case 'dark-mode':
      return c.to ? 'marked as a dark-mode design' : 'dark-mode tag removed (the page is light)';
    case 'button-radius':
      return `${c.component} corners ${c.from ?? '(none)'} → ${c.to}`;
  }
}
