#!/usr/bin/env node
// One-off, additive import of the Aktif instance (D1 `mailflare-aktif`, bucket `mailflare-aktif-raw`)
// into the rondpoint instance (D1 `mailflare`, bucket `mailflare-raw`).
//
// The app's own backup restore cannot do this: it deletes every table first. This script only
// inserts, with INSERT OR IGNORE, so it can be re-run after the cutover to pick up late mail.
//
//   node scripts/import-aktif-into-rondpoint.mjs            # dry run: reads both databases, writes nothing
//   node scripts/import-aktif-into-rondpoint.mjs --apply    # inserts rows, then copies R2 objects
//
// Run the dry run first; --apply refuses to run while the dry run finds a blocker.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SOURCE_DB = "mailflare-aktif";
const TARGET_DB = "mailflare";
const SOURCE_BUCKET = "mailflare-aktif-raw";
const TARGET_BUCKET = "mailflare-raw";
// The account that is primary admin on Aktif becomes an ordinary user on rondpoint. Its read-only view of
// its own domain comes from MAILBOX_OVERSIGHT in wrangler.jsonc, not from an admin role.
const DEMOTE_EMAIL = "admin@aktifcom.com";
const APPLY = process.argv.includes("--apply");

// Parent tables first. Everything else on Aktif is either instance-wide (settings, license, backups),
// short-lived (challenges, reset tokens), or derived and rebuilt by triggers (FTS, JMAP change log).
const TABLES = [
	"users",
	"domains",
	"mailboxes",
	"contacts",
	"messages",
	"message_attachments",
	"passkey_credentials",
	"sessions",
	"spam_reputation",
	"audit_logs",
];
// Tables that must be empty on Aktif, or the plan missed something worth copying.
const EXPECTED_EMPTY = [
	"mailbox_aliases", "mailbox_access", "folders", "routing_rules", "webhooks", "api_keys", "user_compose_preferences",
	"calendar_events", "drive_items", "follow_ups", "conversation_notes", "email_templates", "message_tracking",
	"mfa_recovery_codes", "push_devices", "booking_events", "shared_attachment_links", "domain_tracking_hosts",
	"spam_feedback", "mailbox_agent_settings", "agent_conversations",
];
const UNIQUE_CHECKS = [
	["users", "email"],
	["domains", "hostname"],
	["passkey_credentials", "credential_id"],
	["sessions", "token_hash"],
];
const R2_KEY_COLUMNS = [
	["messages", "raw_r2_key"],
	["message_attachments", "r2_key"],
	["mailboxes", "avatar_key"],
	["contacts", "avatar_key"],
	["users", "avatar_key"],
];

function wrangler(args, { json = true } = {}) {
	const output = execFileSync("npx", ["wrangler", ...args], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
	return json ? JSON.parse(output) : output;
}

function query(db, sql) {
	const result = wrangler(["d1", "execute", db, "--remote", "--json", "--command", sql]);
	return result[0].results;
}

function quoteIdent(name) {
	return `"${name.replaceAll('"', '""')}"`;
}

function literal(value) {
	if (value === null || value === undefined) return "NULL";
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
	if (typeof value === "boolean") return value ? "1" : "0";
	return `'${String(value).replaceAll("'", "''")}'`;
}

function inList(values) {
	return values.map(literal).join(", ");
}

const blockers = [];
const notes = [];

console.log(`Reading ${SOURCE_DB} …`);
const source = {};
for (const table of TABLES) source[table] = query(SOURCE_DB, `SELECT * FROM ${quoteIdent(table)}`);
for (const table of EXPECTED_EMPTY) {
	try {
		const [{ n }] = query(SOURCE_DB, `SELECT count(*) AS n FROM ${quoteIdent(table)}`);
		if (n > 0) blockers.push(`${table} has ${n} rows on Aktif but is not in the copy list`);
	} catch {
		// The table does not exist on this schema version; nothing to copy.
	}
}

console.log(`Reading ${TARGET_DB} …`);
const [targetAdmin] = query(TARGET_DB, "SELECT id, email FROM users WHERE role = 'admin' AND is_primary_admin = 1");
if (!targetAdmin) blockers.push("rondpoint has no primary admin");
const [{ name: targetMigration }] = query(TARGET_DB, "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1");
const [{ name: sourceMigration }] = query(SOURCE_DB, "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1");
if (targetMigration < sourceMigration) blockers.push(`rondpoint is at ${targetMigration}, Aktif at ${sourceMigration}: deploy the rondpoint branch and apply migrations first`);

// Tables and columns: everything copied must exist on the target, or the insert would fail.
const targetTables = new Set(query(TARGET_DB, "SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name));
const presentTables = TABLES.filter((table) => targetTables.has(table));
for (const table of TABLES) if (!targetTables.has(table)) blockers.push(`${table}: table missing on rondpoint`);
for (const table of presentTables) {
	if (!source[table].length) continue;
	const targetColumns = new Set(query(TARGET_DB, `SELECT name FROM pragma_table_info(${literal(table)})`).map((row) => row.name));
	const missing = Object.keys(source[table][0]).filter((column) => !targetColumns.has(column));
	if (missing.length) blockers.push(`${table}: rondpoint lacks column(s) ${missing.join(", ")}`);
}

// Collisions: an id or unique value that already exists on rondpoint would be silently skipped by INSERT OR IGNORE.
let alreadyImported = 0;
for (const table of presentTables) {
	const rows = source[table];
	if (!rows.length || !("id" in rows[0])) continue;
	const ids = rows.map((row) => row.id);
	for (let index = 0; index < ids.length; index += 90) {
		const found = query(TARGET_DB, `SELECT id FROM ${quoteIdent(table)} WHERE id IN (${inList(ids.slice(index, index + 90))})`);
		alreadyImported += found.length;
	}
}
for (const [table, column] of UNIQUE_CHECKS) {
	if (!targetTables.has(table)) continue;
	const rows = source[table];
	if (!rows.length) continue;
	const values = rows.map((row) => row[column]);
	const clashes = query(TARGET_DB, `SELECT id, ${quoteIdent(column)} AS value FROM ${quoteIdent(table)} WHERE ${quoteIdent(column)} IN (${inList(values)})`);
	for (const clash of clashes) {
		const sourceRow = rows.find((row) => row[column] === clash.value);
		if (sourceRow && sourceRow.id !== clash.id) blockers.push(`${table}.${column} ${table === "sessions" ? "(token hash)" : clash.value} already exists on rondpoint under another id`);
	}
}
if (alreadyImported) notes.push(`${alreadyImported} rows already exist on rondpoint with the same id (a re-run; they are skipped)`);
if (!source.users.some((user) => user.email === DEMOTE_EMAIL)) blockers.push(`${DEMOTE_EMAIL} not found on Aktif`);

// R2 objects referenced by the copied rows.
const r2Keys = new Map();
for (const [table, column] of R2_KEY_COLUMNS) {
	for (const row of source[table] ?? []) {
		if (!row[column]) continue;
		const contentType = table === "message_attachments" ? row.content_type : table === "messages" ? "message/rfc822" : undefined;
		r2Keys.set(row[column], contentType);
	}
}

// The SQL file.
const statements = ["PRAGMA defer_foreign_keys = on;"];
for (const table of TABLES) {
	for (const row of source[table]) {
		const columns = Object.keys(row);
		statements.push(`INSERT OR IGNORE INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(", ")}) VALUES (${columns.map((column) => literal(row[column])).join(", ")});`);
	}
}
statements.push(`UPDATE users SET role = 'user', is_primary_admin = 0, can_manage_mailboxes = 0, can_manage_domains = 0, can_manage_users = 0 WHERE email = ${literal(DEMOTE_EMAIL)};`);
if (targetAdmin) {
	const domainIds = source.domains.map((domain) => domain.id);
	if (domainIds.length) statements.push(`UPDATE domains SET user_id = ${literal(targetAdmin.id)} WHERE id IN (${inList(domainIds)});`);
}

console.log("\nWould copy:");
for (const table of TABLES) console.log(`  ${table.padEnd(22)} ${source[table].length}`);
console.log(`  ${"R2 objects".padEnd(22)} ${r2Keys.size}`);
console.log(`\nThen: ${DEMOTE_EMAIL} becomes an ordinary user; domain(s) ${source.domains.map((domain) => domain.hostname).join(", ")} owned by ${targetAdmin?.email ?? "?"}.`);
console.log(`Migrations: Aktif ${sourceMigration}, rondpoint ${targetMigration}.`);
for (const note of notes) console.log(`Note: ${note}`);
if (blockers.length) {
	console.log("\nBlockers:");
	for (const blocker of blockers) console.log(`  - ${blocker}`);
}

if (!APPLY) {
	console.log(`\nDry run only. ${blockers.length ? "Fix the blockers, then" : "Nothing blocks the import;"} run with --apply to write.`);
	process.exit(0);
}
if (blockers.length) {
	console.error("\nRefusing to apply while there are blockers.");
	process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "aktif-import-"));
try {
	const sqlFile = join(work, "import.sql");
	writeFileSync(sqlFile, statements.join("\n") + "\n");
	console.log(`\nApplying ${statements.length} statements to ${TARGET_DB} …`);
	wrangler(["d1", "execute", TARGET_DB, "--remote", "--yes", "--file", sqlFile], { json: false });

	console.log(`Copying ${r2Keys.size} R2 objects ${SOURCE_BUCKET} -> ${TARGET_BUCKET} …`);
	let copied = 0;
	for (const [key, contentType] of r2Keys) {
		const file = join(work, "object");
		wrangler(["r2", "object", "get", `${SOURCE_BUCKET}/${key}`, "--remote", "--file", file], { json: false });
		if (!existsSync(file)) throw new Error(`Could not read ${key}`);
		wrangler(["r2", "object", "put", `${TARGET_BUCKET}/${key}`, "--remote", "--file", file, ...(contentType ? ["--content-type", contentType] : [])], { json: false });
		rmSync(file);
		copied++;
	}
	console.log(`Done: rows inserted (existing ones skipped), ${copied} objects copied.`);
} finally {
	rmSync(work, { recursive: true, force: true });
}
