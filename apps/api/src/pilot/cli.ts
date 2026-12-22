import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import PgBoss from "pg-boss";
import {
  DEFAULT_REGISTRY_PROGRAM_ID,
  deriveAttestationNonce,
  deriveContributionPda,
  deriveIssuerPda,
  deriveSasAttestationPda,
  SolanaRegistryClient,
  type RegistryChainClient,
} from "../chain/registry.js";
import { createSignerFromConfig, LocalKeypairSigner } from "../chain/signer.js";
import { loadConfig } from "../config.js";
import {
  createDb,
  createPgPool,
  ensurePgSchema,
  getInitialMigrationSql,
  type AppDb,
} from "../db/index.js";
import * as schema from "../db/schema.js";
import { OctokitGitHubClient } from "../github/octokitClient.js";
import type { GitHubClient, PullRequestDetails } from "../github/types.js";
import { PgBossJobQueue, type JobName, type JobPayloadMap, type JobQueue } from "../jobs/queue.js";
import {
  processRegisterContributionJob,
  processRevokeContributionJob,
  processSyncIssuerJob,
} from "../jobs/workers.js";
import { createLogger, type AppLogger } from "../observability/logger.js";
import { syncBotCommentFeedback } from "../services/feedback.js";
import {
  bulkEndorsePastContributors,
  seedPilotOrg,
  type BulkEndorseEntry,
} from "./kit.js";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

class DryRunChainClient implements RegistryChainClient {
  public readonly programId = DEFAULT_REGISTRY_PROGRAM_ID;
  private readonly cfg = {
    admin: Keypair.generate().publicKey,
    relayer: Keypair.generate().publicKey,
    sasCredential: Keypair.generate().publicKey,
    sasSchema: Keypair.generate().publicKey,
    paused: false,
    bump: 255,
  };
  private issuers = new Set<string>();
  private txSeq = 1;

  async fetchConfig() {
    return this.cfg;
  }
  async fetchIssuer(repoId: bigint) {
    if (!this.issuers.has(repoId.toString())) return null;
    return {
      repoId,
      status: "Active" as const,
      authLogHash: Buffer.alloc(32),
      issuedCount: 0,
      revokedCount: 0,
      createdAt: 0n,
      bump: 255,
    };
  }
  async fetchContribution() {
    return null;
  }
  async registerIssuer(repoId: bigint) {
    this.issuers.add(repoId.toString());
    return `dryrun_register_issuer_${this.txSeq++}`;
  }
  async setIssuerStatus() {
    return `dryrun_set_issuer_${this.txSeq++}`;
  }
  async registerContribution(params: {
    repoId: bigint;
    prNumber: number;
    contributorCommitment: Buffer;
  }) {
    const [contribPda] = deriveContributionPda(
      params.repoId,
      params.prNumber,
      params.contributorCommitment,
      this.programId
    );
    const nonce = deriveAttestationNonce(
      params.repoId,
      params.prNumber,
      params.contributorCommitment
    );
    const [attPda] = deriveSasAttestationPda(
      this.cfg.sasCredential,
      this.cfg.sasSchema,
      nonce
    );
    deriveIssuerPda(params.repoId, this.programId);
    return {
      txSignature: `dryrun_register_contribution_${this.txSeq++}`,
      contributionPda: contribPda.toBase58(),
      sasAttestationPda: attPda.toBase58(),
    };
  }
  async revokeContribution() {
    return `dryrun_revoke_contribution_${this.txSeq++}`;
  }
}

class DryRunGitHubClient implements GitHubClient {
  private prs = new Map<string, PullRequestDetails>();

  seedPr(owner: string, repo: string, pr: PullRequestDetails) {
    this.prs.set(`${owner}/${repo}#${pr.number}`, pr);
  }
  async getRepoPermission() {
    return "maintain" as const;
  }
  async getPullRequest(_inst: bigint, owner: string, repo: string, prNumber: number) {
    const pr = this.prs.get(`${owner}/${repo}#${prNumber}`);
    if (!pr) throw new Error(`Missing dry-run PR ${owner}/${repo}#${prNumber}`);
    return pr;
  }
  async listPullRequestReviews() {
    return [];
  }
  async listPullRequestFiles() {
    return [{ filename: "src/lib.rs" }];
  }
  async getRepoLanguages() {
    return ["Rust", "TypeScript"];
  }
  async createIssueComment() {
    return { id: 1n };
  }
  async updateIssueComment() {}
}

class DryRunQueue implements JobQueue {
  constructor(
    private readonly db: AppDb,
    private readonly chain: RegistryChainClient,
    private readonly logger: AppLogger
  ) {}

  async enqueue<K extends JobName>(name: K, payload: JobPayloadMap[K]) {
    const [jobRow] = await this.db
      .insert(schema.jobs)
      .values({
        jobType: name,
        payload: payload as unknown as Record<string, unknown>,
        status: "queued",
      })
      .returning();

    const deps = { db: this.db, chain: this.chain, logger: this.logger };
    if (name === "register-contribution") {
      await processRegisterContributionJob(deps, {
        ...(payload as JobPayloadMap["register-contribution"]),
        auditJobId: jobRow.id,
      });
    } else if (name === "revoke-contribution") {
      await processRevokeContributionJob(deps, {
        ...(payload as JobPayloadMap["revoke-contribution"]),
        auditJobId: jobRow.id,
      });
    } else if (name === "sync-issuer") {
      await processSyncIssuerJob(deps, {
        ...(payload as JobPayloadMap["sync-issuer"]),
        auditJobId: jobRow.id,
      });
    }

    return { jobId: jobRow.id, bossJobId: jobRow.id };
  }
}

interface PilotManifest {
  installationId: string | number;
  actorGithubId: string | number;
  repos: Array<{ repoId: string | number; name: string; fullName: string }>;
  maintainers: Array<{
    githubUserId: string | number;
    login: string;
    permission: "admin" | "maintain" | "write";
  }>;
  endorsements?: BulkEndorseEntry[];
}

export async function runSeedCli(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const manifestPath =
    getArg("--manifest") ?? "scripts/pilot/pilot-org.example.json";
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as PilotManifest;
  const logger = createLogger({ level: "info" });

  const input = {
    installationId: BigInt(raw.installationId),
    actorGithubId: BigInt(raw.actorGithubId),
    repos: raw.repos.map((r) => ({
      repoId: BigInt(r.repoId),
      name: r.name,
      fullName: r.fullName,
    })),
    maintainers: raw.maintainers.map((m) => ({
      githubUserId: BigInt(m.githubUserId),
      login: m.login,
      permission: m.permission,
    })),
  };

  if (dryRun) {
    const { PGlite } = await import("@electric-sql/pglite");
    const pglite = new PGlite();
    await pglite.exec(getInitialMigrationSql());
    const db = drizzle(pglite, { schema }) as AppDb;
    const signer = new LocalKeypairSigner(Keypair.generate());
    const chain = new DryRunChainClient();
    const queue = new DryRunQueue(db, chain, logger);

    const summary = await seedPilotOrg(
      { db, signer, queue, programId: DEFAULT_REGISTRY_PROGRAM_ID, logger },
      input
    );
    console.log(JSON.stringify({ mode: "dry-run", ...summary }, null, 2));
    await pglite.close();
    return;
  }

  const config = loadConfig();
  const pool = createPgPool(config.DATABASE_URL);
  await ensurePgSchema(pool);
  const db = createDb(pool);

  const { signer } = createSignerFromConfig({
    backend: config.RELAYER_SIGNER_BACKEND,
    keypairJson: config.RELAYER_KEYPAIR_JSON,
    keypairPath: config.RELAYER_KEYPAIR_PATH,
    kmsKeyId: config.RELAYER_KMS_KEY_ID,
    allowEphemeralFallback: false,
  });

  const programId = new PublicKey(config.REGISTRY_PROGRAM_ID);
  const connection = new Connection(config.SOLANA_RPC_URL, "confirmed");
  const chain = new SolanaRegistryClient(connection, signer, programId);
  await chain.fetchConfig();

  const boss = new PgBoss(config.DATABASE_URL);
  await boss.start();
  const queue = new PgBossJobQueue(boss, db);

  const summary = await seedPilotOrg(
    { db, signer, queue, programId, logger },
    input
  );
  console.log(JSON.stringify({ mode: config.SOLANA_CLUSTER, ...summary }, null, 2));
  await boss.stop();
  await pool.end();
}

export async function runBulkEndorseCli(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const manifestPath =
    getArg("--input") ?? "scripts/pilot/pilot-org.example.json";
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as PilotManifest;
  const entries = raw.endorsements ?? [];
  const logger = createLogger({ level: "info" });

  if (dryRun) {
    const { PGlite } = await import("@electric-sql/pglite");
    const pglite = new PGlite();
    await pglite.exec(getInitialMigrationSql());
    const db = drizzle(pglite, { schema }) as AppDb;
    const signer = new LocalKeypairSigner(Keypair.generate());
    const chain = new DryRunChainClient();
    const github = new DryRunGitHubClient();
    const queue = new DryRunQueue(db, chain, logger);

    await seedPilotOrg(
      { db, signer, queue, programId: DEFAULT_REGISTRY_PROGRAM_ID, logger },
      {
        installationId: BigInt(raw.installationId),
        actorGithubId: BigInt(raw.actorGithubId),
        repos: raw.repos.map((r) => ({
          repoId: BigInt(r.repoId),
          name: r.name,
          fullName: r.fullName,
        })),
        maintainers: raw.maintainers.map((m) => ({
          githubUserId: BigInt(m.githubUserId),
          login: m.login,
          permission: m.permission,
        })),
      }
    );

    for (const entry of entries) {
      const [owner, repo] = entry.repoFullName.split("/");
      if (!owner || !repo) continue;
      github.seedPr(owner, repo, {
        number: entry.prNumber,
        title: `Historic PR #${entry.prNumber}`,
        htmlUrl: `https://github.com/${entry.repoFullName}/pull/${entry.prNumber}`,
        merged: true,
        mergedAt: new Date("2026-11-15T00:00:00Z").toISOString(),
        mergeCommitSha: "d".repeat(40),
        author: { id: BigInt(95000 + entry.prNumber), login: `contrib-${entry.prNumber}` },
        mergedBy: {
          id: BigInt(entry.endorserGithubId),
          login: entry.endorserLogin,
        },
        labels: [],
      });
    }

    const summary = await bulkEndorsePastContributors(
      { db, github, chain, queue, programId: DEFAULT_REGISTRY_PROGRAM_ID, logger },
      entries
    );
    console.log(JSON.stringify({ mode: "dry-run", ...summary }, null, 2));
    await pglite.close();
    return;
  }

  const config = loadConfig();
  const pool = createPgPool(config.DATABASE_URL);
  await ensurePgSchema(pool);
  const db = createDb(pool);

  const { signer } = createSignerFromConfig({
    backend: config.RELAYER_SIGNER_BACKEND,
    keypairJson: config.RELAYER_KEYPAIR_JSON,
    keypairPath: config.RELAYER_KEYPAIR_PATH,
    kmsKeyId: config.RELAYER_KMS_KEY_ID,
    allowEphemeralFallback: false,
  });

  const programId = new PublicKey(config.REGISTRY_PROGRAM_ID);
  const connection = new Connection(config.SOLANA_RPC_URL, "confirmed");
  const chain = new SolanaRegistryClient(connection, signer, programId);
  const github = new OctokitGitHubClient(
    config.GITHUB_APP_ID,
    config.GITHUB_PRIVATE_KEY
  );
  const boss = new PgBoss(config.DATABASE_URL);
  await boss.start();
  const queue = new PgBossJobQueue(boss, db);

  const summary = await bulkEndorsePastContributors(
    { db, github, chain, queue, programId, logger },
    entries
  );
  console.log(JSON.stringify({ mode: config.SOLANA_CLUSTER, ...summary }, null, 2));
  await boss.stop();
  await pool.end();
}

export async function runSyncFeedbackCli(): Promise<void> {
  const apiUrl = getArg("--api-url");
  const opsToken = getArg("--ops-token") ?? process.env.OPS_API_TOKEN;

  if (apiUrl) {
    const res = await fetch(`${apiUrl}/v1/ops/feedback/sync`, {
      method: "POST",
      headers: opsToken ? { authorization: `Bearer ${opsToken}` } : {},
    });
    if (!res.ok) {
      throw new Error(`Ops feedback sync failed: ${res.status} ${await res.text()}`);
    }
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  const config = loadConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  const pool = createPgPool(config.DATABASE_URL);
  await ensurePgSchema(pool);
  const db = createDb(pool);
  const github = new OctokitGitHubClient(
    config.GITHUB_APP_ID,
    config.GITHUB_PRIVATE_KEY
  );

  const synced = await syncBotCommentFeedback(db, github, logger);
  console.log(JSON.stringify(synced, null, 2));
  await pool.end();
}
