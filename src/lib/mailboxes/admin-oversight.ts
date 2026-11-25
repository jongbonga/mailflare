// AKTIF patch: the primary admin can read every inbox on this instance.
// Access is read-only and leaves no trace for the inbox owner: the admin cannot
// send, move, delete or star, and opening mail does not change its read state.
import { and, eq, isNull, ne } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { domains, mailboxes, users } from "@/db/schema";
import { getAccountStatus } from "@/lib/accounts/deletion-utils";
import type { SessionUser } from "@/lib/auth/types";
import type { MailboxPermission } from "./types";

export type OversightUser = Pick<SessionUser, "id" | "role"> & { isPrimaryAdmin?: boolean };

export function isOversightUser(user: OversightUser): boolean {
	return user.role === "admin" && user.isPrimaryAdmin === true;
}

/** Every enabled mailbox the primary admin does not own, as read-only entries for the inbox switcher. */
export async function listOversightMailboxes(db: AppDatabase, user: OversightUser, excludeIds: ReadonlySet<string>) {
	if (!isOversightUser(user)) return [];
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
		.filter((row) => !excludeIds.has(row.id))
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
