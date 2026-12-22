import { Hono } from "hono";
import type { PublicKey } from "@solana/web3.js";
import type { RegistryChainClient } from "../chain/registry.js";
import type { Signer } from "../chain/signer.js";
import type { AppDb } from "../db/index.js";
import { webhookDeliveries } from "../db/schema.js";
import { parseBotCommand } from "../github/commands.js";
import type { GitHubClient } from "../github/types.js";
import { verifyWebhookSignature } from "../github/webhookVerify.js";
import type { JobQueue } from "../jobs/queue.js";
import type { AppLogger } from "../observability/logger.js";
import { handlePullRequestOpened } from "../services/crossRepo.js";
import { handleEndorseRequest, handleRevokeRequest } from "../services/endorse.js";
import {
  handleInstallationLifecycle,
  handleInstallationReposChanged,
  handleRepositoryEvent,
  type RepoRef,
} from "../services/installations.js";

export const MAX_WEBHOOK_BYTES = 1_048_576; // 1 MiB

export interface WebhookDeps {
  db: AppDb;
  github: GitHubClient;
  chain: RegistryChainClient;
  signer: Signer;
  queue: JobQueue;
  programId: PublicKey;
  webhookSecret: string;
  publicBaseUrl: string;
  logger?: AppLogger;
}

interface RawRepoPayload {
  id: number | string;
  name: string;
  full_name: string;
}

function parseOptionalId(raw: number | string | undefined | null): bigint | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = BigInt(s);
  return n > 0n ? n : null;
}

function toRepoRef(raw: RawRepoPayload): RepoRef | null {
  const id = parseOptionalId(raw?.id);
  if (!id || typeof raw.full_name !== "string" || !raw.full_name.includes("/")) {
    return null;
  }
  return {
    id,
    name: typeof raw.name === "string" ? raw.name : raw.full_name.split("/")[1] ?? "",
    fullName: raw.full_name,
  };
}

function splitFullName(fullName: string): { owner: string; name: string } {
  const [owner, name] = fullName.split("/");
  return { owner: owner ?? "", name: name ?? fullName };
}

export function createWebhookRoutes(deps: WebhookDeps): Hono {
  const app = new Hono();

  app.post("/github", async (c) => {
    const declaredLength = Number(c.req.header("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_BYTES) {
      deps.logger?.warn({ declaredLength }, "Rejected oversized webhook by content-length");
      return c.json({ error: "Payload too large" }, 413);
    }

    const rawBuf = Buffer.from(await c.req.arrayBuffer());
    if (rawBuf.byteLength > MAX_WEBHOOK_BYTES) {
      deps.logger?.warn({ bytes: rawBuf.byteLength }, "Rejected oversized webhook body");
      return c.json({ error: "Payload too large" }, 413);
    }

    const signature = c.req.header("x-hub-signature-256");

    if (!verifyWebhookSignature(rawBuf, signature, deps.webhookSecret)) {
      deps.logger?.warn("Rejected GitHub webhook with invalid signature");
      return c.json({ error: "Invalid webhook signature" }, 401);
    }

    const event = c.req.header("x-github-event");
    const deliveryId = c.req.header("x-github-delivery");
    if (!event || !deliveryId) {
      return c.json({ error: "Missing X-GitHub-Event or X-GitHub-Delivery" }, 400);
    }

    const insertedDelivery = await deps.db
      .insert(webhookDeliveries)
      .values({ deliveryId, event })
      .onConflictDoNothing()
      .returning();

    if (insertedDelivery.length === 0) {
      deps.logger?.warn({ event, deliveryId }, "Rejected duplicate webhook delivery");
      return c.json({ error: "Duplicate webhook delivery (replay rejected)" }, 409);
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBuf.toString("utf8")) as Record<string, unknown>;
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const installation = payload.installation as { id?: number | string } | undefined;
    const installationId = parseOptionalId(installation?.id) ?? 0n;
    const sender = payload.sender as { id?: number | string; login?: string } | undefined;
    const parsedSenderId = parseOptionalId(sender?.id) ?? 0n;
    const actor = {
      id: parsedSenderId,
      login: sender?.login ?? "unknown",
    };

    if (event === "installation") {
      const action = payload.action as string | undefined;
      if (
        action === "created" ||
        action === "deleted" ||
        action === "suspend" ||
        action === "unsuspend"
      ) {
        const rawRepos = (payload.repositories as RawRepoPayload[] | undefined) ?? [];
        const validRepos = rawRepos
          .map(toRepoRef)
          .filter((r): r is RepoRef => r !== null);
        await handleInstallationLifecycle(
          {
            db: deps.db,
            signer: deps.signer,
            queue: deps.queue,
            programId: deps.programId,
          },
          {
            action,
            installationId,
            actorGithubId: actor.id === 0n ? null : actor.id,
            repositories: validRepos,
          }
        );
      }
      return c.json({ ok: true, event });
    }

    if (event === "installation_repositories") {
      const added = ((payload.repositories_added as RawRepoPayload[] | undefined) ?? [])
        .map(toRepoRef)
        .filter((r): r is RepoRef => r !== null);
      const removed = ((payload.repositories_removed as RawRepoPayload[] | undefined) ?? [])
        .map(toRepoRef)
        .filter((r): r is RepoRef => r !== null);
      await handleInstallationReposChanged(
        {
          db: deps.db,
          signer: deps.signer,
          queue: deps.queue,
          programId: deps.programId,
        },
        {
          installationId,
          actorGithubId: actor.id === 0n ? null : actor.id,
          added,
          removed,
        }
      );
      return c.json({ ok: true, event });
    }

    const rawRepo = payload.repository as RawRepoPayload | undefined;
    if (!rawRepo) {
      return c.json({ ok: true, event, ignored: "no repository in payload" });
    }
    const repoRef = toRepoRef(rawRepo);
    if (!repoRef) {
      return c.json({ error: "Invalid repository metadata in payload" }, 400);
    }
    const { owner, name: repoName } = splitFullName(repoRef.fullName);

    if (event === "repository") {
      const action = (payload.action as string | undefined) ?? "";
      await handleRepositoryEvent(
        {
          db: deps.db,
          signer: deps.signer,
          queue: deps.queue,
          programId: deps.programId,
        },
        {
          action,
          repo: repoRef,
          installationId,
          actorGithubId: actor.id === 0n ? null : actor.id,
        }
      );
      return c.json({ ok: true, event, action });
    }

    if (event === "pull_request") {
      const action = payload.action as string | undefined;
      const pr = payload.pull_request as
        | {
            number?: number;
            merged?: boolean;
            user?: { id?: number | string; login?: string };
            merged_by?: { id?: number | string; login?: string } | null;
            labels?: Array<{ name?: string } | string>;
          }
        | undefined;

      if (!pr?.number) {
        return c.json({ ok: true, ignored: "missing pull_request" });
      }

      if (action === "opened" || action === "reopened" || action === "synchronize") {
        const authorId = parseOptionalId(pr.user?.id);
        if (authorId && pr.user?.login) {
          const crossRepoResult = await handlePullRequestOpened(
            {
              db: deps.db,
              github: deps.github,
              publicBaseUrl: deps.publicBaseUrl,
            },
            {
              repoId: repoRef.id,
              installationId,
              owner,
              repoName,
              prNumber: pr.number,
              author: {
                id: authorId,
                login: pr.user.login,
              },
            }
          );
          deps.logger?.info(
            { event, action, repoId: repoRef.id.toString(), prNumber: pr.number, crossRepoResult },
            "Handled pull_request open/sync webhook"
          );
          return c.json({ ok: true, event, action, crossRepoResult });
        }
      }

      if (action === "labeled") {
        const label = payload.label as { name?: string } | undefined;
        if (label?.name === "prooflayer:endorse") {
          const result = await handleEndorseRequest(
            {
              db: deps.db,
              github: deps.github,
              chain: deps.chain,
              queue: deps.queue,
              programId: deps.programId,
            },
            {
              repoId: repoRef.id,
              installationId,
              owner,
              repoName,
              fullName: repoRef.fullName,
              prNumber: pr.number,
              actor,
              kind: "Code",
              note: null,
              source: "label",
              sourceCommentId: null,
            }
          );
          return c.json({ ok: true, event, action, endorseResult: result });
        }
      }

      if (action === "closed" && pr.merged === true) {
        const hasEndorseLabel = (pr.labels ?? []).some((l) =>
          typeof l === "string"
            ? l === "prooflayer:endorse"
            : l.name === "prooflayer:endorse"
        );
        if (hasEndorseLabel) {
          const mergedById = parseOptionalId(pr.merged_by?.id);
          const endorseActor = mergedById
            ? { id: mergedById, login: pr.merged_by?.login ?? actor.login }
            : actor;
          const result = await handleEndorseRequest(
            {
              db: deps.db,
              github: deps.github,
              chain: deps.chain,
              queue: deps.queue,
              programId: deps.programId,
              logger: deps.logger,
            },
            {
              repoId: repoRef.id,
              installationId,
              owner,
              repoName,
              fullName: repoRef.fullName,
              prNumber: pr.number,
              actor: endorseActor,
              kind: "Code",
              note: null,
              source: "label",
              sourceCommentId: null,
            }
          );
          return c.json({ ok: true, event, action, endorseResult: result });
        }
      }

      return c.json({ ok: true, event, action });
    }

    if (event === "issue_comment" && payload.action === "created") {
      const issue = payload.issue as
        | { number?: number; pull_request?: unknown }
        | undefined;
      const comment = payload.comment as
        | { id?: number | string; body?: string; user?: { id?: number | string; login?: string } }
        | undefined;

      if (!issue?.number || !issue.pull_request || !comment?.body) {
        return c.json({ ok: true, ignored: "not a PR comment" });
      }

      const parsed = parseBotCommand(comment.body);
      if (!parsed) {
        return c.json({ ok: true, ignored: "no bot command" });
      }

      const commenterId = parseOptionalId(comment.user?.id);
      const commenter = commenterId
        ? { id: commenterId, login: comment.user?.login ?? actor.login }
        : actor;
      const sourceCommentId = parseOptionalId(comment.id);

      if (parsed.command === "endorse_invalid" || parsed.command === "revoke_invalid") {
        await deps.github.createIssueComment(
          installationId,
          owner,
          repoName,
          issue.number,
          `ProofLayer: ${parsed.reason}`
        );
        return c.json({ ok: true, event, rejected: parsed.command });
      }

      if (parsed.command === "endorse") {
        const result = await handleEndorseRequest(
          {
            db: deps.db,
            github: deps.github,
            chain: deps.chain,
            queue: deps.queue,
            programId: deps.programId,
            logger: deps.logger,
          },
          {
            repoId: repoRef.id,
            installationId,
            owner,
            repoName,
            fullName: repoRef.fullName,
            prNumber: issue.number,
            actor: commenter,
            kind: parsed.kind,
            note: parsed.note,
            source: "comment",
            sourceCommentId,
          }
        );
        deps.logger?.info(
          { event, repoId: repoRef.id.toString(), prNumber: issue.number, result },
          "Processed /endorse comment"
        );
        return c.json({ ok: true, event, endorseResult: result });
      }

      if (parsed.command === "revoke") {
        const result = await handleRevokeRequest(
          {
            db: deps.db,
            github: deps.github,
            chain: deps.chain,
            queue: deps.queue,
            programId: deps.programId,
            logger: deps.logger,
          },
          {
            repoId: repoRef.id,
            installationId,
            owner,
            repoName,
            prNumber: issue.number,
            actor: commenter,
            revokeKind: parsed.revokeKind,
            note: parsed.note,
          }
        );
        deps.logger?.info(
          { event, repoId: repoRef.id.toString(), prNumber: issue.number, result },
          "Processed /revoke comment"
        );
        return c.json({ ok: true, event, revokeResult: result });
      }
    }

    return c.json({ ok: true, event });
  });

  return app;
}
