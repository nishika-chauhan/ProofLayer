import { PublicKey } from "@solana/web3.js";
import { eq, sql } from "drizzle-orm";
import type PgBoss from "pg-boss";
import type { RegistryChainClient } from "../chain/registry.js";
import type { AppDb } from "../db/index.js";
import { authorizationLog, contributions, issuers, jobs } from "../db/schema.js";
import type { GitHubClient } from "../github/types.js";
import type { AlertSink } from "../observability/alerts.js";
import type { AppLogger } from "../observability/logger.js";
import { syncBotCommentFeedback } from "../services/feedback.js";
import { runAndRecordReconciliation } from "../services/reconcile.js";
import type { JobPayloadMap } from "./queue.js";

export interface WorkerDeps {
  db: AppDb;
  chain: RegistryChainClient;
  github?: GitHubClient;
  logger?: AppLogger;
  alerts?: AlertSink;
}

async function markJobRunning(db: AppDb, auditJobId?: string): Promise<void> {
  if (!auditJobId) return;
  await db
    .update(jobs)
    .set({
      status: "running",
      attempts: sql`${jobs.attempts} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, auditJobId));
}

async function markJobCompleted(
  db: AppDb,
  auditJobId?: string,
  txSignature?: string
): Promise<void> {
  if (!auditJobId) return;
  await db
    .update(jobs)
    .set({
      status: "completed",
      txSignature: txSignature ?? null,
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, auditJobId));
}

async function markJobFailed(
  deps: WorkerDeps,
  jobType: string,
  err: unknown,
  context: Record<string, unknown>,
  auditJobId?: string
): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  if (auditJobId) {
    await deps.db
      .update(jobs)
      .set({
        status: "failed",
        lastError: message,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, auditJobId));
  }

  deps.logger?.error(
    { jobType, auditJobId, error: message, ...context },
    `Job ${jobType} failed`
  );

  if (deps.alerts) {
    await deps.alerts.notify({
      severity: "critical",
      kind: "job_failed",
      summary: `${jobType} job failed: ${message}`,
      details: {
        jobType,
        auditJobId: auditJobId ?? null,
        error: message,
        ...context,
      },
      timestamp: new Date().toISOString(),
    });
  }
}

export async function processRegisterContributionJob(
  deps: WorkerDeps,
  payload: JobPayloadMap["register-contribution"] & { auditJobId?: string }
): Promise<string> {
  await markJobRunning(deps.db, payload.auditJobId);
  try {
    const repoId = BigInt(payload.repoId);
    const res = await deps.chain.registerContribution({
      repoId,
      prNumber: payload.prNumber,
      contributorCommitment: Buffer.from(payload.contributorCommitment, "hex"),
      endorserCommitment: Buffer.from(payload.endorserCommitment, "hex"),
      mergeSha: Buffer.from(payload.mergeSha, "hex"),
      kind: payload.kind,
      evidenceHash: Buffer.from(payload.evidenceHash, "hex"),
    });

    const now = new Date();
    await deps.db
      .update(contributions)
      .set({
        status: "active",
        contributionPda: res.contributionPda,
        sasAttestationPda: res.sasAttestationPda,
        txSignature: res.txSignature,
        issuedAt: now,
        updatedAt: now,
      })
      .where(eq(contributions.id, payload.contributionId));

    await deps.db
      .update(issuers)
      .set({
        issuedCount: sql`${issuers.issuedCount} + 1`,
        updatedAt: now,
      })
      .where(eq(issuers.repoId, repoId));

    await markJobCompleted(deps.db, payload.auditJobId, res.txSignature);
    deps.logger?.info(
      {
        jobType: "register-contribution",
        contributionId: payload.contributionId,
        repoId: payload.repoId,
        prNumber: payload.prNumber,
        txSignature: res.txSignature,
      },
      "Registered contribution on-chain"
    );
    return res.txSignature;
  } catch (err) {
    await deps.db
      .update(contributions)
      .set({ status: "failed", updatedAt: new Date() })
      .where(eq(contributions.id, payload.contributionId));
    await markJobFailed(
      deps,
      "register-contribution",
      err,
      {
        contributionId: payload.contributionId,
        repoId: payload.repoId,
        prNumber: payload.prNumber,
      },
      payload.auditJobId
    );
    throw err;
  }
}

export async function processRevokeContributionJob(
  deps: WorkerDeps,
  payload: JobPayloadMap["revoke-contribution"] & { auditJobId?: string }
): Promise<string> {
  await markJobRunning(deps.db, payload.auditJobId);
  try {
    const repoId = BigInt(payload.repoId);
    const txSignature = await deps.chain.revokeContribution({
      repoId,
      prNumber: payload.prNumber,
      contributorCommitment: Buffer.from(payload.contributorCommitment, "hex"),
      sasAttestation: new PublicKey(payload.sasAttestationPda),
      revokeKind: payload.revokeKind,
      noteHash: Buffer.from(payload.revokeNoteHash, "hex"),
    });

    const now = new Date();
    await deps.db
      .update(contributions)
      .set({
        status: "revoked",
        revokeKind: payload.revokeKind,
        revokeNote: payload.revokeNote,
        revokeNoteHash: payload.revokeNoteHash,
        revokedByGithubId: payload.revokedByGithubId
          ? BigInt(payload.revokedByGithubId)
          : null,
        revokeTxSignature: txSignature,
        updatedAt: now,
      })
      .where(eq(contributions.id, payload.contributionId));

    await deps.db
      .update(issuers)
      .set({
        revokedCount: sql`${issuers.revokedCount} + 1`,
        updatedAt: now,
      })
      .where(eq(issuers.repoId, repoId));

    await markJobCompleted(deps.db, payload.auditJobId, txSignature);
    deps.logger?.info(
      {
        jobType: "revoke-contribution",
        contributionId: payload.contributionId,
        repoId: payload.repoId,
        revokeKind: payload.revokeKind,
        txSignature,
      },
      "Revoked contribution on-chain"
    );
    return txSignature;
  } catch (err) {
    await markJobFailed(
      deps,
      "revoke-contribution",
      err,
      {
        contributionId: payload.contributionId,
        repoId: payload.repoId,
        revokeKind: payload.revokeKind,
      },
      payload.auditJobId
    );
    throw err;
  }
}

export async function processSyncIssuerJob(
  deps: WorkerDeps,
  payload: JobPayloadMap["sync-issuer"] & { auditJobId?: string }
): Promise<string> {
  await markJobRunning(deps.db, payload.auditJobId);
  try {
    const repoId = BigInt(payload.repoId);
    let txSignature: string;
    if (payload.action === "authorize") {
      const existing = await deps.chain.fetchIssuer(repoId);
      if (existing) {
        txSignature = await deps.chain.setIssuerStatus(repoId, "Active");
      } else {
        txSignature = await deps.chain.registerIssuer(
          repoId,
          Buffer.from(payload.authLogHash, "hex")
        );
      }
    } else {
      txSignature = await deps.chain.setIssuerStatus(repoId, payload.status);
    }

    const now = new Date();
    await deps.db
      .update(issuers)
      .set({
        status: payload.status,
        authLogHash: payload.authLogHash,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(issuers.repoId, repoId));

    await deps.db
      .update(authorizationLog)
      .set({ onChainTxSignature: txSignature })
      .where(eq(authorizationLog.seq, payload.authLogSeq));

    await markJobCompleted(deps.db, payload.auditJobId, txSignature);
    deps.logger?.info(
      {
        jobType: "sync-issuer",
        repoId: payload.repoId,
        action: payload.action,
        status: payload.status,
        txSignature,
      },
      "Synced issuer on-chain"
    );
    return txSignature;
  } catch (err) {
    await markJobFailed(
      deps,
      "sync-issuer",
      err,
      { repoId: payload.repoId, action: payload.action },
      payload.auditJobId
    );
    throw err;
  }
}

export async function registerWorkers(
  boss: PgBoss,
  deps: WorkerDeps,
  reconcileCron: string,
  feedbackSyncCron = "*/30 * * * *"
): Promise<void> {
  await boss.createQueue("register-contribution");
  await boss.createQueue("revoke-contribution");
  await boss.createQueue("sync-issuer");
  await boss.createQueue("reconcile-chain");
  await boss.createQueue("sync-feedback");

  await boss.work<JobPayloadMap["register-contribution"] & { auditJobId?: string }>(
    "register-contribution",
    async (jobList) => {
      for (const job of jobList) {
        await processRegisterContributionJob(deps, job.data);
      }
    }
  );

  await boss.work<JobPayloadMap["revoke-contribution"] & { auditJobId?: string }>(
    "revoke-contribution",
    async (jobList) => {
      for (const job of jobList) {
        await processRevokeContributionJob(deps, job.data);
      }
    }
  );

  await boss.work<JobPayloadMap["sync-issuer"] & { auditJobId?: string }>(
    "sync-issuer",
    async (jobList) => {
      for (const job of jobList) {
        await processSyncIssuerJob(deps, job.data);
      }
    }
  );

  await boss.work("reconcile-chain", async () => {
    await runAndRecordReconciliation(deps.db, deps.chain, {
      logger: deps.logger,
      alerts: deps.alerts,
    });
  });

  await boss.work("sync-feedback", async () => {
    if (deps.github) {
      await syncBotCommentFeedback(deps.db, deps.github, deps.logger);
    }
  });

  await boss.schedule("reconcile-chain", reconcileCron);
  await boss.schedule("sync-feedback", feedbackSyncCron);
}
