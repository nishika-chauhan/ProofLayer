import { PublicKey } from "@solana/web3.js";
import { desc, eq, inArray } from "drizzle-orm";
import type { RegistryChainClient } from "../chain/registry.js";
import type { AppDb } from "../db/index.js";
import { contributions, issuers, reconciliationRuns } from "../db/schema.js";
import type { AlertSink } from "../observability/alerts.js";
import type { AppLogger } from "../observability/logger.js";

export interface IssuerDrift {
  repoId: string;
  reasons: string[];
}

export interface ContributionDrift {
  contributionId: string;
  contributionPda: string;
  reasons: string[];
}

export interface ReconcileReport {
  issuersChecked: number;
  contributionsChecked: number;
  issuerDrifts: IssuerDrift[];
  contributionDrifts: ContributionDrift[];
}

/**
 * Compares Postgres issuers & contributions against on-chain Registry accounts.
 * Flags drift in DB (`driftFlag = true`, `driftDetails`) without silently overwriting state.
 */
export async function reconcileChainState(
  db: AppDb,
  chain: RegistryChainClient
): Promise<ReconcileReport> {
  const issuerRows = await db.select().from(issuers);
  const issuerDrifts: IssuerDrift[] = [];

  for (const row of issuerRows) {
    const onChain = await chain.fetchIssuer(row.repoId);
    const reasons: string[] = [];

    if (!onChain) {
      reasons.push("On-chain Issuer account missing");
    } else {
      if (onChain.status !== row.status) {
        reasons.push(`status mismatch: db=${row.status} chain=${onChain.status}`);
      }
      if (onChain.issuedCount !== row.issuedCount) {
        reasons.push(
          `issuedCount mismatch: db=${row.issuedCount} chain=${onChain.issuedCount}`
        );
      }
      if (onChain.revokedCount !== row.revokedCount) {
        reasons.push(
          `revokedCount mismatch: db=${row.revokedCount} chain=${onChain.revokedCount}`
        );
      }
    }

    if (reasons.length > 0) {
      issuerDrifts.push({ repoId: row.repoId.toString(), reasons });
    }
  }

  const contribRows = await db
    .select()
    .from(contributions)
    .where(inArray(contributions.status, ["active", "revoked"]));

  const contributionDrifts: ContributionDrift[] = [];
  const now = new Date();

  for (const row of contribRows) {
    const reasons: string[] = [];
    let onChain = null;
    try {
      onChain = await chain.fetchContribution(new PublicKey(row.contributionPda));
    } catch (err) {
      reasons.push(
        `Invalid contributionPda or RPC failure: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }

    if (!onChain && reasons.length === 0) {
      reasons.push("On-chain Contribution account missing");
    } else if (onChain) {
      const expectedStatus = row.status === "active" ? "Active" : "Revoked";
      if (onChain.status !== expectedStatus) {
        reasons.push(
          `status mismatch: db=${row.status} chain=${onChain.status}`
        );
      }
      if (onChain.revokeKind !== row.revokeKind) {
        reasons.push(
          `revokeKind mismatch: db=${row.revokeKind} chain=${onChain.revokeKind}`
        );
      }
      if (onChain.sasAttestation.toBase58() !== row.sasAttestationPda) {
        reasons.push(
          `sasAttestation mismatch: db=${row.sasAttestationPda} chain=${onChain.sasAttestation.toBase58()}`
        );
      }
    }

    if (reasons.length > 0) {
      contributionDrifts.push({
        contributionId: row.id,
        contributionPda: row.contributionPda,
        reasons,
      });

      await db
        .update(contributions)
        .set({
          driftFlag: true,
          driftDetails: {
            detectedAt: now.toISOString(),
            reasons,
          },
          updatedAt: now,
        })
        .where(eq(contributions.id, row.id));
    }
  }

  return {
    issuersChecked: issuerRows.length,
    contributionsChecked: contribRows.length,
    issuerDrifts,
    contributionDrifts,
  };
}

export async function runAndRecordReconciliation(
  db: AppDb,
  chain: RegistryChainClient,
  opts?: { logger?: AppLogger; alerts?: AlertSink }
): Promise<ReconcileReport & { runId: string; createdAt: string }> {
  const report = await reconcileChainState(db, chain);

  const [inserted] = await db
    .insert(reconciliationRuns)
    .values({
      issuersChecked: report.issuersChecked,
      contributionsChecked: report.contributionsChecked,
      issuerDriftCount: report.issuerDrifts.length,
      contributionDriftCount: report.contributionDrifts.length,
      reportJson: report as unknown as Record<string, unknown>,
    })
    .returning();

  const totalDrifts =
    report.issuerDrifts.length + report.contributionDrifts.length;

  opts?.logger?.info(
    {
      runId: inserted.id,
      issuersChecked: report.issuersChecked,
      contributionsChecked: report.contributionsChecked,
      issuerDriftCount: report.issuerDrifts.length,
      contributionDriftCount: report.contributionDrifts.length,
    },
    "Completed chain reconciliation run"
  );

  if (totalDrifts > 0 && opts?.alerts) {
    await opts.alerts.notify({
      severity: "critical",
      kind: "reconciliation_drift",
      summary: `Detected ${totalDrifts} DB/on-chain drift(s)`,
      details: {
        runId: inserted.id,
        issuerDrifts: report.issuerDrifts,
        contributionDrifts: report.contributionDrifts,
      },
      timestamp: new Date().toISOString(),
    });
  }

  return {
    ...report,
    runId: inserted.id,
    createdAt: inserted.createdAt.toISOString(),
  };
}

export async function getLatestReconciliationRun(db: AppDb) {
  const [latest] = await db
    .select()
    .from(reconciliationRuns)
    .orderBy(desc(reconciliationRuns.createdAt))
    .limit(1);

  return latest ?? null;
}
