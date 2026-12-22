import type PgBoss from "pg-boss";
import { eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { jobs } from "../db/schema.js";
import type { ContributionKindName, IssuerStatusName, RevokeKindName } from "../chain/registry.js";

export type JobPayloadMap = {
  "register-contribution": {
    contributionId: string;
    repoId: string;
    prNumber: number;
    contributorCommitment: string;
    endorserCommitment: string;
    mergeSha: string;
    kind: ContributionKindName;
    evidenceHash: string;
  };
  "revoke-contribution": {
    contributionId: string;
    repoId: string;
    prNumber: number;
    contributorCommitment: string;
    sasAttestationPda: string;
    revokeKind: Exclude<RevokeKindName, "None">;
    revokeNote: string | null;
    revokeNoteHash: string;
    revokedByGithubId?: string;
  };
  "sync-issuer": {
    repoId: string;
    action: "authorize" | "suspend" | "reactivate";
    status: IssuerStatusName;
    authLogSeq: number;
    authLogHash: string;
  };
  "reconcile-chain": Record<string, never>;
  "sync-feedback": Record<string, never>;
};

export type JobName = keyof JobPayloadMap;

export interface JobQueue {
  enqueue<K extends JobName>(
    name: K,
    payload: JobPayloadMap[K]
  ): Promise<{ jobId: string; bossJobId: string | null }>;
}

export class PgBossJobQueue implements JobQueue {
  private readonly boss: PgBoss;
  private readonly db: AppDb;

  constructor(boss: PgBoss, db: AppDb) {
    this.boss = boss;
    this.db = db;
  }

  async enqueue<K extends JobName>(
    name: K,
    payload: JobPayloadMap[K]
  ): Promise<{ jobId: string; bossJobId: string | null }> {
    const [jobRow] = await this.db
      .insert(jobs)
      .values({
        jobType: name,
        payload: payload as unknown as Record<string, unknown>,
        status: "queued",
      })
      .returning();

    const bossJobId = await this.boss.send(name, {
      ...payload,
      auditJobId: jobRow.id,
    });

    if (bossJobId) {
      await this.db
        .update(jobs)
        .set({ bossJobId, updatedAt: new Date() })
        .where(eq(jobs.id, jobRow.id));
    }

    return { jobId: jobRow.id, bossJobId };
  }
}
