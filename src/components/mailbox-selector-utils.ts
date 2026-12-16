import type { MailboxOption } from "./mailbox-provider";

export function getMailboxAddress(mailbox: MailboxOption): string {
	return `${mailbox.localPart}@${mailbox.hostname}`;
}

export function getMailboxName(mailbox: MailboxOption): string {
	return mailbox.displayName ?? mailbox.localPart;
}

export function getAccountInitial(value: string): string {
	return value.trim().slice(0, 1).toUpperCase() || "M";
}

export function isAdminPath(pathname: string): boolean {
	return (
		pathname === "/admin" ||
		pathname.startsWith("/mailboxes") ||
		pathname.startsWith("/domains") ||
		pathname.startsWith("/api-keys") ||
		pathname.startsWith("/webhooks") ||
		pathname.startsWith("/plugins") ||
		pathname.startsWith("/activity") ||
		pathname.startsWith("/backups")
	);
}

export type MailboxDomainGroup = { hostname: string; readOnly: boolean; mailboxes: MailboxOption[] };

/**
 * AKTIF patch: groups the switcher's inboxes by domain. Domains where the user only has
 * oversight (read-only) views come after their own, each sorted by hostname, then address.
 */
export function groupMailboxesByDomain(mailboxes: MailboxOption[]): MailboxDomainGroup[] {
	const groups = new Map<string, MailboxDomainGroup>();
	for (const mailbox of mailboxes) {
		const readOnly = !!mailbox.oversight;
		const key = `${readOnly ? 1 : 0}:${mailbox.hostname}`;
		const group = groups.get(key) ?? { hostname: mailbox.hostname, readOnly, mailboxes: [] };
		group.mailboxes.push(mailbox);
		groups.set(key, group);
	}
	return [...groups.values()]
		.sort((a, b) => Number(a.readOnly) - Number(b.readOnly) || a.hostname.localeCompare(b.hostname))
		.map((group) => ({ ...group, mailboxes: [...group.mailboxes].sort((a, b) => a.localPart.localeCompare(b.localPart)) }));
}
