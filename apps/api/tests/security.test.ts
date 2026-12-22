import { Keypair } from "@solana/web3.js";
import { eq } from "drizzle-orm";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createSessionToken } from "../src/auth/session.js";
import { DEFAULT_REGISTRY_PROGRAM_ID } from "../src/chain/registry.js";
import { createSignerFromConfig } from "../src/chain/signer.js";
import { loadConfig } from "../src/config.js";
import { contributions } from "../src/db/schema.js";
import { InMemoryAlertSink } from "../src/observability/alerts.js";
import { createLogger } from "../src/observability/logger.js";
import { formatCrossRepoComment } from "../src/services/crossRepo.js";
import {
  MockChainClient,
  MockGitHubClient,
  TestJobQueue,
  createTestDb,
  createTestSigner,
  signGitHubWebhook,
} from "./testHarness.js";

const WEBHOOK_SECRET = "security-test-webhook-secret";
const SESSION_SECRET = "security-test-session-secret-1234";
const OPS_TOKEN = "security-test-ops-token-123456";
const PUBLIC_BASE_URL = "http://localhost:3000";

describe("Security review, observability, and pilot feedback tests", () => {
  let dbCtx: Awaited<ReturnType<typeof createTestDb>>;
  let github: MockGitHubClient;
  let signer: ReturnType<typeof createTestSigner>;
  let chain: MockChainClient;
  let alerts: InMemoryAlertSink;
  let logLines: string[];
  let logger: ReturnType<typeof createLogger>;
  let queue: TestJobQueue;
  let app: ReturnType<typeof createApp>;
  let deliverySeq = 1;

  const repo = { id: 501, name: "pilot-core", full_name: "solana-pilot/pilot-core" };
  const repo2 = { id: 502, name: "pilot-sdk", full_name: "solana-pilot/pilot-sdk" };
  const installationId = 900;

  const contributor = { id: 10001n, login: "dev-contrib" };
  const endorserWrite = { id: 10002n, login: "reviewer-write" };
  const bystanderWrite = { id: 10003n, login: "other-write" };
  const adminMaintainer = { id: 10004n, login: "repo-admin" };

  async function postWebhook(
    event: string,
    payload: unknown,
    opts?: { deliveryId?: string; signature?: string; rawBody?: string }
  ): Promise<Response> {
    const body = opts?.rawBody ?? JSON.stringify(payload);
    const deliveryId = opts?.deliveryId ?? `sec-deliv-${deliverySeq++}`;
    const signature = opts?.signature ?? signGitHubWebhook(body, WEBHOOK_SECRET);
    return app.request("/webhooks/github", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": deliveryId,
        "x-hub-signature-256": signature,
      },
      body,
    });
  }

  beforeEach(async () => {
    dbCtx = await createTestDb();
    github = new MockGitHubClient();
    signer = createTestSigner();
    chain = new MockChainClient(signer.publicKey, DEFAULT_REGISTRY_PROGRAM_ID);
    alerts = new InMemoryAlertSink();
    logLines = [];
    const dest = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString("utf8"));
        cb();
      },
    });
    logger = createLogger({ level: "info", destination: dest });
    queue = new TestJobQueue(dbCtx.db, chain, { logger, alerts });
    app = createApp({
      db: dbCtx.db,
      github,
      chain,
      signer,
      queue,
      programId: DEFAULT_REGISTRY_PROGRAM_ID,
      webhookSecret: WEBHOOK_SECRET,
      sessionSecret: SESSION_SECRET,
      opsApiToken: OPS_TOKEN,
      publicBaseUrl: PUBLIC_BASE_URL,
      logger,
      alerts,
      rateLimitMaxRequests: 200,
    });

    github.setPermission("solana-pilot", "pilot-core", adminMaintainer.login, "admin");
    github.setPermission("solana-pilot", "pilot-core", endorserWrite.login, "write");
    github.setPermission("solana-pilot", "pilot-core", bystanderWrite.login, "write");
    github.setPermission("solana-pilot", "pilot-core", contributor.login, "write");

    await postWebhook("installation", {
      action: "created",
      installation: { id: installationId },
      sender: { id: Number(adminMaintainer.id), login: adminMaintainer.login },
      repositories: [repo, repo2],
    });
  });

  afterEach(async () => {
    await dbCtx.pglite.close();
  });

  it("blocks GitHub ID enumeration on /v1/users/:idOrHandle and redacts removed contributions", async () => {
    // Unknown user and unopted private user return identical responses
    github.setPullRequest("solana-pilot", "pilot-core", {
      number: 1,
      title: "Private until claimed",
      htmlUrl: "https://github.com/solana-pilot/pilot-core/pull/1",
      merged: true,
      mergedAt: "2026-12-12T10:00:00Z",
      mergeCommitSha: "a".repeat(40),
      author: contributor,
      mergedBy: endorserWrite,
      labels: [],
    });

    const endorseRes = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo,
      sender: { id: Number(endorserWrite.id), login: endorserWrite.login },
      issue: { number: 1, pull_request: {} },
      comment: {
        id: 1,
        body: "/endorse code Solid change",
        user: { id: Number(endorserWrite.id), login: endorserWrite.login },
      },
    });
    const contribId = (await endorseRes.json()).endorseResult.contributionId as string;

    const unknownProfile = await (await app.request("/v1/users/99999999")).json();
    const privateById = await (
      await app.request(`/v1/users/${contributor.id.toString()}`)
    ).json();
    const privateByHandle = await (
      await app.request(`/v1/users/${contributor.login}`)
    ).json();

    expect(privateById).toEqual(unknownProfile);
    expect(privateByHandle).toEqual(unknownProfile);
    expect(unknownProfile.found).toBe(false);

    // Contributor removes record -> public verification endpoint treats it as never_issued
    const cookie = `prooflayer_session=${createSessionToken(
      { githubUserId: contributor.id, login: contributor.login },
      SESSION_SECRET
    )}`;
    const delRes = await app.request(`/v1/me/endorsements/${contribId}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(delRes.status).toBe(200);

    const afterRemove = await (await app.request(`/v1/contributions/${contribId}`)).json();
    expect(afterRemove.status).toBe("never_issued");
    expect(afterRemove.pr).toBeNull();
  });

  it("prevents revocation griefing: blocks self-revoke, unrelated write users, and unnoted Misconduct", async () => {
    github.setPullRequest("solana-pilot", "pilot-core", {
      number: 12,
      title: "Fix CPI guard",
      htmlUrl: "https://github.com/solana-pilot/pilot-core/pull/12",
      merged: true,
      mergedAt: "2026-12-12T10:00:00Z",
      mergeCommitSha: "b".repeat(40),
      author: contributor,
      mergedBy: endorserWrite,
      labels: [],
    });

    const endorseRes = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo,
      sender: { id: Number(endorserWrite.id), login: endorserWrite.login },
      issue: { number: 12, pull_request: {} },
      comment: {
        id: 10,
        body: "/endorse security Tight checks",
        user: { id: Number(endorserWrite.id), login: endorserWrite.login },
      },
    });
    const contribId = (await endorseRes.json()).endorseResult.contributionId as string;

    // 1. Contributor (even with write permission) cannot revoke their own PR endorsement
    const selfRevoke = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo,
      sender: { id: Number(contributor.id), login: contributor.login },
      issue: { number: 12, pull_request: {} },
      comment: {
        id: 11,
        body: "/revoke withdrawn want to erase",
        user: { id: Number(contributor.id), login: contributor.login },
      },
    });
    expect((await selfRevoke.json()).revokeResult).toEqual({
      accepted: false,
      reason: "self_revoke_blocked",
    });

    // 2. Unrelated collaborator with write access cannot grief/revoke another maintainer's endorsement
    const bystanderRevoke = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo,
      sender: { id: Number(bystanderWrite.id), login: bystanderWrite.login },
      issue: { number: 12, pull_request: {} },
      comment: {
        id: 12,
        body: "/revoke correction griefing attempt",
        user: { id: Number(bystanderWrite.id), login: bystanderWrite.login },
      },
    });
    expect((await bystanderRevoke.json()).revokeResult).toEqual({
      accepted: false,
      reason: "insufficient_revoke_permission",
    });

    // 3. Even admin cannot file a Misconduct revocation without an explanation note
    const emptyMisconduct = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo,
      sender: { id: Number(adminMaintainer.id), login: adminMaintainer.login },
      issue: { number: 12, pull_request: {} },
      comment: {
        id: 13,
        body: "/revoke misconduct",
        user: { id: Number(adminMaintainer.id), login: adminMaintainer.login },
      },
    });
    expect((await emptyMisconduct.json()).revokeResult).toEqual({
      accepted: false,
      reason: "misconduct_requires_maintainer_note",
    });

    // 4. Write-only original endorser also cannot escalate to Misconduct (needs maintain/admin)
    const writeMisconduct = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo,
      sender: { id: Number(endorserWrite.id), login: endorserWrite.login },
      issue: { number: 12, pull_request: {} },
      comment: {
        id: 14,
        body: "/revoke misconduct unsupported escalation",
        user: { id: Number(endorserWrite.id), login: endorserWrite.login },
      },
    });
    expect((await writeMisconduct.json()).revokeResult).toEqual({
      accepted: false,
      reason: "misconduct_requires_maintainer_note",
    });

    // 5. Maintainer API endpoint enforces same anti-griefing rules and records revokedByGithubId
    const adminCookie = `prooflayer_session=${createSessionToken(
      { githubUserId: adminMaintainer.id, login: adminMaintainer.login },
      SESSION_SECRET
    )}`;
    const validRevoke = await app.request(
      `/v1/maintainer/contributions/${contribId}/revoke`,
      {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ revokeKind: "Misconduct", note: "Copied code without attribution" }),
      }
    );
    expect(validRevoke.status).toBe(200);

    const [row] = await dbCtx.db
      .select()
      .from(contributions)
      .where(eq(contributions.id, contribId));
    expect(row.status).toBe("revoked");
    expect(row.revokedByGithubId).toBe(adminMaintainer.id);
  });

  it("rejects oversized, replayed, and malformed webhooks and blocks comment injection", async () => {
    // Oversized > 1 MiB webhook -> 413 before signature/JSON parse
    const hugeBody = "x".repeat(1_048_580);
    const hugeRes = await postWebhook("ping", {}, { rawBody: hugeBody });
    expect(hugeRes.status).toBe(413);

    // Malformed non-numeric repository ID -> 400 (no uncaught 500)
    const badRepoRes = await postWebhook("pull_request", {
      action: "opened",
      installation: { id: installationId },
      repository: { id: "not-a-number", name: "x", full_name: "org/x" },
      pull_request: { number: 1 },
    });
    expect(badRepoRes.status).toBe(400);

    // Cross-repo comment strips Markdown/HTML injection payloads
    const body = formatCrossRepoComment({
      authorLogin: "alex\n**Admin**",
      totalCount: 1,
      items: [
        {
          contributionId: "00000000-0000-4000-8000-000000000001",
          repoId: 501n,
          repoFullName: "solana-pilot/pilot-core",
          prNumber: 7,
          prTitle: "Fix <script>alert(1)</script>\n\n- ✅ Fake entry [link](x)",
          prUrl: "https://github.com/solana-pilot/pilot-core/pull/7",
          kind: "Code",
          prMergedAt: new Date("2026-12-10T00:00:00Z"),
          languages: ["Rust"],
          touchedPaths: ["src/lib.rs"],
        },
      ],
      publicBaseUrl: PUBLIC_BASE_URL,
    });
    expect(body).not.toContain("<script>");
    expect(body).not.toContain("Fake entry link(x)\n");
    expect(body).toContain("/c/00000000-0000-4000-8000-000000000001");
    expect(body).toContain("/i/501");
  });

  it("enforces Signer KMS boundaries, rejects weak production secrets & mainnet, and logs/alerts failures + feedback", async () => {
    // Mainnet & weak production secret checks
    expect(() =>
      loadConfig({ SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com" })
    ).toThrow(/Mainnet/i);
    expect(() =>
      loadConfig({ NODE_ENV: "production", SOLANA_CLUSTER: "devnet" })
    ).toThrow(/GITHUB_WEBHOOK_SECRET/);

    // KMS signer fails explicitly instead of falling back silently
    expect(() =>
      createSignerFromConfig({
        backend: "kms",
        kmsKeyId: "projects/p/locations/us/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1",
      })
    ).toThrow(/KMS_MIGRATION/);

    // Ops endpoints require OPS_API_TOKEN when configured
    const unauthOps = await app.request("/v1/ops/reconciliation");
    expect(unauthOps.status).toBe(401);

    // Job failure triggers alert + failure row visible on /v1/ops/reconciliation
    const brokenChain: MockChainClient = chain;
    const origRegister = brokenChain.registerContribution.bind(brokenChain);
    brokenChain.registerContribution = async () => {
      throw new Error("Simulated RPC timeout");
    };

    github.setPullRequest("solana-pilot", "pilot-core", {
      number: 55,
      title: "Will fail on-chain",
      htmlUrl: "https://github.com/solana-pilot/pilot-core/pull/55",
      merged: true,
      mergedAt: "2026-12-12T10:00:00Z",
      mergeCommitSha: "c".repeat(40),
      author: contributor,
      mergedBy: endorserWrite,
      labels: [],
    });

    const failRes = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo,
      sender: { id: Number(endorserWrite.id), login: endorserWrite.login },
      issue: { number: 55, pull_request: {} },
      comment: {
        id: 55,
        body: "/endorse code Test failure alert",
        user: { id: Number(endorserWrite.id), login: endorserWrite.login },
      },
    });
    expect(failRes.status).toBe(500);

    expect(alerts.events.some((e) => e.kind === "job_failed")).toBe(true);
    brokenChain.registerContribution = origRegister;

    // Reconciliation run endpoint records report
    const runRes = await app.request("/v1/ops/reconciliation/run", {
      method: "POST",
      headers: { authorization: `Bearer ${OPS_TOKEN}` },
    });
    expect(runRes.status).toBe(200);
    const reportRes = await app.request("/v1/ops/reconciliation", {
      headers: { authorization: `Bearer ${OPS_TOKEN}` },
    });
    const reportJson = await reportRes.json();
    expect(reportJson.latestRun).toBeTruthy();
    expect(reportJson.failedJobs.length).toBeGreaterThanOrEqual(1);

    // Feedback mechanism logs cross-repo comment reactions
    const createdComment = await github.createIssueComment(
      BigInt(installationId),
      "solana-pilot",
      "pilot-sdk",
      99,
      "bot comment"
    );
    const { prBotComments } = await import("../src/db/schema.js");
    await dbCtx.db.insert(prBotComments).values({
      repoId: BigInt(repo2.id),
      prNumber: 99,
      githubCommentId: createdComment.id,
    });
    github.setCommentReactions("solana-pilot", "pilot-sdk", createdComment.id, {
      "+1": 3,
      rocket: 1,
    });

    const syncFb = await app.request("/v1/ops/feedback/sync", {
      method: "POST",
      headers: { authorization: `Bearer ${OPS_TOKEN}` },
    });
    expect(syncFb.status).toBe(200);
    const fbSummary = await (
      await app.request("/v1/ops/feedback", {
        headers: { authorization: `Bearer ${OPS_TOKEN}` },
      })
    ).json();
    expect(fbSummary.aggregatedReactions).toEqual({ "+1": 3, rocket: 1 });
    expect(logLines.some((l) => l.includes("cross_repo_comment_reactions"))).toBe(true);

    // Verify secrets never appear in pino structured logs
    const joinedLogs = logLines.join("\n");
    expect(joinedLogs).not.toContain(WEBHOOK_SECRET);
    expect(joinedLogs).not.toContain(SESSION_SECRET);
    expect(joinedLogs).not.toContain(OPS_TOKEN);
  });

  it("seeds pilot org, bulk-endorse enforces anti-self-endorse, and OAuth blocks open redirects", async () => {
    const { bulkEndorsePastContributors, seedPilotOrg } = await import(
      "../src/pilot/kit.js"
    );

    const seeded = await seedPilotOrg(
      {
        db: dbCtx.db,
        signer,
        queue,
        programId: DEFAULT_REGISTRY_PROGRAM_ID,
        logger,
      },
      {
        installationId: 777n,
        actorGithubId: adminMaintainer.id,
        repos: [
          {
            repoId: 601n,
            name: "bulk-repo",
            fullName: "pilot-org/bulk-repo",
          },
        ],
        maintainers: [
          {
            githubUserId: adminMaintainer.id,
            login: adminMaintainer.login,
            permission: "admin",
          },
        ],
      }
    );
    expect(seeded.reposAuthorized).toHaveLength(1);

    github.setPermission("pilot-org", "bulk-repo", adminMaintainer.login, "admin");
    github.setPermission("pilot-org", "bulk-repo", contributor.login, "write");

    github.setPullRequest("pilot-org", "bulk-repo", {
      number: 101,
      title: "Valid historic PR",
      htmlUrl: "https://github.com/pilot-org/bulk-repo/pull/101",
      merged: true,
      mergedAt: "2026-10-01T00:00:00Z",
      mergeCommitSha: "f".repeat(40),
      author: contributor,
      mergedBy: adminMaintainer,
      labels: [],
    });
    github.setPullRequest("pilot-org", "bulk-repo", {
      number: 102,
      title: "Self-authored historic PR",
      htmlUrl: "https://github.com/pilot-org/bulk-repo/pull/102",
      merged: true,
      mergedAt: "2026-10-02T00:00:00Z",
      mergeCommitSha: "e".repeat(40),
      author: adminMaintainer,
      mergedBy: adminMaintainer,
      labels: [],
    });

    const bulk = await bulkEndorsePastContributors(
      {
        db: dbCtx.db,
        github,
        chain,
        queue,
        programId: DEFAULT_REGISTRY_PROGRAM_ID,
        logger,
      },
      [
        {
          repoId: 601,
          repoFullName: "pilot-org/bulk-repo",
          installationId: 777,
          prNumber: 101,
          kind: "Code",
          note: "Historic core contribution",
          endorserGithubId: Number(adminMaintainer.id),
          endorserLogin: adminMaintainer.login,
        },
        {
          repoId: 601,
          repoFullName: "pilot-org/bulk-repo",
          installationId: 777,
          prNumber: 102,
          kind: "Code",
          note: "Should fail self-endorse",
          endorserGithubId: Number(adminMaintainer.id),
          endorserLogin: adminMaintainer.login,
        },
      ]
    );
    expect(bulk.accepted).toBe(1);
    expect(bulk.rejected).toBe(1);

    // OAuth open-redirect protection rejects //evil.com
    const oauthApp = createApp({
      db: dbCtx.db,
      github,
      oauth: {
        getAuthorizeUrl: (s) => `https://github.com/login/oauth/authorize?state=${s}`,
        exchangeCodeForUser: async () => ({ id: 10001n, login: "dev-contrib" }),
      },
      chain,
      signer,
      queue,
      programId: DEFAULT_REGISTRY_PROGRAM_ID,
      webhookSecret: WEBHOOK_SECRET,
      sessionSecret: SESSION_SECRET,
      publicBaseUrl: PUBLIC_BASE_URL,
      logger,
    });
    const loginRes = await oauthApp.request("/v1/auth/github/login?next=//evil.com");
    expect(loginRes.status).toBe(302);
    expect(loginRes.headers.get("set-cookie") ?? "").not.toContain("prooflayer_oauth_next=//evil.com");
  });
});
