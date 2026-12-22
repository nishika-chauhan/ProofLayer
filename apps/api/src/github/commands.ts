import type { ContributionKindName, RevokeKindName } from "../chain/registry.js";

export type ParsedCommand =
  | {
      command: "endorse";
      kind: ContributionKindName;
      note: string | null;
    }
  | {
      command: "endorse_invalid";
      reason: string;
    }
  | {
      command: "revoke";
      revokeKind: Exclude<RevokeKindName, "None">;
      note: string | null;
    }
  | {
      command: "revoke_invalid";
      reason: string;
    };

const KIND_MAP: Record<string, ContributionKindName> = {
  code: "Code",
  docs: "Docs",
  test: "Test",
  security: "Security",
  design: "Design",
  other: "Other",
};

const REVOKE_MAP: Record<string, Exclude<RevokeKindName, "None">> = {
  correction: "Correction",
  withdrawn: "Withdrawn",
  misconduct: "Misconduct",
};

const MAX_NOTE_LENGTH = 500;

function trimNote(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_NOTE_LENGTH);
}

/**
 * Parses `/endorse [type] [optional note]` or `/revoke <correction|withdrawn|misconduct> [note]`
 * from an issue/PR comment body.
 */
export function parseBotCommand(body: string): ParsedCommand | null {
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("/endorse") || line.startsWith("/revoke"));

  if (!firstLine) return null;

  const tokens = firstLine.split(/\s+/);
  const cmd = tokens[0]?.toLowerCase();

  if (cmd === "/endorse") {
    if (tokens.length === 1) {
      return { command: "endorse", kind: "Code", note: null };
    }
    const maybeType = tokens[1].toLowerCase();
    const mapped = KIND_MAP[maybeType];
    if (mapped) {
      const note = trimNote(tokens.slice(2).join(" "));
      return { command: "endorse", kind: mapped, note };
    }
    // If the second token isn't a known type, treat tokens[1..] as an optional note with default kind Code
    // unless it looks like an invalid single-word type flag starting with '-' or similar.
    if (tokens[1].startsWith("--") || tokens[1].includes("=")) {
      return {
        command: "endorse_invalid",
        reason: "Usage: `/endorse [code|docs|test|security|design|other] [optional note]`",
      };
    }
    const note = trimNote(tokens.slice(1).join(" "));
    return { command: "endorse", kind: "Code", note };
  }

  if (cmd === "/revoke") {
    const rawKind = tokens[1]?.toLowerCase();
    const revokeKind = rawKind ? REVOKE_MAP[rawKind] : undefined;
    if (!revokeKind) {
      return {
        command: "revoke_invalid",
        reason:
          "Usage: `/revoke <correction|withdrawn|misconduct> [optional note]`",
      };
    }
    const note = trimNote(tokens.slice(2).join(" "));
    return { command: "revoke", revokeKind, note };
  }

  return null;
}
