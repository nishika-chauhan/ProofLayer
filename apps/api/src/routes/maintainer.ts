import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { readSessionFromContext } from "../auth/session.js";
import type { AppDb } from "../db/index.js";
import {
  contributions,
  endorsements,
  githubUsers,
  issuers,
  maintainers,
  repos,
} from "../db/schema.js";
import type { GitHubClient } from "../github/types.js";
import type { JobQueue } from "../jobs/queue.js";
import { canonicalJson, sha256Hex } from "../services/commitments.js";
import { authorizeRevocation } from "../services/endorse.js";

const RevokeBodySchema = z.object({
  revokeKind: z.enum(["Correction", "Withdrawn", "Misconduct"]),
  note: z.string().max(500).optional(),
});

const MAINTAINER_PERMS = new Set(["admin", "maintain", "write"]);

export function createMaintainerRoutes(deps: {
  db: AppDb;
  github: GitHubClient;
  queue: JobQueue;
  sessionSecret: string;
}): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    const session = readSessionFromContext(c, deps.sessionSecret);
    if (!session) {
      return c.json({ error: "Authentication required" }, 401);
    }
    await next();
  });

  async function getMaintainedRepoIds(userId: bigint): Promise<bigint[]> {
    const rows = await deps.db
      .select()
      .from(maintainers)
      .where(eq(maintainers.githubUserId, userId));
    return rows
      .filter((r) => MAINTAINER_PERMS.has(r.permission))
      .map((r) => r.repoId);
  }

  app.get("/repos", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);
    const repoIds = await getMaintainedRepoIds(userId);

    if (repoIds.length === 0) {
      return c.json({ repos: [] });
    }

    const rows = await deps.db
      .select({ repo: repos, issuer: issuers })
      .from(repos)
      .innerJoin(issuers, eq(repos.repoId, issuers.repoId))
      .where(inArray(repos.repoId, repoIds));

    return c.json({
      repos: rows.map(({ repo, issuer }) => ({
        repoId: repo.repoId.toString(),
        fullName: repo.fullName,
        active: repo.active,
        issuerPda: issuer.issuerPda,
        status: issuer.status,
        issuedCount: issuer.issuedCount,
        revokedCount: issuer.revokedCount,
      })),
    });
  });

  app.get("/endorsements", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);
    const repoIds = await getMaintainedRepoIds(userId);

    if (repoIds.length === 0) {
      return c.json({ endorsements: [] });
    }

    const rows = await deps.db
      .select({
        contribution: contributions,
        endorsement: endorsements,
        repo: repos,
        contributor: githubUsers,
      })
      .from(contributions)
      .innerJoin(endorsements, eq(contributions.endorsementId, endorsements.id))
      .innerJoin(repos, eq(contributions.repoId, repos.repoId))
      .innerJoin(
        githubUsers,
        eq(contributions.contributorGithubId, githubUsers.githubUserId)
      )
      .where(inArray(contributions.repoId, repoIds))
      .orderBy(desc(contributions.createdAt));

    return c.json({
      endorsements: rows.map(
        ({ contribution, endorsement, repo, contributor }) => ({
          id: contribution.id,
          repoId: repo.repoId.toString(),
          repoFullName: repo.fullName,
          prNumber: endorsement.prNumber,
          prTitle: endorsement.prTitle,
          prUrl: endorsement.prUrl,
          contributorGithubId: contributor.githubUserId.toString(),
          contributorLogin: contributor.lastKnownLogin,
          kind: endorsement.kind,
          status: contribution.status,
          revokeKind: contribution.revokeKind,
          evidenceHash: endorsement.evidenceHash,
          contributionPda: contribution.contributionPda,
          txSignature: contribution.txSignature,
          revokeTxSignature: contribution.revokeTxSignature,
          createdAt: contribution.createdAt.toISOString(),
        })
      ),
    });
  });

  app.post("/contributions/:id/revoke", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);
    const id = c.req.param("id");

    const parsed = RevokeBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid revoke payload" }, 400);
    }

    const [contribRow] = await deps.db
      .select({
        contribution: contributions,
        endorsement: endorsements,
      })
      .from(contributions)
      .innerJoin(endorsements, eq(contributions.endorsementId, endorsements.id))
      .where(eq(contributions.id, id))
      .limit(1);

    if (!contribRow) {
      return c.json({ error: "Contribution not found" }, 404);
    }
    const { contribution: contrib, endorsement } = contribRow;
    if (contrib.status !== "active") {
      return c.json({ error: "Only active contributions can be revoked" }, 409);
    }

    const [repoRow] = await deps.db
      .select()
      .from(repos)
      .where(eq(repos.repoId, contrib.repoId))
      .limit(1);

    if (!repoRow) {
      return c.json({ error: "Repository not found" }, 404);
    }

    const note = parsed.data.note?.trim().slice(0, 500) || null;
    const authCheck = await authorizeRevocation(deps, {
      repoId: repoRow.repoId,
      installationId: repoRow.installationId,
      owner: repoRow.owner,
      repoName: repoRow.name,
      actor: { id: userId, login: session.login },
      contributorGithubId: contrib.contributorGithubId,
      originalEndorserGithubId: endorsement.endorserGithubId,
      revokeKind: parsed.data.revokeKind,
      note,
    });

    if (!authCheck.allowed) {
      return c.json({ error: authCheck.message, reason: authCheck.reason }, 403);
    }

    const revokeNoteHash = sha256Hex(
      canonicalJson({
        contributionId: contrib.id,
        revokeKind: parsed.data.revokeKind,
        note: note ?? "",
        actorGithubId: userId.toString(),
      })
    );

    await deps.queue.enqueue("revoke-contribution", {
      contributionId: contrib.id,
      repoId: contrib.repoId.toString(),
      prNumber: contrib.prNumber,
      contributorCommitment: contrib.contributorCommitment,
      sasAttestationPda: contrib.sasAttestationPda,
      revokeKind: parsed.data.revokeKind,
      revokeNote: note,
      revokeNoteHash,
      revokedByGithubId: userId.toString(),
    });

    const [updated] = await deps.db
      .select()
      .from(contributions)
      .where(and(eq(contributions.id, contrib.id)))
      .limit(1);

    return c.json({
      ok: true,
      id: contrib.id,
      status: updated?.status ?? contrib.status,
      revokeKind: updated?.revokeKind ?? parsed.data.revokeKind,
    });
  });

  return app;
}
