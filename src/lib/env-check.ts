/**
 * Keys the live site needs to work fully, but which env.ts leaves optional
 * so local development runs without them. Missing ones are not a build
 * error (a failed build would block every later deploy): they are logged
 * once at start-up and reported by the deep health check (/api/health), so a
 * missing key shows up before users hit the feature that needs it.
 */
export type KeyCheckInput = {
  AI_PROVIDER: 'google' | 'openrouter';
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  FIRECRAWL_API_KEY?: string;
  FIREBASE_ADMIN_CREDENTIALS_B64?: string;
  RESEND_API_KEY?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  ALERT_EMAIL?: string;
};

/** What each missing key breaks, in plain words. */
const NEEDED_FOR: Record<string, string> = {
  GEMINI_API_KEY: 'reading websites and writing DESIGN.md files',
  OPENROUTER_API_KEY: 'reading websites and writing DESIGN.md files (AI_PROVIDER=openrouter)',
  ANTHROPIC_API_KEY: 'writing companion prompts',
  FIRECRAWL_API_KEY: 'scraping websites',
  FIREBASE_ADMIN_CREDENTIALS_B64: 'every sign-in',
  RESEND_API_KEY: 'email sign-in links and alert emails',
  SUPABASE_URL: 'saving website screenshots',
  SUPABASE_SERVICE_ROLE_KEY: 'saving website screenshots',
  ALERT_EMAIL: 'failure and daily-volume alert emails',
};

export function missingProductionKeys(env: KeyCheckInput): Array<{ key: string; neededFor: string }> {
  const required = [
    env.AI_PROVIDER === 'openrouter' ? 'OPENROUTER_API_KEY' : 'GEMINI_API_KEY',
    'ANTHROPIC_API_KEY',
    'FIRECRAWL_API_KEY',
    'FIREBASE_ADMIN_CREDENTIALS_B64',
    'RESEND_API_KEY',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'ALERT_EMAIL',
  ] as const;
  return required
    .filter((key) => !env[key])
    .map((key) => ({ key, neededFor: NEEDED_FOR[key] }));
}
