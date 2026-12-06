import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import worker from "../src/index.ts";
import { JmapClient } from "../src/jmap.ts";
import { allowedRecipient, mailboxPrefix } from "../src/tools.ts";
import { createServer } from "../src/server.ts";

const SESSION = "https://jmap.test/.well-known/jmap";
const MB = "mbx_" + "A".repeat(21);
const session = {
	apiUrl: "https://jmap.test/jmap/api", username: "me@example.test",
	capabilities: { "urn:ietf:params:jmap:submission": {} },
	accounts: { [MB]: { name: "Me", isPersonal: true, isReadOnly: false, accountCapabilities: { "urn:ietf:params:jmap:submission": {} } } },
	primaryAccounts: { "urn:ietf:params:jmap:mail": MB },
};
const email = { id: "msg_1", threadId: "thr_1", subject: "Hello 見積", from: [{ email: "a@example.net" }], receivedAt: "2026-12-06T00:00:00Z", preview: "hi", keywords: {}, hasAttachment: true, mailboxIds: { [`${MB}-r-inbox`]: true } };

function fakeJmap(seen: Array<{ url: string; auth: string | null; body?: any }>): typeof fetch {
	return (async (input: any, init: any = {}) => {
		const url = String(input instanceof URL ? input.href : input);
		const auth = new Headers(init.headers).get("authorization");
		const body = init.body ? JSON.parse(init.body) : undefined;
		seen.push({ url, auth, body });
		if (url === SESSION) return Response.json(session);
		const out = body.methodCalls.map(([name, args, id]: any) => {
			if (name === "Mailbox/get") return ["Mailbox/get", { list: [{ id: `${MB}-r-inbox`, name: "Inbox", parentId: null, role: "inbox", totalEmails: 3, unreadEmails: 1 }, { id: `${MB}-r-drafts`, name: "Drafts", parentId: null, role: "drafts" }] }, id];
			if (name === "Email/query") return ["Email/query", { ids: ["msg_1"], total: 1, position: 0 }, id];
			if (name === "Email/get" && args.ids) return ["Email/get", { list: [{ ...email, textBody: [{ partId: "1", type: "text/plain" }], bodyValues: { 1: { value: "Body text 見積をお願いします" } }, attachments: [{ name: "q.txt", type: "text/plain", size: 5, blobId: "att-1" }] }] }, id];
			if (name === "Email/get") return ["Email/get", { list: [email] }, id];
			if (name === "Identity/get") return ["Identity/get", { list: [{ id: `${MB}-i-x`, email: "me@example.test" }] }, id];
			if (name === "Email/set") return ["Email/set", { created: { d: { id: "msg_d" } } }, id];
			if (name === "EmailSubmission/set") return ["EmailSubmission/set", { created: { s: { id: "sub_1" } } }, id];
			return ["error", { type: "unknownMethod" }, id];
		});
		return Response.json({ methodResponses: out });
	}) as any;
}

async function connect(config = { sendAllowlist: [] as string[] }, fetchImpl?: typeof fetch) {
	const seen: any[] = [];
	const server = createServer(new JmapClient(SESSION, "Bearer secret-token", fetchImpl ?? fakeJmap(seen)), config);
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "t", version: "0" });
	await Promise.all([server.connect(a), client.connect(b)]);
	return { client, seen };
}
const run = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
	const r: any = await client.callTool({ name, arguments: args });
	return { error: r.isError === true, text: r.content[0].text as string };
};

test("mailboxes, search and body reading work through MCP", async () => {
	const { client, seen } = await connect();
	assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ["list_accounts", "list_mailboxes", "read_email", "search_emails", "send_email"]);
	const boxes = JSON.parse((await run(client, "list_mailboxes")).text);
	assert.equal(boxes.mailboxes[0].role, "inbox");
	const found = JSON.parse((await run(client, "search_emails", { text: "見積", unread: true, limit: 5 })).text);
	assert.equal(found.emails[0].id, "msg_1");
	const query = seen.find((s) => s.body?.methodCalls?.[0]?.[0] === "Email/query").body.methodCalls[0][1];
	assert.deepEqual(query.filter, { text: "見積", notKeyword: "$seen" });
	const mail = JSON.parse((await run(client, "read_email", { id: "msg_1" })).text);
	assert.match(mail.body, /見積をお願いします/);
	assert.equal(mail.attachments[0].name, "q.txt");
	assert.ok(seen.every((s) => s.auth === "Bearer secret-token"), "the caller's credentials are forwarded as they came");
});

test("send is off without an allowlist and limited to it with one", async () => {
	const off = await connect();
	const refused = await run(off.client, "send_email", { to: ["x@example.net"], subject: "s", text: "t" });
	assert.ok(refused.error && /disabled/.test(refused.text));
	assert.ok(!off.seen.some((s) => s.body?.methodCalls?.some(([n]: string[]) => n === "EmailSubmission/set")));

	const on = await connect({ sendAllowlist: ["@example.test", "ok@example.net"] });
	const blocked = await run(on.client, "send_email", { to: ["ok@example.net", "bad@example.org"], subject: "s", text: "t" });
	assert.ok(blocked.error && /bad@example.org/.test(blocked.text));
	assert.ok(!on.seen.some((s) => s.body?.methodCalls?.some(([n]: string[]) => n === "Email/set")), "nothing is created for a refused recipient");
	const sent = await run(on.client, "send_email", { to: ["ok@example.net"], subject: "s", text: "t" });
	assert.equal(sent.error, false);
	const create = on.seen.find((s) => s.body?.methodCalls?.[0]?.[0] === "Email/set").body.methodCalls[0][1].create.d;
	assert.deepEqual(create.mailboxIds, { [`${MB}-r-drafts`]: true });
});

test("credentials are never sent to another origin than the session's", async () => {
	const seen: any[] = [];
	const hostile = (async (input: any, init: any = {}) => {
		seen.push(String(input));
		return String(input) === SESSION ? Response.json({ ...session, apiUrl: "https://evil.test/api" }) : new Response("no", { status: 500 });
	}) as any;
	const { client } = await connect(undefined, hostile);
	const result = await run(client, "list_mailboxes");
	assert.ok(result.error && /origin/.test(result.text));
	assert.deepEqual(seen, [SESSION]);
});

test("a rejected login is reported as such", async () => {
	const { client } = await connect(undefined, (async () => new Response("", { status: 401 })) as any);
	const result = await run(client, "list_mailboxes");
	assert.ok(result.error && /did not accept the credentials/.test(result.text));
});

test("Worker: 401 with resource metadata, metadata document, and MCP over HTTP", async () => {
	const env = { JMAP_SESSION_URL: SESSION, OAUTH_ISSUER: "https://idp.example/oidc" };
	const noAuth = await worker.fetch(new Request("https://mcp.test/mcp", { method: "POST" }), env);
	assert.equal(noAuth.status, 401);
	assert.match(noAuth.headers.get("www-authenticate")!, /resource_metadata="https:\/\/mcp\.test\/\.well-known\/oauth-protected-resource"/);
	const meta: any = await (await worker.fetch(new Request("https://mcp.test/.well-known/oauth-protected-resource"), env)).json();
	assert.deepEqual(meta.authorization_servers, ["https://idp.example/oidc"]);
	assert.equal((await worker.fetch(new Request("https://mcp.test/.well-known/oauth-protected-resource"), { JMAP_SESSION_URL: SESSION })).status, 404);
	const list = await worker.fetch(new Request("https://mcp.test/mcp", { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env);
	assert.equal(list.status, 200);
	assert.equal(((await list.json()) as any).result.tools.length, 5);
});

test("helpers", () => {
	assert.equal(allowedRecipient("A@Example.test", ["@example.test"]), true);
	assert.equal(allowedRecipient("a@example.test.evil.com", ["@example.test"]), false);
	assert.equal(allowedRecipient("x@example.test", ["y@example.test"]), false);
	assert.equal(mailboxPrefix(`${MB}-r-inbox`), MB);
	assert.equal(mailboxPrefix("other"), null);
});

test("without an injected fetch the global one is used as a plain function (Workers reject a detached method call)", async () => {
	const original = globalThis.fetch;
	let thisArg: unknown = "unset";
	globalThis.fetch = function (this: unknown) {
		thisArg = this;
		return Promise.resolve(Response.json(session));
	} as any;
	try {
		const accounts = await new JmapClient(SESSION, "Bearer t").accountId();
		assert.equal(accounts, MB);
		assert.ok(thisArg === undefined || thisArg === globalThis, "fetch is not called with the client as `this`");
	} finally {
		globalThis.fetch = original;
	}
});
