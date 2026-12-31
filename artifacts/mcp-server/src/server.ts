// ─── MCP server factory ───

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import type { HypeSpaceClient } from "./client.js";
import { registerTools } from "./tools.js";

export function buildServer(client: HypeSpaceClient, config: Config): McpServer {
  const server = new McpServer({
    name: "hypespace",
    version: "0.1.0",
  });
  registerTools(server, client, config);
  return server;
}
