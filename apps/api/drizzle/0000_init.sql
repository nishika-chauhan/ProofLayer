CREATE TABLE IF NOT EXISTS github_users (
  github_user_id BIGINT PRIMARY KEY,
  last_known_login TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS repos (
  repo_id BIGINT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  full_name TEXT NOT NULL,
  installation_id BIGINT NOT NULL,
  default_language TEXT,
  languages JSONB NOT NULL DEFAULT '[]'::jsonb,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS issuers (
  repo_id BIGINT PRIMARY KEY REFERENCES repos(repo_id),
  issuer_pda TEXT NOT NULL,
  status TEXT NOT NULL,
  auth_log_hash TEXT NOT NULL,
  issued_count INTEGER NOT NULL DEFAULT 0,
  revoked_count INTEGER NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS maintainers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id BIGINT NOT NULL REFERENCES repos(repo_id),
  github_user_id BIGINT NOT NULL REFERENCES github_users(github_user_id),
  login TEXT NOT NULL,
  permission TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS maintainers_repo_user_uidx ON maintainers (repo_id, github_user_id);

CREATE TABLE IF NOT EXISTS endorsements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id BIGINT NOT NULL REFERENCES repos(repo_id),
  pr_number INTEGER NOT NULL,
  pr_title TEXT NOT NULL,
  pr_url TEXT NOT NULL,
  pr_merged_at TIMESTAMPTZ NOT NULL,
  merge_sha TEXT NOT NULL,
  contributor_github_id BIGINT NOT NULL REFERENCES github_users(github_user_id),
  endorser_github_id BIGINT NOT NULL REFERENCES github_users(github_user_id),
  kind TEXT NOT NULL,
  note TEXT,
  evidence_json JSONB NOT NULL,
  evidence_hash TEXT NOT NULL,
  touched_paths JSONB NOT NULL DEFAULT '[]'::jsonb,
  languages JSONB NOT NULL DEFAULT '[]'::jsonb,
  source TEXT NOT NULL,
  source_comment_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS endorsements_repo_pr_contributor_uidx
  ON endorsements (repo_id, pr_number, contributor_github_id);

CREATE TABLE IF NOT EXISTS contributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endorsement_id UUID NOT NULL UNIQUE REFERENCES endorsements(id),
  repo_id BIGINT NOT NULL REFERENCES repos(repo_id),
  pr_number INTEGER NOT NULL,
  contributor_github_id BIGINT NOT NULL REFERENCES github_users(github_user_id),
  contributor_commitment TEXT NOT NULL,
  endorser_commitment TEXT NOT NULL,
  contribution_pda TEXT NOT NULL,
  sas_attestation_pda TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  revoke_kind TEXT NOT NULL DEFAULT 'None',
  revoke_note TEXT,
  revoke_note_hash TEXT,
  tx_signature TEXT,
  revoke_tx_signature TEXT,
  drift_flag BOOLEAN NOT NULL DEFAULT FALSE,
  drift_details JSONB,
  issued_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wallet_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  github_user_id BIGINT NOT NULL REFERENCES github_users(github_user_id),
  wallet_pubkey TEXT NOT NULL,
  nonce TEXT NOT NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_links_user_wallet_uidx
  ON wallet_links (github_user_id, wallet_pubkey);

CREATE TABLE IF NOT EXISTS claims (
  github_user_id BIGINT PRIMARY KEY REFERENCES github_users(github_user_id),
  claimed_at TIMESTAMPTZ,
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pr_bot_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id BIGINT NOT NULL REFERENCES repos(repo_id),
  pr_number INTEGER NOT NULL,
  github_comment_id BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS pr_bot_comments_repo_pr_uidx
  ON pr_bot_comments (repo_id, pr_number);

CREATE TABLE IF NOT EXISTS authorization_log (
  seq SERIAL PRIMARY KEY,
  repo_id BIGINT NOT NULL REFERENCES repos(repo_id),
  action TEXT NOT NULL,
  actor_github_id BIGINT,
  installation_id BIGINT NOT NULL,
  payload_json JSONB NOT NULL,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  on_chain_tx_signature TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  boss_job_id TEXT,
  job_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  tx_signature TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  delivery_id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
