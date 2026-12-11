import { ImageResponse } from 'next/og';
import type { NextRequest } from 'next/server';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit/by-ip';

// Node runtime (the default): Edge is deprecated on Vercel and edge routes had
// their own cookie-exposure advisory.

const BG = '#0A0A0B';
const INK = '#F2F1EE';
const SUB = '#8E8E94';
const MUTED = '#5F5F66';
const DARK_FILL = '#1A1A20';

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

  const title = clip(p.get('t'), 80) || 'Design System';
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
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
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
                fontWeight: 700,
                marginBottom: '36px',
              }}
            >
              {initial}
            </div>

            {/* Brand name */}
            <div
              style={{
                display: 'flex',
                fontSize: '64px',
                fontWeight: 700,
                color: INK,
                lineHeight: 1.0,
                letterSpacing: '-1.5px',
                marginBottom: '10px',
              }}
            >
              {title}
            </div>

            {/* "Design System" label */}
            <div
              style={{
                display: 'flex',
                fontSize: '28px',
                fontWeight: 400,
                color: SUB,
                marginBottom: category ? '10px' : '0',
              }}
            >
              Design System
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
      // Same query → same image: let the CDN keep it for a day.
      headers: { 'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=604800' },
    },
  );
}
