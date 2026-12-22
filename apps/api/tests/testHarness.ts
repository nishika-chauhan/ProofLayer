import { PGlite } from "@electric-sql/pglite";
import { Keypair, PublicKey } from "@solana/web3.js";
import { drizzle } from "drizzle-orm/pglite";
import { createHmac } from "node:crypto";
import {
  DEFAULT_REGISTRY_PROGRAM_ID,
  deriveContributionPda,
  deriveIssuerPda,
  deriveSasAttestationPda,
  deriveAttestationNonce,
  type DecodedConfig,
  type DecodedContribution,
  type DecodedIssuer,
  type IssuerStatusName,
  type RegisterContributionChainParams,
  type RegistryChainClient,
  type RevokeContributionChainParams,
} from "../src/chain/registry.js";
import { LocalKeypairSigner } from "../src/chain/signer.js";
import type { AppDb } from "../src/db/index.js";
import { getInitialMigrationSql } from "../src/db/index.js";
import * as schema from "../src/db/schema.js";
import type {
  CommentReactionSummary,
  GitHubClient,
  PullRequestDetails,
  PullRequestFile,
  PullRequestReview,
  RepoPermission,
} from "../src/github/types.js";
import type { JobName, JobPayloadMap, JobQueue } from "../src/jobs/queue.js";
import {
  processRegisterContributionJob,
  processRevokeContributionJob,
  processSyncIssuerJob,
} from "../src/jobs/workers.js";
import type { AlertSink } from "../src/observability/alerts.js";
import type { AppLogger } from "../src/observability/logger.js";

export async function createTestDb(): Promise<{ pglite: PGlite; db: AppDb }> {
  const pglite = new PGlite();
  await pglite.exec(getInitialMigrationSql());
  const db = drizzle(pglite, { schema }) as AppDb;
  return { pglite, db };
}

export class MockGitHubClient implements GitHubClient {
  public permissions = new Map<string, RepoPermission>();
  public pullRequests = new Map<string, PullRequestDetails>();
  public reviews = new Map<string, PullRequestReview[]>();
  public files = new Map<string, PullRequestFile[]>();
  public languages = new Map<string, string[]>();
  public comments: Array<{
    id: bigint;
    owner: string;
    repo: string;
    issueNumber: number;
    body: string;
    updatedCount: number;
  }> = [];
  public reactions = new Map<string, Record<string, number>>();
  private nextCommentId = 1000n;

  private repoKey(owner: string, repo: string): string {
    return `${owner}/${repo}`;
  }

  private prKey(owner: string, repo: string, prNumber: number): string {
    return `${owner}/${repo}#${prNumber}`;
  }

  setPermission(
    owner: string,
    repo: string,
    username: string,
    perm: RepoPermission
  ): void {
    this.permissions.set(`${owner}/${repo}:${username}`, perm);
  }

  setPullRequest(owner: string, repo: string, pr: PullRequestDetails): void {
    this.pullRequests.set(this.prKey(owner, repo, pr.number), pr);
  }

  setReviews(
    owner: string,
    repo: string,
    prNumber: number,
    revs: PullRequestReview[]
  ): void {
    this.reviews.set(this.prKey(owner, repo, prNumber), revs);
  }

  setFiles(
    owner: string,
    repo: string,
    prNumber: number,
    files: string[]
  ): void {
    this.files.set(
      this.prKey(owner, repo, prNumber),
      files.map((filename) => ({ filename }))
    );
  }

  setLanguages(owner: string, repo: string, langs: string[]): void {
    this.languages.set(this.repoKey(owner, repo), langs);
  }

  async getRepoPermission(
    _installationId: bigint,
    owner: string,
    repo: string,
    username: string
  ): Promise<RepoPermission> {
    return this.permissions.get(`${owner}/${repo}:${username}`) ?? "none";
  }

  async getPullRequest(
    _installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestDetails> {
    const pr = this.pullRequests.get(this.prKey(owner, repo, prNumber));
    if (!pr) {
      throw new Error(`Mock PR not found: ${owner}/${repo}#${prNumber}`);
    }
    return pr;
  }

  async listPullRequestReviews(
    _installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestReview[]> {
    return this.reviews.get(this.prKey(owner, repo, prNumber)) ?? [];
  }

  async listPullRequestFiles(
    _installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestFile[]> {
    return this.files.get(this.prKey(owner, repo, prNumber)) ?? [];
  }

  async getRepoLanguages(
    _installationId: bigint,
    owner: string,
    repo: string
  ): Promise<string[]> {
    return this.languages.get(this.repoKey(owner, repo)) ?? [];
  }

  async createIssueComment(
    _installationId: bigint,
    owner: string,
    repo: string,
    issueNumber: number,
    body: string
  ): Promise<{ id: bigint }> {
    const id = this.nextCommentId;
    this.nextCommentId += 1n;
    this.comments.push({
      id,
      owner,
      repo,
      issueNumber,
      body,
      updatedCount: 0,
    });
    return { id };
  }

  async updateIssueComment(
    _installationId: bigint,
    owner: string,
    repo: string,
    commentId: bigint,
    body: string
  ): Promise<void> {
    const found = this.comments.find(
      (c) => c.id === commentId && c.owner === owner && c.repo === repo
    );
    if (!found) {
      throw new Error(`Mock comment not found: ${commentId.toString()}`);
    }
    found.body = body;
    found.updatedCount += 1;
  }

  setCommentReactions(
    owner: string,
    repo: string,
    commentId: bigint,
    counts: Record<string, number>
  ): void {
    this.reactions.set(`${owner}/${repo}:${commentId.toString()}`, counts);
  }

  async listIssueCommentReactions(
    _installationId: bigint,
    owner: string,
    repo: string,
    commentId: bigint
  ): Promise<CommentReactionSummary> {
    const counts =
      this.reactions.get(`${owner}/${repo}:${commentId.toString()}`) ?? {};
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    return { counts: { ...counts }, total };
  }
}

export class MockChainClient implements RegistryChainClient {
  public config: DecodedConfig;
  public issuers = new Map<string, DecodedIssuer>();
  public contributions = new Map<string, DecodedContribution>();
  public programId: PublicKey;
  private txCounter = 1;

  constructor(
    relayerPubkey: PublicKey,
    programId: PublicKey = DEFAULT_REGISTRY_PROGRAM_ID
  ) {
    this.programId = programId;
    this.config = {
      admin: Keypair.generate().publicKey,
      relayer: relayerPubkey,
      sasCredential: Keypair.generate().publicKey,
      sasSchema: Keypair.generate().publicKey,
      paused: false,
      bump: 255,
    };
  }

  private nextSig(prefix: string): string {
    const sig = `${prefix}_tx_${this.txCounter}`;
    this.txCounter += 1;
    return sig;
  }

  async fetchConfig(): Promise<DecodedConfig | null> {
    return this.config;
  }

  async fetchIssuer(repoId: bigint): Promise<DecodedIssuer | null> {
    return this.issuers.get(repoId.toString()) ?? null;
  }

  async fetchContribution(
    contributionPda: PublicKey
  ): Promise<DecodedContribution | null> {
    return this.contributions.get(contributionPda.toBase58()) ?? null;
  }

  async registerIssuer(repoId: bigint, authLogHash: Buffer): Promise<string> {
    const [, bump] = deriveIssuerPda(repoId, this.programId);
    this.issuers.set(repoId.toString(), {
      repoId,
      status: "Active",
      authLogHash: Buffer.from(authLogHash),
      issuedCount: 0,
      revokedCount: 0,
      createdAt: BigInt(Math.floor(Date.now() / 1000)),
      bump,
    });
    return this.nextSig("register_issuer");
  }

  async setIssuerStatus(
    repoId: bigint,
    status: IssuerStatusName
  ): Promise<string> {
    const existing = this.issuers.get(repoId.toString());
    if (!existing) {
      throw new Error(`Issuer ${repoId.toString()} missing on-chain`);
    }
    existing.status = status;
    return this.nextSig("set_issuer_status");
  }

  async registerContribution(params: RegisterContributionChainParams): Promise<{
    txSignature: string;
    contributionPda: string;
    sasAttestationPda: string;
  }> {
    const issuer = this.issuers.get(params.repoId.toString());
    if (!issuer || issuer.status !== "Active") {
      throw new Error("Issuer missing or suspended on-chain");
    }
    const [contributionPda, bump] = deriveContributionPda(
      params.repoId,
      params.prNumber,
      params.contributorCommitment,
      this.programId
    );
    const key = contributionPda.toBase58();
    if (this.contributions.has(key)) {
      throw new Error("Duplicate contribution PDA on-chain");
    }
    const nonce = deriveAttestationNonce(
      params.repoId,
      params.prNumber,
      params.contributorCommitment
    );
    const [sasAttestation] = deriveSasAttestationPda(
      this.config.sasCredential,
      this.config.sasSchema,
      nonce
    );
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    this.contributions.set(key, {
      repoId: params.repoId,
      prNumber: params.prNumber,
      contributorCommitment: Buffer.from(params.contributorCommitment),
      endorserCommitment: Buffer.from(params.endorserCommitment),
      mergeSha: Buffer.from(params.mergeSha),
      kind: params.kind,
      evidenceHash: Buffer.from(params.evidenceHash),
      sasAttestation,
      status: "Active",
      revokeKind: "None",
      revokeNoteHash: Buffer.alloc(32),
      issuedAt: nowSec,
      updatedAt: nowSec,
      bump,
    });
    issuer.issuedCount += 1;
    return {
      txSignature: this.nextSig("register_contribution"),
      contributionPda: key,
      sasAttestationPda: sasAttestation.toBase58(),
    };
  }

  async revokeContribution(
    params: RevokeContributionChainParams
  ): Promise<string> {
    const [contributionPda] = deriveContributionPda(
      params.repoId,
      params.prNumber,
      params.contributorCommitment,
      this.programId
    );
    const contrib = this.contributions.get(contributionPda.toBase58());
    if (!contrib || contrib.status !== "Active") {
      throw new Error("Contribution missing or already revoked on-chain");
    }
    contrib.status = "Revoked";
    contrib.revokeKind = params.revokeKind;
    contrib.revokeNoteHash = Buffer.from(params.noteHash);
    contrib.updatedAt = BigInt(Math.floor(Date.now() / 1000));
    const issuer = this.issuers.get(params.repoId.toString());
    if (issuer) issuer.revokedCount += 1;
    return this.nextSig("revoke_contribution");
  }
}

export class TestJobQueue implements JobQueue {
  private readonly db: AppDb;
  private readonly chain: RegistryChainClient;
  private readonly logger?: AppLogger;
  private readonly alerts?: AlertSink;
  public enqueued: Array<{ name: JobName; payload: unknown }> = [];

  constructor(
    db: AppDb,
    chain: RegistryChainClient,
    opts?: { logger?: AppLogger; alerts?: AlertSink }
  ) {
    this.db = db;
    this.chain = chain;
    this.logger = opts?.logger;
    this.alerts = opts?.alerts;
  }

  async enqueue<K extends JobName>(
    name: K,
    payload: JobPayloadMap[K]
  ): Promise<{ jobId: string; bossJobId: string | null }> {
    const [jobRow] = await this.db
      .insert(schema.jobs)
      .values({
        jobType: name,
        payload: payload as unknown as Record<string, unknown>,
        status: "queued",
      })
      .returning();

    this.enqueued.push({ name, payload });

    const workerDeps = {
      db: this.db,
      chain: this.chain,
      logger: this.logger,
      alerts: this.alerts,
    };
    if (name === "register-contribution") {
      await processRegisterContributionJob(workerDeps, {
        ...(payload as JobPayloadMap["register-contribution"]),
        auditJobId: jobRow.id,
      });
    } else if (name === "revoke-contribution") {
      await processRevokeContributionJob(workerDeps, {
        ...(payload as JobPayloadMap["revoke-contribution"]),
        auditJobId: jobRow.id,
      });
    } else if (name === "sync-issuer") {
      await processSyncIssuerJob(workerDeps, {
        ...(payload as JobPayloadMap["sync-issuer"]),
        auditJobId: jobRow.id,
      });
    }

    return { jobId: jobRow.id, bossJobId: jobRow.id };
  }
}

export function createTestSigner(): LocalKeypairSigner {
  return new LocalKeypairSigner(Keypair.generate());
}

export function signGitHubWebhook(body: string, secret: string): string {
  const hex = createHmac("sha256", secret).update(body).digest("hex");
  return `sha256=${hex}`;
}
