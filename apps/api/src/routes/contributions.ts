import { Hono } from "hono";
import type { PublicKey } from "@solana/web3.js";
import { eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { contributions, endorsements, issuers, repos } from "../db/schema.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createContributionRoutes(deps: {
  db: AppDb;
  programId: PublicKey;
}): Hono {
  const app = new Hono();

  app.get("/:id", async (c) => {
    const id = c.req.param("id");
    const whereClause = UUID_RE.test(id)
      ? eq(contributions.id, id)
      : eq(contributions.contributionPda, id);

    const rows = await deps.db
      .select({
        contribution: contributions,
        endorsement: endorsements,
        repo: repos,
        issuer: issuers,
      })
      .from(contributions)
      .innerJoin(endorsements, eq(contributions.endorsementId, endorsements.id))
      .innerJoin(repos, eq(contributions.repoId, repos.repoId))
      .innerJoin(issuers, eq(contributions.repoId, issuers.repoId))
      .where(whereClause)
      .limit(1);

    if (rows.length === 0 || rows[0].contribution.visibilityState === "removed") {
      return c.json({
        id,
        status: "never_issued" as const,
        issuer: null,
        repo: null,
        pr: null,
        kind: null,
        evidenceHash: null,
        revokeKind: null,
        revokeNoteHash: null,
        chain: null,
      });
    }

    const { contribution, endorsement, repo, issuer } = rows[0];
    const apiStatus =
      contribution.status === "active"
        ? "active"
        : contribution.status === "revoked"
          ? "revoked"
          : "never_issued";

    return c.json({
      id: contribution.id,
      status: apiStatus,
      issuer: {
        repoId: issuer.repoId.toString(),
        issuerPda: issuer.issuerPda,
        status: issuer.status,
      },
      repo: {
        repoId: repo.repoId.toString(),
        fullName: repo.fullName,
      },
      pr: {
        number: endorsement.prNumber,
        title: endorsement.prTitle,
        url: endorsement.prUrl,
        mergedAt: endorsement.prMergedAt.toISOString(),
        mergeSha: endorsement.mergeSha,
      },
      kind: endorsement.kind,
      note: endorsement.note,
      touchedPaths: endorsement.touchedPaths,
      languages: endorsement.languages,
      evidenceHash: endorsement.evidenceHash,
      revokeKind: contribution.revokeKind,
      revokeNote: contribution.revokeNote,
      revokeNoteHash: contribution.revokeNoteHash,
      chain: {
        programId: deps.programId.toBase58(),
        contributionPda: contribution.contributionPda,
        sasAttestationPda: contribution.sasAttestationPda,
        txSignature: contribution.txSignature,
        revokeTxSignature: contribution.revokeTxSignature,
      },
      driftFlag: contribution.driftFlag,
    });
  });

  return app;
}
