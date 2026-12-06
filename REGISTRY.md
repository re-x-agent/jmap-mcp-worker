# Listing metadata

Use these when submitting the server to MCP registries and directories. The repository is published under the `re-x-agent` GitHub account; change the owner if you move it.

| Field | Value |
| --- | --- |
| Name | JMAP Mail MCP (Mailflare-first) |
| Registry name | `io.github.re-x-agent/jmap-mcp-worker` |
| One-line description | Read, search and send mail from an MCP client through a JMAP server. Mailflare first, RFC 8620/8621 generic. |
| Category | Email / Communication / Productivity |
| Transport | Streamable HTTP (Cloudflare Worker) and stdio |
| Auth | Pass-through of the caller's `Authorization` header (app password, API key or OIDC access token); OAuth protected-resource metadata when `OAUTH_ISSUER` is set |
| Tools | `list_accounts`, `list_mailboxes`, `search_emails`, `read_email`, `send_email` (off unless `SEND_ALLOWLIST` is set) |
| License | MIT |
| Repository | `https://github.com/re-x-agent/jmap-mcp-worker` |

## Submission steps

1. **Official MCP Registry** (`registry.modelcontextprotocol.io`): publish the npm package first (`npm publish`, `package.json` already has `mcpName`), then `mcp-publisher login github` and `mcp-publisher publish` in this directory. `server.json` is ready.
2. **Directories that read GitHub** (Glama, PulseMCP, mcp.so, Smithery and similar): they index public repositories; submit the repository URL through each site's "add server" form, and use the table above for the listing text.
3. A hosted remote endpoint is optional. If you deploy the Worker publicly, add a `remotes` entry (`streamable-http`, your `/mcp` URL) to `server.json`.
