import { and, eq, ne } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import {
  claims,
  contributions,
  endorsements,
  prBotComments,
  repos,
} from "../db/schema.js";
import type { GitHubClient } from "../github/types.js";
import { getOrCreateGithubUser } from "./commitments.js";

export interface CrossRepoDeps {
  db: AppDb;
  github: GitHubClient;
  publicBaseUrl: string;
}

function topDirectoryPrefixes(paths: string[]): Set<string> {
  const prefixes = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/").filter(Boolean);
    if (parts.length > 0) prefixes.add(parts[0].toLowerCase());
    if (parts.length > 1) prefixes.add(`${parts[0]}/${parts[1]}`.toLowerCase());
  }
  return prefixes;
}

function formatMonthYear(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export interface CrossRepoItem {
  contributionId: string;
  repoId: bigint;
  repoFullName: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  kind: string;
  prMergedAt: Date;
  languages: string[];
  touchedPaths: string[];
}

export function rankRelevantContributions(
  candidates: CrossRepoItem[],
  targetLanguages: string[],
  targetPaths: string[]
): CrossRepoItem[] {
  const targetLangSet = new Set(targetLanguages.map((l) => l.toLowerCase()));
  const targetDirSet = topDirectoryPrefixes(targetPaths);

  return [...candidates].sort((a, b) => {
    const score = (item: CrossRepoItem): number => {
      let s = 0;
      for (const lang of item.languages) {
        if (targetLangSet.has(lang.toLowerCase())) s += 3;
      }
      for (const dir of topDirectoryPrefixes(item.touchedPaths)) {
        if (targetDirSet.has(dir)) s += 2;
      }
      return s;
    };

    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return b.prMergedAt.getTime() - a.prMergedAt.getTime();
  });
}

export function sanitizeCommentText(input: string, maxLength = 140): string {
  return input
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[<>&`*_[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function formatCrossRepoComment(params: {
  authorLogin: string;
  totalCount: number;
  items: CrossRepoItem[];
  publicBaseUrl: string;
}): string {
  const safeLogin = sanitizeCommentText(params.authorLogin, 64) || "contributor";
  const noun =
    params.totalCount === 1
      ? "maintainer-endorsed contribution"
      : "maintainer-endorsed contributions";
  const header = `**ProofLayer** · @${safeLogin} has ${params.totalCount} ${noun}`;

  const bullets = params.items.map((item) => {
    const safeTitle = sanitizeCommentText(item.prTitle, 140) || "Merged PR";
    const safeRepo = sanitizeCommentText(item.repoFullName, 100);
    return `- ✅ ${safeTitle} · \`${safeRepo}#${item.prNumber}\` · ${item.kind} · ${formatMonthYear(item.prMergedAt)}`;
  });

  const detailLinks = params.items
    .map((item) => {
      const safeRepo = sanitizeCommentText(item.repoFullName, 100);
      return `<a href="${params.publicBaseUrl}/c/${item.contributionId}">${safeRepo}#${item.prNumber} evidence</a> · <a href="${params.publicBaseUrl}/i/${item.repoId.toString()}">${safeRepo} issuer</a>`;
    })
    .join("<br/>");

  const details = `<details><summary>Details</summary>${detailLinks}</details>`;
  const footer =
    "_Informational only. No history is not a negative signal. Endorsements are maintainer claims, not certifications._";

  return [header, ...bullets, details, footer].join("\n");
}

export async function handlePullRequestOpened(
  deps: CrossRepoDeps,
  params: {
    repoId: bigint;
    installationId: bigint;
    owner: string;
    repoName: string;
    prNumber: number;
    author: { id: bigint; login: string };
  }
): Promise<{ posted: boolean; updated: boolean; shownCount: number }> {
  // Always key by numeric GitHub user ID and refresh lastKnownLogin on rename.
  await getOrCreateGithubUser(deps.db, params.author.id, params.author.login);

  const rows = await deps.db
    .select({
      contributionId: contributions.id,
      repoId: contributions.repoId,
      repoFullName: repos.fullName,
      prNumber: endorsements.prNumber,
      prTitle: endorsements.prTitle,
      prUrl: endorsements.prUrl,
      kind: endorsements.kind,
      prMergedAt: endorsements.prMergedAt,
      languages: endorsements.languages,
      touchedPaths: endorsements.touchedPaths,
    })
    .from(contributions)
    .innerJoin(endorsements, eq(contributions.endorsementId, endorsements.id))
    .innerJoin(repos, eq(contributions.repoId, repos.repoId))
    .innerJoin(claims, eq(contributions.contributorGithubId, claims.githubUserId))
    .where(
      and(
        eq(contributions.contributorGithubId, params.author.id),
        eq(contributions.status, "active"),
        eq(contributions.visibilityState, "claimed"),
        ne(contributions.repoId, params.repoId),
        eq(claims.isPublic, true)
      )
    );

  // Filter out rows where claimedAt is null (not yet claimed)
  const claimedRows = await (async () => {
    if (rows.length === 0) return [];
    const [claimRow] = await deps.db
      .select()
      .from(claims)
      .where(eq(claims.githubUserId, params.author.id))
      .limit(1);
    if (!claimRow?.claimedAt || !claimRow.isPublic) return [];
    return rows;
  })();

  if (claimedRows.length === 0) {
    return { posted: false, updated: false, shownCount: 0 };
  }

  const [targetLanguages, prFiles] = await Promise.all([
    deps.github.getRepoLanguages(
      params.installationId,
      params.owner,
      params.repoName
    ),
    deps.github.listPullRequestFiles(
      params.installationId,
      params.owner,
      params.repoName,
      params.prNumber
    ),
  ]);

  const ranked = rankRelevantContributions(
    claimedRows,
    targetLanguages,
    prFiles.map((f) => f.filename)
  );
  const topThree = ranked.slice(0, 3);

  const body = formatCrossRepoComment({
    authorLogin: params.author.login,
    totalCount: claimedRows.length,
    items: topThree,
    publicBaseUrl: deps.publicBaseUrl,
  });

  const existingComment = await deps.db
    .select()
    .from(prBotComments)
    .where(
      and(
        eq(prBotComments.repoId, params.repoId),
        eq(prBotComments.prNumber, params.prNumber)
      )
    )
    .limit(1);

  if (existingComment.length > 0) {
    await deps.github.updateIssueComment(
      params.installationId,
      params.owner,
      params.repoName,
      existingComment[0].githubCommentId,
      body
    );
    await deps.db
      .update(prBotComments)
      .set({ updatedAt: new Date() })
      .where(eq(prBotComments.id, existingComment[0].id));
    return { posted: true, updated: true, shownCount: topThree.length };
  }

  const created = await deps.github.createIssueComment(
    params.installationId,
    params.owner,
    params.repoName,
    params.prNumber,
    body
  );

  await deps.db.insert(prBotComments).values({
    repoId: params.repoId,
    prNumber: params.prNumber,
    githubCommentId: created.id,
  });

  return { posted: true, updated: false, shownCount: topThree.length };
}
