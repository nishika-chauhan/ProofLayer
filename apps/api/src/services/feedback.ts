import { desc, eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { commentFeedbackLogs, prBotComments, repos } from "../db/schema.js";
import type { GitHubClient } from "../github/types.js";
import type { AppLogger } from "../observability/logger.js";

export interface SyncedCommentFeedback {
  prBotCommentId: string;
  repoId: string;
  repoFullName: string;
  prNumber: number;
  githubCommentId: string;
  reactions: Record<string, number>;
  totalReactions: number;
}

export async function syncBotCommentFeedback(
  db: AppDb,
  github: GitHubClient,
  logger?: AppLogger
): Promise<{
  commentsChecked: number;
  commentsWithReactions: number;
  results: SyncedCommentFeedback[];
}> {
  if (!github.listIssueCommentReactions) {
    return { commentsChecked: 0, commentsWithReactions: 0, results: [] };
  }

  const rows = await db
    .select({
      comment: prBotComments,
      repo: repos,
    })
    .from(prBotComments)
    .innerJoin(repos, eq(prBotComments.repoId, repos.repoId));

  const results: SyncedCommentFeedback[] = [];
  let commentsWithReactions = 0;

  for (const { comment, repo } of rows) {
    if (!repo.active) continue;
    try {
      const summary = await github.listIssueCommentReactions(
        repo.installationId,
        repo.owner,
        repo.name,
        comment.githubCommentId
      );

      const now = new Date();
      await db
        .update(prBotComments)
        .set({
          reactionCounts: summary.counts,
          lastReactionSyncAt: now,
          updatedAt: now,
        })
        .where(eq(prBotComments.id, comment.id));

      await db.insert(commentFeedbackLogs).values({
        prBotCommentId: comment.id,
        repoId: repo.repoId,
        prNumber: comment.prNumber,
        githubCommentId: comment.githubCommentId,
        reactions: summary.counts,
        totalReactions: summary.total,
      });

      if (summary.total > 0) {
        commentsWithReactions += 1;
      }

      logger?.info(
        {
          event: "cross_repo_comment_reactions",
          repoFullName: repo.fullName,
          repoId: repo.repoId.toString(),
          prNumber: comment.prNumber,
          githubCommentId: comment.githubCommentId.toString(),
          reactions: summary.counts,
          totalReactions: summary.total,
        },
        "Logged cross-repo PR comment reactions"
      );

      results.push({
        prBotCommentId: comment.id,
        repoId: repo.repoId.toString(),
        repoFullName: repo.fullName,
        prNumber: comment.prNumber,
        githubCommentId: comment.githubCommentId.toString(),
        reactions: summary.counts,
        totalReactions: summary.total,
      });
    } catch (err) {
      logger?.warn(
        {
          repoFullName: repo.fullName,
          prNumber: comment.prNumber,
          githubCommentId: comment.githubCommentId.toString(),
          err: err instanceof Error ? err.message : String(err),
        },
        "Failed to sync reactions for cross-repo comment"
      );
    }
  }

  return {
    commentsChecked: results.length,
    commentsWithReactions,
    results,
  };
}

export async function getFeedbackSummary(db: AppDb, limit = 50) {
  const logs = await db
    .select()
    .from(commentFeedbackLogs)
    .orderBy(desc(commentFeedbackLogs.recordedAt))
    .limit(limit);

  const trackedComments = await db.select().from(prBotComments);
  const aggregatedReactions: Record<string, number> = {};
  for (const row of trackedComments) {
    for (const [k, v] of Object.entries(row.reactionCounts ?? {})) {
      aggregatedReactions[k] = (aggregatedReactions[k] ?? 0) + v;
    }
  }

  return {
    trackedCommentsCount: trackedComments.length,
    aggregatedReactions,
    recentLogs: logs.map((l) => ({
      id: l.id,
      repoId: l.repoId.toString(),
      prNumber: l.prNumber,
      githubCommentId: l.githubCommentId.toString(),
      reactions: l.reactions,
      totalReactions: l.totalReactions,
      recordedAt: l.recordedAt.toISOString(),
    })),
  };
}
