// ─── Streamable HTTP transport ───
// Optional remote transport (MCP_TRANSPORT=http). Stateless: a fresh server +
// transport per request, which is simple and safe for a single-tenant deployment.
// Put this behind TLS + your own network controls; it carries no auth of its own.

import express, { type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import { log } from "./config.js";
import type { HypeSpaceClient } from "./client.js";
import { buildServer } from "./server.js";

export async function startHttp(client: HypeSpaceClient, config: Config): Promise<void> {
  const app = express();
  app.use(express.json({ limit: "4mb" }));

  app.get("/healthz", (_req: Request, res: Response) => {
    res.json({ status: "ok" });
  });

  app.post("/mcp", async (req: Request, res: Response) => {
    const server = buildServer(client, config);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      log("HTTP request error:", (err as Error).message);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  // GET/DELETE are not used in stateless mode.
  const rejectMethod = (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed. Use POST /mcp." },
      id: null,
    });
  };
  app.get("/mcp", rejectMethod);
  app.delete("/mcp", rejectMethod);

  await new Promise<void>((resolve) => {
    app.listen(config.httpPort, config.httpHost, () => {
      log(`HTTP transport listening on http://${config.httpHost}:${config.httpPort}/mcp`);
      resolve();
    });
  });
}
