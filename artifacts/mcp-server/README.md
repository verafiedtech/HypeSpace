# @workspace/mcp-server — HypeSpace MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets
**Claude (or any MCP client) drive HypeSpace**. It wraps the existing HypeSpace
REST API as MCP tools, so an LLM can list and create events, manage guests,
write and send campaigns, schedule social posts, and more.

## Why this exists (zero LLM API cost)

HypeSpace's in-app "Generate with AI" calls an LLM provider and pays per token.
This server flips that: the LLM connects **into** HypeSpace instead of HypeSpace
calling out. Claude writes the campaign subject and HTML itself (under your flat
Claude subscription) and saves it through `hypespace_create_campaign` /
`hypespace_update_campaign`. **HypeSpace never calls an LLM, so it never incurs
API cost.** The content-generation endpoints are deliberately *not* exposed here.

## How auth works

The server logs in to HypeSpace with a normal account's email + password
(the same cookie-session login the web app uses), captures the `connect.sid`
session cookie, and reuses it — re-authenticating automatically on a 401.
**No changes to HypeSpace's API or database are required.**

Use a **dedicated service account** with only the access it needs, rather than
your personal login.

## Setup

```bash
cp artifacts/mcp-server/.env.example artifacts/mcp-server/.env
# edit .env: HYPESPACE_API_URL, HYPESPACE_EMAIL, HYPESPACE_PASSWORD
pnpm install
```

| Env var | Required | Default | Notes |
| --- | --- | --- | --- |
| `HYPESPACE_API_URL` | ✅ | — | API base **including `/api`**, e.g. `https://apps.verafiedtech.ai/api` |
| `HYPESPACE_EMAIL` | ✅ | — | Service-account email |
| `HYPESPACE_PASSWORD` | ✅ | — | Service-account password |
| `HYPESPACE_ORG_ID` | — | first membership | Pin the org; or switch at runtime with `hypespace_set_active_org` |
| `MCP_TRANSPORT` | — | `stdio` | `stdio` or `http` |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` | — | `127.0.0.1` / `3334` | HTTP mode only |
| `MCP_CONFIRM_DESTRUCTIVE` | — | `true` | Require `confirm:true` on send/delete/publish/invite/remove |
| `HYPESPACE_TIMEOUT_MS` | — | `30000` | Per-request timeout |

## Run

```bash
# stdio (for Claude Desktop / Claude Code)
pnpm --filter @workspace/mcp-server start

# remote HTTP endpoint at POST /mcp
MCP_TRANSPORT=http pnpm --filter @workspace/mcp-server start
```

### Add to Claude Code

```bash
claude mcp add hypespace -- pnpm --filter @workspace/mcp-server start
```
(or point directly at `tsx /abs/path/to/artifacts/mcp-server/src/index.ts` with
the env vars set.)

### Add to Claude Desktop

In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "hypespace": {
      "command": "tsx",
      "args": ["/abs/path/to/hypespace/artifacts/mcp-server/src/index.ts"],
      "env": {
        "HYPESPACE_API_URL": "https://apps.verafiedtech.ai/api",
        "HYPESPACE_EMAIL": "service@verafiedtech.ai",
        "HYPESPACE_PASSWORD": "••••••"
      }
    }
  }
}
```

## Safety guardrail

Outbound and destructive tools — `hypespace_send_campaign`,
`hypespace_publish_social_post`, `hypespace_invite_team_member`, and every
`*_delete_*` / `*_remove_*` — refuse to run unless called with `confirm:true`.
Without it they return a preview of what *would* happen and do nothing. Set
`MCP_CONFIRM_DESTRUCTIVE=false` to disable this gate.

> **HTTP mode carries no auth of its own.** It's stateless and single-tenant —
> put it behind TLS and your own network controls (or a reverse proxy with auth)
> before exposing it. For "connect from claude.ai", add an OAuth layer first.

## Tools (34)

- **Identity / org:** `whoami`, `list_orgs`, `set_active_org`, `get_organization`, `update_organization`, `dashboard`, `recent_activity`
- **Events:** `list_events`, `get_event`, `create_event`, `update_event`, `delete_event`†
- **Guests:** `list_guests`, `add_guest`, `bulk_add_guests`, `update_guest`, `remove_guest`†
- **Campaigns:** `list_campaigns`, `get_campaign`, `create_campaign`, `update_campaign`, `delete_campaign`†, `send_campaign`†
- **Social:** `list_social_posts`, `create_social_post`, `update_social_post`, `delete_social_post`†, `publish_social_post`†
- **Team:** `list_team`, `invite_team_member`†, `update_team_member`, `remove_team_member`†
- **Reminders:** `list_reminders`, `create_reminder`

All tool names are prefixed `hypespace_`. † = confirm-gated.
