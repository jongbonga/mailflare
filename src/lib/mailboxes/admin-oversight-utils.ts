// AKTIF patch: pure helpers for MAILBOX_OVERSIGHT (see admin-oversight.ts).

export type OversightScope = "all" | ReadonlySet<string> | null;

let cachedRaw: string | undefined;
let cachedConfig: Map<string, Exclude<OversightScope, null>> = new Map();

/**
 * Parses {"viewer@example.com": "*" | ["domain.com", ...]} into lowercase email -> scope.
 * Anything malformed grants nothing: a typo must never widen access.
 */
export function parseOversightConfig(raw: string | undefined): Map<string, Exclude<OversightScope, null>> {
	if (raw === cachedRaw) return cachedConfig;
	const config = new Map<string, Exclude<OversightScope, null>>();
	try {
		const parsed: unknown = raw ? JSON.parse(raw) : {};
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			for (const [email, value] of Object.entries(parsed as Record<string, unknown>)) {
				const key = email.trim().toLowerCase();
				if (!key.includes("@")) continue;
				if (value === "*") config.set(key, "all");
				else if (Array.isArray(value)) {
					const hosts = new Set(value.filter((host): host is string => typeof host === "string" && host.trim() !== "").map((host) => host.trim().toLowerCase()));
					if (hosts.size) config.set(key, hosts);
				}
			}
		}
	} catch {
		console.warn("MAILBOX_OVERSIGHT is not valid JSON; no extra inbox access is granted");
	}
	cachedRaw = raw;
	cachedConfig = config;
	return config;
}

export function scopeAllowsHostname(scope: OversightScope, hostname: string): boolean {
	if (scope === null) return false;
	if (scope === "all") return true;
	return scope.has(hostname.trim().toLowerCase());
}
