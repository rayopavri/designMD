/**
 * Validated environment variables.
 * Always import from here; never use process.env.X directly in app code.
 */
import { normalizeAppUrl } from './app-url';
import { z } from 'zod';
import { missingProductionKeys } from './env-check';

// z.coerce.boolean() would read "false" as true; envBoolean reads it right.
const envBoolean = z.preprocess((value) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}, z.boolean());

const EnvSchema = z.object({
  // Database
  DATABASE_URL: z.string().url(),

  // Storage (Supabase Storage — durable website screenshots for the detail hero).
  // Server-only; never expose the service-role key to the client.
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),

  // Firebase Admin (server-side)
  FIREBASE_ADMIN_CREDENTIALS_B64: z.string().min(1).optional(),

  // Firebase client (NEXT_PUBLIC_*)
  NEXT_PUBLIC_FIREBASE_API_KEY: z.string().min(1).optional(),
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: z.string().min(1).optional(),
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: z.string().min(1).optional(),
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: z.string().min(1).optional(),
  NEXT_PUBLIC_FIREBASE_APP_ID: z.string().min(1).optional(),
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: z.string().min(1).optional(),

  // AI APIs
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  GEMINI_API_KEY: z.string().min(1).optional(),
  FIRECRAWL_API_KEY: z.string().min(1).optional(),

  // AI provider switch for Gemini-owned calls (see src/lib/ai/openrouter.ts).
  // Direct Gemini is the default; AI_PROVIDER='openrouter' explicitly selects
  // OpenRouter for extraction/authoring and requires OPENROUTER_API_KEY. This
  // is not an automatic fallback and never routes the Anthropic companion call.
  AI_PROVIDER: z.enum(['google', 'openrouter']).default('google'),
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  OPENROUTER_MODEL: z.string().min(1).default('google/gemini-3.5-flash'),
  OPENROUTER_REASONING_EFFORT: z.enum(['low', 'medium', 'high']).default('medium'),
  // Thinking level for the Gemini brand-extraction calls. Unset keeps the
  // model's default (what production has always run). Set it only after
  // `pnpm bench` shows the lower level holds the Jev quality score.
  GEMINI_EXTRACT_THINKING: z.enum(['minimal', 'low', 'medium', 'high']).optional(),
  // TypeSafe Jev (System One model): scores DESIGN.md quality, checks tokens
  // against the screenshot and drives the background rewrite loop. Optional:
  // without a key the pipeline uses the coverage score and skips the loop.
  TYPESAFE_API_KEY: z.string().min(1).optional(),
  TYPESAFE_MODEL: z.string().min(1).default('jev-1.14.0'),

  // Email
  RESEND_API_KEY: z.string().min(1).optional(),
  // Sender identity for transactional email (sign-in links, notifications).
  // Must be on a domain verified in Resend (SPF/DKIM/DMARC) or mail lands in
  // spam / is rejected. Change this once uiuxskills.com is verified.
  EMAIL_FROM: z.string().min(1).default('UIUXskills <hello@uiuxskills.com>'),
  // Where to send "generations are failing" alerts (failure-alert.ts). Off when unset.
  ALERT_EMAIL: z.string().email().optional(),

  // Rate limiting
  UPSTASH_REDIS_REST_URL: z.string().url().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().min(1).optional(),

  // QStash (durable task queue — required in production; replaces fragile
  // fire-and-forget dispatch on Vercel).
  QSTASH_TOKEN: z.string().min(1).optional(),
  QSTASH_CURRENT_SIGNING_KEY: z.string().min(1).optional(),
  QSTASH_NEXT_SIGNING_KEY: z.string().min(1).optional(),

  // Security
  RATE_LIMIT_SECRET: z.string().min(32).optional(),
  TAKEDOWN_SECRET: z.string().min(32).optional(),
  // Bearer token the Vercel Cron supervisor must present. When unset (local
  // dev), the supervisor route falls back to the internal task token so it
  // can still be invoked manually.
  CRON_SECRET: z.string().min(16).optional(),

  // Bulk-upload supervisor: max generation jobs (across all batches) the
  // dispatcher lets run concurrently. Bounds downstream API pressure
  // (Firecrawl / Gemini / Anthropic) and Vercel function fan-out.
  BULK_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),
  // Daily message quota of the QStash plan. Bulk re-runs stop at 70% of it so
  // they can't block everyone else's runs (queue/daily-budget.ts). Raise it
  // when the plan changes.
  QSTASH_DAILY_MESSAGES: z.coerce.number().int().positive().default(1000),

  // Safe Browsing
  GOOGLE_SAFE_BROWSING_API_KEY: z.string().min(1).optional(),

  // Local/test-only worker dispatch. Production always uses signed QStash
  // delivery, so opt-in is required outside those environments as well.
  INLINE_TASKS: envBoolean.default(false),
  // Spend controls for /api/generate and owner re-runs (editors exempt).
  // GENERATION_DISABLED=true pauses every new run at once. The daily cap is
  // the most runs the whole site starts per UTC day; an email goes to
  // ALERT_EMAIL when 80% of it is used.
  GENERATION_DISABLED: envBoolean.default(false),
  GENERATION_DAILY_CAP: z.coerce.number().int().positive().default(300),
  INTERNAL_TASK_TOKEN: z.string().min(16).optional(),
  CLOUD_TASKS_QUEUE_GENERATOR: z.string().optional(),
  CLOUD_TASKS_QUEUE_DISCOVERY: z.string().optional(),
  GCP_PROJECT_ID: z.string().optional(),
  GCP_LOCATION: z.string().default('us-central1'),

  // App
  NEXT_PUBLIC_APP_URL: z.preprocess(normalizeAppUrl, z.string().url()).default('http://localhost:3000'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
}).superRefine((value, ctx) => {
  // Development and test intentionally retain the optional local fallbacks;
  // production must have every credential that protects public automation.
  if (value.NODE_ENV === 'production' && !value.CRON_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['CRON_SECRET'],
      message: 'CRON_SECRET is required in production.',
    });
  }

  if (value.NODE_ENV === 'production' && !value.UPSTASH_REDIS_REST_URL) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['UPSTASH_REDIS_REST_URL'],
      message: 'UPSTASH_REDIS_REST_URL is required in production.',
    });
  }

  if (value.NODE_ENV === 'production' && !value.UPSTASH_REDIS_REST_TOKEN) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['UPSTASH_REDIS_REST_TOKEN'],
      message: 'UPSTASH_REDIS_REST_TOKEN is required in production.',
    });
  }

  if (value.NODE_ENV === 'production' && !value.RATE_LIMIT_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['RATE_LIMIT_SECRET'],
      message: 'RATE_LIMIT_SECRET is required in production.',
    });
  }

  const qstashRequired = value.NODE_ENV === 'production' || Boolean(value.QSTASH_TOKEN);
  if (qstashRequired && !value.QSTASH_TOKEN) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['QSTASH_TOKEN'],
      message: 'QSTASH_TOKEN is required in production.',
    });
  }

  if (qstashRequired && !value.QSTASH_CURRENT_SIGNING_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['QSTASH_CURRENT_SIGNING_KEY'],
      message: 'QSTASH_CURRENT_SIGNING_KEY is required when QSTASH_TOKEN is configured and in production.',
    });
  }

  if (qstashRequired && !value.QSTASH_NEXT_SIGNING_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['QSTASH_NEXT_SIGNING_KEY'],
      message: 'QSTASH_NEXT_SIGNING_KEY is required when QSTASH_TOKEN is configured and in production.',
    });
  }

  if (value.NODE_ENV === 'production' && value.INLINE_TASKS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['INLINE_TASKS'],
      message: 'INLINE_TASKS must be false in production.',
    });
  }
});

// Optional fields stay optional during Phase 1A so the app boots without
// every API key set. We'll tighten this as we wire each feature in.
// Treat empty strings as missing (Zod .optional() only accepts undefined).
const rawEnv = Object.fromEntries(
  Object.entries(process.env).map(([k, v]) => [k, v === '' ? undefined : v])
);
export const env = EnvSchema.parse(rawEnv);
export type Env = z.infer<typeof EnvSchema>;

// Keys the live site needs but local development can skip: not a build error
// (that would block every later deploy), but said loudly in the logs once per
// server start, and reported by the deep health check (/api/health?deep=1).
// The build phase is skipped: only a running server should report.
if (env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build') {
  const missing = missingProductionKeys(env);
  if (missing.length > 0) {
    console.error(
      '[env] missing production keys: ' + missing.map((m) => `${m.key} (needed for ${m.neededFor})`).join('; '),
    );
  }
}
