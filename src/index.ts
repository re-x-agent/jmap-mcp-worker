/** Cloudflare Worker: a stateless remote MCP endpoint (Streamable HTTP) in front of one JMAP server. */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { JmapClient } from "./jmap.ts";
import { createServer, parseAllowlist } from "./server.ts";

export type Env = {
	/** JMAP session URL, e.g. https://mail.example.com/.well-known/jmap */
	JMAP_SESSION_URL: string;
	/** Optional. OAuth/OIDC issuer (e.g. a Logto tenant's /oidc URL) advertised in the protected-resource metadata. */
	OAUTH_ISSUER?: string;
	/** Optional. Comma-separated recipients (address or @domain) send_email may deliver to. Unset = sending is off. */
	SEND_ALLOWLIST?: string;
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const resourceMetadata = `${url.origin}/.well-known/oauth-protected-resource`;

		if (url.pathname === "/.well-known/oauth-protected-resource") {
			if (!env.OAUTH_ISSUER) return json({ error: "not_configured" }, 404);
			return json({ resource: `${url.origin}/mcp`, authorization_servers: [env.OAUTH_ISSUER], bearer_methods_supported: ["header"] });
		}
		if (url.pathname === "/" || url.pathname === "/health") return json({ name: "jmap-mcp-worker", mcp: `${url.origin}/mcp` });
		if (url.pathname !== "/mcp") return json({ error: "not_found" }, 404);

		const authorization = request.headers.get("Authorization");
		if (!authorization) {
			const challenge = env.OAUTH_ISSUER ? `Bearer resource_metadata="${resourceMetadata}"` : "Bearer";
			return json({ error: "unauthorized" }, 401, { "WWW-Authenticate": challenge });
		}
		if (!env.JMAP_SESSION_URL) return json({ error: "server_misconfigured", detail: "JMAP_SESSION_URL is not set" }, 500);

		// Stateless: every request builds its own server, so the caller's credentials are never kept between requests.
		const server = createServer(new JmapClient(env.JMAP_SESSION_URL, authorization), { sendAllowlist: parseAllowlist(env.SEND_ALLOWLIST) });
		const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
		await server.connect(transport);
		return transport.handleRequest(request);
	},
};
