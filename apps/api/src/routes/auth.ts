import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { randomBytes } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import {
  clearSessionCookie,
  OAUTH_STATE_COOKIE_NAME,
  readSessionFromContext,
  setSessionCookie,
  type GitHubOAuthClient,
} from "../auth/session.js";
import type { AppDb } from "../db/index.js";
import { claims, walletLinks } from "../db/schema.js";
import { getOrCreateGithubUser } from "../services/commitments.js";

export interface AuthRouteDeps {
  db: AppDb;
  oauth: GitHubOAuthClient;
  sessionSecret: string;
  publicBaseUrl: string;
}

function sanitizeNextPath(raw: string | undefined): string | null {
  if (!raw) return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || raw.includes("://")) {
    return null;
  }
  return raw;
}

export function createAuthRoutes(deps: AuthRouteDeps): Hono {
  const app = new Hono();
  const isSecure = deps.publicBaseUrl.startsWith("https://");

  app.get("/github/login", (c) => {
    const state = randomBytes(16).toString("hex");
    setCookie(c, OAUTH_STATE_COOKIE_NAME, state, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: isSecure,
      maxAge: 600,
    });
    const nextPath = sanitizeNextPath(c.req.query("next"));
    if (nextPath) {
      setCookie(c, "prooflayer_oauth_next", nextPath, {
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
        secure: isSecure,
        maxAge: 600,
      });
    }
    return c.redirect(deps.oauth.getAuthorizeUrl(state));
  });

  app.get("/github/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    const expectedState = getCookie(c, OAUTH_STATE_COOKIE_NAME);
    const nextPath = getCookie(c, "prooflayer_oauth_next");

    deleteCookie(c, OAUTH_STATE_COOKIE_NAME, { path: "/" });
    deleteCookie(c, "prooflayer_oauth_next", { path: "/" });

    if (!code || !state || !expectedState || state !== expectedState) {
      return c.json({ error: "Invalid OAuth state or missing code" }, 400);
    }

    const ghUser = await deps.oauth.exchangeCodeForUser(code);
    await getOrCreateGithubUser(deps.db, ghUser.id, ghUser.login);
    setSessionCookie(
      c,
      { githubUserId: ghUser.id, login: ghUser.login },
      deps.sessionSecret,
      isSecure
    );

    const safeNext = sanitizeNextPath(nextPath) ?? "/dashboard";
    return c.redirect(`${deps.publicBaseUrl}${safeNext}`);
  });

  app.post("/logout", (c) => {
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  app.get("/me", async (c) => {
    const session = readSessionFromContext(c, deps.sessionSecret);
    if (!session) {
      return c.json({ authenticated: false, user: null });
    }

    const userId = BigInt(session.githubUserId);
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
      authenticated: true,
      user: {
        githubUserId: session.githubUserId,
        login: session.login,
        isPublic: claimRow?.isPublic ?? false,
        claimedAt: claimRow?.claimedAt?.toISOString() ?? null,
        wallets: wallets.map((w) => ({
          id: w.id,
          walletPubkey: w.walletPubkey,
          verifiedAt: w.verifiedAt?.toISOString() ?? null,
        })),
      },
    });
  });

  return app;
}
