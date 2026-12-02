// AKTIF patch: chosen accounts can read other inboxes on this instance.
// Access is read-only and leaves no trace for the inbox owner: the viewer cannot
// send, move, delete or star, and opening mail does not change its read state.
//
// Who can see what:
// - the primary admin sees every inbox;
// - MAILBOX_OVERSIGHT (a Worker var, JSON) adds more viewers, by sign-in email:
//   {"admin@rondpoint.org": "*", "admin@aktifcom.com": ["aktifcom.com"]}
//   "*" is every domain, a list limits the viewer to those domains.
import { and, eq, isNull, ne } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { domains, mailboxes, users } from "@/db/schema";
import { getAccountStatus } from "@/lib/accounts/deletion-utils";
import type { SessionUser } from "@/lib/auth/types";
import type { MailboxPermission } from "./types";
import { parseOversightConfig, scopeAllowsHostname, type OversightScope } from "./admin-oversight-utils";

export type OversightUser = Pick<SessionUser, "id" | "role"> & { email?: string; isPrimaryAdmin?: boolean };

function readOversightConfig(): string | undefined {
	return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.MAILBOX_OVERSIGHT;
}

/** The domains this user may read beyond their own mailboxes: "all", a set of hostnames, or null for none. */
export function getOversightScope(user: OversightUser): OversightScope {
	if (user.role === "admin" && user.isPrimaryAdmin === true) return "all";
	if (!user.email) return null;
	return parseOversightConfig(readOversightConfig()).get(user.email.trim().toLowerCase()) ?? null;
}

export function isOversightUser(user: OversightUser): boolean {
	return getOversightScope(user) !== null;
}

/** Whether the user may read this mailbox's domain under their oversight scope. */
export async function canOverseeMailboxDomain(db: AppDatabase, user: OversightUser, domainId: string): Promise<boolean> {
	const scope = getOversightScope(user);
	if (scope === null) return false;
	if (scope === "all") return true;
	const [domain] = await db.select({ hostname: domains.hostname }).from(domains).where(eq(domains.id, domainId)).limit(1);
	return !!domain && scopeAllowsHostname(scope, domain.hostname);
}

/** Every enabled mailbox in the viewer's scope that they do not own, as read-only entries for the inbox switcher. */
export async function listOversightMailboxes(db: AppDatabase, user: OversightUser, excludeIds: ReadonlySet<string>) {
	const scope = getOversightScope(user);
	if (scope === null) return [];
	const rows = await db
		.select({
			id: mailboxes.id,
			userId: mailboxes.userId,
			domainId: mailboxes.domainId,
			localPart: mailboxes.localPart,
			displayName: mailboxes.displayName,
			signature: mailboxes.signature,
			autoReplyEnabled: mailboxes.autoReplyEnabled,
			autoReplySubject: mailboxes.autoReplySubject,
			autoReplyBody: mailboxes.autoReplyBody,
			useAllDomains: mailboxes.useAllDomains,
			avatarKey: mailboxes.avatarKey,
			type: mailboxes.type,
			disabled: mailboxes.disabled,
			createdAt: mailboxes.createdAt,
			hostname: domains.hostname,
			ownerLastSignInAt: users.lastSignInAt,
			ownerDisabled: users.disabled,
			ownerDeletedAt: users.deletedAt,
		})
		.from(mailboxes)
		.innerJoin(domains, eq(mailboxes.domainId, domains.id))
		.innerJoin(users, eq(mailboxes.userId, users.id))
		// Deleted accounts stay out of reach, as they are for every other admin view.
		.where(and(ne(mailboxes.userId, user.id), eq(mailboxes.disabled, false), isNull(users.deletedAt)));
	return rows
		.filter((row) => !excludeIds.has(row.id) && scopeAllowsHostname(scope, row.hostname))
		.map((row) => {
			const { avatarKey, ownerLastSignInAt, ownerDisabled, ownerDeletedAt, ...mailbox } = row;
			return {
				...mailbox,
				hasAvatar: !!avatarKey,
				status: row.type === "shared" ? "active" as const : getAccountStatus({ disabled: !!ownerDisabled, deletedAt: ownerDeletedAt }),
				lastSignInAt: row.type === "shared" ? null : ownerLastSignInAt ?? null,
				permission: "read_only" as MailboxPermission,
				isPrimary: false,
				oversight: true as const,
			};
		});
}
