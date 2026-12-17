import {
	isPluginCapability,
	PRIVILEGED_PLUGIN_CAPABILITIES,
	type PluginCapability,
	type PluginCapabilityGrant,
	type PluginManifest,
} from "../../core/plugins.ts";

export interface StoredCapabilityDecisions {
	granted: PluginCapability[];
	denied: PluginCapability[];
}

export class PluginCapabilityError extends Error {
	readonly status = 403;
	constructor(
		public readonly pluginId: string,
		public readonly capability: PluginCapability,
		message: string,
	) {
		super(message);
		this.name = "PluginCapabilityError";
		Object.defineProperty(this, Symbol.for("learnharness.plugin-host-error"), { value: true });
	}
}

/** Resolves effective granted/pending/denied capabilities for a plugin manifest.
 *  - v1 manifests have no capability list (legacy v1 behavior applies).
 *  - v2 core/built-in plugins auto-grant all declared capabilities.
 *  - v2 community plugins auto-grant non-privileged capabilities; privileged
 *    capabilities require explicit persisted user consent. */
export function resolveCapabilityGrant(
	manifest: PluginManifest,
	origin: "core" | "community",
	decisions?: StoredCapabilityDecisions,
): PluginCapabilityGrant | undefined {
	if (manifest.apiVersion !== 2) return undefined;
	const declared = manifest.capabilities ?? [];
	if (origin === "core") {
		return { granted: [...declared], pending: [], denied: [] };
	}
	const grantedSet = new Set<PluginCapability>(decisions?.granted ?? []);
	const deniedSet = new Set<PluginCapability>(decisions?.denied ?? []);
	const granted: PluginCapability[] = [];
	const pending: PluginCapability[] = [];
	const denied: PluginCapability[] = [];
	for (const cap of declared) {
		if (!PRIVILEGED_PLUGIN_CAPABILITIES.has(cap)) {
			granted.push(cap);
		} else if (grantedSet.has(cap)) {
			granted.push(cap);
		} else if (deniedSet.has(cap)) {
			denied.push(cap);
		} else {
			pending.push(cap);
		}
	}
	return { granted, pending, denied };
}

/** Validates and normalizes persisted capability decisions from plugins-state.json. */
export function sanitizeCapabilityDecisions(raw: unknown): StoredCapabilityDecisions {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { granted: [], denied: [] };
	}
	const r = raw as Record<string, unknown>;
	const granted = Array.isArray(r.granted) ? [...new Set(r.granted.filter(isPluginCapability))] : [];
	const grantedSet = new Set(granted);
	const denied = Array.isArray(r.denied)
		? [...new Set(r.denied.filter((c): c is PluginCapability => isPluginCapability(c) && !grantedSet.has(c)))]
		: [];
	return { granted, denied };
}

/** Strict runtime gate for v2 plugin capability checks. */
export function createCapabilityEnforcer(
	pluginId: string,
	declared: readonly PluginCapability[],
	granted: ReadonlySet<PluginCapability>,
) {
	const declaredSet = new Set<PluginCapability>(declared);
	return {
		granted: new Set<PluginCapability>(granted) as ReadonlySet<PluginCapability>,
		has(capability: PluginCapability): boolean {
			return declaredSet.has(capability) && granted.has(capability);
		},
		assert(capability: PluginCapability): void {
			if (!declaredSet.has(capability)) {
				throw new PluginCapabilityError(
					pluginId,
					capability,
					`Plugin "${pluginId}" attempted to use undeclared capability "${capability}". Declare it in manifest.json.`,
				);
			}
			if (!granted.has(capability)) {
				throw new PluginCapabilityError(
					pluginId,
					capability,
					`Plugin "${pluginId}" requires user consent for privileged capability "${capability}".`,
				);
			}
		},
	};
}
