/**
 * Org roles, least to most privileged. Every /organizations/:orgId request is
 * checked against these in routes/index.ts — hiding a button in the UI is not
 * access control.
 *
 *   member   read-only
 *   manager  runs events, guests, campaigns, reminders, social posts
 *   admin    the above, plus team, plan, and stored credentials
 *   owner    the above, plus changing who else is an owner
 */
export const ROLE_ORDER = ["member", "manager", "admin", "owner"] as const;
export type Role = (typeof ROLE_ORDER)[number];

export function isRole(value: string): value is Role {
  return (ROLE_ORDER as readonly string[]).includes(value);
}

/** Unknown roles rank lowest, so a typo in the database cannot grant access. */
export function rankOf(role: string): number {
  const i = (ROLE_ORDER as readonly string[]).indexOf(role);
  return i === -1 ? -1 : i;
}

export function roleAtLeast(role: string, minimum: Role): boolean {
  return rankOf(role) >= rankOf(minimum);
}

/**
 * Routes holding credentials or billing. Paths are relative to
 * /organizations/:orgId, which is where the guard is mounted. Reads are
 * included: these responses carry API keys and plan controls.
 */
const ADMIN_PREFIXES = [/^\/team(\/|$)/, /^\/plan(\/|$)/, /^\/integrations(\/|$)/, /^\/email-provider(\/|$)/, /^\/sending-domains(\/|$)/, /^\/billing(\/|$)/];

/**
 * The exceptions to "writes need manager": a rep is a member, and logging the
 * call they just made is the one thing the role exists to do. Narrow on
 * purpose — creating a visit only, never deleting one or touching the money
 * figures, which stay at manager.
 */
const MEMBER_WRITABLE: { method: string; path: RegExp }[] = [
  { method: "POST", path: /^\/visits$/ },
  { method: "POST", path: /^\/stock-movements$/ },
];

/** Readable by any member even though writes need admin. */
const MEMBER_READABLE = [/^\/team(\/|$)/, /^\/plan(\/|$)/];

/**
 * Minimum role for a request. Anything not listed defaults to manager for
 * writes and member for reads, so a route added later starts out restricted.
 */
export function requiredRole(method: string, path: string): Role {
  const isRead = method === "GET" || method === "HEAD";
  if (ADMIN_PREFIXES.some((r) => r.test(path))) {
    return isRead && MEMBER_READABLE.some((r) => r.test(path)) ? "member" : "admin";
  }
  // The organization record itself: settings, branding and the AI provider key.
  if (!isRead && (path === "/" || path === "")) return "admin";
  if (!isRead && MEMBER_WRITABLE.some((r) => r.method === method && r.path.test(path))) return "member";
  return isRead ? "member" : "manager";
}
