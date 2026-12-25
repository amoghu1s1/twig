/** Learning Paths v2 — Twig Core Plugin Frontend Entry (apiVersion: 2). */
import type { PluginFrontendContextV2 } from "learnharness-plugin-api";
import { ICONS, rpcCall } from "./ui/dom.ts";
import { mountPathHub } from "./ui/path-studio.ts";
import { registerSessionChrome } from "./ui/session-chrome.ts";
import { mountSettingsPage } from "./ui/settings-page.ts";
import { registerArtifactWidgets } from "./ui/artifact-widgets.ts";

export function activate(ctx: PluginFrontendContextV2): () => void {
	const disposers: Array<() => void> = [];

	// 1. Main Learning Paths View (Library <-> Path Studio)
	disposers.push(
		ctx.registerView({
			id: "paths",
			name: "Learning Paths",
			mount(container, signal) {
				container.classList.add("lp-view-root");
				const cleanup = mountPathHub(ctx, container, signal);
				return () => {
					cleanup();
					container.replaceChildren();
					container.classList.remove("lp-view-root");
				};
			},
		}),
	);

	// 2. Sidebar Entry + Declarative Global Keyboard Shortcut (Mod+Shift+L)
	disposers.push(
		ctx.registerAction({
			id: "open-paths",
			name: "Learning Paths",
			icon: ICONS.path,
			shortcut: { scope: "app", defaultBinding: "mod+shift+l" },
			run: () => ctx.app.openView("paths"),
		}),
	);
	disposers.push(
		ctx.placeAction({ id: "paths-sidebar", actionId: "open-paths", location: "sidebar" }),
	);

	// 3. Session Top-Bar Actions & Compact Non-Leaking Tool Cards
	disposers.push(registerSessionChrome(ctx));

	// 4. Interactive In-Session Generative Artifact Widgets (Teaching & Practice Docks)
	disposers.push(
		registerArtifactWidgets(ctx as never, {
			autoSaveOnSubmit: false,
			onSaveArtifact: async (payload) => {
				if (!payload.chatId) return;
				const { match } = await rpcCall(ctx, "sessions.forChat", { chatId: payload.chatId });
				if (!match) return;
				await rpcCall(ctx, "workspace.saveNote", {
					pathId: match.pathId,
					kind: "session_artifact",
					title: payload.title.slice(0, 160),
					content: payload.markdown,
					addedBy: `session:${payload.chatId}`,
					links: [{ to: match.nodeId, rel: "produced_by" }],
				});
			},
		}),
	);

	// 5. Settings Studio Page
	disposers.push(
		ctx.registerSettings((container, signal) => {
			container.classList.add("lp-settings-root");
			const cleanup = mountSettingsPage(ctx, container, signal);
			return () => {
				cleanup();
				container.replaceChildren();
				container.classList.remove("lp-settings-root");
			};
		}),
	);

	return () => {
		for (let i = disposers.length - 1; i >= 0; i--) {
			try { disposers[i]!(); } catch { /* ignore */ }
		}
	};
}
