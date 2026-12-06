// Live check of a running Worker against a real JMAP server. JMAP_TOKEN comes from the environment; nothing is printed from it.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const url = process.env.MCP_URL ?? "http://127.0.0.1:8788/mcp";
const client = new Client({ name: "live", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${process.env.JMAP_TOKEN}` } } }));
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); const t = r.content[0].text; console.log(`[${name}] ${r.isError ? "ERROR " : ""}${t.replace(/\s+/g, " ").slice(0, Number(process.env.W ?? 420))}`); try { return JSON.parse(t); } catch { return t; } };
await call("list_accounts");
const boxes = await call("list_mailboxes");
const inbox = boxes.mailboxes.find((m) => m.role === "inbox");
const found = await call("search_emails", { inMailbox: inbox?.id, limit: 3 });
if (found.emails?.[0]) await call("read_email", { id: found.emails[0].id, maxChars: 300 });
await call("search_emails", { text: "見積", limit: 2 });
if (process.env.SEND_TO) {
  await call("send_email", { to: [process.env.SEND_TO], subject: "jmap-mcp-worker live test", text: "Sent through the MCP server." });
  await call("send_email", { to: ["not-allowed@example.org"], subject: "x", text: "x" });
}
await client.close();
