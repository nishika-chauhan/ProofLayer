import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import type { RegistryChainClient } from "../chain/registry.js";
import type { AppDb } from "../db/index.js";
import { contributions, issuers, jobs } from "../db/schema.js";
import type { GitHubClient } from "../github/types.js";
import type { AlertSink } from "../observability/alerts.js";
import type { AppLogger } from "../observability/logger.js";
import { getFeedbackSummary, syncBotCommentFeedback } from "../services/feedback.js";
import {
  getLatestReconciliationRun,
  runAndRecordReconciliation,
} from "../services/reconcile.js";

function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string
): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const provided = Buffer.from(authHeader.slice("Bearer ".length), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export function createOpsRoutes(deps: {
  db: AppDb;
  chain: RegistryChainClient;
  github: GitHubClient;
  opsApiToken?: string;
  logger?: AppLogger;
  alerts?: AlertSink;
}): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    if (deps.opsApiToken) {
      const ok = verifyBearerToken(c.req.header("authorization"), deps.opsApiToken);
      if (!ok) {
        return c.json({ error: "Unauthorized ops request" }, 401);
      }
    }
    await next();
  });

  app.get("/reconciliation", async (c) => {
    const [latestRun, flaggedContribs, failedJobs, allIssuers] = await Promise.all([
      getLatestReconciliationRun(deps.db),
      deps.db
        .select()
        .from(contributions)
        .where(eq(contributions.driftFlag, true)),
      deps.db
        .select()
        .from(jobs)
        .where(eq(jobs.status, "failed"))
        .orderBy(desc(jobs.updatedAt))
        .limit(20),
      deps.db.select().from(issuers),
    ]);

    return c.json({
      latestRun: latestRun
        ? {
            id: latestRun.id,
            issuersChecked: latestRun.issuersChecked,
            contributionsChecked: latestRun.contributionsChecked,
            issuerDriftCount: latestRun.issuerDriftCount,
            contributionDriftCount: latestRun.contributionDriftCount,
            report: latestRun.reportJson,
            createdAt: latestRun.createdAt.toISOString(),
          }
        : null,
      flaggedDrifts: flaggedContribs.map((row) => ({
        contributionId: row.id,
        repoId: row.repoId.toString(),
        prNumber: row.prNumber,
        contributionPda: row.contributionPda,
        status: row.status,
        driftDetails: row.driftDetails,
        updatedAt: row.updatedAt.toISOString(),
      })),
      failedJobs: failedJobs.map((j) => ({
        id: j.id,
        jobType: j.jobType,
        attempts: j.attempts,
        lastError: j.lastError,
        updatedAt: j.updatedAt.toISOString(),
      })),
      issuersCount: allIssuers.length,
    });
  });

  app.post("/reconciliation/run", async (c) => {
    const report = await runAndRecordReconciliation(deps.db, deps.chain, {
      logger: deps.logger,
      alerts: deps.alerts,
    });
    return c.json(report);
  });

  app.get("/feedback", async (c) => {
    const summary = await getFeedbackSummary(deps.db);
    return c.json(summary);
  });

  app.post("/feedback/sync", async (c) => {
    const synced = await syncBotCommentFeedback(
      deps.db,
      deps.github,
      deps.logger
    );
    return c.json(synced);
  });

  return app;
}
