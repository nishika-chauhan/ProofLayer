import { asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Signer } from "../chain/signer.js";
import type { AppDb } from "../db/index.js";
import {
  authorizationLog,
  issuers,
  maintainers,
  repos,
} from "../db/schema.js";
import { verifyAuthorizationLogChain } from "../services/authLog.js";

export function createIssuerRoutes(deps: { db: AppDb; signer: Signer }): Hono {
  const app = new Hono();

  app.get("/:repoId", async (c) => {
    const rawRepoId = c.req.param("repoId");
    if (!/^\d+$/.test(rawRepoId)) {
      return c.json({ error: "Invalid numeric repoId" }, 400);
    }
    const repoId = BigInt(rawRepoId);

    const [repoRow] = await deps.db
      .select()
      .from(repos)
      .where(eq(repos.repoId, repoId))
      .limit(1);

    const [issuerRow] = await deps.db
      .select()
      .from(issuers)
      .where(eq(issuers.repoId, repoId))
      .limit(1);

    if (!repoRow || !issuerRow) {
      return c.json({ error: "Issuer not found" }, 404);
    }

    const maintainerRows = await deps.db
      .select()
      .from(maintainers)
      .where(eq(maintainers.repoId, repoId));

    const authorizedMaintainers = maintainerRows.filter((m) =>
      ["admin", "maintain", "write"].includes(m.permission)
    );

    const allLogs = await deps.db
      .select()
      .from(authorizationLog)
      .orderBy(asc(authorizationLog.seq));

    const chainCheck = verifyAuthorizationLogChain(
      allLogs,
      deps.signer.publicKey
    );

    const repoLogs = allLogs.filter((l) => l.repoId === repoId);

    return c.json({
      repo: {
        repoId: repoRow.repoId.toString(),
        fullName: repoRow.fullName,
        owner: repoRow.owner,
        name: repoRow.name,
        active: repoRow.active,
      },
      issuer: {
        issuerPda: issuerRow.issuerPda,
        status: issuerRow.status,
        authLogHash: issuerRow.authLogHash,
        issuedCount: issuerRow.issuedCount,
        revokedCount: issuerRow.revokedCount,
        lastSyncedAt: issuerRow.lastSyncedAt?.toISOString() ?? null,
      },
      maintainers: authorizedMaintainers.map((m) => ({
        githubUserId: m.githubUserId.toString(),
        login: m.login,
        permission: m.permission,
        checkedAt: m.checkedAt.toISOString(),
      })),
      authorizationLog: {
        chainValid: chainCheck.valid,
        signerPubkey: deps.signer.publicKey.toBase58(),
        entries: repoLogs.map((l) => ({
          seq: l.seq,
          action: l.action,
          actorGithubId: l.actorGithubId?.toString() ?? null,
          installationId: l.installationId.toString(),
          prevHash: l.prevHash,
          entryHash: l.entryHash,
          signature: l.signature,
          onChainTxSignature: l.onChainTxSignature,
          createdAt: l.createdAt.toISOString(),
        })),
      },
    });
  });

  return app;
}
