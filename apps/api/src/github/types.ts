export type RepoPermission = "admin" | "maintain" | "write" | "read" | "none";

export interface GitHubUserSummary {
  id: bigint;
  login: string;
}

export interface PullRequestDetails {
  number: number;
  title: string;
  htmlUrl: string;
  merged: boolean;
  mergedAt: string | null;
  mergeCommitSha: string | null;
  author: GitHubUserSummary;
  mergedBy: GitHubUserSummary | null;
  labels: string[];
}

export interface PullRequestReview {
  userId: bigint;
  login: string;
  state: string;
}

export interface PullRequestFile {
  filename: string;
}

export interface CommentReactionSummary {
  counts: Record<string, number>;
  total: number;
}

export interface GitHubClient {
  getRepoPermission(
    installationId: bigint,
    owner: string,
    repo: string,
    username: string
  ): Promise<RepoPermission>;

  getPullRequest(
    installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestDetails>;

  listPullRequestReviews(
    installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestReview[]>;

  listPullRequestFiles(
    installationId: bigint,
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<PullRequestFile[]>;

  getRepoLanguages(
    installationId: bigint,
    owner: string,
    repo: string
  ): Promise<string[]>;

  createIssueComment(
    installationId: bigint,
    owner: string,
    repo: string,
    issueNumber: number,
    body: string
  ): Promise<{ id: bigint }>;

  updateIssueComment(
    installationId: bigint,
    owner: string,
    repo: string,
    commentId: bigint,
    body: string
  ): Promise<void>;

  listIssueCommentReactions?(
    installationId: bigint,
    owner: string,
    repo: string,
    commentId: bigint
  ): Promise<CommentReactionSummary>;
}
