import { z } from "zod";

const DEFAULT_WEBHOOK_SECRET = "dev-webhook-secret";
const DEFAULT_SESSION_SECRET = "dev-session-secret-change-in-production";

const EnvSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().positive().default(3001),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    DATABASE_URL: z
      .string()
      .min(1)
      .default("postgresql://prooflayer:prooflayer@localhost:5432/prooflayer"),
    SOLANA_RPC_URL: z
      .string()
      .url()
      .default("http://127.0.0.1:8899")
      .refine(
        (url) => !url.toLowerCase().includes("mainnet"),
        "Mainnet RPC URLs are prohibited; devnet/localnet only"
      ),
    SOLANA_CLUSTER: z.enum(["localnet", "devnet"]).default("localnet"),
    REGISTRY_PROGRAM_ID: z
      .string()
      .min(32)
      .default("7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew"),
    RELAYER_SIGNER_BACKEND: z.enum(["local", "kms"]).default("local"),
    RELAYER_KEYPAIR_PATH: z.string().optional(),
    RELAYER_KEYPAIR_JSON: z.string().optional(),
    RELAYER_KMS_KEY_ID: z.string().optional(),
    GITHUB_APP_ID: z.coerce.number().int().positive().default(1),
    GITHUB_WEBHOOK_SECRET: z.string().min(1).default(DEFAULT_WEBHOOK_SECRET),
    GITHUB_PRIVATE_KEY: z.string().default(""),
    GITHUB_OAUTH_CLIENT_ID: z.string().default(""),
    GITHUB_OAUTH_CLIENT_SECRET: z.string().default(""),
    GITHUB_OAUTH_CALLBACK_URL: z
      .string()
      .url()
      .default("http://localhost:3001/v1/auth/github/callback"),
    SESSION_SECRET: z.string().min(16).default(DEFAULT_SESSION_SECRET),
    OPS_API_TOKEN: z.string().min(16).optional(),
    ALERT_WEBHOOK_URL: z.string().url().optional(),
    PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(60),
    RECONCILE_CRON: z.string().default("*/15 * * * *"),
    FEEDBACK_SYNC_CRON: z.string().default("*/30 * * * *"),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === "production") {
      if (cfg.GITHUB_WEBHOOK_SECRET === DEFAULT_WEBHOOK_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GITHUB_WEBHOOK_SECRET"],
          message: "Default GITHUB_WEBHOOK_SECRET is prohibited in production",
        });
      }
      if (cfg.SESSION_SECRET === DEFAULT_SESSION_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SESSION_SECRET"],
          message: "Default SESSION_SECRET is prohibited in production",
        });
      }
      if (!cfg.OPS_API_TOKEN) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["OPS_API_TOKEN"],
          message: "OPS_API_TOKEN must be configured in production",
        });
      }
    }
  });

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return EnvSchema.parse(env);
}
