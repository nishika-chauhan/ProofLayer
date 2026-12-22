import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { createApp } from "../src/app.js";
import {
  setSessionCookie,
  type GitHubOAuthClient,
} from "../src/auth/session.js";
import { DEFAULT_REGISTRY_PROGRAM_ID } from "../src/chain/registry.js";
import { contributions, endorsements } from "../src/db/schema.js";
import { eq } from "drizzle-orm";
import {
  MockChainClient,
  MockGitHubClient,
  TestJobQueue,
  createTestDb,
  createTestSigner,
  signGitHubWebhook,
} from "./testHarness.js";

const PORT = Number(process.env.MOCK_API_PORT ?? "3101");
const PUBLIC_BASE_URL =
  process.env.PUBLIC_BASE_URL ?? "http://127.0.0.1:3100";
const WEBHOOK_SECRET = "e2e-webhook-secret";
const SESSION_SECRET = "e2e-session-secret-1234567890";

interface Fixtures {
  repo1Id: string;
  repo2Id: string;
  alexPr12Id: string;
  alexPr18Id: string;
  alexPr9RevokedId: string;
  benPr21Id: string;
  neverIssuedId: string;
}

class MockOAuthClient implements GitHubOAuthClient {
  getAuthorizeUrl(state: string): string {
    return `${PUBLIC_BASE_URL}/test-oauth?state=${state}`;
  }
  async exchangeCodeForUser(): Promise<{ id: bigint; login: string }> {
    return { id: 7001n, login: "alex" };
  }
}

interface E2EState {
  dbCtx: Awaited<ReturnType<typeof createTestDb>>;
  app: ReturnType<typeof createApp>;
  fixtures: Fixtures;
}

async function seedState(): Promise<E2EState> {
  const dbCtx = await createTestDb();
  const github = new MockGitHubClient();
  const oauth = new MockOAuthClient();
  const signer = createTestSigner();
  const chain = new MockChainClient(signer.publicKey, DEFAULT_REGISTRY_PROGRAM_ID);
  const queue = new TestJobQueue(dbCtx.db, chain);

  const app = createApp({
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
    rateLimitMaxRequests: 2000,
  });

  let deliverySeq = 1;
  async function postWebhook(
    event: string,
    payload: Record<string, unknown>
  ): Promise<void> {
    const body = JSON.stringify(payload);
    const sig = signGitHubWebhook(body, WEBHOOK_SECRET);
    const res = await app.request("/webhooks/github", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": `e2e-${deliverySeq++}`,
        "x-hub-signature-256": sig,
      },
      body,
    });
    if (!res.ok) {
      throw new Error(`Seed webhook ${event} failed: ${res.status} ${await res.text()}`);
    }
  }

  const repo1 = { id: 101, name: "repo-alpha", full_name: "acme/repo-alpha" };
  const repo2 = { id: 202, name: "repo-beta", full_name: "other/repo-beta" };
  const installationId = 555;
  const maria = { id: 8001n, login: "maria" };
  const alex = { id: 7001n, login: "alex" };
  const ben = { id: 7002n, login: "ben" };

  github.setPermission("acme", "repo-alpha", "maria", "admin");
  github.setPermission("other", "repo-beta", "maria", "admin");
  github.setPermission("acme", "repo-alpha", "alex", "read");
  github.setPermission("other", "repo-beta", "alex", "read");
  github.setLanguages("acme", "repo-alpha", ["TypeScript", "Rust"]);
  github.setLanguages("other", "repo-beta", ["Rust", "TypeScript"]);

  await postWebhook("installation", {
    action: "created",
    installation: { id: installationId },
    sender: { id: Number(maria.id), login: maria.login },
    repositories: [repo1, repo2],
  });

  // PR 12 by alex in acme/repo-alpha -> Active (unclaimed)
  github.setPullRequest("acme", "repo-alpha", {
    number: 12,
    title: "Add verifiable attestation parser",
    htmlUrl: "https://github.com/acme/repo-alpha/pull/12",
    merged: true,
    mergedAt: "2026-12-05T12:00:00Z",
    mergeCommitSha: "1".repeat(40),
    author: alex,
    mergedBy: maria,
    labels: [],
  });
  github.setReviews("acme", "repo-alpha", 12, [
    { userId: maria.id, login: maria.login, state: "APPROVED" },
  ]);
  github.setFiles("acme", "repo-alpha", 12, ["src/parser.ts", "tests/parser.test.ts"]);

  await postWebhook("issue_comment", {
    action: "created",
    installation: { id: installationId },
    repository: repo1,
    sender: { id: Number(maria.id), login: maria.login },
    issue: { number: 12, pull_request: {} },
    comment: {
      id: 101,
      body: "/endorse code Clean parser implementation",
      user: { id: Number(maria.id), login: maria.login },
    },
  });

  // PR 18 by alex in acme/repo-alpha -> Active (unclaimed, for hide/remove testing)
  github.setPullRequest("acme", "repo-alpha", {
    number: 18,
    title: "Add API documentation",
    htmlUrl: "https://github.com/acme/repo-alpha/pull/18",
    merged: true,
    mergedAt: "2026-12-08T15:30:00Z",
    mergeCommitSha: "2".repeat(40),
    author: alex,
    mergedBy: maria,
    labels: [],
  });
  github.setReviews("acme", "repo-alpha", 18, [
    { userId: maria.id, login: maria.login, state: "APPROVED" },
  ]);
  github.setFiles("acme", "repo-alpha", 18, ["docs/api.md"]);

  await postWebhook("issue_comment", {
    action: "created",
    installation: { id: installationId },
    repository: repo1,
    sender: { id: Number(maria.id), login: maria.login },
    issue: { number: 18, pull_request: {} },
    comment: {
      id: 102,
      body: "/endorse docs Clear API examples",
      user: { id: Number(maria.id), login: maria.login },
    },
  });

  // PR 9 by alex in other/repo-beta -> Endorsed then Revoked
  github.setPullRequest("other", "repo-beta", {
    number: 9,
    title: "Experimental cache prototype",
    htmlUrl: "https://github.com/other/repo-beta/pull/9",
    merged: true,
    mergedAt: "2026-12-02T09:00:00Z",
    mergeCommitSha: "3".repeat(40),
    author: alex,
    mergedBy: maria,
    labels: [],
  });
  github.setReviews("other", "repo-beta", 9, [
    { userId: maria.id, login: maria.login, state: "APPROVED" },
  ]);
  github.setFiles("other", "repo-beta", 9, ["src/cache.rs"]);

  await postWebhook("issue_comment", {
    action: "created",
    installation: { id: installationId },
    repository: repo2,
    sender: { id: Number(maria.id), login: maria.login },
    issue: { number: 9, pull_request: {} },
    comment: {
      id: 103,
      body: "/endorse code Initial cache prototype",
      user: { id: Number(maria.id), login: maria.login },
    },
  });
  await postWebhook("issue_comment", {
    action: "created",
    installation: { id: installationId },
    repository: repo2,
    sender: { id: Number(maria.id), login: maria.login },
    issue: { number: 9, pull_request: {} },
    comment: {
      id: 104,
      body: "/revoke withdrawn Reverted prototype in follow-up",
      user: { id: Number(maria.id), login: maria.login },
    },
  });

  // PR 21 by ben in other/repo-beta -> Active (for maintainer revoke E2E test)
  github.setPullRequest("other", "repo-beta", {
    number: 21,
    title: "Improve benchmark harness",
    htmlUrl: "https://github.com/other/repo-beta/pull/21",
    merged: true,
    mergedAt: "2026-12-11T11:00:00Z",
    mergeCommitSha: "4".repeat(40),
    author: ben,
    mergedBy: maria,
    labels: [],
  });
  github.setReviews("other", "repo-beta", 21, [
    { userId: maria.id, login: maria.login, state: "APPROVED" },
  ]);
  github.setFiles("other", "repo-beta", 21, ["tests/bench.ts"]);

  await postWebhook("issue_comment", {
    action: "created",
    installation: { id: installationId },
    repository: repo2,
    sender: { id: Number(maria.id), login: maria.login },
    issue: { number: 21, pull_request: {} },
    comment: {
      id: 105,
      body: "/endorse test Solid benchmark coverage",
      user: { id: Number(maria.id), login: maria.login },
    },
  });

  const rows = await dbCtx.db
    .select({
      id: contributions.id,
      prNumber: endorsements.prNumber,
    })
    .from(contributions)
    .innerJoin(endorsements, eq(contributions.endorsementId, endorsements.id));

  const byPr = new Map(rows.map((r) => [r.prNumber, r.id]));
  const fixtures: Fixtures = {
    repo1Id: "101",
    repo2Id: "202",
    alexPr12Id: byPr.get(12)!,
    alexPr18Id: byPr.get(18)!,
    alexPr9RevokedId: byPr.get(9)!,
    benPr21Id: byPr.get(21)!,
    neverIssuedId: "00000000-0000-4000-8000-000000000000",
  };

  return { dbCtx, app, fixtures };
}

async function main() {
  let state = await seedState();
  const root = new Hono();

  root.get("/test/fixtures", (c) => c.json(state.fixtures));

  root.post("/test/reset", async (c) => {
    await state.dbCtx.pglite.close();
    state = await seedState();
    return c.json({ ok: true, fixtures: state.fixtures });
  });

  root.get("/test/login", (c) => {
    const userId = c.req.query("userId") ?? "7001";
    const login = c.req.query("login") ?? "alex";
    const redirectPath = c.req.query("redirect") ?? "/dashboard";
    setSessionCookie(
      c,
      { githubUserId: BigInt(userId), login },
      SESSION_SECRET,
      false
    );
    return c.redirect(`${PUBLIC_BASE_URL}${redirectPath}`);
  });

  root.all("*", (c) => state.app.fetch(c.req.raw));

  serve({ fetch: root.fetch, port: PORT }, () => {
    console.log(`e2e mock api listening on http://127.0.0.1:${PORT}`);
  });
}

void main();
