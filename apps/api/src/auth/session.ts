import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE_NAME = "prooflayer_session";
export const OAUTH_STATE_COOKIE_NAME = "prooflayer_oauth_state";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SessionPayload {
  githubUserId: string;
  login: string;
  exp: number;
}

export interface GitHubOAuthClient {
  getAuthorizeUrl(state: string): string;
  exchangeCodeForUser(code: string): Promise<{ id: bigint; login: string }>;
}

export class LiveGitHubOAuthClient implements GitHubOAuthClient {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly callbackUrl: string;

  constructor(clientId: string, clientSecret: string, callbackUrl: string) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.callbackUrl = callbackUrl;
  }

  getAuthorizeUrl(state: string): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.callbackUrl,
      scope: "read:user",
      state,
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  async exchangeCodeForUser(code: string): Promise<{ id: bigint; login: string }> {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        redirect_uri: this.callbackUrl,
      }),
    });

    if (!tokenRes.ok) {
      throw new Error(`GitHub OAuth token exchange failed: ${tokenRes.status}`);
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (!tokenData.access_token) {
      throw new Error(`GitHub OAuth missing access_token: ${tokenData.error ?? "unknown"}`);
    }

    const userRes = await fetch("https://api.github.com/user", {
      headers: {
        authorization: `Bearer ${tokenData.access_token}`,
        accept: "application/vnd.github+json",
        "user-agent": "prooflayer-api",
      },
    });
    if (!userRes.ok) {
      throw new Error(`GitHub /user fetch failed: ${userRes.status}`);
    }
    const userData = (await userRes.json()) as { id: number; login: string };
    return { id: BigInt(userData.id), login: userData.login };
  }
}

function signData(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function createSessionToken(
  user: { githubUserId: bigint; login: string },
  secret: string,
  ttlMs: number = SESSION_TTL_MS
): string {
  const payload: SessionPayload = {
    githubUserId: user.githubUserId.toString(),
    login: user.login,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signData(encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined,
  secret: string
): SessionPayload | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = signData(encoded, secret);
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as SessionPayload;
    if (!parsed.githubUserId || !parsed.login || typeof parsed.exp !== "number") {
      return null;
    }
    if (Date.now() >= parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function readSessionFromContext(
  c: Context,
  secret: string
): SessionPayload | null {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  return verifySessionToken(token, secret);
}

export function setSessionCookie(
  c: Context,
  user: { githubUserId: bigint; login: string },
  secret: string,
  secure: boolean
): void {
  const token = createSessionToken(user, secret);
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
}
