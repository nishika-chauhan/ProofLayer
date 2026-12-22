"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

export function QuickLookup() {
  const router = useRouter();
  const [recordId, setRecordId] = useState("");
  const [handle, setHandle] = useState("");

  const handleRecordSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = recordId.trim();
    if (!trimmed) return;
    router.push(`/c/${encodeURIComponent(trimmed)}`);
  };

  const handleProfileSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = handle.trim().replace(/^@/, "");
    if (!trimmed) return;
    router.push(`/u/${encodeURIComponent(trimmed)}`);
  };

  return (
    <section
      aria-labelledby="lookup-heading"
      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6"
    >
      <h2 id="lookup-heading" className="text-xl font-semibold text-[var(--text-primary)]">
        Inspect a public record or profile
      </h2>
      <p className="prose-measure mt-2 text-sm text-[var(--text-secondary)]">
        Verification is read-only. Enter a record ID or contribution PDA, or look up a
        contributor&apos;s opted-in public profile.
      </p>

      <div className="mt-5 grid gap-6 md:grid-cols-2">
        <form onSubmit={handleRecordSubmit} className="space-y-2">
          <label
            htmlFor="lookup-record-id"
            className="block text-sm font-medium text-[var(--text-primary)]"
          >
            Contribution record ID or PDA
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="lookup-record-id"
              name="recordId"
              type="text"
              value={recordId}
              onChange={(e) => setRecordId(e.target.value)}
              placeholder="UUID or Solana PDA"
              className="btn-target min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
            />
            <button
              type="submit"
              className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] hover:opacity-90"
            >
              Inspect record
            </button>
          </div>
        </form>

        <form onSubmit={handleProfileSubmit} className="space-y-2">
          <label
            htmlFor="lookup-handle"
            className="block text-sm font-medium text-[var(--text-primary)]"
          >
            GitHub username or numeric ID
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="lookup-handle"
              name="handle"
              type="text"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="e.g. octocat or 583231"
              className="btn-target min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
            />
            <button
              type="submit"
              className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] hover:opacity-90"
            >
              View profile
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
