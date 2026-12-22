import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const githubUsers = pgTable("github_users", {
  githubUserId: bigint("github_user_id", { mode: "bigint" }).primaryKey(),
  lastKnownLogin: text("last_known_login").notNull(),
  salt: text("salt").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const repos = pgTable("repos", {
  repoId: bigint("repo_id", { mode: "bigint" }).primaryKey(),
  owner: text("owner").notNull(),
  name: text("name").notNull(),
  fullName: text("full_name").notNull(),
  installationId: bigint("installation_id", { mode: "bigint" }).notNull(),
  defaultLanguage: text("default_language"),
  languages: jsonb("languages").$type<string[]>().default([]).notNull(),
  active: boolean("active").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const issuers = pgTable("issuers", {
  repoId: bigint("repo_id", { mode: "bigint" })
    .primaryKey()
    .references(() => repos.repoId),
  issuerPda: text("issuer_pda").notNull(),
  status: text("status").$type<"Active" | "Suspended">().notNull(),
  authLogHash: text("auth_log_hash").notNull(),
  issuedCount: integer("issued_count").default(0).notNull(),
  revokedCount: integer("revoked_count").default(0).notNull(),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const maintainers = pgTable(
  "maintainers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    repoId: bigint("repo_id", { mode: "bigint" })
      .notNull()
      .references(() => repos.repoId),
    githubUserId: bigint("github_user_id", { mode: "bigint" })
      .notNull()
      .references(() => githubUsers.githubUserId),
    login: text("login").notNull(),
    permission: text("permission").notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("maintainers_repo_user_uidx").on(t.repoId, t.githubUserId)]
);

export const endorsements = pgTable(
  "endorsements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    repoId: bigint("repo_id", { mode: "bigint" })
      .notNull()
      .references(() => repos.repoId),
    prNumber: integer("pr_number").notNull(),
    prTitle: text("pr_title").notNull(),
    prUrl: text("pr_url").notNull(),
    prMergedAt: timestamp("pr_merged_at", { withTimezone: true }).notNull(),
    mergeSha: text("merge_sha").notNull(),
    contributorGithubId: bigint("contributor_github_id", { mode: "bigint" })
      .notNull()
      .references(() => githubUsers.githubUserId),
    endorserGithubId: bigint("endorser_github_id", { mode: "bigint" })
      .notNull()
      .references(() => githubUsers.githubUserId),
    kind: text("kind")
      .$type<"Code" | "Docs" | "Test" | "Security" | "Design" | "Other">()
      .notNull(),
    note: text("note"),
    evidenceJson: jsonb("evidence_json").$type<Record<string, unknown>>().notNull(),
    evidenceHash: text("evidence_hash").notNull(),
    touchedPaths: jsonb("touched_paths").$type<string[]>().default([]).notNull(),
    languages: jsonb("languages").$type<string[]>().default([]).notNull(),
    source: text("source").$type<"label" | "comment">().notNull(),
    sourceCommentId: bigint("source_comment_id", { mode: "bigint" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("endorsements_repo_pr_contributor_uidx").on(
      t.repoId,
      t.prNumber,
      t.contributorGithubId
    ),
  ]
);

export const contributions = pgTable("contributions", {
  id: uuid("id").defaultRandom().primaryKey(),
  endorsementId: uuid("endorsement_id")
    .notNull()
    .unique()
    .references(() => endorsements.id),
  repoId: bigint("repo_id", { mode: "bigint" })
    .notNull()
    .references(() => repos.repoId),
  prNumber: integer("pr_number").notNull(),
  contributorGithubId: bigint("contributor_github_id", { mode: "bigint" })
    .notNull()
    .references(() => githubUsers.githubUserId),
  contributorCommitment: text("contributor_commitment").notNull(),
  endorserCommitment: text("endorser_commitment").notNull(),
  contributionPda: text("contribution_pda").notNull(),
  sasAttestationPda: text("sas_attestation_pda").notNull(),
  status: text("status")
    .$type<"pending" | "active" | "revoked" | "failed">()
    .default("pending")
    .notNull(),
  visibilityState: text("visibility_state")
    .$type<"unclaimed" | "claimed" | "hidden" | "removed">()
    .default("unclaimed")
    .notNull(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  revokeKind: text("revoke_kind")
    .$type<"None" | "Correction" | "Withdrawn" | "Misconduct">()
    .default("None")
    .notNull(),
  revokeNote: text("revoke_note"),
  revokeNoteHash: text("revoke_note_hash"),
  revokedByGithubId: bigint("revoked_by_github_id", { mode: "bigint" }).references(
    () => githubUsers.githubUserId
  ),
  txSignature: text("tx_signature"),
  revokeTxSignature: text("revoke_tx_signature"),
  driftFlag: boolean("drift_flag").default(false).notNull(),
  driftDetails: jsonb("drift_details").$type<Record<string, unknown> | null>(),
  issuedAt: timestamp("issued_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const walletLinks = pgTable(
  "wallet_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    githubUserId: bigint("github_user_id", { mode: "bigint" })
      .notNull()
      .references(() => githubUsers.githubUserId),
    walletPubkey: text("wallet_pubkey").notNull(),
    nonce: text("nonce").notNull(),
    message: text("message").default("").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("wallet_links_user_wallet_uidx").on(t.githubUserId, t.walletPubkey)]
);

export const claims = pgTable("claims", {
  githubUserId: bigint("github_user_id", { mode: "bigint" })
    .primaryKey()
    .references(() => githubUsers.githubUserId),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  isPublic: boolean("is_public").default(false).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const prBotComments = pgTable(
  "pr_bot_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    repoId: bigint("repo_id", { mode: "bigint" })
      .notNull()
      .references(() => repos.repoId),
    prNumber: integer("pr_number").notNull(),
    githubCommentId: bigint("github_comment_id", { mode: "bigint" }).notNull(),
    reactionCounts: jsonb("reaction_counts")
      .$type<Record<string, number>>()
      .default({})
      .notNull(),
    lastReactionSyncAt: timestamp("last_reaction_sync_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("pr_bot_comments_repo_pr_uidx").on(t.repoId, t.prNumber)]
);

export const commentFeedbackLogs = pgTable("comment_feedback_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  prBotCommentId: uuid("pr_bot_comment_id")
    .notNull()
    .references(() => prBotComments.id),
  repoId: bigint("repo_id", { mode: "bigint" })
    .notNull()
    .references(() => repos.repoId),
  prNumber: integer("pr_number").notNull(),
  githubCommentId: bigint("github_comment_id", { mode: "bigint" }).notNull(),
  reactions: jsonb("reactions").$type<Record<string, number>>().default({}).notNull(),
  totalReactions: integer("total_reactions").default(0).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
});

export const reconciliationRuns = pgTable("reconciliation_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  issuersChecked: integer("issuers_checked").notNull(),
  contributionsChecked: integer("contributions_checked").notNull(),
  issuerDriftCount: integer("issuer_drift_count").notNull(),
  contributionDriftCount: integer("contribution_drift_count").notNull(),
  reportJson: jsonb("report_json").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const authorizationLog = pgTable("authorization_log", {
  seq: serial("seq").primaryKey(),
  repoId: bigint("repo_id", { mode: "bigint" })
    .notNull()
    .references(() => repos.repoId),
  action: text("action").$type<"authorize" | "suspend" | "reactivate">().notNull(),
  actorGithubId: bigint("actor_github_id", { mode: "bigint" }),
  installationId: bigint("installation_id", { mode: "bigint" }).notNull(),
  payloadJson: jsonb("payload_json").$type<Record<string, unknown>>().notNull(),
  prevHash: text("prev_hash").notNull(),
  entryHash: text("entry_hash").notNull(),
  signature: text("signature").notNull(),
  onChainTxSignature: text("on_chain_tx_signature"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const jobs = pgTable("jobs", {
  id: uuid("id").defaultRandom().primaryKey(),
  bossJobId: text("boss_job_id"),
  jobType: text("job_type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status")
    .$type<"queued" | "running" | "completed" | "failed">()
    .default("queued")
    .notNull(),
  attempts: integer("attempts").default(0).notNull(),
  lastError: text("last_error"),
  txSignature: text("tx_signature"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const webhookDeliveries = pgTable("webhook_deliveries", {
  deliveryId: text("delivery_id").primaryKey(),
  event: text("event").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
});
