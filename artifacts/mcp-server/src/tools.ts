// ─── MCP tools ───
// Maps the HypeSpace REST API onto MCP tools. Content generation is intentionally
// NOT exposed: Claude writes subjects/HTML itself and saves them via create/update
// campaign tools, so HypeSpace never calls an LLM provider (zero API cost).

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Config } from "./config.js";
import { ApiError, type HypeSpaceClient } from "./client.js";

// ─── Result + error helpers ───

function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function note(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }] };
}

function fail(err: unknown): CallToolResult {
  const message =
    err instanceof ApiError
      ? err.message
      : err instanceof Error
        ? err.message
        : String(err);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

/** Wrap a handler so thrown errors become MCP error results instead of crashing. */
function guard(handler: (args: any) => Promise<CallToolResult>) {
  return async (args: any): Promise<CallToolResult> => {
    try {
      return await handler(args);
    } catch (err) {
      return fail(err);
    }
  };
}

// Strip undefined keys so we never send null/undefined noise in request bodies.
function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<T>;
}

// ─── Shared enums (from the OpenAPI contract) ───

const eventType = z.enum(["onsite", "remote", "hybrid"]);
const eventCategory = z.enum([
  "conference",
  "study_club",
  "workshop",
  "webinar",
  "networking",
  "seminar",
  "other",
]);
const eventStatus = z.enum(["draft", "published", "cancelled", "completed"]);
const guestStatus = z.enum(["added", "invited", "confirmed", "declined", "waitlisted", "attended"]);
const campaignType = z.enum(["invitation", "reminder", "followup", "announcement", "custom"]);
const socialPlatform = z.enum(["twitter", "linkedin", "facebook", "instagram", "threads", "tiktok"]);
const teamRole = z.enum(["admin", "manager", "member"]);
const reminderType = z.enum(["before_event", "after_event", "custom"]);

const confirmField = {
  confirm: z
    .boolean()
    .default(false)
    .describe("Must be true to actually perform this outbound/destructive action."),
};

export function registerTools(server: McpServer, client: HypeSpaceClient, config: Config): void {
  // Guard outbound/destructive actions behind an explicit confirm flag.
  const needsConfirm = (confirm: boolean | undefined, preview: string): CallToolResult | null => {
    if (config.confirmDestructive && confirm !== true) {
      return note(`${preview}\n\nThis action was NOT performed. Re-call this tool with confirm:true to proceed.`);
    }
    return null;
  };

  // ─── Identity & org selection ───

  server.registerTool(
    "hypespace_whoami",
    {
      title: "Who am I",
      description:
        "Return the authenticated HypeSpace account, its organizations, and the currently active org the tools operate on.",
      inputSchema: {},
    },
    guard(async () => {
      const me = await client.request("GET", "/auth/me");
      return ok({ ...(me as object), activeOrgId: client.getActiveOrgId() });
    }),
  );

  server.registerTool(
    "hypespace_list_orgs",
    {
      title: "List organizations",
      description: "List every organization the account can access (useful for agencies managing multiple clients).",
      inputSchema: {},
    },
    guard(async () => ok(await client.request("GET", "/organizations"))),
  );

  server.registerTool(
    "hypespace_set_active_org",
    {
      title: "Set active organization",
      description: "Switch which organization all subsequent tools operate on. Pass an org id from hypespace_list_orgs.",
      inputSchema: { orgId: z.number().int().positive() },
    },
    guard(async ({ orgId }) => {
      const org = await client.setActiveOrg(orgId);
      return note(`Active organization is now ${org.id} — ${org.name} (${org.slug}).`);
    }),
  );

  server.registerTool(
    "hypespace_get_organization",
    {
      title: "Get organization",
      description: "Get the active organization's full record: plan, branding, from/reply-to email, counts.",
      inputSchema: {},
    },
    guard(async () => ok(await client.orgRequest("GET", ""))),
  );

  server.registerTool(
    "hypespace_update_organization",
    {
      title: "Update organization settings",
      description:
        "Update the active org's settings: name, description, logoUrl, primaryColor, accentColor, fromEmail, replyToEmail, emailFooterText.",
      inputSchema: {
        name: z.string().optional(),
        description: z.string().nullable().optional(),
        logoUrl: z.string().nullable().optional(),
        primaryColor: z.string().nullable().optional(),
        accentColor: z.string().nullable().optional(),
        fromEmail: z.string().nullable().optional(),
        replyToEmail: z.string().nullable().optional(),
        emailFooterText: z.string().nullable().optional(),
      },
    },
    guard(async (args) => ok(await client.orgRequest("PUT", "", compact(args)))),
  );

  server.registerTool(
    "hypespace_dashboard",
    {
      title: "Dashboard stats",
      description: "Get the active org's dashboard: event/guest/campaign totals, open rate, guest status breakdown, upcoming events.",
      inputSchema: {},
    },
    guard(async () => ok(await client.orgRequest("GET", "/dashboard"))),
  );

  server.registerTool(
    "hypespace_recent_activity",
    {
      title: "Recent activity",
      description: "Get the active org's recent activity feed (events created, guests added, campaigns sent, etc.).",
      inputSchema: {},
    },
    guard(async () => ok(await client.orgRequest("GET", "/activity"))),
  );

  // ─── Events ───

  server.registerTool(
    "hypespace_list_events",
    { title: "List events", description: "List all events in the active organization.", inputSchema: {} },
    guard(async () => ok(await client.orgRequest("GET", "/events"))),
  );

  server.registerTool(
    "hypespace_get_event",
    {
      title: "Get event",
      description: "Get a single event by id, including guest counts.",
      inputSchema: { eventId: z.number().int().positive() },
    },
    guard(async ({ eventId }) => ok(await client.orgRequest("GET", `/events/${eventId}`))),
  );

  server.registerTool(
    "hypespace_create_event",
    {
      title: "Create event",
      description:
        "Create an event. Dates are ISO-8601 strings. timezone is an IANA name (e.g. America/Chicago). New events start in draft.",
      inputSchema: {
        title: z.string(),
        type: eventType,
        category: eventCategory,
        startDate: z.string().describe("ISO-8601 datetime"),
        endDate: z.string().describe("ISO-8601 datetime"),
        timezone: z.string().describe("IANA timezone, e.g. America/Chicago"),
        description: z.string().nullable().optional(),
        location: z.string().nullable().optional(),
        onlineUrl: z.string().nullable().optional(),
        capacity: z.number().int().nullable().optional(),
        coverImageUrl: z.string().nullable().optional(),
      },
    },
    guard(async (args) => ok(await client.orgRequest("POST", "/events", compact(args)))),
  );

  server.registerTool(
    "hypespace_update_event",
    {
      title: "Update event",
      description: "Update an event. Set status to 'published' to make it live, or 'cancelled'/'completed'.",
      inputSchema: {
        eventId: z.number().int().positive(),
        title: z.string().optional(),
        type: eventType.optional(),
        category: eventCategory.optional(),
        status: eventStatus.optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        timezone: z.string().optional(),
        description: z.string().nullable().optional(),
        location: z.string().nullable().optional(),
        onlineUrl: z.string().nullable().optional(),
        capacity: z.number().int().nullable().optional(),
        coverImageUrl: z.string().nullable().optional(),
      },
    },
    guard(async ({ eventId, ...rest }) => ok(await client.orgRequest("PUT", `/events/${eventId}`, compact(rest)))),
  );

  server.registerTool(
    "hypespace_delete_event",
    {
      title: "Delete event",
      description: "Permanently delete an event and its guests. Destructive — requires confirm:true.",
      inputSchema: { eventId: z.number().int().positive(), ...confirmField },
    },
    guard(async ({ eventId, confirm }) => {
      const blocked = needsConfirm(confirm, `About to DELETE event ${eventId} and all of its guests.`);
      if (blocked) return blocked;
      await client.orgRequest("DELETE", `/events/${eventId}`);
      return note(`Deleted event ${eventId}.`);
    }),
  );

  // ─── Guests ───

  server.registerTool(
    "hypespace_list_guests",
    {
      title: "List guests",
      description: "List guests for an event.",
      inputSchema: { eventId: z.number().int().positive() },
    },
    guard(async ({ eventId }) => ok(await client.orgRequest("GET", `/events/${eventId}/guests`))),
  );

  server.registerTool(
    "hypespace_add_guest",
    {
      title: "Add guest",
      description: "Add a single guest to an event.",
      inputSchema: {
        eventId: z.number().int().positive(),
        email: z.string(),
        name: z.string(),
        phone: z.string().nullable().optional(),
        company: z.string().nullable().optional(),
        notes: z.string().nullable().optional(),
      },
    },
    guard(async ({ eventId, ...rest }) => ok(await client.orgRequest("POST", `/events/${eventId}/guests`, compact(rest)))),
  );

  server.registerTool(
    "hypespace_bulk_add_guests",
    {
      title: "Bulk add guests",
      description: "Add many guests to an event at once.",
      inputSchema: {
        eventId: z.number().int().positive(),
        guests: z
          .array(
            z.object({
              email: z.string(),
              name: z.string(),
              phone: z.string().nullable().optional(),
              company: z.string().nullable().optional(),
              notes: z.string().nullable().optional(),
            }),
          )
          .min(1),
      },
    },
    guard(async ({ eventId, guests }) => ok(await client.orgRequest("POST", `/events/${eventId}/guests/bulk`, { guests }))),
  );

  server.registerTool(
    "hypespace_update_guest",
    {
      title: "Update guest",
      description: "Update a guest's RSVP status or notes.",
      inputSchema: {
        eventId: z.number().int().positive(),
        guestId: z.number().int().positive(),
        status: guestStatus.optional(),
        notes: z.string().nullable().optional(),
      },
    },
    guard(async ({ eventId, guestId, ...rest }) =>
      ok(await client.orgRequest("PUT", `/events/${eventId}/guests/${guestId}`, compact(rest))),
    ),
  );

  server.registerTool(
    "hypespace_remove_guest",
    {
      title: "Remove guest",
      description: "Remove a guest from an event. Destructive — requires confirm:true.",
      inputSchema: {
        eventId: z.number().int().positive(),
        guestId: z.number().int().positive(),
        ...confirmField,
      },
    },
    guard(async ({ eventId, guestId, confirm }) => {
      const blocked = needsConfirm(confirm, `About to REMOVE guest ${guestId} from event ${eventId}.`);
      if (blocked) return blocked;
      await client.orgRequest("DELETE", `/events/${eventId}/guests/${guestId}`);
      return note(`Removed guest ${guestId} from event ${eventId}.`);
    }),
  );

  // ─── Campaigns ───

  server.registerTool(
    "hypespace_list_campaigns",
    { title: "List campaigns", description: "List email campaigns in the active org.", inputSchema: {} },
    guard(async () => ok(await client.orgRequest("GET", "/campaigns"))),
  );

  server.registerTool(
    "hypespace_get_campaign",
    {
      title: "Get campaign",
      description: "Get a campaign including subject, HTML/text content, status, recipient count, open/click rates.",
      inputSchema: { campaignId: z.number().int().positive() },
    },
    guard(async ({ campaignId }) => ok(await client.orgRequest("GET", `/campaigns/${campaignId}`))),
  );

  server.registerTool(
    "hypespace_create_campaign",
    {
      title: "Create campaign",
      description:
        "Create a draft email campaign. You (Claude) write the subject and htmlContent/textContent, then save them here — HypeSpace does not call any LLM. Optionally tie it to an event.",
      inputSchema: {
        name: z.string(),
        subject: z.string(),
        type: campaignType,
        eventId: z.number().int().nullable().optional(),
        htmlContent: z.string().nullable().optional(),
        textContent: z.string().nullable().optional(),
        scheduledAt: z.string().nullable().optional().describe("ISO-8601 datetime to schedule send"),
      },
    },
    guard(async (args) => ok(await client.orgRequest("POST", "/campaigns", compact(args)))),
  );

  server.registerTool(
    "hypespace_update_campaign",
    {
      title: "Update campaign",
      description: "Update a draft campaign's name, subject, content, or schedule.",
      inputSchema: {
        campaignId: z.number().int().positive(),
        name: z.string().optional(),
        subject: z.string().optional(),
        htmlContent: z.string().nullable().optional(),
        textContent: z.string().nullable().optional(),
        scheduledAt: z.string().nullable().optional(),
      },
    },
    guard(async ({ campaignId, ...rest }) =>
      ok(await client.orgRequest("PUT", `/campaigns/${campaignId}`, compact(rest))),
    ),
  );

  server.registerTool(
    "hypespace_delete_campaign",
    {
      title: "Delete campaign",
      description: "Permanently delete a campaign. Destructive — requires confirm:true.",
      inputSchema: { campaignId: z.number().int().positive(), ...confirmField },
    },
    guard(async ({ campaignId, confirm }) => {
      const blocked = needsConfirm(confirm, `About to DELETE campaign ${campaignId}.`);
      if (blocked) return blocked;
      await client.orgRequest("DELETE", `/campaigns/${campaignId}`);
      return note(`Deleted campaign ${campaignId}.`);
    }),
  );

  server.registerTool(
    "hypespace_send_campaign",
    {
      title: "Send campaign",
      description:
        "SEND a campaign to its recipients now. This emails real people and cannot be undone. Requires confirm:true.",
      inputSchema: { campaignId: z.number().int().positive(), ...confirmField },
    },
    guard(async ({ campaignId, confirm }) => {
      const blocked = needsConfirm(
        confirm,
        `About to SEND campaign ${campaignId} to all its recipients. This emails real people and cannot be undone.`,
      );
      if (blocked) return blocked;
      return ok(await client.orgRequest("POST", `/campaigns/${campaignId}/send`));
    }),
  );

  // ─── Social posts ───

  server.registerTool(
    "hypespace_list_social_posts",
    { title: "List social posts", description: "List social posts in the active org.", inputSchema: {} },
    guard(async () => ok(await client.orgRequest("GET", "/social-posts"))),
  );

  server.registerTool(
    "hypespace_create_social_post",
    {
      title: "Create social post",
      description: "Create a draft social post. You write the content; optionally schedule it or tie it to an event.",
      inputSchema: {
        platform: socialPlatform,
        content: z.string(),
        eventId: z.number().int().nullable().optional(),
        imageUrl: z.string().nullable().optional(),
        scheduledAt: z.string().nullable().optional(),
      },
    },
    guard(async (args) => ok(await client.orgRequest("POST", "/social-posts", compact(args)))),
  );

  server.registerTool(
    "hypespace_update_social_post",
    {
      title: "Update social post",
      description: "Update a draft social post's content, image, or schedule.",
      inputSchema: {
        postId: z.number().int().positive(),
        content: z.string().optional(),
        imageUrl: z.string().nullable().optional(),
        scheduledAt: z.string().nullable().optional(),
      },
    },
    guard(async ({ postId, ...rest }) => ok(await client.orgRequest("PUT", `/social-posts/${postId}`, compact(rest)))),
  );

  server.registerTool(
    "hypespace_delete_social_post",
    {
      title: "Delete social post",
      description: "Permanently delete a social post. Destructive — requires confirm:true.",
      inputSchema: { postId: z.number().int().positive(), ...confirmField },
    },
    guard(async ({ postId, confirm }) => {
      const blocked = needsConfirm(confirm, `About to DELETE social post ${postId}.`);
      if (blocked) return blocked;
      await client.orgRequest("DELETE", `/social-posts/${postId}`);
      return note(`Deleted social post ${postId}.`);
    }),
  );

  server.registerTool(
    "hypespace_publish_social_post",
    {
      title: "Publish social post",
      description: "PUBLISH a social post to its platform now. Outbound and public. Requires confirm:true.",
      inputSchema: { postId: z.number().int().positive(), ...confirmField },
    },
    guard(async ({ postId, confirm }) => {
      const blocked = needsConfirm(confirm, `About to PUBLISH social post ${postId} to its platform.`);
      if (blocked) return blocked;
      return ok(await client.orgRequest("POST", `/social-posts/${postId}/publish`));
    }),
  );

  // ─── Team ───

  server.registerTool(
    "hypespace_list_team",
    { title: "List team members", description: "List members of the active org.", inputSchema: {} },
    guard(async () => ok(await client.orgRequest("GET", "/team"))),
  );

  server.registerTool(
    "hypespace_invite_team_member",
    {
      title: "Invite team member",
      description: "Invite someone to the active org by email. This sends them an invitation. Requires confirm:true.",
      inputSchema: { email: z.string(), name: z.string(), role: teamRole, ...confirmField },
    },
    guard(async ({ email, name, role, confirm }) => {
      const blocked = needsConfirm(confirm, `About to INVITE ${name} <${email}> as ${role}. This emails them.`);
      if (blocked) return blocked;
      return ok(await client.orgRequest("POST", "/team", { email, name, role }));
    }),
  );

  server.registerTool(
    "hypespace_update_team_member",
    {
      title: "Update team member",
      description: "Change a team member's role or status.",
      inputSchema: {
        memberId: z.number().int().positive(),
        role: teamRole.optional(),
        status: z.enum(["active", "suspended"]).optional(),
      },
    },
    guard(async ({ memberId, ...rest }) => ok(await client.orgRequest("PUT", `/team/${memberId}`, compact(rest)))),
  );

  server.registerTool(
    "hypespace_remove_team_member",
    {
      title: "Remove team member",
      description: "Remove a member from the active org. Destructive — requires confirm:true.",
      inputSchema: { memberId: z.number().int().positive(), ...confirmField },
    },
    guard(async ({ memberId, confirm }) => {
      const blocked = needsConfirm(confirm, `About to REMOVE team member ${memberId} from the org.`);
      if (blocked) return blocked;
      await client.orgRequest("DELETE", `/team/${memberId}`);
      return note(`Removed team member ${memberId}.`);
    }),
  );

  // ─── Reminders ───

  server.registerTool(
    "hypespace_list_reminders",
    {
      title: "List reminders",
      description: "List reminders configured for an event.",
      inputSchema: { eventId: z.number().int().positive() },
    },
    guard(async ({ eventId }) => ok(await client.orgRequest("GET", `/events/${eventId}/reminders`))),
  );

  server.registerTool(
    "hypespace_create_reminder",
    {
      title: "Create reminder",
      description:
        "Create a reminder for an event. offsetHours is relative to the event (before_event/after_event) or absolute for custom.",
      inputSchema: {
        eventId: z.number().int().positive(),
        type: reminderType,
        offsetHours: z.number().int(),
        subject: z.string(),
        message: z.string(),
      },
    },
    guard(async ({ eventId, ...rest }) => ok(await client.orgRequest("POST", `/events/${eventId}/reminders`, rest))),
  );
}
