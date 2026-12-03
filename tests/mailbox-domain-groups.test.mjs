// AKTIF patch: the account menu groups inboxes by domain, read-only (oversight) domains last.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailbox-domain-groups-test-"));
test.after(() => rmSync(directory, { recursive: true, force: true }));
await build({ entryPoints: [join(root, "src/components/mailbox-selector-utils.ts")], outfile: join(directory, "utils.mjs"), bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "silent" });
const { groupMailboxesByDomain } = await import(pathToFileURL(join(directory, "utils.mjs")).href);

const box = (localPart, hostname, oversight = false) => ({ id: `${localPart}@${hostname}`, domainId: hostname, localPart, hostname, displayName: null, ...(oversight ? { oversight: true, permission: "read_only" } : {}) });

test("own domains first, then read-only ones, each sorted", () => {
	const groups = groupMailboxesByDomain([
		box("info", "aktifcom.com", true), box("support", "wapi.place"), box("admin", "aktifcom.com", true),
		box("info", "wapi.place"), box("jonathan", "ngbonga.com"),
	]);
	assert.deepEqual(groups.map((g) => [g.hostname, g.readOnly, g.mailboxes.map((m) => m.localPart)]), [
		["ngbonga.com", false, ["jonathan"]],
		["wapi.place", false, ["info", "support"]],
		["aktifcom.com", true, ["admin", "info"]],
	]);
});

test("a domain with both own and read-only inboxes yields two groups", () => {
	const groups = groupMailboxesByDomain([box("me", "one.test"), box("other", "one.test", true)]);
	assert.deepEqual(groups.map((g) => [g.hostname, g.readOnly]), [["one.test", false], ["one.test", true]]);
});
