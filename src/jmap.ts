/** A small JMAP (RFC 8620 / 8621) client: one session, one request at a time, credentials never leave the session's origin. */

export type JmapSession = {
	apiUrl: string;
	username?: string;
	accounts: Record<string, { name?: string; isPersonal?: boolean; isReadOnly?: boolean; accountCapabilities?: Record<string, unknown> }>;
	primaryAccounts: Record<string, string>;
	capabilities: Record<string, unknown>;
};
export type Invocation = [string, Record<string, unknown>, string];
export const MAIL = "urn:ietf:params:jmap:mail";
export const SUBMISSION = "urn:ietf:params:jmap:submission";
const CORE = "urn:ietf:params:jmap:core";

export class JmapError extends Error {
	status: number;
	constructor(message: string, status = 502) {
		super(message);
		this.status = status;
	}
}

export class JmapClient {
	#sessionUrl: URL;
	#authorization: string;
	#fetch: typeof fetch;
	#session?: Promise<JmapSession>;

	/** `authorization` is the full header value ("Bearer …" or "Basic …"); it is sent only to the session URL's origin. */
	constructor(sessionUrl: string, authorization: string, fetchImpl?: typeof fetch) {
		this.#sessionUrl = new URL(sessionUrl);
		this.#authorization = authorization;
		// Workers reject a bare `fetch` called as a method of another object ("Illegal invocation"), so wrap the global.
		this.#fetch = fetchImpl ?? ((input, init) => fetch(input, init));
	}

	#sameOrigin(url: string): URL {
		const target = new URL(url, this.#sessionUrl);
		if (target.origin !== this.#sessionUrl.origin) throw new JmapError(`Refusing to send credentials to ${target.origin}: it is not the JMAP server's origin`);
		return target;
	}

	session(): Promise<JmapSession> {
		this.#session ??= (async () => {
			const response = await this.#fetch(this.#sessionUrl, { headers: { Authorization: this.#authorization, Accept: "application/json" }, redirect: "follow" });
			if (response.status === 401 || response.status === 403) throw new JmapError("The JMAP server did not accept the credentials", 401);
			if (!response.ok) throw new JmapError(`JMAP session request failed (${response.status})`);
			const session = (await response.json()) as JmapSession;
			this.#sameOrigin(session.apiUrl);
			return session;
		})();
		this.#session.catch(() => {
			this.#session = undefined;
		});
		return this.#session;
	}

	/** The account to use: the one asked for, else the session's primary mail account. */
	async accountId(requested?: string): Promise<string> {
		const session = await this.session();
		if (requested) {
			if (!session.accounts[requested]) throw new JmapError(`Unknown account "${requested}". Known: ${Object.keys(session.accounts).join(", ") || "none"}`, 404);
			return requested;
		}
		const id = session.primaryAccounts[MAIL] ?? Object.keys(session.accounts)[0];
		if (!id) throw new JmapError("This login has no JMAP mail account", 404);
		return id;
	}

	async call(calls: Invocation[], using: string[] = [CORE, MAIL]): Promise<Invocation[]> {
		const session = await this.session();
		const response = await this.#fetch(this.#sameOrigin(session.apiUrl), {
			method: "POST",
			headers: { Authorization: this.#authorization, "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ using, methodCalls: calls }),
		});
		if (response.status === 401 || response.status === 403) throw new JmapError("The JMAP server did not accept the credentials", 401);
		if (!response.ok) throw new JmapError(`JMAP request failed (${response.status})`);
		const body = (await response.json()) as { methodResponses: Invocation[] };
		for (const [name, result] of body.methodResponses) {
			if (name === "error") throw new JmapError(`JMAP error: ${String(result.type)}${result.description ? ` (${String(result.description)})` : ""}`);
		}
		return body.methodResponses;
	}
}
