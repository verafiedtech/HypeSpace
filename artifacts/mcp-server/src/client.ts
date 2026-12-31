// ─── HypeSpace API client ───
// Session-login client: authenticates with email+password against HypeSpace's
// existing cookie-session auth, captures the connect.sid cookie, and reuses it.
// Re-logs in automatically on a 401. No changes to HypeSpace are required.

import { type Config, log } from "./config.js";

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface OrgSummary {
  id: number;
  name: string;
  slug: string;
}

interface MeResponse {
  id: number;
  email: string;
  name: string;
  orgs: OrgSummary[];
  activeOrgId: number;
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export class HypeSpaceClient {
  private cookie: string | null = null;
  private me: MeResponse | null = null;
  private activeOrgId: number | null = null;

  constructor(private readonly config: Config) {}

  // ─── Auth ───

  private extractSessionCookie(res: Response): void {
    const headers = res.headers as Headers & { getSetCookie?: () => string[] };
    const all = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    const raw = all.length > 0 ? all : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")!] : []);
    for (const entry of raw) {
      const pair = entry.split(";")[0]?.trim();
      if (pair && pair.startsWith("connect.sid=")) {
        this.cookie = pair;
        return;
      }
    }
  }

  private async login(): Promise<void> {
    const res = await this.fetchRaw("POST", "/auth/login", {
      email: this.config.email,
      password: this.config.password,
    });
    if (!res.ok) {
      const body = await safeJson(res);
      throw new ApiError(res.status, body, `Login failed (${res.status}). Check HYPESPACE_EMAIL / HYPESPACE_PASSWORD.`);
    }
    this.extractSessionCookie(res);
    if (!this.cookie) {
      throw new Error("Login succeeded but no session cookie was returned by HypeSpace.");
    }
    await this.loadMe();
    log(`Authenticated as ${this.me?.email}; active org ${this.activeOrgId}.`);
  }

  private async loadMe(): Promise<void> {
    const res = await this.fetchRaw("GET", "/auth/me");
    if (!res.ok) {
      throw new ApiError(res.status, await safeJson(res), `Failed to load /auth/me (${res.status}).`);
    }
    const me = (await res.json()) as MeResponse;
    this.me = me;
    const pinned = this.config.orgId;
    if (pinned !== undefined) {
      if (!me.orgs.some((o) => o.id === pinned)) {
        throw new Error(
          `HYPESPACE_ORG_ID=${pinned} is not an org this account belongs to. Available: ${me.orgs
            .map((o) => `${o.id} (${o.name})`)
            .join(", ")}`,
        );
      }
      this.activeOrgId = pinned;
    } else {
      this.activeOrgId = me.activeOrgId ?? me.orgs[0]?.id ?? null;
    }
  }

  private async ensureAuth(): Promise<void> {
    if (!this.cookie || !this.activeOrgId) {
      await this.login();
    }
  }

  /** Eager login at startup — surfaces credential problems immediately. Non-fatal. */
  async warmUp(): Promise<void> {
    try {
      await this.ensureAuth();
    } catch (err) {
      log("Startup auth check failed (will retry on first tool call):", (err as Error).message);
    }
  }

  // ─── Org selection ───

  getActiveOrgId(): number {
    if (!this.activeOrgId) throw new Error("No active organization resolved yet.");
    return this.activeOrgId;
  }

  getOrgs(): OrgSummary[] {
    return this.me?.orgs ?? [];
  }

  getIdentity(): { email: string; name: string } | null {
    return this.me ? { email: this.me.email, name: this.me.name } : null;
  }

  async setActiveOrg(orgId: number): Promise<OrgSummary> {
    await this.ensureAuth();
    const org = this.me?.orgs.find((o) => o.id === orgId);
    if (!org) {
      throw new Error(
        `Org ${orgId} is not available to this account. Available: ${this.getOrgs()
          .map((o) => `${o.id} (${o.name})`)
          .join(", ")}`,
      );
    }
    this.activeOrgId = orgId;
    return org;
  }

  // ─── Requests ───

  private async fetchRaw(method: Method, path: string, body?: unknown): Promise<Response> {
    const url = `${this.config.apiBaseUrl}${path}`;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
    try {
      return await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Authenticated request to an arbitrary API path. Re-logs in once on 401. */
  async request<T = unknown>(method: Method, path: string, body?: unknown): Promise<T> {
    await this.ensureAuth();
    let res = await this.fetchRaw(method, path, body);
    if (res.status === 401) {
      this.cookie = null;
      await this.login();
      res = await this.fetchRaw(method, path, body);
    }
    const parsed = await safeJson(res);
    if (!res.ok) {
      const message =
        (parsed && typeof parsed === "object" && "message" in parsed && typeof parsed.message === "string"
          ? parsed.message
          : undefined) ??
        (parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string"
          ? parsed.error
          : undefined) ??
        `Request failed (${res.status})`;
      throw new ApiError(res.status, parsed, `${method} ${path} → ${res.status}: ${message}`);
    }
    return parsed as T;
  }

  /** Authenticated request scoped to the active organization. */
  orgRequest<T = unknown>(method: Method, suffix: string, body?: unknown): Promise<T> {
    return this.request<T>(method, `/organizations/${this.getActiveOrgId()}${suffix}`, body);
  }
}

async function safeJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
