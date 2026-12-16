// AKTIF patch: the primary admin, and viewers listed in MAILBOX_OVERSIGHT, can read inboxes read-only and without a trace.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "admin-oversight-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { createSession } from "./src/lib/auth/session.ts";
			export * as mailboxesRoute from "./src/app/api/mailboxes/route.ts";
			export * as messagesRoute from "./src/app/api/messages/route.ts";
			export * as bulkRoute from "./src/app/api/messages/bulk/route.ts";
			export * as readRoute from "./src/app/api/messages/[messageId]/read/route.ts";
			export * as actionsRoute from "./src/app/api/messages/actions/route.ts";
			export * as notesRoute from "./src/app/api/messages/[messageId]/notes/route.ts";
			export * as followUpRoute from "./src/app/api/messages/[messageId]/follow-up/route.ts";
			export { conversationForUser, addConversationNote } from "./src/lib/notes/service.ts";
			export { getDb } from "./src/db/index.ts";
		`,
		resolveDir: root,
		sourcefile: "admin-oversight-test-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	alias: { "next/headers": "next/headers.js", "next/server": "next/server.js", "cloudflare:workers": "./server/runtime/cloudflare-workers.ts" },
	logLevel: "silent",
	// The mail routes live in the app-email plugin (packages/plugin-app-email) since 0.6: bundle @mailflare/* source, keep npm packages external.
	plugins: [{
		name: "external-npm-packages",
		setup(builder) {
			builder.onResolve({ filter: /^[^./]/ }, ({ path }) => {
				if (path.startsWith("@mailflare/") || path.startsWith("@/") || path.startsWith("cloudflare:")) return undefined;
				return { path: path === "next/server" || path === "next/headers" ? `${path}.js` : path, external: true };
			});
		},
	}],
});
const { SqliteDatabase, applyMigrations, createSession, mailboxesRoute, messagesRoute, bulkRoute, readRoute, actionsRoute, notesRoute, followUpRoute, conversationForUser, addConversationNote, getDb } =
	await import(pathToFileURL(join(directory, "entry.mjs")).href);

async function fixture(t, oversight) {
	if (oversight === undefined) delete process.env.MAILBOX_OVERSIGHT;
	else process.env.MAILBOX_OVERSIGHT = typeof oversight === "string" ? oversight : JSON.stringify(oversight);
	t.after(() => { delete process.env.MAILBOX_OVERSIGHT; });
	const database = new SqliteDatabase(":memory:");
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	database.db.exec(`
		INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, created_by_user_id, created_at) VALUES
			('primary', 'admin@one.test', 'hash', 'Admin', 'admin', 1, NULL, 1),
			('other-admin', 'boss@one.test', 'hash', 'Boss', 'admin', 0, 'primary', 1),
			('daf', 'daf@one.test', 'hash', 'Daf', 'user', 0, 'primary', 1),
			('carl', 'carl@two.test', 'hash', 'Carl', 'user', 0, 'primary', 1);
		UPDATE users SET is_primary_admin = 0 WHERE id <> 'primary';
		UPDATE users SET is_primary_admin = 1 WHERE id = 'primary';
		INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES ('one', 'primary', 'one.test', 'zone-one', 'active', 1), ('two', 'primary', 'two.test', 'zone-two', 'active', 1);
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, display_name, type, use_all_domains, disabled, created_at) VALUES
			('m-admin', 'primary', 'one', 'admin', 'Admin', 'personal', 0, 0, 1),
			('m-boss', 'other-admin', 'one', 'boss', 'Boss', 'personal', 0, 0, 1),
			('m-daf', 'daf', 'one', 'daf', 'Daf', 'personal', 0, 0, 1),
			('m-carl', 'carl', 'two', 'carl', 'Carl', 'personal', 0, 0, 1);
		INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, subject, text_body, status, read, created_at)
			VALUES ('msg-daf', 'daf', 'm-daf', 'inbound', 'client@example.net', 'daf@one.test', 'Hello Daf', 'Body', 'inbox', 0, 1),
			('msg-carl', 'carl', 'm-carl', 'inbound', 'client@example.net', 'carl@two.test', 'Hello Carl', 'Body', 'inbox', 0, 1);
	`);
	const env = { DB: database, MAILFLARE_RUNTIME: "node", APP_URL: "https://mail.test", INBOUND_WEBHOOK_SECRET: "test-secret", BUCKET: { async delete() {} } };
	globalThis.__mailflareNodeEnv = env;
	t.after(() => { delete globalThis.__mailflareNodeEnv; });
	const tokens = { primary: await createSession(env, "primary"), boss: await createSession(env, "other-admin"), daf: await createSession(env, "daf"), carl: await createSession(env, "carl") };
	return {
		sql: database.db,
		request: (who, path, method = "GET", body) => new Request(`https://mail.test${path}`, {
			method,
			headers: { Authorization: `Bearer ${tokens[who]}`, Origin: "https://mail.test", "Content-Type": "application/json" },
			...(body ? { body: JSON.stringify(body) } : {}),
		}),
		env,
		noteCount: () => database.db.prepare("SELECT count(*) AS n FROM conversation_notes").get().n,
		readFlag: () => database.db.prepare("SELECT read, starred, status FROM messages WHERE id='msg-daf'").get(),
	};
}

test("the primary admin sees every inbox in the switcher, others read-only", async t => {
	const f = await fixture(t);
	const response = await mailboxesRoute.GET(f.request("primary", "/api/mailboxes"));
	const { mailboxes } = await response.json();
	const byId = Object.fromEntries(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
	assert.equal(byId["m-admin"].permission, "full_access");
	assert.equal(byId["m-daf"].permission, "read_only");
	assert.equal(byId["m-boss"].permission, "read_only");
});

test("the primary admin can list another account's mail", async t => {
	const f = await fixture(t);
	const response = await messagesRoute.GET(f.request("primary", "/api/messages?mailboxId=m-daf"));
	assert.equal(response.status, 200);
	const body = await response.json();
	assert.ok(JSON.stringify(body).includes("Hello Daf"));
});

test("opening a message as the admin leaves it unread for its owner", async t => {
	const f = await fixture(t);
	const response = await readRoute.POST(f.request("primary", "/api/messages/msg-daf/read", "POST"), { params: Promise.resolve({ messageId: "msg-daf" }) });
	assert.equal(response.status, 200);
	assert.equal(f.readFlag().read, 0);
	const bulk = await bulkRoute.POST(f.request("primary", "/api/messages/bulk", "POST", { action: "read", messageIds: ["msg-daf"] }));
	assert.equal(bulk.status, 200);
	assert.equal(f.readFlag().read, 0);
});

test("the admin cannot move or trash mail in another account's inbox", async t => {
	const f = await fixture(t);
	const response = await bulkRoute.POST(f.request("primary", "/api/messages/bulk", "POST", { action: "trash", messageIds: ["msg-daf"] }));
	assert.equal(response.status, 404);
	assert.equal(f.readFlag().status, "inbox");
});

test("other admins and regular users get no extra access", async t => {
	const f = await fixture(t);
	assert.equal((await messagesRoute.GET(f.request("boss", "/api/messages?mailboxId=m-daf"))).status, 404);
	assert.equal((await messagesRoute.GET(f.request("daf", "/api/messages?mailboxId=m-admin"))).status, 404);
	const { mailboxes } = await (await mailboxesRoute.GET(f.request("daf", "/api/mailboxes"))).json();
	assert.deepEqual(mailboxes.map((mailbox) => mailbox.id), ["m-daf"]);
});

test("the owner still marks their own mail read", async t => {
	const f = await fixture(t);
	const response = await readRoute.POST(f.request("daf", "/api/messages/msg-daf/read", "POST"), { params: Promise.resolve({ messageId: "msg-daf" }) });
	assert.equal(response.status, 200);
	assert.equal(f.readFlag().read, 1);
});

test("the message actions route cannot mark read or star another account's mail for the admin", async t => {
	const f = await fixture(t);
	for (const action of ["read", "star"]) {
		const response = await actionsRoute.POST(f.request("primary", "/api/messages/actions", "POST", { action, messageIds: ["msg-daf"] }));
		assert.ok(response.status < 500);
	}
	assert.equal(f.readFlag().read, 0);
	assert.equal(f.readFlag().starred, 0);
	const own = await actionsRoute.POST(f.request("daf", "/api/messages/actions", "POST", { action: "read", messageIds: ["msg-daf"] }));
	assert.equal(own.status, 200);
	assert.equal(f.readFlag().read, 1);
});

test("the primary admin also reads inboxes on other domains", async t => {
	const f = await fixture(t);
	assert.equal((await messagesRoute.GET(f.request("primary", "/api/messages?mailboxId=m-carl"))).status, 200);
});

test("a domain viewer reads only the inboxes of their listed domains", async t => {
	const f = await fixture(t, { "Boss@one.test": ["one.test"] });
	const own = await messagesRoute.GET(f.request("boss", "/api/messages?mailboxId=m-daf"));
	assert.equal(own.status, 200);
	assert.ok(JSON.stringify(await own.json()).includes("Hello Daf"));
	assert.equal((await messagesRoute.GET(f.request("boss", "/api/messages?mailboxId=m-carl"))).status, 404);
	const { mailboxes } = await (await mailboxesRoute.GET(f.request("boss", "/api/mailboxes"))).json();
	const byId = Object.fromEntries(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
	assert.equal(byId["m-boss"].permission, "full_access");
	assert.equal(byId["m-daf"].permission, "read_only");
	assert.equal(byId["m-admin"].permission, "read_only");
	assert.equal(byId["m-carl"], undefined);
	const read = await readRoute.POST(f.request("boss", "/api/messages/msg-daf/read", "POST"), { params: Promise.resolve({ messageId: "msg-daf" }) });
	assert.equal(read.status, 200);
	assert.equal(f.readFlag().read, 0);
	assert.equal((await bulkRoute.POST(f.request("boss", "/api/messages/bulk", "POST", { action: "trash", messageIds: ["msg-daf"] }))).status, 404);
	assert.equal(f.readFlag().status, "inbox");
});

test("a viewer listed with * reads every domain", async t => {
	const f = await fixture(t, { "daf@one.test": "*" });
	assert.equal((await messagesRoute.GET(f.request("daf", "/api/messages?mailboxId=m-carl"))).status, 200);
	assert.equal((await messagesRoute.GET(f.request("carl", "/api/messages?mailboxId=m-daf"))).status, 404);
});

test("a malformed MAILBOX_OVERSIGHT grants nothing", async t => {
	for (const config of ["not json", '["boss@one.test"]', '{"boss@one.test": "one.test"}', '{"boss@one.test": []}']) {
		const f = await fixture(t, config);
		assert.equal((await messagesRoute.GET(f.request("boss", "/api/messages?mailboxId=m-daf"))).status, 404, config);
	}
});

test("the admin cannot leave a note in another account's inbox, but the owner can", async t => {
	const f = await fixture(t);
	const context = { params: Promise.resolve({ messageId: "msg-daf" }) };
	const listed = await notesRoute.GET(f.request("primary", "/api/messages/msg-daf/notes"), context);
	assert.equal(listed.status, 200);
	const denied = await notesRoute.POST(f.request("primary", "/api/messages/msg-daf/notes", "POST", { html: "<p>Admin was here</p>" }), { params: Promise.resolve({ messageId: "msg-daf" }) });
	assert.equal(denied.status, 403);
	assert.equal(f.noteCount(), 0);
	const own = await notesRoute.POST(f.request("daf", "/api/messages/msg-daf/notes", "POST", { html: "<p>Mine</p>" }), { params: Promise.resolve({ messageId: "msg-daf" }) });
	assert.equal(own.status, 201);
	assert.equal(f.noteCount(), 1);
});

test("no other path (MCP tools, agent) can add a note through the admin's read-only view", async t => {
	const f = await fixture(t);
	const db = getDb(f.env);
	const admin = { id: "primary", role: "admin", email: "admin@one.test", isPrimaryAdmin: true };
	const conversation = await conversationForUser(db, admin, "msg-daf");
	assert.equal(conversation.readOnly, true);
	await assert.rejects(addConversationNote(db, conversation, "primary", { html: "<p>x</p>" }), /read-only/);
	assert.equal(f.noteCount(), 0);
	const daf = await conversationForUser(db, { id: "daf", role: "user", email: "daf@one.test" }, "msg-daf");
	assert.equal(daf.readOnly, false);
});

test("the admin cannot set or dismiss a follow-up reminder in another account's inbox", async t => {
	const f = await fixture(t);
	f.sql.exec("INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, subject, text_body, status, read, created_at) VALUES ('sent-daf', 'daf', 'm-daf', 'outbound', 'daf@one.test', 'client@example.net', 'Quote', 'Body', 'sent', 1, 1)");
	const context = () => ({ params: Promise.resolve({ messageId: "sent-daf" }) });
	const put = await followUpRoute.PUT(f.request("primary", "/api/messages/sent-daf/follow-up", "PUT", { days: 3 }), context());
	assert.equal(put.status, 403);
	const remove = await followUpRoute.DELETE(f.request("primary", "/api/messages/sent-daf/follow-up", "DELETE"), context());
	assert.equal(remove.status, 403);
});
