import { PublicKey } from "@solana/web3.js";
import { and, desc, eq, isNotNull, ne } from "drizzle-orm";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { readSessionFromContext } from "../auth/session.js";
import { verifyEd25519Signature } from "../chain/signer.js";
import type { AppDb } from "../db/index.js";
import {
  claims,
  contributions,
  endorsements,
  issuers,
  repos,
  walletLinks,
} from "../db/schema.js";

const VisibilityBodySchema = z.object({
  isPublic: z.boolean(),
});

const WalletNonceBodySchema = z.object({
  walletPubkey: z.string().min(32).max(64),
});

const WalletVerifyBodySchema = z.object({
  walletPubkey: z.string().min(32).max(64),
  signature: z.string().min(64),
});

function parsePubkeyOrNull(raw: string): PublicKey | null {
  try {
    return new PublicKey(raw);
  } catch {
    return null;
  }
}

function decodeSignatureBytes(raw: string): Uint8Array | null {
  if (/^[0-9a-f]{128}$/i.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  const buf = Buffer.from(raw, "base64");
  if (buf.length === 64) {
    return buf;
  }
  return null;
}

export function createMeRoutes(deps: {
  db: AppDb;
  sessionSecret: string;
}): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    const session = readSessionFromContext(c, deps.sessionSecret);
    if (!session) {
      return c.json({ error: "Authentication required" }, 401);
    }
    await next();
  });

  app.get("/endorsements", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);

    const rows = await deps.db
      .select({
        contribution: contributions,
        endorsement: endorsements,
        repo: repos,
        issuer: issuers,
      })
      .from(contributions)
      .innerJoin(endorsements, eq(contributions.endorsementId, endorsements.id))
      .innerJoin(repos, eq(contributions.repoId, repos.repoId))
      .innerJoin(issuers, eq(contributions.repoId, issuers.repoId))
      .where(
        and(
          eq(contributions.contributorGithubId, userId),
          ne(contributions.visibilityState, "removed")
        )
      )
      .orderBy(desc(contributions.createdAt));

    const [claimRow] = await deps.db
      .select()
      .from(claims)
      .where(eq(claims.githubUserId, userId))
      .limit(1);

    const wallets = await deps.db
      .select()
      .from(walletLinks)
      .where(
        and(eq(walletLinks.githubUserId, userId), isNotNull(walletLinks.verifiedAt))
      );

    return c.json({
      user: {
        githubUserId: session.githubUserId,
        login: session.login,
        isPublic: claimRow?.isPublic ?? false,
      },
      wallets: wallets.map((w) => ({
        id: w.id,
        walletPubkey: w.walletPubkey,
        verifiedAt: w.verifiedAt?.toISOString() ?? null,
      })),
      endorsements: rows.map(({ contribution, endorsement, repo, issuer }) => ({
        id: contribution.id,
        status: contribution.status,
        visibilityState: contribution.visibilityState,
        claimedAt: contribution.claimedAt?.toISOString() ?? null,
        repoId: repo.repoId.toString(),
        repoFullName: repo.fullName,
        issuerPda: issuer.issuerPda,
        prNumber: endorsement.prNumber,
        prTitle: endorsement.prTitle,
        prUrl: endorsement.prUrl,
        prMergedAt: endorsement.prMergedAt.toISOString(),
        kind: endorsement.kind,
        note: endorsement.note,
        evidenceHash: endorsement.evidenceHash,
        revokeKind: contribution.revokeKind,
        contributionPda: contribution.contributionPda,
        sasAttestationPda: contribution.sasAttestationPda,
        txSignature: contribution.txSignature,
        revokeTxSignature: contribution.revokeTxSignature,
      })),
    });
  });

  app.post("/endorsements/:id/claim", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);
    const id = c.req.param("id");

    const [existing] = await deps.db
      .select()
      .from(contributions)
      .where(
        and(
          eq(contributions.id, id),
          eq(contributions.contributorGithubId, userId)
        )
      )
      .limit(1);

    if (!existing || existing.visibilityState === "removed") {
      return c.json({ error: "Contribution not found" }, 404);
    }

    const now = new Date();
    await deps.db.transaction(async (tx) => {
      await tx
        .update(contributions)
        .set({
          visibilityState: "claimed",
          claimedAt: existing.claimedAt ?? now,
          updatedAt: now,
        })
        .where(eq(contributions.id, id));

      await tx
        .insert(claims)
        .values({
          githubUserId: userId,
          claimedAt: now,
          isPublic: false,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: claims.githubUserId,
          set: {
            claimedAt: now,
            updatedAt: now,
          },
        });
    });

    return c.json({ ok: true, id, visibilityState: "claimed" });
  });

  app.post("/endorsements/:id/hide", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);
    const id = c.req.param("id");

    const [existing] = await deps.db
      .select()
      .from(contributions)
      .where(
        and(
          eq(contributions.id, id),
          eq(contributions.contributorGithubId, userId)
        )
      )
      .limit(1);

    if (!existing || existing.visibilityState === "removed") {
      return c.json({ error: "Contribution not found" }, 404);
    }

    await deps.db
      .update(contributions)
      .set({ visibilityState: "hidden", updatedAt: new Date() })
      .where(eq(contributions.id, id));

    return c.json({ ok: true, id, visibilityState: "hidden" });
  });

  app.delete("/endorsements/:id", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);
    const id = c.req.param("id");

    const [existing] = await deps.db
      .select()
      .from(contributions)
      .where(
        and(
          eq(contributions.id, id),
          eq(contributions.contributorGithubId, userId)
        )
      )
      .limit(1);

    if (!existing || existing.visibilityState === "removed") {
      return c.json({ error: "Contribution not found" }, 404);
    }

    await deps.db
      .update(contributions)
      .set({ visibilityState: "removed", updatedAt: new Date() })
      .where(eq(contributions.id, id));

    return c.json({ ok: true, id, visibilityState: "removed" });
  });

  app.patch("/visibility", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);

    const parsed = VisibilityBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const now = new Date();
    await deps.db
      .insert(claims)
      .values({
        githubUserId: userId,
        claimedAt: parsed.data.isPublic ? now : null,
        isPublic: parsed.data.isPublic,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: claims.githubUserId,
        set: {
          isPublic: parsed.data.isPublic,
          updatedAt: now,
        },
      });

    return c.json({ ok: true, isPublic: parsed.data.isPublic });
  });

  app.post("/wallet/nonce", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);

    const parsed = WalletNonceBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid walletPubkey" }, 400);
    }

    const pubkey = parsePubkeyOrNull(parsed.data.walletPubkey);
    if (!pubkey) {
      return c.json({ error: "Invalid Solana public key" }, 400);
    }

    const canonicalPubkey = pubkey.toBase58();
    const nonce = randomBytes(16).toString("hex");
    const issuedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    const message = [
      "ProofLayer wants you to link your Solana wallet:",
      canonicalPubkey,
      "",
      `GitHub User ID: ${session.githubUserId}`,
      `Nonce: ${nonce}`,
      `Issued At: ${issuedAt}`,
      "Statement: Optional informational wallet link for ProofLayer. No funds or permissions requested.",
    ].join("\n");

    await deps.db
      .insert(walletLinks)
      .values({
        githubUserId: userId,
        walletPubkey: canonicalPubkey,
        nonce,
        message,
        expiresAt,
        verifiedAt: null,
      })
      .onConflictDoUpdate({
        target: [walletLinks.githubUserId, walletLinks.walletPubkey],
        set: {
          nonce,
          message,
          expiresAt,
          verifiedAt: null,
        },
      });

    return c.json({
      walletPubkey: canonicalPubkey,
      nonce,
      message,
      expiresAt: expiresAt.toISOString(),
    });
  });

  app.post("/wallet/verify", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);

    const parsed = WalletVerifyBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const pubkey = parsePubkeyOrNull(parsed.data.walletPubkey);
    const sigBytes = decodeSignatureBytes(parsed.data.signature);
    if (!pubkey || !sigBytes) {
      return c.json({ error: "Invalid walletPubkey or signature encoding" }, 400);
    }

    const canonicalPubkey = pubkey.toBase58();
    const [link] = await deps.db
      .select()
      .from(walletLinks)
      .where(
        and(
          eq(walletLinks.githubUserId, userId),
          eq(walletLinks.walletPubkey, canonicalPubkey)
        )
      )
      .limit(1);

    if (!link || !link.nonce || !link.message) {
      return c.json({ error: "No pending nonce for wallet" }, 400);
    }

    if (link.expiresAt && Date.now() > link.expiresAt.getTime()) {
      return c.json({ error: "Wallet link nonce expired" }, 400);
    }

    const valid = verifyEd25519Signature(
      Buffer.from(link.message, "utf8"),
      sigBytes,
      pubkey
    );
    if (!valid) {
      return c.json({ error: "Invalid wallet signature" }, 401);
    }

    const now = new Date();
    await deps.db
      .update(walletLinks)
      .set({
        verifiedAt: now,
        nonce: "",
      })
      .where(eq(walletLinks.id, link.id));

    return c.json({
      ok: true,
      wallet: {
        id: link.id,
        walletPubkey: canonicalPubkey,
        verifiedAt: now.toISOString(),
      },
    });
  });

  app.delete("/wallet/:id", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret)!;
    const userId = BigInt(session.githubUserId);
    const id = c.req.param("id");

    const deleted = await deps.db
      .delete(walletLinks)
      .where(and(eq(walletLinks.id, id), eq(walletLinks.githubUserId, userId)))
      .returning();

    if (deleted.length === 0) {
      return c.json({ error: "Wallet link not found" }, 404);
    }
    return c.json({ ok: true, id });
  });

  return app;
}
