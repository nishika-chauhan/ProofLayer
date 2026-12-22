ALTER TABLE contributions
  ADD COLUMN IF NOT EXISTS revoked_by_github_id BIGINT REFERENCES github_users(github_user_id);

ALTER TABLE pr_bot_comments
  ADD COLUMN IF NOT EXISTS reaction_counts JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE pr_bot_comments
  ADD COLUMN IF NOT EXISTS last_reaction_sync_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS comment_feedback_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_bot_comment_id UUID NOT NULL REFERENCES pr_bot_comments(id),
  repo_id BIGINT NOT NULL REFERENCES repos(repo_id),
  pr_number INTEGER NOT NULL,
  github_comment_id BIGINT NOT NULL,
  reactions JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_reactions INTEGER NOT NULL DEFAULT 0,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reconciliation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  issuers_checked INTEGER NOT NULL,
  contributions_checked INTEGER NOT NULL,
  issuer_drift_count INTEGER NOT NULL,
  contribution_drift_count INTEGER NOT NULL,
  report_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
