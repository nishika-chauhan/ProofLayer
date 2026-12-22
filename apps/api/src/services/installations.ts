import { PublicKey } from "@solana/web3.js";
import { eq } from "drizzle-orm";
import { deriveIssuerPda, type IssuerStatusName } from "../chain/registry.js";
import type { Signer } from "../chain/signer.js";
import type { AppDb } from "../db/index.js";
import { issuers, repos } from "../db/schema.js";
import type { JobQueue } from "../jobs/queue.js";
import { appendAuthorizationLog, type AuthLogAction } from "./authLog.js";

export interface RepoRef {
  id: bigint;
  name: string;
  fullName: string;
}

export interface InstallationDeps {
  db: AppDb;
  signer: Signer;
  queue: JobQueue;
  programId: PublicKey;
}

function splitFullName(fullName: string): { owner: string; name: string } {
  const [owner, name] = fullName.split("/");
  return { owner: owner ?? "", name: name ?? fullName };
}

export async function authorizeOrUpdateRepo(
  deps: InstallationDeps,
  params: {
    repo: RepoRef;
    installationId: bigint;
    actorGithubId: bigint | null;
    action: AuthLogAction;
  }
): Promise<{ authLogHash: string; authLogSeq: number }> {
  const { owner, name } = splitFullName(params.repo.fullName);
  const now = new Date();
  const active = params.action !== "suspend";
  const status: IssuerStatusName = active ? "Active" : "Suspended";

  await deps.db
    .insert(repos)
    .values({
      repoId: params.repo.id,
      owner,
      name: params.repo.name || name,
      fullName: params.repo.fullName,
      installationId: params.installationId,
      active,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: repos.repoId,
      set: {
        owner,
        name: params.repo.name || name,
        fullName: params.repo.fullName,
        installationId: params.installationId,
        active,
        updatedAt: now,
      },
    });

  const logEntry = await appendAuthorizationLog(deps.db, deps.signer, {
    repoId: params.repo.id,
    action: params.action,
    actorGithubId: params.actorGithubId,
    installationId: params.installationId,
    payload: {
      fullName: params.repo.fullName,
      status,
    },
  });

  const [issuerPda] = deriveIssuerPda(params.repo.id, deps.programId);

  await deps.db
    .insert(issuers)
    .values({
      repoId: params.repo.id,
      issuerPda: issuerPda.toBase58(),
      status,
      authLogHash: logEntry.entryHash,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: issuers.repoId,
      set: {
        status,
        authLogHash: logEntry.entryHash,
        updatedAt: now,
      },
    });

  await deps.queue.enqueue("sync-issuer", {
    repoId: params.repo.id.toString(),
    action: params.action,
    status,
    authLogSeq: logEntry.seq,
    authLogHash: logEntry.entryHash,
  });

  return { authLogHash: logEntry.entryHash, authLogSeq: logEntry.seq };
}

export async function handleInstallationReposChanged(
  deps: InstallationDeps,
  params: {
    installationId: bigint;
    actorGithubId: bigint | null;
    added: RepoRef[];
    removed: RepoRef[];
  }
): Promise<void> {
  for (const repo of params.added) {
    await authorizeOrUpdateRepo(deps, {
      repo,
      installationId: params.installationId,
      actorGithubId: params.actorGithubId,
      action: "authorize",
    });
  }
  for (const repo of params.removed) {
    await authorizeOrUpdateRepo(deps, {
      repo,
      installationId: params.installationId,
      actorGithubId: params.actorGithubId,
      action: "suspend",
    });
  }
}

export async function handleInstallationLifecycle(
  deps: InstallationDeps,
  params: {
    action: "created" | "deleted" | "suspend" | "unsuspend";
    installationId: bigint;
    actorGithubId: bigint | null;
    repositories: RepoRef[];
  }
): Promise<void> {
  if (params.action === "created") {
    for (const repo of params.repositories) {
      await authorizeOrUpdateRepo(deps, {
        repo,
        installationId: params.installationId,
        actorGithubId: params.actorGithubId,
        action: "authorize",
      });
    }
    return;
  }

  const targetRepos =
    params.repositories.length > 0
      ? params.repositories
      : (
          await deps.db
            .select()
            .from(repos)
            .where(eq(repos.installationId, params.installationId))
        ).map((r) => ({ id: r.repoId, name: r.name, fullName: r.fullName }));

  const logAction: AuthLogAction =
    params.action === "unsuspend" ? "reactivate" : "suspend";

  for (const repo of targetRepos) {
    await authorizeOrUpdateRepo(deps, {
      repo,
      installationId: params.installationId,
      actorGithubId: params.actorGithubId,
      action: logAction,
    });
  }
}

export async function handleRepositoryEvent(
  deps: InstallationDeps,
  params: {
    action: string;
    repo: RepoRef;
    installationId: bigint;
    actorGithubId: bigint | null;
  }
): Promise<void> {
  const now = new Date();
  const { owner, name } = splitFullName(params.repo.fullName);

  if (params.action === "deleted" || params.action === "archived") {
    const existing = await deps.db
      .select()
      .from(repos)
      .where(eq(repos.repoId, params.repo.id))
      .limit(1);
    if (existing.length > 0) {
      await authorizeOrUpdateRepo(deps, {
        repo: params.repo,
        installationId: params.installationId,
        actorGithubId: params.actorGithubId,
        action: "suspend",
      });
    }
    return;
  }

  await deps.db
    .update(repos)
    .set({
      owner,
      name: params.repo.name || name,
      fullName: params.repo.fullName,
      updatedAt: now,
    })
    .where(eq(repos.repoId, params.repo.id));
}
