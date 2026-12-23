import { hostname } from 'node:os';
const env = process.env;
const int = (k: string, d: number) => {
  const n = Number(env[k]);
  return env[k] && Number.isFinite(n) ? n : d;
};

export const config = {
  port: int('PORT', 4000),
  instance: env.INSTANCE_NAME || hostname(),
  databaseUrl: env.DATABASE_URL || 'postgres://auction:auction@localhost:5432/auction',
  sessionSecret: env.SESSION_SECRET || 'dev-only-secret-change-me',
  devTools: (env.DEV_TOOLS ?? 'true') === 'true',
  appUrl: env.APP_URL || 'http://localhost:8080',
  auctionDefaultSeconds: int('AUCTION_DEFAULT_SECONDS', 120),
  snipeWindowSeconds: int('SNIPE_WINDOW_SECONDS', 30),
  snipeCapSeconds: int('SNIPE_CAP_SECONDS', 300),
  requireCard: (env.REQUIRE_CARD ?? 'true') === 'true',
  stripeKey: env.STRIPE_SECRET_KEY || '',
  ai: {
    provider: env.AI_PROVIDER || 'auto', // auto | gemini | groq | ollama | offline
    geminiKey: env.GEMINI_API_KEY || '',
    geminiModel: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    geminiFallback: env.GEMINI_FALLBACK_MODEL || 'gemini-3.8-flash',
    geminiUrl: env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com',
    timeoutMs: int('AI_TIMEOUT_SECONDS', 25) * 1000,
    groqKey: env.GROQ_API_KEY || '',
    groqModel: env.GROQ_MODEL || 'qwen/qwen3.8-27b',
    ollamaUrl: env.OLLAMA_URL || '',
    ollamaModel: env.OLLAMA_MODEL || 'gemma3:4b',
  },
};
if (config.stripeKey && !config.stripeKey.startsWith('sk_test_'))
  throw new Error('STRIPE_SECRET_KEY must be a test-mode key (sk_test_...)');
