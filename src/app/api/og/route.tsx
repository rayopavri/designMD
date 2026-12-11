import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import type { NextRequest } from 'next/server';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit/by-ip';
import { BG, INK, MUTED, SUB, SURFACE_2 } from '@/lib/ui-data/tokens';

// Node runtime (the default): Edge is deprecated on Vercel and edge routes had
// their own cookie-exposure advisory.

// Placeholder swatch when a bundle has fewer than four colours.
const DARK_FILL = SURFACE_2;

// Satori takes ttf/otf/woff only (not the site's variable woff2), so the card
// uses static Schibsted Grotesk instances (OFL, from @fontsource 5.3.1).
// next.config.ts traces this folder into the function.
const FONT_DIR = join(process.cwd(), 'src/app/api/og/fonts');
const fonts = Promise.all([
  readFile(join(FONT_DIR, 'schibsted-grotesk-latin-400-normal.woff')),
  readFile(join(FONT_DIR, 'schibsted-grotesk-latin-500-normal.woff')),
]).then(([regular, medium]) => [
  { name: 'Schibsted Grotesk', data: regular, weight: 400 as const, style: 'normal' as const },
  { name: 'Schibsted Grotesk', data: medium, weight: 500 as const, style: 'normal' as const },
]);

function contrastColor(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.5 ? BG : INK;
}

const HEX6 = /^[0-9a-fA-F]{6}$/;
const clip = (v: string | null, max: number) => (v ?? '').slice(0, max);

export async function GET(request: NextRequest) {
  // Generous: link-preview crawlers share IPs. Each image costs a render.
  const rl = await rateLimitByIp(request, { limit: 120, window: '1 m', prefix: 'rl:og' });
  if (!rl.ok) return tooManyRequests(rl);

  const p = request.nextUrl.searchParams;

  const title = clip(p.get('t'), 80) || 'Design system';
  const colorsRaw = clip(p.get('c'), 6 * 7);
  const initial = (clip(p.get('i'), 1) || title[0] || '?').toUpperCase();
  const brandParam = p.get('b') ?? '';
  const brandHex = HEX6.test(brandParam) ? brandParam : '8B7BFF';
  const category = clip(p.get('cat'), 40);

  const palette = colorsRaw
    .split(',')
    .filter((c) => HEX6.test(c))
    .map(c => `#${c}`)
    .slice(0, 6);

  while (palette.length < 4) palette.push(DARK_FILL);

  // Long names step down so they stay within about three lines.
  const titleSize = title.length > 40 ? 40 : title.length > 22 ? 50 : 64;

  const brandColor = `#${brandHex}`;
  const textOnBrand = contrastColor(brandColor);

  const rows: [string, string | undefined][] = [];
  for (let i = 0; i < palette.length; i += 2) {
    rows.push([palette[i], palette[i + 1]]);
  }

  return new ImageResponse(
    (
      <div
        style={{
          display: 'flex',
          width: '1200px',
          height: '630px',
          background: BG,
          overflow: 'hidden',
          fontFamily: 'Schibsted Grotesk',
        }}
      >
        {/* Left — text */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            width: '580px',
            padding: '60px',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {/* Brand avatar */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '72px',
                height: '72px',
                borderRadius: '50%',
                background: brandColor,
                color: textOnBrand,
                fontSize: '30px',
                fontWeight: 500,
                marginBottom: '36px',
              }}
            >
              {initial}
            </div>

            {/* Brand name */}
            <div
              style={{
                display: 'flex',
                fontSize: `${titleSize}px`,
                fontWeight: 500,
                color: INK,
                lineHeight: 1.04,
                letterSpacing: `${(-0.022 * titleSize).toFixed(2)}px`,
                marginBottom: '14px',
                wordBreak: 'break-word',
              }}
            >
              {title}
            </div>

            {/* "Design system" label */}
            <div
              style={{
                display: 'flex',
                fontSize: '28px',
                fontWeight: 400,
                color: SUB,
                marginBottom: category ? '10px' : '0',
              }}
            >
              Design system
            </div>

            {/* Category */}
            {category ? (
              <div
                style={{
                  display: 'flex',
                  fontSize: '20px',
                  color: MUTED,
                }}
              >
                {category}
              </div>
            ) : null}
          </div>

          {/* Site URL */}
          <div style={{ display: 'flex', fontSize: '18px', color: MUTED }}>
            uiuxskills.com
          </div>
        </div>

        {/* Right — palette swatches */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            padding: '40px 40px 40px 0',
            gap: '10px',
          }}
        >
          {rows.map(([a, b], ri) => (
            <div
              key={ri}
              style={{ display: 'flex', flex: 1, gap: '10px' }}
            >
              <div
                style={{
                  flex: 1,
                  background: a,
                  borderRadius: '16px',
                }}
              />
              {b ? (
                <div
                  style={{
                    flex: 1,
                    background: b,
                    borderRadius: '16px',
                  }}
                />
              ) : null}
            </div>
          ))}
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      fonts: await fonts,
      // Same query → same image: let the CDN keep it for a day.
      headers: { 'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=604800' },
    },
  );
}
