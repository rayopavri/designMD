/**
 * Calibrates Gate 1 (screenshot token check) on published bundles: rebuilds
 * the tokens from each DESIGN.md's YAML, asks Jev about the stored
 * screenshot, and prints the answers and the changes it would make. The
 * prepared screenshots are saved next to --out for manual labelling.
 *
 *   TYPESAFE_API_KEY=… pnpm tsx scripts/calibrate-jev-tokens.ts --out dir slug…
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createJevClient } from '@/lib/quality/jev-client';
import { parseDesignMd, tokenEntries } from '@/lib/quality/design-md-parts';
import { prepareScreenshot, verifyTokens } from '@/lib/quality/verify-tokens';
import { colorName } from '@/lib/quality/color-names';
import type { ExtractedBrand } from '@/lib/ai/gemini';

const args = process.argv.slice(2);
const oi = args.indexOf('--out');
const outDir = oi >= 0 ? args.splice(oi, 2)[1] : 'jev-tokens';
const site = 'https://uiuxskills.com';

function brandFromYaml(md: string): Pick<ExtractedBrand, 'colors' | 'designStyles' | 'components' | 'rounded'> {
  const { tokens } = parseDesignMd(md);
  return {
    colors: tokenEntries(tokens, 'colors')
      .filter(([, v]) => typeof v === 'string')
      .map(([name, hex]) => ({ name, hex: String(hex), rationale: '' })),
    designStyles: tokens['color-scheme'] === 'dark' ? ['dark-mode'] : [],
    components: tokenEntries(tokens, 'components').map(([name, v]) => ({
      name,
      rounded: (v as Record<string, string>)?.rounded,
    })),
    rounded: tokenEntries(tokens, 'rounded').map(([name, value]) => ({ name, value: String(value) })),
  };
}

async function main() {
  const client = createJevClient({ apiKey: process.env.TYPESAFE_API_KEY ?? '' });
  mkdirSync(outDir, { recursive: true });
  let tokens = 0;
  const rows: unknown[] = [];
  for (const slug of args) {
    const html = await (await fetch(`${site}/library/${slug}`)).text();
    const shot = /https:\/\/[a-z0-9.-]+\.supabase\.co\/storage\/v1\/object\/public\/bundle-screenshots\/[^"'\s)\\]+/.exec(html)?.[0];
    if (!shot) {
      console.log(`${slug}: no screenshot`);
      continue;
    }
    const raw = await (await fetch(`${site}/library/${slug}/raw`)).text();
    const md = raw.slice(raw.indexOf('\n---\n\n---\n') + 6);
    const brand = brandFromYaml(md);
    const jpeg = await prepareScreenshot(new Uint8Array(await (await fetch(shot)).arrayBuffer()));
    writeFileSync(join(outDir, `${slug}.jpg`), jpeg);
    const report = await verifyTokens({ client, brand, screenshotJpeg: jpeg });
    tokens += report.inputTokens;
    const a = report.answers as Record<string, { choice?: string; noul?: number; probabilities?: Record<string, number> }>;
    const primary = brand.colors.find((c) => c.name === 'primary');
    console.log(
      `${slug.padEnd(12)} primary=${primary ? colorName(primary.hex) : '-'} | solid=${a.has_solid_button?.noul} cta=${a.cta_color?.choice}/${a.cta_color_rev?.choice} ` +
        `theme=${a.theme?.choice}/${a.theme_rev?.choice} (yaml ${brand.designStyles.includes('dark-mode') ? 'dark' : 'light'}) corners=${a.button_corners?.choice}/${a.button_corners_rev?.choice} ` +
        `| changes=${JSON.stringify(report.changes)} tokens=${report.inputTokens}`,
    );
    rows.push({ slug, brand, report });
  }
  writeFileSync(join(outDir, 'tokens.json'), JSON.stringify(rows, null, 2));
  console.log(`input tokens ${tokens} ≈ $${((tokens * 0.042) / 1e6).toFixed(4)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
