export type RateLimitConfiguration = 'configured' | 'disabled' | 'unavailable';

export function redisRateLimitConfiguration(input: {
  nodeEnv: string;
  redisUrl?: string;
  redisToken?: string;
}): RateLimitConfiguration {
  if (input.redisUrl && input.redisToken) return 'configured';
  return input.nodeEnv === 'production' ? 'unavailable' : 'disabled';
}

/** Generation limits. The /generate footer copy reads these, so they stay in step. */
export const ANON_FREE_RUNS = 1;
export const ANON_NETWORK_RUNS_PER_HOUR = 3;
export const SIGNED_IN_RUNS_PER_HOUR = 10;
