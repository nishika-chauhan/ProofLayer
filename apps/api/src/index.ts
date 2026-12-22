import { serve } from "@hono/node-server";
import { Connection, PublicKey } from "@solana/web3.js";
import PgBoss from "pg-boss";
import { createApp } from "./app.js";
import { LiveGitHubOAuthClient } from "./auth/session.js";
import { SolanaRegistryClient } from "./chain/registry.js";
import { createSignerFromConfig } from "./chain/signer.js";
import { loadConfig } from "./config.js";
import { createDb, createPgPool, ensurePgSchema } from "./db/index.js";
import { OctokitGitHubClient } from "./github/octokitClient.js";
import { PgBossJobQueue } from "./jobs/queue.js";
import { registerWorkers } from "./jobs/workers.js";
import { WebhookAlertSink } from "./observability/alerts.js";
import { createLogger } from "./observability/logger.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  const alerts = new WebhookAlertSink(logger, config.ALERT_WEBHOOK_URL);

  const pool = createPgPool(config.DATABASE_URL);
  await ensurePgSchema(pool);
  const db = createDb(pool);

  const { signer, ephemeral } = createSignerFromConfig({
    backend: config.RELAYER_SIGNER_BACKEND,
    keypairJson: config.RELAYER_KEYPAIR_JSON,
    keypairPath: config.RELAYER_KEYPAIR_PATH,
    kmsKeyId: config.RELAYER_KMS_KEY_ID,
    allowEphemeralFallback: config.NODE_ENV !== "production",
  });

  if (ephemeral) {
    logger.warn(
      { relayer: signer.publicKey.toBase58() },
      "No RELAYER_KEYPAIR_JSON or RELAYER_KEYPAIR_PATH provided; generated ephemeral dev keypair"
    );
  }

  const programId = new PublicKey(config.REGISTRY_PROGRAM_ID);
  const connection = new Connection(config.SOLANA_RPC_URL, "confirmed");
  const chain = new SolanaRegistryClient(connection, signer, programId);

  try {
    const onChainConfig = await chain.fetchConfig();
    if (onChainConfig && !onChainConfig.relayer.equals(signer.publicKey)) {
      logger.warn(
        {
          configuredRelayer: signer.publicKey.toBase58(),
          onChainRelayer: onChainConfig.relayer.toBase58(),
        },
        "Local relayer pubkey does not match on-chain Config.relayer"
      );
    }
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      "Could not inspect on-chain Config PDA at startup"
    );
  }

  const github = new OctokitGitHubClient(
    config.GITHUB_APP_ID,
    config.GITHUB_PRIVATE_KEY
  );
  const oauth = new LiveGitHubOAuthClient(
    config.GITHUB_OAUTH_CLIENT_ID,
    config.GITHUB_OAUTH_CLIENT_SECRET,
    config.GITHUB_OAUTH_CALLBACK_URL
  );

  const boss = new PgBoss(config.DATABASE_URL);
  await boss.start();
  await registerWorkers(
    boss,
    { db, chain, github, logger, alerts },
    config.RECONCILE_CRON,
    config.FEEDBACK_SYNC_CRON
  );
  const queue = new PgBossJobQueue(boss, db);

  const app = createApp({
    db,
    github,
    oauth,
    chain,
    signer,
    queue,
    programId,
    webhookSecret: config.GITHUB_WEBHOOK_SECRET,
    sessionSecret: config.SESSION_SECRET,
    opsApiToken: config.OPS_API_TOKEN,
    publicBaseUrl: config.PUBLIC_BASE_URL,
    logger,
    alerts,
    rateLimitWindowMs: config.RATE_LIMIT_WINDOW_MS,
    rateLimitMaxRequests: config.RATE_LIMIT_MAX_REQUESTS,
  });

  serve({ fetch: app.fetch, port: config.PORT }, () => {
    logger.info(
      {
        port: config.PORT,
        cluster: config.SOLANA_CLUSTER,
        relayer: signer.publicKey.toBase58(),
        signerBackend: config.RELAYER_SIGNER_BACKEND,
      },
      "ProofLayer API listening (UNAUDITED - devnet/localnet only)"
    );
  });
}

main().catch((err) => {
  const logger = createLogger();
  logger.fatal({ err: err instanceof Error ? err.message : String(err) }, "Startup failed");
  process.exit(1);
});
