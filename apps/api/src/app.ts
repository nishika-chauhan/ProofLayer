import { Hono } from "hono";
import { cors } from "hono/cors";
import type { PublicKey } from "@solana/web3.js";
import type { GitHubOAuthClient } from "./auth/session.js";
import type { RegistryChainClient } from "./chain/registry.js";
import type { Signer } from "./chain/signer.js";
import type { AppDb } from "./db/index.js";
import type { GitHubClient } from "./github/types.js";
import type { JobQueue } from "./jobs/queue.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import type { AlertSink } from "./observability/alerts.js";
import { createLogger, type AppLogger } from "./observability/logger.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createContributionRoutes } from "./routes/contributions.js";
import { createIssuerRoutes } from "./routes/issuers.js";
import { createMaintainerRoutes } from "./routes/maintainer.js";
import { createMeRoutes } from "./routes/me.js";
import { createOpsRoutes } from "./routes/ops.js";
import { createUserRoutes } from "./routes/users.js";
import { createWebhookRoutes } from "./routes/webhooks.js";

export interface AppDeps {
  db: AppDb;
  github: GitHubClient;
  oauth?: GitHubOAuthClient;
  chain: RegistryChainClient;
  signer: Signer;
  queue: JobQueue;
  programId: PublicKey;
  webhookSecret: string;
  sessionSecret?: string;
  opsApiToken?: string;
  publicBaseUrl: string;
  logger?: AppLogger;
  alerts?: AlertSink;
  rateLimitWindowMs?: number;
  rateLimitMaxRequests?: number;
  webhookRateLimitMaxRequests?: number;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const logger = deps.logger ?? createLogger();
  const sessionSecret =
    deps.sessionSecret ?? "dev-session-secret-change-in-production";

  app.use("*", async (c, next) => {
    const started = Date.now();
    await next();
    logger.info(
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs: Date.now() - started,
      },
      "HTTP request completed"
    );
  });

  app.use(
    "/v1/*",
    cors({
      origin: deps.publicBaseUrl,
      credentials: true,
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
    })
  );

  app.get("/healthz", (c) => c.json({ ok: true }));

  app.use(
    "/webhooks/*",
    createRateLimiter({
      windowMs: deps.rateLimitWindowMs ?? 60_000,
      maxRequests: deps.webhookRateLimitMaxRequests ?? 300,
    })
  );

  app.route(
    "/webhooks",
    createWebhookRoutes({
      db: deps.db,
      github: deps.github,
      chain: deps.chain,
      signer: deps.signer,
      queue: deps.queue,
      programId: deps.programId,
      webhookSecret: deps.webhookSecret,
      publicBaseUrl: deps.publicBaseUrl,
      logger,
    })
  );

  app.use(
    "/v1/*",
    createRateLimiter({
      windowMs: deps.rateLimitWindowMs ?? 60_000,
      maxRequests: deps.rateLimitMaxRequests ?? 60,
    })
  );

  if (deps.oauth) {
    app.route(
      "/v1/auth",
      createAuthRoutes({
        db: deps.db,
        oauth: deps.oauth,
        sessionSecret,
        publicBaseUrl: deps.publicBaseUrl,
      })
    );
  }

  app.route(
    "/v1/me",
    createMeRoutes({
      db: deps.db,
      sessionSecret,
    })
  );

  app.route(
    "/v1/users",
    createUserRoutes({
      db: deps.db,
    })
  );

  app.route(
    "/v1/issuers",
    createIssuerRoutes({
      db: deps.db,
      signer: deps.signer,
    })
  );

  app.route(
    "/v1/maintainer",
    createMaintainerRoutes({
      db: deps.db,
      github: deps.github,
      queue: deps.queue,
      sessionSecret,
    })
  );

  app.route(
    "/v1/contributions",
    createContributionRoutes({
      db: deps.db,
      programId: deps.programId,
    })
  );

  app.route(
    "/v1/ops",
    createOpsRoutes({
      db: deps.db,
      chain: deps.chain,
      github: deps.github,
      opsApiToken: deps.opsApiToken,
      logger,
      alerts: deps.alerts,
    })
  );

  return app;
}
