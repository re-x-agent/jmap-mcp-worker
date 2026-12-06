import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { JmapClient, JmapError, MAIL, SUBMISSION } from "./jmap.ts";

export type ToolConfig = {
	/** Recipient addresses or "@domain" entries that send_email may deliver to. Empty = sending is off. */
	sendAllowlist: string[];
};

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });
const failure = (error: unknown) => ({ isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] });
const guarded = <A>(run: (args: A) => Promise<unknown>) => async (args: A) => {
	try {
		return text(await run(args));
	} catch (error) {
		return failure(error);
	}
};

type Mailbox = { id: string; name: string; parentId: string | null; role: string | null; totalEmails?: number; unreadEmails?: number; myRights?: Record<string, boolean> };
type Address = { name?: string | null; email: string };

/** Mailflare ids start with the mailbox id (`mbx_` + 21 characters) that a role folder or identity belongs to. */
export const mailboxPrefix = (id: string): string | null => /^mbx_[A-Za-z0-9_-]{21}/.exec(id)?.[0] ?? null;

export function allowedRecipient(address: string, allowlist: string[]): boolean {
	const lower = address.trim().toLowerCase();
	return allowlist.some((entry) => {
		const rule = entry.trim().toLowerCase();
		return rule.startsWith("@") ? lower.endsWith(rule) : lower === rule;
	});
}

export function registerTools(server: McpServer, client: JmapClient, config: ToolConfig) {
	server.registerTool(
		"list_accounts",
		{ description: "List the JMAP accounts of this login (RFC 8620 §2). Mailflare lists one per mailbox; a login with one mailbox has one.", inputSchema: {} },
		guarded(async () => {
			const session = await client.session();
			return { username: session.username, primaryMailAccount: session.primaryAccounts[MAIL], accounts: Object.entries(session.accounts).map(([id, a]) => ({ id, name: a.name, isPersonal: a.isPersonal, isReadOnly: a.isReadOnly })) };
		}),
	);

	server.registerTool(
		"list_mailboxes",
		{
			description: "List mailboxes (folders) with roles, counts and your rights. Use the ids with search_emails.inMailbox.",
			inputSchema: { accountId: z.string().optional().describe("JMAP account id; default is the primary mail account") },
		},
		guarded(async ({ accountId }: { accountId?: string }) => {
			const account = await client.accountId(accountId);
			const [[, result]] = await client.call([["Mailbox/get", { accountId: account, ids: null }, "m"]]);
			return { accountId: account, mailboxes: (result.list as Mailbox[]).map((m) => ({ id: m.id, name: m.name, parentId: m.parentId, role: m.role, total: m.totalEmails, unread: m.unreadEmails, rights: m.myRights })) };
		}),
	);

	server.registerTool(
		"search_emails",
		{
			description: "Search emails. All filters combine with AND. Returns subject, sender, date and a preview; use read_email for the body.",
			inputSchema: {
				accountId: z.string().optional(),
				text: z.string().optional().describe("Matches subject, body and addresses"),
				from: z.string().optional(),
				to: z.string().optional(),
				subject: z.string().optional(),
				inMailbox: z.string().optional().describe("Mailbox id from list_mailboxes"),
				after: z.string().optional().describe("Received at or after (ISO 8601 UTC, e.g. 2026-12-01T00:00:00Z)"),
				before: z.string().optional().describe("Received before (ISO 8601 UTC)"),
				hasAttachment: z.boolean().optional(),
				unread: z.boolean().optional().describe("true: only unread; false: only read"),
				limit: z.number().int().min(1).max(50).default(10),
				position: z.number().int().min(0).default(0),
			},
		},
		guarded(async (args: { accountId?: string; text?: string; from?: string; to?: string; subject?: string; inMailbox?: string; after?: string; before?: string; hasAttachment?: boolean; unread?: boolean; limit: number; position: number }) => {
			const account = await client.accountId(args.accountId);
			const filter: Record<string, unknown> = {};
			for (const key of ["text", "from", "to", "subject", "inMailbox", "after", "before", "hasAttachment"] as const) if (args[key] !== undefined) filter[key] = args[key];
			if (args.unread === true) filter.notKeyword = "$seen";
			if (args.unread === false) filter.hasKeyword = "$seen";
			const [[, query], [, got]] = await client.call([
				["Email/query", { accountId: account, filter, sort: [{ property: "receivedAt", isAscending: false }], position: args.position, limit: args.limit, calculateTotal: true }, "q"],
				["Email/get", { accountId: account, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["id", "threadId", "subject", "from", "to", "receivedAt", "preview", "keywords", "hasAttachment", "mailboxIds"] }, "g"],
			]);
			const byId = new Map((got.list as Array<{ id: string }>).map((e) => [e.id, e]));
			return { accountId: account, total: query.total, position: query.position, emails: (query.ids as string[]).map((id) => byId.get(id)).filter(Boolean) };
		}),
	);

	server.registerTool(
		"read_email",
		{
			description: "Read one email: headers, the plain-text body (HTML only if there is no text part) and an attachment list.",
			inputSchema: { id: z.string().describe("Email id from search_emails"), accountId: z.string().optional(), maxChars: z.number().int().min(100).max(200000).default(20000) },
		},
		guarded(async ({ id, accountId, maxChars }: { id: string; accountId?: string; maxChars: number }) => {
			const account = await client.accountId(accountId);
			const [[, got]] = await client.call([
				["Email/get", { accountId: account, ids: [id], properties: ["id", "threadId", "subject", "from", "to", "cc", "replyTo", "receivedAt", "sentAt", "keywords", "mailboxIds", "messageId", "textBody", "htmlBody", "attachments", "bodyValues"], fetchTextBodyValues: true, fetchHTMLBodyValues: true, maxBodyValueBytes: maxChars * 4 }, "g"],
			]);
			const email = (got.list as Array<Record<string, any>>)[0];
			if (!email) throw new JmapError(`No email with id ${id}`, 404);
			const part = (email.textBody?.[0] ?? email.htmlBody?.[0]) as { partId?: string; type?: string } | undefined;
			const value = part?.partId ? (email.bodyValues?.[part.partId] as { value: string; isTruncated?: boolean } | undefined) : undefined;
			const body = value?.value ?? "";
			return {
				id: email.id, threadId: email.threadId, subject: email.subject, from: email.from, to: email.to, cc: email.cc, receivedAt: email.receivedAt, keywords: email.keywords,
				bodyType: part?.type, body: body.slice(0, maxChars), truncated: body.length > maxChars || value?.isTruncated === true,
				attachments: ((email.attachments ?? []) as Array<{ name?: string; type?: string; size?: number; blobId?: string }>).map((a) => ({ name: a.name, type: a.type, size: a.size, blobId: a.blobId })),
			};
		}),
	);

	server.registerTool(
		"send_email",
		{
			description: config.sendAllowlist.length
				? `Send a plain-text email. Only these recipients are allowed: ${config.sendAllowlist.join(", ")}.`
				: "Send a plain-text email. Sending is disabled on this server (no SEND_ALLOWLIST is configured).",
			inputSchema: {
				to: z.array(z.string()).min(1).max(10),
				subject: z.string().max(500),
				text: z.string().max(100000),
				from: z.string().optional().describe("Sender address; must be one of the identities of the account"),
				accountId: z.string().optional(),
			},
		},
		guarded(async (args: { to: string[]; subject: string; text: string; from?: string; accountId?: string }) => {
			if (!config.sendAllowlist.length) throw new JmapError("Sending is disabled: set SEND_ALLOWLIST to the recipients this server may deliver to", 403);
			const refused = args.to.filter((address) => !allowedRecipient(address, config.sendAllowlist));
			if (refused.length) throw new JmapError(`Not in the send allowlist: ${refused.join(", ")}`, 403);
			const account = await client.accountId(args.accountId);
			const session = await client.session();
			if (!session.accounts[account]?.accountCapabilities?.[SUBMISSION] && !session.capabilities[SUBMISSION]) throw new JmapError("This account cannot send mail");
			const [[, identities], [, mailboxes]] = await client.call(
				[
					["Identity/get", { accountId: account, ids: null }, "i"],
					["Mailbox/get", { accountId: account, ids: null }, "m"],
				],
				["urn:ietf:params:jmap:core", MAIL, SUBMISSION],
			);
			const identityList = identities.list as Array<{ id: string; email: string }>;
			const identity = args.from ? identityList.find((i) => i.email.toLowerCase() === args.from!.toLowerCase()) : identityList[0];
			if (!identity) throw new JmapError(args.from ? `"${args.from}" is not an identity of this account` : "The account has no sending identity");
			// With several mailboxes behind one account (Mailflare before RFC 8621 accounts) the draft must sit in the sender's own Drafts.
			const prefix = mailboxPrefix(identity.id);
			const drafts = (mailboxes.list as Mailbox[]).filter((m) => m.role === "drafts");
			const draftsBox = drafts.find((m) => prefix && mailboxPrefix(m.id) === prefix) ?? drafts[0];
			if (!draftsBox) throw new JmapError("The account has no Drafts mailbox");
			const responses = await client.call(
				[
					["Email/set", { accountId: account, create: { d: { mailboxIds: { [draftsBox.id]: true }, keywords: { $draft: true }, from: [{ email: identity.email }], to: args.to.map((email) => ({ email }) as Address), subject: args.subject, bodyValues: { b: { value: args.text } }, textBody: [{ partId: "b", type: "text/plain" }] } } }, "e"],
					["EmailSubmission/set", { accountId: account, create: { s: { identityId: identity.id, emailId: "#d" } }, onSuccessDestroyEmail: ["#s"] }, "s"],
				],
				["urn:ietf:params:jmap:core", MAIL, SUBMISSION],
			);
			const emailSet = responses.find(([name]) => name === "Email/set")![1];
			const submissionSet = responses.find(([name]) => name === "EmailSubmission/set")![1];
			const notCreated = { ...(emailSet.notCreated as object), ...(submissionSet.notCreated as object) };
			if (Object.keys(notCreated).length) throw new JmapError(`The server refused the message: ${JSON.stringify(notCreated)}`);
			return { sent: true, from: identity.email, to: args.to, submissionId: (submissionSet.created as Record<string, { id?: string }> | undefined)?.s?.id };
		}),
	);
}
