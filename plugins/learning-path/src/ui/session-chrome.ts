/** Native Teaching & Practice session top-bar actions and compact non-leaking tool cards. */
import type {
	PluginActionContext,
	PluginFrontendContextV2,
	PluginToolRenderProps,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import { GRAPH_SEARCH_TOOL_NAME, LEARNING_PATH_TOOL_NAMES } from "../core/tool-names.ts";
import { ICONS, btn, describeError, el, requestHubTarget, rpcCall } from "./dom.ts";

export function registerSessionChrome(ctx: PluginFrontendContextV2): () => void {
	const disposers: Array<() => void> = [];

	// Top-bar Action 1: Open Parent Learning Path (deep-links straight to the active node)
	disposers.push(
		ctx.registerAction({
			id: "lp-open-parent-path",
			name: "Learning Path",
			icon: ICONS.path,
			run: async (actCtx: PluginActionContext) => {
				if (actCtx.surface !== "session") return;
				try {
					const { match } = await rpcCall(ctx, "sessions.forChat", { chatId: actCtx.sessionId });
					if (match) requestHubTarget({ pathId: match.pathId, nodeId: match.nodeId });
				} catch { /* fall through to hub */ }
				ctx.app.openView("paths");
			},
		}),
	);
	disposers.push(
		ctx.placeAction({
			id: "lp-open-parent-top-bar",
			actionId: "lp-open-parent-path",
			location: "top-bar",
			sessions: ["teaching", "practice"],
		}),
	);

	// Top-bar Action 2: Attach current chat to any Learning Path node
	disposers.push(
		ctx.registerAction({
			id: "lp-attach-session",
			name: "Attach to Path…",
			icon: ICONS.plus,
			run: async (actCtx: PluginActionContext) => {
				if (actCtx.surface !== "session") return;
				let dlg: PluginWidgetHandle<unknown> | null = null;
				dlg = ctx.ui.openDialog({
					title: "Attach Session to Learning Path Node",
					content: (body, dSig) => {
						const dDoc = body.ownerDocument;
						const stack = el(dDoc, "div", "lp-dialog-stack");
						const status = el(dDoc, "p", "lp-muted", "Loading paths…");
						stack.append(status);
						body.append(stack);
						void rpcCall(ctx, "paths.list", {}).then(({ paths }) => {
							if (dSig.aborted) return;
							status.remove();
							if (paths.length === 0) {
								stack.append(el(dDoc, "p", "lp-muted", "Create a Learning Path first."));
								return;
							}
							const pathSel = el(dDoc, "select", "lp-select");
							const nodeSel = el(dDoc, "select", "lp-select");
							const fillNodes = (pathId: string) => {
								nodeSel.replaceChildren();
								const p = paths.find((c) => c.id === pathId);
								for (const m of p?.modules ?? []) {
									for (const n of m.nodes) {
										const o = el(dDoc, "option", "", `${m.title} · ${n.title}`) as HTMLOptionElement;
										o.value = n.id;
										nodeSel.append(o);
									}
								}
							};
							for (const p of paths) {
								const o = el(dDoc, "option", "", p.title) as HTMLOptionElement;
								o.value = p.id;
								pathSel.append(o);
							}
							fillNodes(paths[0]!.id);
							pathSel.addEventListener("change", () => fillNodes(pathSel.value));
							const errEl = el(dDoc, "p", "lp-inline-error");
							errEl.hidden = true;
							const acts = el(dDoc, "div", "lp-dialog-actions");
							acts.append(
								btn(dDoc, "Cancel", () => dlg?.dispose(), { variant: "ghost", size: "sm" }),
								btn(dDoc, "Attach", async () => {
									try {
										await rpcCall(ctx, "sessions.link", {
											pathId: pathSel.value,
											nodeId: nodeSel.value,
											chatId: actCtx.sessionId,
											kind: actCtx.kind,
										});
										dlg?.dispose();
									} catch (e) {
										errEl.textContent = describeError(e);
										errEl.hidden = false;
									}
								}, { variant: "primary", size: "sm" }),
							);
							stack.append(
								el(dDoc, "span", "lp-field-label", "Learning Path"), pathSel,
								el(dDoc, "span", "lp-field-label", "Node"), nodeSel,
								errEl, acts,
							);
						}).catch((e) => { status.textContent = describeError(e); });
					},
				}, { signal: ctx.signal });
			},
		}),
	);
	disposers.push(
		ctx.placeAction({
			id: "lp-attach-session-top-bar",
			actionId: "lp-attach-session",
			location: "top-bar",
			sessions: ["teaching", "practice"],
		}),
	);

	// Compact tool result cards (strictly never displays retrieved private graph text)
	const summarizeTool = (name: string, props: PluginToolRenderProps): string => {
		const d = (props.result && typeof props.result === "object" ? props.result : {}) as Record<string, unknown>;
		if (typeof d.error === "string") return d.error;
		if (name === "learning_path_get_brief") return `Loaded node brief${typeof d.title === "string" ? `: ${d.title}` : ""}`;
		if (name === "learning_path_update_progress") return `Node progression updated to ${String(d.progression ?? "updated")}`;
		if (name === "learning_path_log_error") return `Logged [${String(d.category ?? "error")}] watchpoint`;
		if (name === "learning_path_suggest_pivot") return `Suggested advisory ${String(d.proposalType ?? "pivot")} (pending your approval)`;
		if (name === "learning_path_read_workspace_item") return `Read workspace item "${String(d.title ?? "item")}"`;
		if (name === "learning_path_save_artifact") return `Saved artifact "${String(d.title ?? "artifact")}" to workspace`;
		if (name === GRAPH_SEARCH_TOOL_NAME) return "Checked private prior-knowledge graph context";
		return name.replaceAll("_", " ");
	};

	for (const toolName of [...LEARNING_PATH_TOOL_NAMES, GRAPH_SEARCH_TOOL_NAME]) {
		disposers.push(
			ctx.registerToolRenderer({
				toolName,
				backgroundPresentation: "collapsed",
				mount(container, props) {
					const dDoc = container.ownerDocument;
					const card = el(dDoc, "div", "lp-tool-card", summarizeTool(toolName, props));
					container.append(card);
					return () => { card.remove(); };
				},
			}),
		);
	}

	return () => {
		for (let i = disposers.length - 1; i >= 0; i--) {
			try { disposers[i]!(); } catch { /* ignore */ }
		}
	};
}
