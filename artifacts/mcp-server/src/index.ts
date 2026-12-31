#!/usr/bin/env tsx
// ─── Entry point ───
// Loads config, builds the HypeSpace API client, and connects the MCP server
// over stdio (default) or Streamable HTTP (MCP_TRANSPORT=http).

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, log } from "./config.js";
import { HypeSpaceClient } from "./client.js";
import { buildServer } from "./server.js";
import { startHttp } from "./http.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const client = new HypeSpaceClient(config);

  // Surface credential/connection problems early (non-fatal).
  await client.warmUp();

  if (config.transport === "http") {
    await startHttp(client, config);
    return;
  }

  const server = buildServer(client, config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("stdio transport ready.");
}

main().catch((err) => {
  log("Fatal:", err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
