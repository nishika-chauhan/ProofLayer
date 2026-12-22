import { Keypair } from "@solana/web3.js";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createSessionToken, type GitHubOAuthClient } from "../src/auth/session.js";
import { DEFAULT_REGISTRY_PROGRAM_ID } from "../src/chain/registry.js";
import { LocalKeypairSigner } from "../src/chain/signer.js";
import {
  authorizationLog,
  claims,
  contributions,
  endorsements,
  githubUsers,
  issuers,
} from "../src/db/schema.js";
import { verifyAuthorizationLogChain } from "../src/services/authLog.js";
import { reconcileChainState } from "../src/services/reconcile.js";
import {
  MockChainClient,
  MockGitHubClient,
  TestJobQueue,
  createTestDb,
  createTestSigner,
  signGitHubWebhook,
} from "./testHarness.js";

const WEBHOOK_SECRET = "test-secret-123";
const SESSION_SECRET = "test-session-secret-123456";
const PUBLIC_BASE_URL = "http://localhost:3000";

class MockOAuthClient implements GitHubOAuthClient {
  public userToReturn = { id: 7001n, login: "alex" };
  getAuthorizeUrl(state: string): string {
    return `https://github.com/login/oauth/authorize?state=${state}`;
  }
  async exchangeCodeForUser(_code: string): Promise<{ id: bigint; login: string }> {
    return this.userToReturn;
  }
}

describe("apps/api integration tests", () => {
  let dbCtx: Awaited<ReturnType<typeof createTestDb>>;
  let github: MockGitHubClient;
  let oauth: MockOAuthClient;
  let signer: ReturnType<typeof createTestSigner>;
  let chain: MockChainClient;
  let queue: TestJobQueue;
  let app: ReturnType<typeof createApp>;
  let deliverySeq = 1;

  const repo1 = { id: 101, name: "repo-alpha", full_name: "acme/repo-alpha" };
  const repo2 = { id: 202, name: "repo-beta", full_name: "other/repo-beta" };
  const installationId = 555;

  const contributor = { id: 7001n, login: "alex" };
  const maintainer = { id: 8001n, login: "maria" };
  const reviewer2 = { id: 8002n, login: "liam" };
  const nonMaintainer = { id: 9001n, login: "bob" };

  async function postWebhook(
    event: string,
    payload: Record<string, unknown>,
    opts?: { deliveryId?: string; signature?: string }
  ): Promise<Response> {
    const body = JSON.stringify(payload);
    const deliveryId = opts?.deliveryId ?? `deliv-${deliverySeq++}`;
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

  async function installBothRepos(): Promise<void> {
    const res = await postWebhook("installation", {
      action: "created",
      installation: { id: installationId },
      sender: { id: Number(maintainer.id), login: maintainer.login },
      repositories: [repo1, repo2],
    });
    expect(res.status).toBe(200);
  }

  beforeEach(async () => {
    dbCtx = await createTestDb();
    github = new MockGitHubClient();
    oauth = new MockOAuthClient();
    signer = createTestSigner();
    chain = new MockChainClient(signer.publicKey, DEFAULT_REGISTRY_PROGRAM_ID);
    queue = new TestJobQueue(dbCtx.db, chain);
    app = createApp({
      db: dbCtx.db,
      github,
      oauth,
      chain,
      signer,
      queue,
      programId: DEFAULT_REGISTRY_PROGRAM_ID,
      webhookSecret: WEBHOOK_SECRET,
      sessionSecret: SESSION_SECRET,
      publicBaseUrl: PUBLIC_BASE_URL,
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 100,
    });

    github.setPermission("acme", "repo-alpha", maintainer.login, "maintain");
    github.setPermission("acme", "repo-alpha", reviewer2.login, "write");
    github.setPermission("acme", "repo-alpha", contributor.login, "write");
    github.setPermission("acme", "repo-alpha", nonMaintainer.login, "read");
    github.setLanguages("acme", "repo-alpha", ["Rust", "TypeScript"]);
    github.setLanguages("other", "repo-beta", ["Rust"]);
  });

  afterEach(async () => {
    if (dbCtx?.pglite) {
      await dbCtx.pglite.close();
    }
  });

  it("rejects invalid webhook signatures and webhook replays", async () => {
    const badSigRes = await postWebhook(
      "installation",
      { action: "created", installation: { id: installationId }, repositories: [repo1] },
      { signature: "sha256=deadbeef" }
    );
    expect(badSigRes.status).toBe(401);

    const payload = {
      action: "created",
      installation: { id: installationId },
      repositories: [repo1],
    };
    const first = await postWebhook("installation", payload, { deliveryId: "fixed-id-1" });
    expect(first.status).toBe(200);

    const replay = await postWebhook("installation", payload, { deliveryId: "fixed-id-1" });
    expect(replay.status).toBe(409);
  });

  it("maintains a signed, hash-chained authorization log across authorize, suspend, and reactivate", async () => {
    await installBothRepos();

    await postWebhook("installation", {
      action: "suspend",
      installation: { id: installationId },
      sender: { id: Number(maintainer.id), login: maintainer.login },
      repositories: [repo1],
    });

    await postWebhook("installation", {
      action: "unsuspend",
      installation: { id: installationId },
      sender: { id: Number(maintainer.id), login: maintainer.login },
      repositories: [repo1],
    });

    const logRows = await dbCtx.db.select().from(authorizationLog);
    expect(logRows.length).toBe(4); // 2 created + 1 suspend + 1 reactivate
    expect(logRows.every((r) => Boolean(r.onChainTxSignature))).toBe(true);

    const verifyOk = verifyAuthorizationLogChain(logRows, signer.publicKey);
    expect(verifyOk.valid).toBe(true);

    // Tampering with payload breaks hash chain verification
    const tampered = logRows.map((r, i) =>
      i === 1 ? { ...r, payloadJson: { hacked: true } } : r
    );
    expect(verifyAuthorizationLogChain(tampered, signer.publicKey).valid).toBe(false);

    const [issuer1] = await dbCtx.db
      .select()
      .from(issuers)
      .where(eq(issuers.repoId, BigInt(repo1.id)));
    expect(issuer1.status).toBe("Active");
    expect(issuer1.authLogHash).toBe(logRows[3].entryHash);
  });

  it("blocks self-endorsement, non-maintainers, non-reviewer/merger maintainers, and unmerged PRs", async () => {
    await installBothRepos();

    // PR #10: unmerged
    github.setPullRequest("acme", "repo-alpha", {
      number: 10,
      title: "WIP feature",
      htmlUrl: "https://github.com/acme/repo-alpha/pull/10",
      merged: false,
      mergedAt: null,
      mergeCommitSha: null,
      author: contributor,
      mergedBy: null,
      labels: [],
    });

    const unmergedRes = await postWebhook("pull_request", {
      action: "labeled",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(maintainer.id), login: maintainer.login },
      label: { name: "prooflayer:endorse" },
      pull_request: { number: 10 },
    });
    expect((await unmergedRes.json()).endorseResult).toEqual({
      accepted: false,
      reason: "unmerged_pr",
    });

    // PR #11: merged by reviewer2, reviewed by reviewer2, authored by contributor
    github.setPullRequest("acme", "repo-alpha", {
      number: 11,
      title: "Fix CPI check",
      htmlUrl: "https://github.com/acme/repo-alpha/pull/11",
      merged: true,
      mergedAt: "2026-12-10T10:00:00Z",
      mergeCommitSha: "a".repeat(40),
      author: contributor,
      mergedBy: reviewer2,
      labels: [],
    });
    github.setReviews("acme", "repo-alpha", 11, [
      { userId: reviewer2.id, login: reviewer2.login, state: "APPROVED" },
    ]);

    // 1. Self-endorse blocked (even though contributor has write permission!)
    const selfRes = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(contributor.id), login: contributor.login },
      issue: { number: 11, pull_request: {} },
      comment: { id: 1, body: "/endorse code", user: { id: Number(contributor.id), login: contributor.login } },
    });
    expect((await selfRes.json()).endorseResult).toEqual({
      accepted: false,
      reason: "self_endorse",
    });

    // 2. Non-maintainer blocked
    const nonMaintRes = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(nonMaintainer.id), login: nonMaintainer.login },
      issue: { number: 11, pull_request: {} },
      comment: { id: 2, body: "/endorse code", user: { id: Number(nonMaintainer.id), login: nonMaintainer.login } },
    });
    expect((await nonMaintRes.json()).endorseResult).toEqual({
      accepted: false,
      reason: "not_maintainer",
    });

    // 3. Maintainer who neither merged nor reviewed blocked
    const bystanderMaintRes = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(maintainer.id), login: maintainer.login },
      issue: { number: 11, pull_request: {} },
      comment: { id: 3, body: "/endorse code", user: { id: Number(maintainer.id), login: maintainer.login } },
    });
    expect((await bystanderMaintRes.json()).endorseResult).toEqual({
      accepted: false,
      reason: "not_reviewer_or_merger",
    });

    // Short reply comments were posted for each rejection
    expect(github.comments).toHaveLength(4);
    expect(await dbCtx.db.select().from(endorsements)).toHaveLength(0);
  });

  it("handles valid endorse, duplicate idempotency, opt-in cross-repo visibility, username rename, and revoke", async () => {
    await installBothRepos();

    github.setPullRequest("acme", "repo-alpha", {
      number: 42,
      title: "Harden vault signer verification",
      htmlUrl: "https://github.com/acme/repo-alpha/pull/42",
      merged: true,
      mergedAt: "2026-12-12T12:00:00Z",
      mergeCommitSha: "b".repeat(40),
      author: contributor,
      mergedBy: maintainer,
      labels: [],
    });
    github.setFiles("acme", "repo-alpha", 42, ["programs/vault/src/lib.rs"]);

    // Valid endorse via /endorse security
    const endorseRes = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(maintainer.id), login: maintainer.login },
      issue: { number: 42, pull_request: {} },
      comment: {
        id: 100,
        body: "/endorse security Solid PDA checks",
        user: { id: Number(maintainer.id), login: maintainer.login },
      },
    });
    const endorseJson = await endorseRes.json();
    expect(endorseJson.endorseResult.accepted).toBe(true);
    expect(endorseJson.endorseResult.duplicate).toBe(false);
    const contributionId = endorseJson.endorseResult.contributionId as string;

    const [contribRow] = await dbCtx.db
      .select()
      .from(contributions)
      .where(eq(contributions.id, contributionId));
    expect(contribRow.status).toBe("active");
    expect(contribRow.txSignature).toContain("register_contribution_tx_");

    // Duplicate endorse is idempotent (no second job)
    const jobsBeforeDup = queue.enqueued.length;
    const dupRes = await postWebhook("pull_request", {
      action: "labeled",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(maintainer.id), login: maintainer.login },
      label: { name: "prooflayer:endorse" },
      pull_request: { number: 42 },
    });
    const dupJson = await dupRes.json();
    expect(dupJson.endorseResult).toEqual({
      accepted: true,
      duplicate: true,
      endorsementId: endorseJson.endorseResult.endorsementId,
      contributionId,
    });
    expect(queue.enqueued.length).toBe(jobsBeforeDup);

    // Cross-repo PR opened BEFORE claiming -> posts NOTHING
    github.setFiles("other", "repo-beta", 7, ["programs/vault/src/state.rs"]);
    const preClaimOpen = await postWebhook("pull_request", {
      action: "opened",
      installation: { id: installationId },
      repository: repo2,
      pull_request: {
        number: 7,
        user: { id: Number(contributor.id), login: contributor.login },
      },
    });
    expect((await preClaimOpen.json()).crossRepoResult).toEqual({
      posted: false,
      updated: false,
      shownCount: 0,
    });
    expect(github.comments).toHaveLength(0);

    // Claimed, but isPublic = false -> still posts NOTHING
    await dbCtx.db
      .update(contributions)
      .set({ visibilityState: "claimed", claimedAt: new Date() })
      .where(eq(contributions.id, contributionId));
    await dbCtx.db.insert(claims).values({
      githubUserId: contributor.id,
      claimedAt: new Date(),
      isPublic: false,
    });
    const privateOpen = await postWebhook("pull_request", {
      action: "opened",
      installation: { id: installationId },
      repository: repo2,
      pull_request: {
        number: 7,
        user: { id: Number(contributor.id), login: contributor.login },
      },
    });
    expect((await privateOpen.json()).crossRepoResult.posted).toBe(false);
    expect(github.comments).toHaveLength(0);

    // Enable public visibility, and simulate contributor RENAMING GitHub username
    await dbCtx.db
      .update(claims)
      .set({ isPublic: true })
      .where(eq(claims.githubUserId, contributor.id));

    const renamedLogin = "alex-renamed";
    const publicOpen = await postWebhook("pull_request", {
      action: "opened",
      installation: { id: installationId },
      repository: repo2,
      pull_request: {
        number: 7,
        user: { id: Number(contributor.id), login: renamedLogin },
      },
    });
    expect((await publicOpen.json()).crossRepoResult).toEqual({
      posted: true,
      updated: false,
      shownCount: 1,
    });
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0].body).toContain(
      "**ProofLayer** · @alex-renamed has 1 maintainer-endorsed contribution"
    );
    expect(github.comments[0].body).toContain(
      "- ✅ Harden vault signer verification · `acme/repo-alpha#42` · Security · Dec 2026"
    );

    // Numeric ID user row updated its lastKnownLogin without creating a second row
    const userRows = await dbCtx.db
      .select()
      .from(githubUsers)
      .where(eq(githubUsers.githubUserId, contributor.id));
    expect(userRows).toHaveLength(1);
    expect(userRows[0].lastKnownLogin).toBe(renamedLogin);

    // Subsequent synchronize edits the single comment in place rather than posting a 2nd
    const syncOpen = await postWebhook("pull_request", {
      action: "synchronize",
      installation: { id: installationId },
      repository: repo2,
      pull_request: {
        number: 7,
        user: { id: Number(contributor.id), login: renamedLogin },
      },
    });
    expect((await syncOpen.json()).crossRepoResult.updated).toBe(true);
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0].updatedCount).toBe(1);

    // Same-repo PR does NOT show the record from repo1 inside repo1
    const sameRepoOpen = await postWebhook("pull_request", {
      action: "opened",
      installation: { id: installationId },
      repository: repo1,
      pull_request: {
        number: 99,
        user: { id: Number(contributor.id), login: renamedLogin },
      },
    });
    expect((await sameRepoOpen.json()).crossRepoResult.posted).toBe(false);

    // Verification API returns active status
    const verifyActive = await app.request(`/v1/contributions/${contributionId}`);
    expect(verifyActive.status).toBe(200);
    const activeBody = await verifyActive.json();
    expect(activeBody.status).toBe("active");
    expect(activeBody.kind).toBe("Security");
    expect(activeBody.repo.fullName).toBe("acme/repo-alpha");

    // Revoke by maintainer
    const revokeRes = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(maintainer.id), login: maintainer.login },
      issue: { number: 42, pull_request: {} },
      comment: {
        id: 200,
        body: "/revoke misconduct undisclosed issue",
        user: { id: Number(maintainer.id), login: maintainer.login },
      },
    });
    expect((await revokeRes.json()).revokeResult.accepted).toBe(true);

    // Verification API now returns revoked status
    const verifyRevoked = await app.request(`/v1/contributions/${contributionId}`);
    const revokedBody = await verifyRevoked.json();
    expect(revokedBody.status).toBe("revoked");
    expect(revokedBody.revokeKind).toBe("Misconduct");
    expect(revokedBody.chain.revokeTxSignature).toContain("revoke_contribution_tx_");

    // Revoked record is NOT shown on cross-repo PR opened in repo2 (PR #8)
    const afterRevokeOpen = await postWebhook("pull_request", {
      action: "opened",
      installation: { id: installationId },
      repository: repo2,
      pull_request: {
        number: 8,
        user: { id: Number(contributor.id), login: renamedLogin },
      },
    });
    expect((await afterRevokeOpen.json()).crossRepoResult).toEqual({
      posted: false,
      updated: false,
      shownCount: 0,
    });
  });

  it("reconciles DB with chain and flags drift without silently overwriting", async () => {
    await installBothRepos();

    github.setPullRequest("acme", "repo-alpha", {
      number: 50,
      title: "Add tests",
      htmlUrl: "https://github.com/acme/repo-alpha/pull/50",
      merged: true,
      mergedAt: "2026-12-12T12:00:00Z",
      mergeCommitSha: "c".repeat(40),
      author: contributor,
      mergedBy: maintainer,
      labels: [],
    });

    const res = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(maintainer.id), login: maintainer.login },
      issue: { number: 50, pull_request: {} },
      comment: { id: 300, body: "/endorse test", user: { id: Number(maintainer.id), login: maintainer.login } },
    });
    const contribId = (await res.json()).endorseResult.contributionId as string;

    const cleanReport = await reconcileChainState(dbCtx.db, chain);
    expect(cleanReport.issuerDrifts).toHaveLength(0);
    expect(cleanReport.contributionDrifts).toHaveLength(0);

    // Simulate on-chain drift (chain shows Revoked while DB still shows active)
    const [row] = await dbCtx.db
      .select()
      .from(contributions)
      .where(eq(contributions.id, contribId));
    const onChain = chain.contributions.get(row.contributionPda)!;
    onChain.status = "Revoked";
    onChain.revokeKind = "Correction";

    const driftReport = await reconcileChainState(dbCtx.db, chain);
    expect(driftReport.contributionDrifts).toHaveLength(1);

    // DB flagged driftFlag=true and did NOT silently overwrite status!
    const [afterDrift] = await dbCtx.db
      .select()
      .from(contributions)
      .where(eq(contributions.id, contribId));
    expect(afterDrift.status).toBe("active");
    expect(afterDrift.driftFlag).toBe(true);
    expect(afterDrift.driftDetails).toBeTruthy();
  });

  it("returns never_issued for unknown IDs and enforces rate limiting on /v1/contributions/:id", async () => {
    const limitedApp = createApp({
      db: dbCtx.db,
      github,
      oauth,
      chain,
      signer,
      queue,
      programId: DEFAULT_REGISTRY_PROGRAM_ID,
      webhookSecret: WEBHOOK_SECRET,
      sessionSecret: SESSION_SECRET,
      publicBaseUrl: PUBLIC_BASE_URL,
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 5,
    });

    const unknown = await limitedApp.request(
      "/v1/contributions/00000000-0000-4000-8000-000000000000"
    );
    expect(unknown.status).toBe(200);
    expect((await unknown.json()).status).toBe("never_issued");

    // Rate limit maxRequests = 5 in test app; requests 2..5 pass, request 6 returns 429
    for (let i = 0; i < 4; i++) {
      const ok = await limitedApp.request("/v1/contributions/nonexistent");
      expect(ok.status).toBe(200);
    }
    const limited = await limitedApp.request("/v1/contributions/nonexistent");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("limits cross-repo comment to max 3 most relevant items, handles repo rename, and blocks unauthorized revoke", async () => {
    await installBothRepos();

    // Endorse 4 PRs in repo1 with varying languages/paths
    const prSpecs = [
      { number: 1, title: "Docs typo", kind: "docs", files: ["README.md"] },
      { number: 2, title: "Vault PDA fix", kind: "security", files: ["programs/vault/src/lib.rs"] },
      { number: 3, title: "Vault state tests", kind: "test", files: ["programs/vault/tests/state.rs"] },
      { number: 4, title: "CLI helper", kind: "code", files: ["cli/src/main.ts"] },
    ];

    for (const spec of prSpecs) {
      github.setPullRequest("acme", "repo-alpha", {
        number: spec.number,
        title: spec.title,
        htmlUrl: `https://github.com/acme/repo-alpha/pull/${spec.number}`,
        merged: true,
        mergedAt: `2026-12-0${spec.number}T12:00:00Z`,
        mergeCommitSha: String(spec.number).repeat(40).slice(0, 40),
        author: contributor,
        mergedBy: maintainer,
        labels: [],
      });
      github.setFiles("acme", "repo-alpha", spec.number, spec.files);

      await postWebhook("issue_comment", {
        action: "created",
        installation: { id: installationId },
        repository: repo1,
        sender: { id: Number(maintainer.id), login: maintainer.login },
        issue: { number: spec.number, pull_request: {} },
        comment: {
          id: 400 + spec.number,
          body: `/endorse ${spec.kind}`,
          user: { id: Number(maintainer.id), login: maintainer.login },
        },
      });
    }

    // Non-maintainer /revoke is blocked
    const badRevoke = await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(nonMaintainer.id), login: nonMaintainer.login },
      issue: { number: 1, pull_request: {} },
      comment: {
        id: 499,
        body: "/revoke misconduct unauthorized attempt",
        user: { id: Number(nonMaintainer.id), login: nonMaintainer.login },
      },
    });
    expect((await badRevoke.json()).revokeResult).toEqual({
      accepted: false,
      reason: "not_maintainer",
    });

    // Repository rename event updates fullName by numeric repo_id
    await postWebhook("repository", {
      action: "renamed",
      installation: { id: installationId },
      repository: { id: repo1.id, name: "repo-alpha-v2", full_name: "acme/repo-alpha-v2" },
    });

    // Make contributor public and claim all contributions
    await dbCtx.db
      .update(contributions)
      .set({ visibilityState: "claimed", claimedAt: new Date() })
      .where(eq(contributions.contributorGithubId, contributor.id));
    await dbCtx.db.insert(claims).values({
      githubUserId: contributor.id,
      claimedAt: new Date(),
      isPublic: true,
    });

    // PR opened in repo2 touching programs/vault/src/entry.rs -> max 3 items, Rust/vault ranked first
    github.setFiles("other", "repo-beta", 77, ["programs/vault/src/entry.rs"]);
    const openRes = await postWebhook("pull_request", {
      action: "opened",
      installation: { id: installationId },
      repository: repo2,
      pull_request: {
        number: 77,
        user: { id: Number(contributor.id), login: contributor.login },
      },
    });
    expect((await openRes.json()).crossRepoResult).toEqual({
      posted: true,
      updated: false,
      shownCount: 3,
    });

    const botComment = github.comments[github.comments.length - 1].body;
    expect(botComment).toContain("has 4 maintainer-endorsed contributions");
    expect(botComment).toContain("acme/repo-alpha-v2#2");
    expect(botComment).toContain("acme/repo-alpha-v2#3");
    const bulletCount = botComment
      .split("\n")
      .filter((line) => line.startsWith("- ✅")).length;
    expect(bulletCount).toBe(3);
  });

  it("supports GitHub OAuth session, contributor claim/hide/remove, SIWS wallet link, public profile, issuer transparency, and maintainer revoke", async () => {
    await installBothRepos();

    github.setPullRequest("acme", "repo-alpha", {
      number: 88,
      title: "Implement SIWS nonce check",
      htmlUrl: "https://github.com/acme/repo-alpha/pull/88",
      merged: true,
      mergedAt: "2026-12-18T12:00:00Z",
      mergeCommitSha: "e".repeat(40),
      author: contributor,
      mergedBy: maintainer,
      labels: [],
    });
    await postWebhook("issue_comment", {
      action: "created",
      installation: { id: installationId },
      repository: repo1,
      sender: { id: Number(maintainer.id), login: maintainer.login },
      issue: { number: 88, pull_request: {} },
      comment: {
        id: 880,
        body: "/endorse code Clean implementation",
        user: { id: Number(maintainer.id), login: maintainer.login },
      },
    });

    // OAuth login & callback sets HttpOnly session cookie
    const loginRes = await app.request("/v1/auth/github/login");
    expect(loginRes.status).toBe(302);
    const setCookieHeader = loginRes.headers.get("set-cookie") ?? "";
    const stateMatch = /prooflayer_oauth_state=([^;]+)/.exec(setCookieHeader);
    expect(stateMatch).toBeTruthy();

    const cbRes = await app.request(
      `/v1/auth/github/callback?code=abc&state=${stateMatch![1]}`,
      {
        headers: { cookie: `prooflayer_oauth_state=${stateMatch![1]}` },
      }
    );
    expect(cbRes.status).toBe(302);
    const cbCookie = cbRes.headers.get("set-cookie") ?? "";
    const sessMatch = /prooflayer_session=([^;]+)/.exec(cbCookie);
    expect(sessMatch).toBeTruthy();
    const contribCookie = `prooflayer_session=${sessMatch![1]}`;

    const meRes = await app.request("/v1/auth/me", {
      headers: { cookie: contribCookie },
    });
    expect((await meRes.json()).authenticated).toBe(true);

    // Contributor lists endorsements, claims, toggles public profile
    const listRes = await app.request("/v1/me/endorsements", {
      headers: { cookie: contribCookie },
    });
    const listJson = await listRes.json();
    expect(listJson.endorsements).toHaveLength(1);
    const contribId = listJson.endorsements[0].id as string;
    expect(listJson.endorsements[0].visibilityState).toBe("unclaimed");

    // Public profile before claiming & public toggle -> empty
    const privProfile = await app.request(`/v1/users/${contributor.login}`);
    expect((await privProfile.json()).isPublic).toBe(false);

    await app.request(`/v1/me/endorsements/${contribId}/claim`, {
      method: "POST",
      headers: { cookie: contribCookie },
    });
    await app.request("/v1/me/visibility", {
      method: "PATCH",
      headers: { cookie: contribCookie, "content-type": "application/json" },
      body: JSON.stringify({ isPublic: true }),
    });

    const pubProfile = await app.request(`/v1/users/${contributor.login}`);
    const pubJson = await pubProfile.json();
    expect(pubJson.isPublic).toBe(true);
    expect(pubJson.records).toHaveLength(1);

    // Hide hides it from public profile while keeping it in dashboard
    await app.request(`/v1/me/endorsements/${contribId}/hide`, {
      method: "POST",
      headers: { cookie: contribCookie },
    });
    const hiddenProfile = await app.request(`/v1/users/${contributor.id.toString()}`);
    expect((await hiddenProfile.json()).records).toHaveLength(0);

    // Re-claim then test SIWS wallet link
    await app.request(`/v1/me/endorsements/${contribId}/claim`, {
      method: "POST",
      headers: { cookie: contribCookie },
    });

    const walletKp = Keypair.generate();
    const walletSigner = new LocalKeypairSigner(walletKp);
    const nonceRes = await app.request("/v1/me/wallet/nonce", {
      method: "POST",
      headers: { cookie: contribCookie, "content-type": "application/json" },
      body: JSON.stringify({ walletPubkey: walletKp.publicKey.toBase58() }),
    });
    expect(nonceRes.status).toBe(200);
    const nonceJson = await nonceRes.json();

    const sigBytes = await walletSigner.signMessage(
      Buffer.from(nonceJson.message, "utf8")
    );
    const verifyRes = await app.request("/v1/me/wallet/verify", {
      method: "POST",
      headers: { cookie: contribCookie, "content-type": "application/json" },
      body: JSON.stringify({
        walletPubkey: walletKp.publicKey.toBase58(),
        signature: Buffer.from(sigBytes).toString("base64"),
      }),
    });
    expect(verifyRes.status).toBe(200);

    // Issuer transparency endpoint
    const issuerRes = await app.request(`/v1/issuers/${repo1.id}`);
    const issuerJson = await issuerRes.json();
    expect(issuerJson.issuer.issuedCount).toBe(1);
    expect(issuerJson.authorizationLog.chainValid).toBe(true);
    expect(issuerJson.maintainers.some((m: { login: string }) => m.login === maintainer.login)).toBe(true);

    // Maintainer dashboard & revoke
    const maintCookie = `prooflayer_session=${createSessionToken(
      { githubUserId: maintainer.id, login: maintainer.login },
      SESSION_SECRET
    )}`;
    const maintRepos = await app.request("/v1/maintainer/repos", {
      headers: { cookie: maintCookie },
    });
    expect((await maintRepos.json()).repos).toHaveLength(1);

    const maintRevoke = await app.request(
      `/v1/maintainer/contributions/${contribId}/revoke`,
      {
        method: "POST",
        headers: { cookie: maintCookie, "content-type": "application/json" },
        body: JSON.stringify({ revokeKind: "Correction", note: "Superseded" }),
      }
    );
    expect(maintRevoke.status).toBe(200);
    expect((await maintRevoke.json()).status).toBe("revoked");

    // Contributor remove hides from dashboard too
    const delRes = await app.request(`/v1/me/endorsements/${contribId}`, {
      method: "DELETE",
      headers: { cookie: contribCookie },
    });
    expect(delRes.status).toBe(200);
    const afterDel = await app.request("/v1/me/endorsements", {
      headers: { cookie: contribCookie },
    });
    expect((await afterDel.json()).endorsements).toHaveLength(0);
  });
});
