import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { githubUsers } from "../db/schema.js";
import { u64Le } from "../chain/registry.js";

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${parts.join(",")}}`;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function computeEvidenceHash(evidence: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(evidence));
}

export function generateUserSalt(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Derives the on-chain salted commitment:
 * H(github_user_id_u64_le || salt_32_bytes)
 */
export function deriveUserCommitment(
  githubUserId: bigint,
  saltHex: string
): Buffer {
  const saltBytes = Buffer.from(saltHex, "hex");
  if (saltBytes.length !== 32) {
    throw new Error("User salt must be 32 bytes (64 hex chars)");
  }
  return createHash("sha256")
    .update(Buffer.concat([u64Le(githubUserId), saltBytes]))
    .digest();
}

export async function getOrCreateGithubUser(
  db: AppDb,
  githubUserId: bigint,
  login: string
): Promise<{ githubUserId: bigint; lastKnownLogin: string; salt: string }> {
  const existing = await db
    .select()
    .from(githubUsers)
    .where(eq(githubUsers.githubUserId, githubUserId))
    .limit(1);

  if (existing.length > 0) {
    const user = existing[0];
    if (user.lastKnownLogin !== login) {
      await db
        .update(githubUsers)
        .set({ lastKnownLogin: login, updatedAt: new Date() })
        .where(eq(githubUsers.githubUserId, githubUserId));
    }
    return {
      githubUserId: user.githubUserId,
      lastKnownLogin: login,
      salt: user.salt,
    };
  }

  const salt = generateUserSalt();
  await db
    .insert(githubUsers)
    .values({
      githubUserId,
      lastKnownLogin: login,
      salt,
    })
    .onConflictDoNothing();

  const [created] = await db
    .select()
    .from(githubUsers)
    .where(eq(githubUsers.githubUserId, githubUserId))
    .limit(1);

  return {
    githubUserId: created.githubUserId,
    lastKnownLogin: created.lastKnownLogin,
    salt: created.salt,
  };
}
