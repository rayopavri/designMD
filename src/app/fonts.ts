import localFont from 'next/font/local';

/**
 * Self-hosted variable faces (OFL, see ./fonts). next/font preloads them and
 * generates size-adjusted fallbacks, so swapping in causes no layout shift.
 * Inline styles reach them through the --sans / --mono variables in globals.css.
 */
export const sans = localFont({
  src: './fonts/schibsted-grotesk-latin-wght-normal.woff2',
  weight: '400 900',
  display: 'swap',
  variable: '--font-sans',
  fallback: ['system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
});

export const mono = localFont({
  src: './fonts/jetbrains-mono-latin-wght-normal.woff2',
  weight: '100 800',
  display: 'swap',
  variable: '--font-mono',
  fallback: ['ui-monospace', 'SF Mono', 'Menlo', 'monospace'],
});
