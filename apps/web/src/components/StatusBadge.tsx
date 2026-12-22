export type BadgeKind =
  | "active"
  | "revoked"
  | "never_issued"
  | "pending"
  | "failed"
  | "claimed"
  | "unclaimed"
  | "hidden"
  | "removed"
  | "suspended";

const LABELS: Record<BadgeKind, string> = {
  active: "Active",
  revoked: "Revoked",
  never_issued: "Never issued",
  pending: "Pending",
  failed: "Failed",
  claimed: "Claimed",
  unclaimed: "Unclaimed",
  hidden: "Hidden",
  removed: "Removed",
  suspended: "Suspended",
};

export function StatusBadge({ kind }: { kind: BadgeKind | string }) {
  const normalized = kind.toLowerCase() as BadgeKind;
  const label = LABELS[normalized] ?? kind;

  let styleVars = {
    bg: "var(--status-neutral-bg)",
    fg: "var(--status-neutral-fg)",
    border: "var(--status-neutral-border)",
    symbol: "•",
  };

  if (normalized === "active" || normalized === "claimed") {
    styleVars = {
      bg: "var(--status-active-bg)",
      fg: "var(--status-active-fg)",
      border: "var(--status-active-border)",
      symbol: "✓",
    };
  } else if (
    normalized === "revoked" ||
    normalized === "failed" ||
    normalized === "suspended"
  ) {
    styleVars = {
      bg: "var(--status-revoked-bg)",
      fg: "var(--status-revoked-fg)",
      border: "var(--status-revoked-border)",
      symbol: "✕",
    };
  } else if (normalized === "never_issued" || normalized === "unclaimed") {
    styleVars = {
      bg: "var(--status-neutral-bg)",
      fg: "var(--status-neutral-fg)",
      border: "var(--status-neutral-border)",
      symbol: "○",
    };
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold"
      style={{
        backgroundColor: styleVars.bg,
        color: styleVars.fg,
        borderColor: styleVars.border,
      }}
    >
      <span aria-hidden="true">{styleVars.symbol}</span>
      <span>{label}</span>
    </span>
  );
}
