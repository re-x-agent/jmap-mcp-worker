#!/usr/bin/env node
/** stdio entry for local MCP clients. JMAP_SESSION_URL plus either JMAP_TOKEN (Bearer) or JMAP_USERNAME and JMAP_PASSWORD (Basic). */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { JmapClient } from "./jmap.ts";
import { createServer, parseAllowlist } from "./server.ts";

const { JMAP_SESSION_URL, JMAP_TOKEN, JMAP_USERNAME, JMAP_PASSWORD, SEND_ALLOWLIST } = process.env;
if (!JMAP_SESSION_URL || !(JMAP_TOKEN || (JMAP_USERNAME && JMAP_PASSWORD))) {
	console.error("Set JMAP_SESSION_URL and JMAP_TOKEN (or JMAP_USERNAME and JMAP_PASSWORD).");
	process.exit(1);
}
const authorization = JMAP_TOKEN ? `Bearer ${JMAP_TOKEN}` : `Basic ${Buffer.from(`${JMAP_USERNAME}:${JMAP_PASSWORD}`).toString("base64")}`;
await createServer(new JmapClient(JMAP_SESSION_URL, authorization), { sendAllowlist: parseAllowlist(SEND_ALLOWLIST) }).connect(new StdioServerTransport());
