import { App } from "octokit";
import type {
  CommentReactionSummary,
  GitHubClient,
  PullRequestDetails,
  PullRequestFile,
  PullRequestReview,
  RepoPermission,
} from "./types.js";

function normalizePermission(perm: string | undefined): RepoPermission {
  switch (perm) {
    case "admin":
    case "maintain":
    case "write":
    case "read":
      return perm;
    default:
      return "none";
  }
}

export class OctokitGitHubClient implements GitHubClient {
  private readonly app: App;

  constructor(appId: number, privateKey: string) {
    this.app = new App({
      appId,
      privateKey: privateKey.replace(/\\n/g, "\n"),
    });
  }

  async getRepoPermission(
    installationId: bigint,
    owner: string,
    repo: string,
    username: string
  ): Promise<RepoPermission> {
    const octokit = await this.app.getInstallationOctokit(Number(installationId));
    const res = await octokit.rest.repos.getCollaboratorPermissionLevel({
      owner,
      repo,
      username,
    });
    return normalizePermission(res.data.permission);
  }

  async getPullRequest(
    installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestDetails> {
    const octokit = await this.app.getInstallationOctokit(Number(installationId));
    const res = await octokit.rest.pulls.get({
      owner,
      repo,
      pull_number: prNumber,
    });
    const pr = res.data;
    return {
      number: pr.number,
      title: pr.title,
      htmlUrl: pr.html_url,
      merged: Boolean(pr.merged),
      mergedAt: pr.merged_at ?? null,
      mergeCommitSha: pr.merge_commit_sha ?? null,
      author: {
        id: BigInt(pr.user?.id ?? 0),
        login: pr.user?.login ?? "unknown",
      },
      mergedBy: pr.merged_by
        ? { id: BigInt(pr.merged_by.id), login: pr.merged_by.login }
        : null,
      labels: (pr.labels ?? [])
        .map((l) => (typeof l === "string" ? l : l.name ?? ""))
        .filter(Boolean),
    };
  }

  async listPullRequestReviews(
    installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestReview[]> {
    const octokit = await this.app.getInstallationOctokit(Number(installationId));
    const res = await octokit.rest.pulls.listReviews({
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    });
    return res.data
      .filter((r) => r.user !== null)
      .map((r) => ({
        userId: BigInt(r.user!.id),
        login: r.user!.login,
        state: r.state,
      }));
  }

  async listPullRequestFiles(
    installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestFile[]> {
    const octokit = await this.app.getInstallationOctokit(Number(installationId));
    const res = await octokit.rest.pulls.listFiles({
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    });
    return res.data.map((f) => ({ filename: f.filename }));
  }

  async getRepoLanguages(
    installationId: bigint,
    owner: string,
    repo: string
  ): Promise<string[]> {
    const octokit = await this.app.getInstallationOctokit(Number(installationId));
    const res = await octokit.rest.repos.listLanguages({ owner, repo });
    return Object.keys(res.data);
  }

  async createIssueComment(
    installationId: bigint,
    owner: string,
    repo: string,
    issueNumber: number,
    body: string
  ): Promise<{ id: bigint }> {
    const octokit = await this.app.getInstallationOctokit(Number(installationId));
    const res = await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: issueNumber,
      body,
    });
    return { id: BigInt(res.data.id) };
  }

  async updateIssueComment(
    installationId: bigint,
    owner: string,
    repo: string,
    commentId: bigint,
    body: string
  ): Promise<void> {
    const octokit = await this.app.getInstallationOctokit(Number(installationId));
    await octokit.rest.issues.updateComment({
      owner,
      repo,
      comment_id: Number(commentId),
      body,
    });
  }

  async listIssueCommentReactions(
    installationId: bigint,
    owner: string,
    repo: string,
    commentId: bigint
  ): Promise<CommentReactionSummary> {
    const octokit = await this.app.getInstallationOctokit(Number(installationId));
    const counts: Record<string, number> = {};
    let total = 0;
    const rows = await octokit.paginate(
      octokit.rest.reactions.listForIssueComment,
      {
        owner,
        repo,
        comment_id: Number(commentId),
        per_page: 100,
      }
    );
    for (const r of rows) {
      counts[r.content] = (counts[r.content] ?? 0) + 1;
      total += 1;
    }
    return { counts, total };
  }
}
