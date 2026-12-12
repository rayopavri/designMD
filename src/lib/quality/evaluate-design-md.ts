/**
 * Scores a DESIGN.md with Jev: one request per section (questions in a
 * request share that section's state and run in parallel), answers combined
 * in code into section scores and one 0–100 quality score.
 *
 * Verdicts use TypeSafe's suggested Noul bands: ≥ 0.7 pass, ≤ 0.3 fail,
 * between is "unsure". Unsure counts as half and never triggers a rewrite.
 */
import type { JevClient, JevQuestion } from './jev-client';
import { parseDesignMd, type DesignMdParts, type SectionKey } from './design-md-parts';
import {
  buildBatteries,
  SECTION_WEIGHTS,
  SPECIFICITY_LEVELS,
  specificityQuestion,
  type SectionCheck,
} from './design-md-questions';

export const PASS_AT = 0.7;
export const FAIL_AT = 0.3;
/** Share of a section's score that comes from its checks (rest: specificity). */
const CHECKS_SHARE = 0.7;

/** Sections every DESIGN.md must have; a missing one scores 0. */
export const REQUIRED_SECTIONS: SectionKey[] = [
  'overview',
  'colors',
  'typography',
  'layout',
  'elevation',
  'shapes',
  'components',
  'dosDonts',
];

export type Verdict = 'pass' | 'fail' | 'unsure';

export interface CheckResult {
  id: string;
  noul: number;
  verdict: Verdict;
  weight: number;
  fix: string;
}

export interface SectionReport {
  key: SectionKey;
  /** 0–1. */
  quality: number;
  /** Expected Score level, 0–SPECIFICITY_LEVELS. */
  specificity: number;
  checks: CheckResult[];
  missing?: boolean;
}

export interface QualityReport {
  /** 0–100, the number stored as the bundle's quality score. */
  score: number;
  model: string;
  sections: SectionReport[];
  inputTokens: number;
  /** Deterministic findings (code), each with a fix. */
  codeFindings: Array<{ section: SectionKey; fix: string }>;
}

export function verdictFor(p: number): Verdict {
  if (p >= PASS_AT) return 'pass';
  if (p <= FAIL_AT) return 'fail';
  return 'unsure';
}

const verdictValue: Record<Verdict, number> = { pass: 1, unsure: 0.5, fail: 0 };

export async function evaluateDesignMd(md: string, client: JevClient): Promise<QualityReport> {
  const parts = parseDesignMd(md);
  const batteries = buildBatteries(parts);

  const results = await Promise.all(
    batteries.map(async (b) => {
      const questions: Record<string, JevQuestion> = { __specificity: specificityQuestion(b.specificityField) };
      for (const c of b.checks) questions[c.id] = c.question;
      const res = await client.systemOne({ state: b.state, questions });
      return { battery: b, res };
    }),
  );

  let inputTokens = 0;
  const sections: SectionReport[] = [];
  let model = client.model;
  for (const { battery, res } of results) {
    inputTokens += res.usage?.input_tokens ?? 0;
    model = res.model ?? model;
    const spec = res.answers.__specificity;
    const specificity = spec && spec.type === 'score' ? spec.score : 0;
    const checks = battery.checks.map((c: SectionCheck): CheckResult => {
      const a = res.answers[c.id];
      const p = a && a.type === 'noul' ? a.noul : 0;
      return { id: c.id, noul: round(p), verdict: verdictFor(p), weight: c.weight ?? 1, fix: c.fix };
    });
    sections.push({ key: battery.key, quality: sectionQuality(checks, specificity), specificity: round(specificity), checks });
  }

  for (const key of REQUIRED_SECTIONS) {
    if (!parts.sections.some((s) => s.key === key)) {
      sections.push({ key, quality: 0, specificity: 0, checks: [], missing: true });
    }
  }

  const codeFindings = deterministicFindings(parts);
  return { score: overallScore(sections, codeFindings.length), model, sections, inputTokens, codeFindings };
}

export function sectionQuality(checks: CheckResult[], specificity: number): number {
  const totalWeight = checks.reduce((s, c) => s + c.weight, 0);
  const checkScore = totalWeight > 0 ? checks.reduce((s, c) => s + c.weight * verdictValue[c.verdict], 0) / totalWeight : 0;
  const specScore = Math.max(0, Math.min(1, specificity / SPECIFICITY_LEVELS));
  return round(CHECKS_SHARE * checkScore + (1 - CHECKS_SHARE) * specScore);
}

export function overallScore(sections: SectionReport[], codeFindingCount = 0): number {
  let weighted = 0;
  let weights = 0;
  for (const s of sections) {
    const w = SECTION_WEIGHTS[s.key];
    weighted += w * s.quality;
    weights += w;
  }
  const base = weights > 0 ? (weighted / weights) * 100 : 0;
  // Each deterministic problem costs a little; they're also fed to the rewrite.
  return Math.max(0, Math.min(100, Math.round(base - 2 * Math.min(codeFindingCount, 10))));
}

/** Fewest authored Do's/Don'ts rows. Thin evidence gets fewer rows, not filler. */
export const MIN_DOS_DONTS_ROWS = 5;

const BANNED = /\b(stunning|beautiful|world-class|seamless|cutting-edge|sleek)\b/i;

/** Checks code can make exactly; never sent to Jev. */
export function deterministicFindings(parts: DesignMdParts): Array<{ section: SectionKey; fix: string }> {
  const out: Array<{ section: SectionKey; fix: string }> = [];
  const authoredRows = parts.dosDontsRows.filter((r) => !r.generated);
  if (parts.sections.some((s) => s.key === 'dosDonts') && authoredRows.length < MIN_DOS_DONTS_ROWS) {
    out.push({ section: 'dosDonts', fix: `The Do's and Don'ts table has ${authoredRows.length} rows; write at least ${MIN_DOS_DONTS_ROWS}.` });
  }
  for (const r of authoredRows) {
    if (!/\{?[a-z-]+\.[a-z0-9-]+\}?/i.test(`${r.doText} ${r.dontText}`)) {
      out.push({ section: 'dosDonts', fix: `Row ${r.index + 1} ("${r.doText.slice(0, 50)}") names no token; anchor it to one, e.g. \`{colors.primary}\`.` });
    }
  }
  for (const s of parts.sections) {
    const m = BANNED.exec(s.text);
    if (m) out.push({ section: s.key, fix: `Remove the promotional word "${m[1]}".` });
  }
  return out;
}

/** Failing checks of one section, as rewrite instructions. */
export function fixesFor(report: QualityReport, key: SectionKey): string[] {
  const section = report.sections.find((s) => s.key === key);
  const fromChecks = section?.checks.filter((c) => c.verdict === 'fail').map((c) => c.fix) ?? [];
  const fromCode = report.codeFindings.filter((f) => f.section === key).map((f) => f.fix);
  return [...fromChecks, ...fromCode];
}

/** Per-section 0–100 values for the bundle's per-section score columns. */
export function sectionScores(report: QualityReport): Partial<Record<SectionKey, number>> {
  return Object.fromEntries(report.sections.map((s) => [s.key, Math.round(s.quality * 100)]));
}

const round = (n: number) => Math.round(n * 1000) / 1000;
