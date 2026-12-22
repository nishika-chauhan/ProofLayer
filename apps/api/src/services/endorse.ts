import { PublicKey } from "@solana/web3.js";
import { and, eq } from "drizzle-orm";
import {
  deriveAttestationNonce,
  deriveContributionPda,
  deriveSasAttestationPda,
  type ContributionKindName,
  type RegistryChainClient,
  type RevokeKindName,
} from "../chain/registry.js";
import type { AppDb } from "../db/index.js";
import {
  contributions,
  endorsements,
  issuers,
  maintainers,
  repos,
} from "../db/schema.js";
import type { GitHubClient, RepoPermission } from "../github/types.js";
import type { JobQueue } from "../jobs/queue.js";
import type { AppLogger } from "../observability/logger.js";
import {
  canonicalJson,
  computeEvidenceHash,
  deriveUserCommitment,
  getOrCreateGithubUser,
  sha256Hex,
} from "./commitments.js";

export interface EndorseDeps {
  db: AppDb;
  github: GitHubClient;
  chain: RegistryChainClient;
  queue: JobQueue;
  programId: PublicKey;
  logger?: AppLogger;
}

const MAINTAINER_PERMISSIONS = new Set<RepoPermission>([
  "admin",
  "maintain",
  "write",
]);

function normalizeMergeSha(sha: string | null): string {
  if (sha && /^[0-9a-f]{40}$/i.test(sha)) {
    return sha.toLowerCase();
  }
  return "0".repeat(40);
}

async function verifyMaintainerAndSnapshot(
  deps: EndorseDeps,
  params: {
    repoId: bigint;
    installationId: bigint;
    owner: string;
    repoName: string;
    actorId: bigint;
    actorLogin: string;
  }
): Promise<boolean> {
  await getOrCreateGithubUser(deps.db, params.actorId, params.actorLogin);
  const perm = await deps.github.getRepoPermission(
    params.installationId,
    params.owner,
    params.repoName,
    params.actorLogin
  );
  const now = new Date();
  await deps.db
    .insert(maintainers)
    .values({
      repoId: params.repoId,
      githubUserId: params.actorId,
      login: params.actorLogin,
      permission: perm,
      checkedAt: now,
    })
    .onConflictDoUpdate({
      target: [maintainers.repoId, maintainers.githubUserId],
      set: {
        login: params.actorLogin,
        permission: perm,
        checkedAt: now,
      },
    });

  return MAINTAINER_PERMISSIONS.has(perm);
}

export type EndorseResult =
  | {
      accepted: true;
      duplicate: boolean;
      endorsementId: string;
      contributionId: string;
    }
  | {
      accepted: false;
      reason:
        | "repo_not_registered"
        | "issuer_suspended"
        | "invalid_actor"
        | "not_maintainer"
        | "unmerged_pr"
        | "self_endorse"
        | "not_reviewer_or_merger";
    };

export async function handleEndorseRequest(
  deps: EndorseDeps,
  params: {
    repoId: bigint;
    installationId: bigint;
    owner: string;
    repoName: string;
    fullName: string;
    prNumber: number;
    actor: { id: bigint; login: string };
    kind: ContributionKindName;
    note: string | null;
    source: "label" | "comment";
    sourceCommentId: bigint | null;
  }
): Promise<EndorseResult> {
  const [repoRow] = await deps.db
    .select()
    .from(repos)
    .where(eq(repos.repoId, params.repoId))
    .limit(1);

  if (!repoRow || !repoRow.active) {
    return { accepted: false, reason: "repo_not_registered" };
  }

  if (params.actor.id <= 0n) {
    return { accepted: false, reason: "invalid_actor" };
  }

  const [issuerRow] = await deps.db
    .select()
    .from(issuers)
    .where(eq(issuers.repoId, params.repoId))
    .limit(1);

  if (!issuerRow || issuerRow.status !== "Active") {
    await deps.github.createIssueComment(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber,
      "ProofLayer: repository issuer is suspended and cannot issue new endorsements."
    );
    return { accepted: false, reason: "issuer_suspended" };
  }

  const isMaintainer = await verifyMaintainerAndSnapshot(deps, {
    repoId: params.repoId,
    installationId: params.installationId,
    owner: params.owner,
    repoName: params.repoName,
    actorId: params.actor.id,
    actorLogin: params.actor.login,
  });

  if (!isMaintainer) {
    await deps.github.createIssueComment(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber,
      `ProofLayer: @${params.actor.login} does not have write, maintain, or admin permission on this repository.`
    );
    return { accepted: false, reason: "not_maintainer" };
  }

  const pr = await deps.github.getPullRequest(
    params.installationId,
    params.owner,
    params.repoName,
    params.prNumber
  );

  if (!pr.merged || !pr.mergedAt) {
    await deps.github.createIssueComment(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber,
      `ProofLayer: PR #${params.prNumber} must be merged before it can be endorsed.`
    );
    return { accepted: false, reason: "unmerged_pr" };
  }

  if (pr.author.id <= 0n) {
    return { accepted: false, reason: "invalid_actor" };
  }

  if (params.actor.id === pr.author.id) {
    await deps.github.createIssueComment(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber,
      "ProofLayer: self-endorsement is not allowed."
    );
    return { accepted: false, reason: "self_endorse" };
  }

  const mergedByActor = pr.mergedBy?.id === params.actor.id;
  let reviewedByActor = false;
  if (!mergedByActor) {
    const reviews = await deps.github.listPullRequestReviews(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber
    );
    reviewedByActor = reviews.some(
      (r) => r.userId === params.actor.id && r.state !== "PENDING"
    );
  }

  if (!mergedByActor && !reviewedByActor) {
    await deps.github.createIssueComment(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber,
      `ProofLayer: @${params.actor.login} must have merged or reviewed PR #${params.prNumber} to endorse it.`
    );
    return { accepted: false, reason: "not_reviewer_or_merger" };
  }

  const contributor = await getOrCreateGithubUser(
    deps.db,
    pr.author.id,
    pr.author.login
  );
  const endorser = await getOrCreateGithubUser(
    deps.db,
    params.actor.id,
    params.actor.login
  );

  // Idempotent duplicate check on (repo_id, pr_number, contributor_github_id)
  const existingEndorsement = await deps.db
    .select()
    .from(endorsements)
    .where(
      and(
        eq(endorsements.repoId, params.repoId),
        eq(endorsements.prNumber, params.prNumber),
        eq(endorsements.contributorGithubId, contributor.githubUserId)
      )
    )
    .limit(1);

  if (existingEndorsement.length > 0) {
    const [existingContrib] = await deps.db
      .select()
      .from(contributions)
      .where(eq(contributions.endorsementId, existingEndorsement[0].id))
      .limit(1);

    return {
      accepted: true,
      duplicate: true,
      endorsementId: existingEndorsement[0].id,
      contributionId: existingContrib?.id ?? "",
    };
  }

  const [files, repoLanguages] = await Promise.all([
    deps.github.listPullRequestFiles(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber
    ),
    deps.github.getRepoLanguages(
      params.installationId,
      params.owner,
      params.repoName
    ),
  ]);

  const touchedPaths = files.map((f) => f.filename).slice(0, 100);
  const mergeShaHex = normalizeMergeSha(pr.mergeCommitSha);

  await deps.db
    .update(repos)
    .set({
      languages: repoLanguages,
      defaultLanguage: repoLanguages[0] ?? repoRow.defaultLanguage,
      updatedAt: new Date(),
    })
    .where(eq(repos.repoId, params.repoId));

  const evidenceJson: Record<string, unknown> = {
    schema: "prooflayer.endorsement.v1",
    repoId: params.repoId.toString(),
    repoFullName: params.fullName,
    prNumber: params.prNumber,
    prTitle: pr.title,
    prUrl: pr.htmlUrl,
    prMergedAt: pr.mergedAt,
    mergeSha: mergeShaHex,
    contributorGithubId: contributor.githubUserId.toString(),
    endorserGithubId: endorser.githubUserId.toString(),
    kind: params.kind,
    note: params.note,
    touchedPaths,
    languages: repoLanguages,
  };
  const evidenceHash = computeEvidenceHash(evidenceJson);

  const contributorCommitment = deriveUserCommitment(
    contributor.githubUserId,
    contributor.salt
  );
  const endorserCommitment = deriveUserCommitment(
    endorser.githubUserId,
    endorser.salt
  );

  const [contributionPda] = deriveContributionPda(
    params.repoId,
    params.prNumber,
    contributorCommitment,
    deps.programId
  );

  const cfg = await deps.chain.fetchConfig();
  let sasAttestationPda = "pending";
  if (cfg) {
    const nonce = deriveAttestationNonce(
      params.repoId,
      params.prNumber,
      contributorCommitment
    );
    const [attPda] = deriveSasAttestationPda(
      cfg.sasCredential,
      cfg.sasSchema,
      nonce
    );
    sasAttestationPda = attPda.toBase58();
  }

  const inserted = await deps.db.transaction(async (tx) => {
    const [endorsement] = await tx
      .insert(endorsements)
      .values({
        repoId: params.repoId,
        prNumber: params.prNumber,
        prTitle: pr.title,
        prUrl: pr.htmlUrl,
        prMergedAt: new Date(pr.mergedAt!),
        mergeSha: mergeShaHex,
        contributorGithubId: contributor.githubUserId,
        endorserGithubId: endorser.githubUserId,
        kind: params.kind,
        note: params.note,
        evidenceJson,
        evidenceHash,
        touchedPaths,
        languages: repoLanguages,
        source: params.source,
        sourceCommentId: params.sourceCommentId,
      })
      .returning();

    const [contribution] = await tx
      .insert(contributions)
      .values({
        endorsementId: endorsement.id,
        repoId: params.repoId,
        prNumber: params.prNumber,
        contributorGithubId: contributor.githubUserId,
        contributorCommitment: contributorCommitment.toString("hex"),
        endorserCommitment: endorserCommitment.toString("hex"),
        contributionPda: contributionPda.toBase58(),
        sasAttestationPda,
        status: "pending",
        revokeKind: "None",
      })
      .returning();

    return { endorsement, contribution };
  });

  await deps.queue.enqueue("register-contribution", {
    contributionId: inserted.contribution.id,
    repoId: params.repoId.toString(),
    prNumber: params.prNumber,
    contributorCommitment: contributorCommitment.toString("hex"),
    endorserCommitment: endorserCommitment.toString("hex"),
    mergeSha: mergeShaHex,
    kind: params.kind,
    evidenceHash,
  });

  return {
    accepted: true,
    duplicate: false,
    endorsementId: inserted.endorsement.id,
    contributionId: inserted.contribution.id,
  };
}

export type RevokeAuthReason =
  | "not_maintainer"
  | "self_revoke_blocked"
  | "insufficient_revoke_permission"
  | "misconduct_requires_maintainer_note";

export type RevokeResult =
  | { accepted: true; contributionId: string }
  | {
      accepted: false;
      reason:
        | "repo_not_registered"
        | "not_found"
        | RevokeAuthReason;
    };

export async function authorizeRevocation(
  deps: Pick<EndorseDeps, "db" | "github">,
  params: {
    repoId: bigint;
    installationId: bigint;
    owner: string;
    repoName: string;
    actor: { id: bigint; login: string };
    contributorGithubId: bigint;
    originalEndorserGithubId: bigint | null;
    revokeKind: Exclude<RevokeKindName, "None">;
    note: string | null;
  }
): Promise<{ allowed: true; permission: RepoPermission } | { allowed: false; reason: RevokeAuthReason; message: string }> {
  await getOrCreateGithubUser(deps.db, params.actor.id, params.actor.login);
  const perm = await deps.github.getRepoPermission(
    params.installationId,
    params.owner,
    params.repoName,
    params.actor.login
  );
  const now = new Date();
  await deps.db
    .insert(maintainers)
    .values({
      repoId: params.repoId,
      githubUserId: params.actor.id,
      login: params.actor.login,
      permission: perm,
      checkedAt: now,
    })
    .onConflictDoUpdate({
      target: [maintainers.repoId, maintainers.githubUserId],
      set: {
        login: params.actor.login,
        permission: perm,
        checkedAt: now,
      },
    });

  if (!MAINTAINER_PERMISSIONS.has(perm)) {
    return {
      allowed: false,
      reason: "not_maintainer",
      message: `ProofLayer: @${params.actor.login} does not have write, maintain, or admin permission to revoke endorsements.`,
    };
  }

  if (params.actor.id === params.contributorGithubId) {
    return {
      allowed: false,
      reason: "self_revoke_blocked",
      message: "ProofLayer: contributors cannot revoke endorsements on their own PR; use the dashboard Hide/Remove controls instead.",
    };
  }

  const isPrivilegedMaintainer = perm === "admin" || perm === "maintain";
  const isOriginalEndorser =
    params.originalEndorserGithubId !== null &&
    params.actor.id === params.originalEndorserGithubId;

  if (!isPrivilegedMaintainer && !isOriginalEndorser) {
    return {
      allowed: false,
      reason: "insufficient_revoke_permission",
      message: `ProofLayer: revoking another maintainer's endorsement requires maintain or admin permission.`,
    };
  }

  if (
    params.revokeKind === "Misconduct" &&
    (!isPrivilegedMaintainer || !(params.note && params.note.trim().length > 0))
  ) {
    return {
      allowed: false,
      reason: "misconduct_requires_maintainer_note",
      message:
        "ProofLayer: `misconduct` revocations require maintain/admin permission and a non-empty explanation note.",
    };
  }

  return { allowed: true, permission: perm };
}

export async function handleRevokeRequest(
  deps: EndorseDeps,
  params: {
    repoId: bigint;
    installationId: bigint;
    owner: string;
    repoName: string;
    prNumber: number;
    actor: { id: bigint; login: string };
    revokeKind: Exclude<RevokeKindName, "None">;
    note: string | null;
  }
): Promise<RevokeResult> {
  const [repoRow] = await deps.db
    .select()
    .from(repos)
    .where(eq(repos.repoId, params.repoId))
    .limit(1);

  if (!repoRow) {
    return { accepted: false, reason: "repo_not_registered" };
  }

  const [activeRow] = await deps.db
    .select({
      contribution: contributions,
      endorsement: endorsements,
    })
    .from(contributions)
    .innerJoin(endorsements, eq(contributions.endorsementId, endorsements.id))
    .where(
      and(
        eq(contributions.repoId, params.repoId),
        eq(contributions.prNumber, params.prNumber),
        eq(contributions.status, "active")
      )
    )
    .limit(1);

  if (!activeRow) {
    const isMaintainer = await verifyMaintainerAndSnapshot(deps, {
      repoId: params.repoId,
      installationId: params.installationId,
      owner: params.owner,
      repoName: params.repoName,
      actorId: params.actor.id,
      actorLogin: params.actor.login,
    });
    if (!isMaintainer) {
      await deps.github.createIssueComment(
        params.installationId,
        params.owner,
        params.repoName,
        params.prNumber,
        `ProofLayer: @${params.actor.login} does not have write, maintain, or admin permission to revoke endorsements.`
      );
      return { accepted: false, reason: "not_maintainer" };
    }
    await deps.github.createIssueComment(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber,
      `ProofLayer: no active contribution record found for PR #${params.prNumber}.`
    );
    return { accepted: false, reason: "not_found" };
  }

  const authCheck = await authorizeRevocation(deps, {
    repoId: params.repoId,
    installationId: params.installationId,
    owner: params.owner,
    repoName: params.repoName,
    actor: params.actor,
    contributorGithubId: activeRow.contribution.contributorGithubId,
    originalEndorserGithubId: activeRow.endorsement.endorserGithubId,
    revokeKind: params.revokeKind,
    note: params.note,
  });

  if (!authCheck.allowed) {
    await deps.github.createIssueComment(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber,
      authCheck.message
    );
    return { accepted: false, reason: authCheck.reason };
  }

  const cleanNote = params.note?.trim().slice(0, 500) || null;
  const revokeNoteHash = sha256Hex(
    canonicalJson({
      contributionId: activeRow.contribution.id,
      revokeKind: params.revokeKind,
      note: cleanNote ?? "",
      actorGithubId: params.actor.id.toString(),
    })
  );

  await deps.queue.enqueue("revoke-contribution", {
    contributionId: activeRow.contribution.id,
    repoId: params.repoId.toString(),
    prNumber: params.prNumber,
    contributorCommitment: activeRow.contribution.contributorCommitment,
    sasAttestationPda: activeRow.contribution.sasAttestationPda,
    revokeKind: params.revokeKind,
    revokeNote: cleanNote,
    revokeNoteHash,
    revokedByGithubId: params.actor.id.toString(),
  });

  return { accepted: true, contributionId: activeRow.contribution.id };
}
