import type { PluginEventBus } from "../../core/plugin-v2.ts";

const TOPIC_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;

interface BusSubscription {
	pluginId: string;
	topic: string;
	listener: (payload: { pluginId: string; topic: string; data?: unknown }) => void | Promise<void>;
	signal: AbortSignal;
}

/** Process-wide typed event bus shared across active v2 plugins and host.
 *  Listener errors are isolated and subscriptions auto-clean on deactivation. */
export function createHostEventBus() {
	const subscriptions: BusSubscription[] = [];

	function publish(senderPluginId: string, topic: string, data?: unknown): void {
		if (typeof topic !== "string" || !TOPIC_PATTERN.test(topic)) {
			throw new Error(`Invalid event bus topic: ${String(topic)}`);
		}
		const snapshot = subscriptions.filter((s) => (s.topic === topic || s.topic === "*") && !s.signal.aborted);
		for (const sub of snapshot) {
			try {
				Promise.resolve(sub.listener({ pluginId: senderPluginId, topic, data })).catch(() => {
					// Isolate subscriber failures.
				});
			} catch {
				// Isolate synchronous subscriber failures.
			}
		}
	}

	function scopeForPlugin(pluginId: string, signal: AbortSignal): PluginEventBus {
		return {
			publish(topic, data) {
				if (signal.aborted) return;
				publish(pluginId, topic, data);
			},
			subscribe(topic, listener) {
				if (signal.aborted) throw new Error("Plugin activation is no longer active");
				if (topic !== "*" && (typeof topic !== "string" || !TOPIC_PATTERN.test(topic))) {
					throw new Error(`Invalid event bus topic: ${String(topic)}`);
				}
				if (typeof listener !== "function") throw new Error("Event bus listener must be a function");
				const sub: BusSubscription = { pluginId, topic, listener, signal };
				subscriptions.push(sub);
				return () => {
					const idx = subscriptions.indexOf(sub);
					if (idx !== -1) subscriptions.splice(idx, 1);
				};
			},
		};
	}

	function unregisterPlugin(pluginId: string): void {
		for (let i = subscriptions.length - 1; i >= 0; i--) {
			if (subscriptions[i]!.pluginId === pluginId) subscriptions.splice(i, 1);
		}
	}

	return {
		publish(topic: string, data?: unknown): void {
			publish("host", topic, data);
		},
		scopeForPlugin,
		unregisterPlugin,
	};
}

export type HostEventBus = ReturnType<typeof createHostEventBus>;
