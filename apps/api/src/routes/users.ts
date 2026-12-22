import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AppDb } from "../db/index.js";
import {
  claims,
  contributions,
  endorsements,
  githubUsers,
  issuers,
  repos,
  walletLinks,
} from "../db/schema.js";

export function createUserRoutes(deps: { db: AppDb }): Hono {
  const app = new Hono();

  app.get("/:idOrHandle", async (c) => {
    const param = c.req.param("idOrHandle");
    const isNumeric = /^\d+$/.test(param);

    const userRows = isNumeric
      ? await deps.db
          .select()
          .from(githubUsers)
          .where(eq(githubUsers.githubUserId, BigInt(param)))
          .limit(1)
      : await deps.db
          .select()
          .from(githubUsers)
          .where(sql`LOWER(${githubUsers.lastKnownLogin}) = LOWER(${param})`)
          .limit(1);

    if (userRows.length === 0) {
      return c.json({
        found: false,
        isPublic: false,
        user: null,
        wallets: [],
        records: [],
      });
    }

    const user = userRows[0];
    const [claimRow] = await deps.db
      .select()
      .from(claims)
      .where(eq(claims.githubUserId, user.githubUserId))
      .limit(1);

    // Return an indistinguishable response for unknown IDs and private/unopted profiles
    // so /v1/users/:idOrHandle cannot be used as a GitHub ID enumeration oracle.
    if (!claimRow?.isPublic) {
      return c.json({
        found: false,
        isPublic: false,
        user: null,
        wallets: [],
        records: [],
      });
    }

    const records = await deps.db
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
      .where(
        and(
          eq(contributions.contributorGithubId, user.githubUserId),
          eq(contributions.status, "active"),
          eq(contributions.visibilityState, "claimed")
        )
      )
      .orderBy(desc(endorsements.prMergedAt));

    const wallets = await deps.db
      .select()
      .from(walletLinks)
      .where(
        and(
          eq(walletLinks.githubUserId, user.githubUserId),
          isNotNull(walletLinks.verifiedAt)
        )
      );

    return c.json({
      found: true,
      isPublic: true,
      user: {
        githubUserId: user.githubUserId.toString(),
        login: user.lastKnownLogin,
      },
      wallets: wallets.map((w) => ({
        walletPubkey: w.walletPubkey,
        verifiedAt: w.verifiedAt?.toISOString() ?? null,
      })),
      records: records.map(({ contribution, endorsement, repo, issuer }) => ({
        id: contribution.id,
        repoId: repo.repoId.toString(),
        repoFullName: repo.fullName,
        issuerPda: issuer.issuerPda,
        prNumber: endorsement.prNumber,
        prTitle: endorsement.prTitle,
        prUrl: endorsement.prUrl,
        prMergedAt: endorsement.prMergedAt.toISOString(),
        kind: endorsement.kind,
        evidenceHash: endorsement.evidenceHash,
        contributionPda: contribution.contributionPda,
        sasAttestationPda: contribution.sasAttestationPda,
        txSignature: contribution.txSignature,
      })),
    });
  });

  return app;
}
