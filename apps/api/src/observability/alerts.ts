import type { AppLogger } from "./logger.js";

export type AlertSeverity = "warn" | "critical";
export type AlertKind =
  | "job_failed"
  | "reconciliation_drift"
  | "auth_log_tampered";

export interface AlertEvent {
  severity: AlertSeverity;
  kind: AlertKind;
  summary: string;
  details: Record<string, unknown>;
  timestamp: string;
}

export interface AlertSink {
  notify(event: AlertEvent): Promise<void>;
}

export class InMemoryAlertSink implements AlertSink {
  public readonly events: AlertEvent[] = [];

  async notify(event: AlertEvent): Promise<void> {
    this.events.push(event);
  }
}

export class WebhookAlertSink implements AlertSink {
  private readonly webhookUrl: string | null;
  private readonly logger: AppLogger;

  constructor(logger: AppLogger, webhookUrl?: string | null) {
    this.logger = logger;
    this.webhookUrl = webhookUrl?.trim() || null;
  }

  async notify(event: AlertEvent): Promise<void> {
    this.logger.error(
      { alert: event },
      `ALERT [${event.severity}] ${event.kind}: ${event.summary}`
    );

    if (!this.webhookUrl) return;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      await fetch(this.webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: `[ProofLayer ${event.severity.toUpperCase()}] ${event.kind}: ${event.summary}`,
          event,
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "Failed to deliver alert webhook notification"
      );
    }
  }
}
