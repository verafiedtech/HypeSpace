// ─── Config ───
// Environment-driven configuration for the HypeSpace MCP server.

export interface Config {
  /** HypeSpace API base, including the /api path. e.g. https://apps.verafiedtech.ai/api */
  apiBaseUrl: string;
  email: string;
  password: string;
  /** Optional pinned org; when undefined the first membership is used. */
  orgId: number | undefined;
  transport: "stdio" | "http";
  httpHost: string;
  httpPort: number;
  /** When true, outbound/destructive tools require confirm:true. */
  confirmDestructive: boolean;
  requestTimeoutMs: number;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required env var ${name}. See .env.example.`);
  }
  return value.trim();
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return !["false", "0", "no", "off"].includes(value.trim().toLowerCase());
}

export function loadConfig(): Config {
  const rawBase = required("HYPESPACE_API_URL").replace(/\/+$/, "");

  const orgRaw = process.env.HYPESPACE_ORG_ID?.trim();
  let orgId: number | undefined;
  if (orgRaw) {
    const parsed = Number.parseInt(orgRaw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`HYPESPACE_ORG_ID must be a positive integer, got "${orgRaw}".`);
    }
    orgId = parsed;
  }

  const transportRaw = (process.env.MCP_TRANSPORT ?? "stdio").trim().toLowerCase();
  if (transportRaw !== "stdio" && transportRaw !== "http") {
    throw new Error(`MCP_TRANSPORT must be "stdio" or "http", got "${transportRaw}".`);
  }

  const portRaw = process.env.MCP_HTTP_PORT?.trim();
  const httpPort = portRaw ? Number.parseInt(portRaw, 10) : 3334;
  if (!Number.isFinite(httpPort) || httpPort <= 0) {
    throw new Error(`MCP_HTTP_PORT must be a positive integer, got "${portRaw}".`);
  }

  const timeoutRaw = process.env.HYPESPACE_TIMEOUT_MS?.trim();
  const requestTimeoutMs = timeoutRaw ? Number.parseInt(timeoutRaw, 10) : 30_000;

  return {
    apiBaseUrl: rawBase,
    email: required("HYPESPACE_EMAIL"),
    password: required("HYPESPACE_PASSWORD"),
    orgId,
    transport: transportRaw,
    httpHost: process.env.MCP_HTTP_HOST?.trim() || "127.0.0.1",
    httpPort,
    confirmDestructive: parseBool(process.env.MCP_CONFIRM_DESTRUCTIVE, true),
    requestTimeoutMs: Number.isFinite(requestTimeoutMs) ? requestTimeoutMs : 30_000,
  };
}

/** Log to stderr only — stdout is reserved for the stdio MCP transport. */
export function log(...args: unknown[]): void {
  console.error("[hypespace-mcp]", ...args);
}
