import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { JmapClient } from "./jmap.ts";
import { registerTools, type ToolConfig } from "./tools.ts";

export function createServer(client: JmapClient, config: ToolConfig): McpServer {
	const server = new McpServer({ name: "jmap-mcp-worker", version: "0.1.0" });
	registerTools(server, client, config);
	return server;
}

export const parseAllowlist = (value: string | undefined): string[] => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
