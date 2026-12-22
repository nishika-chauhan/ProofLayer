import pino, { type DestinationStream, type Logger as PinoLogger } from "pino";

export type AppLogger = PinoLogger;

export interface CreateLoggerOptions {
  level?: string;
  silent?: boolean;
  destination?: DestinationStream;
}

export function createLogger(opts: CreateLoggerOptions = {}): AppLogger {
  const isTest =
    process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
  const level = opts.silent
    ? "silent"
    : opts.level ?? (isTest ? "silent" : process.env.LOG_LEVEL ?? "info");

  const options: pino.LoggerOptions = {
    level,
    base: { service: "prooflayer-api" },
    redact: {
      paths: [
        "req.headers.cookie",
        "req.headers.authorization",
        "req.headers['x-hub-signature-256']",
        "*.secret",
        "*.sessionSecret",
        "*.webhookSecret",
        "*.privateKey",
        "*.salt",
        "*.RELAYER_KEYPAIR_JSON",
        "*.GITHUB_PRIVATE_KEY",
      ],
      censor: "[REDACTED]",
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  return opts.destination ? pino(options, opts.destination) : pino(options);
}
