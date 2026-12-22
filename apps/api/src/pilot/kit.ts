import { PublicKey } from "@solana/web3.js";
import type { ContributionKindName, RegistryChainClient } from "../chain/registry.js";
import type { Signer } from "../chain/signer.js";
import type { AppDb } from "../db/index.js";
import { maintainers } from "../db/schema.js";
import type { GitHubClient, RepoPermission } from "../github/types.js";
import type { JobQueue } from "../jobs/queue.js";
import type { AppLogger } from "../observability/logger.js";
import { getOrCreateGithubUser } from "../services/commitments.js";
import { handleEndorseRequest, type EndorseResult } from "../services/endorse.js";
import { authorizeOrUpdateRepo } from "../services/installations.js";

export interface PilotOrgRepoSpec {
  repoId: bigint;
  name: string;
  fullName: string;
  languages?: string[];
}

export interface PilotMaintainerSpec {
  githubUserId: bigint;
  login: string;
  permission: Extract<RepoPermission, "admin" | "maintain" | "write">;
}

export interface SeedPilotOrgInput {
  installationId: bigint;
  actorGithubId: bigint;
  repos: PilotOrgRepoSpec[];
  maintainers: PilotMaintainerSpec[];
}

export async function seedPilotOrg(
  deps: {
    db: AppDb;
    signer: Signer;
    queue: JobQueue;
    programId: PublicKey;
    logger?: AppLogger;
  },
  input: SeedPilotOrgInput
): Promise<{
  reposAuthorized: Array<{ repoId: string; fullName: string; authLogHash: string }>;
  maintainersSeeded: number;
}> {
  const reposAuthorized: Array<{
    repoId: string;
    fullName: string;
    authLogHash: string;
  }> = [];

  for (const m of input.maintainers) {
    await getOrCreateGithubUser(deps.db, m.githubUserId, m.login);
  }

  for (const repo of input.repos) {
    const auth = await authorizeOrUpdateRepo(
      {
        db: deps.db,
        signer: deps.signer,
        queue: deps.queue,
        programId: deps.programId,
      },
      {
        repo: {
          id: repo.repoId,
          name: repo.name,
          fullName: repo.fullName,
        },
        installationId: input.installationId,
        actorGithubId: input.actorGithubId,
        action: "authorize",
      }
    );

    const now = new Date();
    for (const m of input.maintainers) {
      await deps.db
        .insert(maintainers)
        .values({
          repoId: repo.repoId,
          githubUserId: m.githubUserId,
          login: m.login,
          permission: m.permission,
          checkedAt: now,
        })
        .onConflictDoUpdate({
          target: [maintainers.repoId, maintainers.githubUserId],
          set: {
            login: m.login,
            permission: m.permission,
            checkedAt: now,
          },
        });
    }

    reposAuthorized.push({
      repoId: repo.repoId.toString(),
      fullName: repo.fullName,
      authLogHash: auth.authLogHash,
    });
  }

  deps.logger?.info(
    {
      installationId: input.installationId.toString(),
      repos: reposAuthorized.length,
      maintainers: input.maintainers.length,
    },
    "Seeded pilot organization repositories and maintainers"
  );

  return {
    reposAuthorized,
    maintainersSeeded: input.maintainers.length,
  };
}

export interface BulkEndorseEntry {
  repoId: string | number;
  repoFullName: string;
  installationId: string | number;
  prNumber: number;
  kind: ContributionKindName;
  note: string | null;
  endorserGithubId: string | number;
  endorserLogin: string;
}

export interface BulkEndorseSummary {
  total: number;
  accepted: number;
  duplicates: number;
  rejected: number;
  results: Array<{
    repoFullName: string;
    prNumber: number;
    result: EndorseResult;
  }>;
}

export async function bulkEndorsePastContributors(
  deps: {
    db: AppDb;
    github: GitHubClient;
    chain: RegistryChainClient;
    queue: JobQueue;
    programId: PublicKey;
    logger?: AppLogger;
  },
  entries: BulkEndorseEntry[]
): Promise<BulkEndorseSummary> {
  let accepted = 0;
  let duplicates = 0;
  let rejected = 0;
  const results: BulkEndorseSummary["results"] = [];

  for (const item of entries) {
    const [owner, repoName] = item.repoFullName.split("/");
    if (!owner || !repoName) {
      rejected += 1;
      results.push({
        repoFullName: item.repoFullName,
        prNumber: item.prNumber,
        result: { accepted: false, reason: "repo_not_registered" },
      });
      continue;
    }

    const result = await handleEndorseRequest(deps, {
      repoId: BigInt(item.repoId),
      installationId: BigInt(item.installationId),
      owner,
      repoName,
      fullName: item.repoFullName,
      prNumber: item.prNumber,
      actor: {
        id: BigInt(item.endorserGithubId),
        login: item.endorserLogin,
      },
      kind: item.kind,
      note: item.note,
      source: "comment",
      sourceCommentId: null,
    });

    if (result.accepted) {
      if (result.duplicate) duplicates += 1;
      else accepted += 1;
    } else {
      rejected += 1;
    }

    results.push({
      repoFullName: item.repoFullName,
      prNumber: item.prNumber,
      result,
    });
  }

  deps.logger?.info(
    { total: entries.length, accepted, duplicates, rejected },
    "Completed pilot bulk endorsement run"
  );

  return {
    total: entries.length,
    accepted,
    duplicates,
    rejected,
    results,
  };
}
