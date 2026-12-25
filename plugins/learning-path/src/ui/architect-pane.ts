/** Docked Tab 3 — Path Architect conversation pane (live SSE streaming, uploads, Twig Readings, StandardComposer). */
import type {
	PluginAgentSnapshot,
	PluginFrontendContextV2,
	PluginModelValue,
	PluginStandardComposerProps,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { LearningPath } from "../core/schema.ts";
import { ICONS, btn, describeError, el, pill, rpcCall } from "./dom.ts";

export interface ArchitectPaneCallbacks {
	readonly onPathChanged: () => void;
	readonly onError: (msg: string | null) => void;
}

export interface ArchitectPaneHandle {
	loadForPath(path: LearningPath | null, chatIdOverride?: string | null): Promise<void>;
	startNewDraft(seedText?: string): void;
	prefillPrompt(text: string): void;
	onProgress(chatId: string): void;
	activeChatId(): string | null;
	dispose(): void;
}

function extractMessageText(msg: { content?: unknown }): string {
	if (typeof msg.content === "string") return msg.content;
	if (!Array.isArray(msg.content)) return "";
	return msg.content
		.filter((p): p is { type: "text"; text: string } => Boolean(p && typeof p === "object" && (p as { type?: string }).type === "text" && typeof (p as { text?: string }).text === "string"))
		.map((p) => p.text)
		.join("\n");
}

function extractToolNames(msg: { content?: unknown }): string[] {
	if (!Array.isArray(msg.content)) return [];
	return msg.content
		.filter((p): p is { type: "toolCall"; name: string } => Boolean(p && typeof p === "object" && (p as { type?: string }).type === "toolCall" && typeof (p as { name?: string }).name === "string"))
		.map((p) => p.name);
}

export function createArchitectPane(
	ctx: PluginFrontendContextV2,
	container: HTMLElement,
	signal: AbortSignal,
	cb: ArchitectPaneCallbacks,
): ArchitectPaneHandle {
	const doc = container.ownerDocument;
	const root = el(doc, "div", "lp-architect");
	const header = el(doc, "div", "lp-list-row lp-arch-head");
	const statusEl = el(doc, "span", "lp-mono lp-muted", "Idle");
	const logEl = el(doc, "div", "lp-arch-log");
	const uploadRow = el(doc, "div", "lp-row-actions lp-arch-tools");
	const uploadStatus = el(doc, "span", "lp-muted lp-mono");
	const composerHost = el(doc, "div", "lp-arch-composer");

	const fileInput = el(doc, "input", "lp-sr-only");
	fileInput.type = "file";
	fileInput.accept = ".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain";
	fileInput.setAttribute("aria-label", "Upload PDF or text source for Architect");

	let snapshot: PluginAgentSnapshot | null = null;
	let currentPathId: string | null = null;
	let draft = "";
	let model: PluginModelValue | undefined;
	let thinking: ThinkingLevel | undefined;
	let userPickedModel = false;
	let loadSeq = 0;
	let sending = false;
	let disposed = false;
	let mdHandles: PluginWidgetHandle<unknown>[] = [];
	let composerHandle: PluginWidgetHandle<PluginStandardComposerProps> | null = null;

	const isBusy = () => sending || snapshot?.status === "running";

	const buildComposerProps = (): PluginStandardComposerProps => ({
		composer: {
			value: draft,
			onChange: (v) => { draft = v; updateComposer(); },
			onSend: () => { void send(); },
			onStop: () => { void abort(); },
			busy: isBusy(),
			canSend: draft.trim().length > 0,
			placeholder: snapshot ? "Refine modules, add contrasts, or adjust anchors…" : "Describe your learning goal & background (source optional)…",
		},
		model: {
			value: model,
			disabled: isBusy() || snapshot !== null,
			onChange: (m) => {
				userPickedModel = true;
				model = m;
				thinking = undefined;
				updateComposer();
				void rpcCall(ctx, "architect.setModel", { followHostSlot: false, model: m }).catch((e) => cb.onError(describeError(e)));
			},
		},
		thinking: {
			model,
			value: thinking,
			disabled: isBusy() || snapshot !== null || !model,
			onChange: (t) => {
				userPickedModel = true;
				thinking = t;
				updateComposer();
				if (model) {
					void rpcCall(ctx, "architect.setModel", { followHostSlot: false, model, thinkingLevel: t as never }).catch((e) => cb.onError(describeError(e)));
				}
			},
		},
		dictation: {
			disabled: isBusy(),
			onTranscript: (text) => { draft = draft ? `${draft} ${text}` : text; updateComposer(); },
		},
	});

	const updateComposer = () => {
		if (!composerHandle || disposed || signal.aborted) return;
		composerHandle.update(buildComposerProps());
	};

	const renderLog = () => {
		for (const h of mdHandles.reverse()) h.dispose();
		mdHandles = [];
		logEl.replaceChildren();
		if (disposed || signal.aborted) return;

		statusEl.textContent = snapshot ? `${snapshot.status} · ${snapshot.messages.length} msg` : "Ready";

		if (!snapshot || (snapshot.messages.length === 0 && !snapshot.partial)) {
			logEl.append(
				el(doc, "div", "lp-callout", "Describe what you want to learn and your background. Upload a PDF/text or reference a Twig Reading if you want the path anchored to it; otherwise the Architect selects canonical textbooks."),
			);
			return;
		}

		for (const msg of snapshot.messages) {
			const role = (msg as { role?: string }).role;
			if (role !== "user" && role !== "assistant") continue;
			const text = extractMessageText(msg as { content?: unknown });
			const tools = extractToolNames(msg as { content?: unknown });
			if (!text.trim() && tools.length === 0) continue;

			const bubble = el(doc, "article", `lp-arch-msg is-${role}`);
			bubble.append(el(doc, "div", "lp-arch-role lp-mono", role === "user" ? "You" : "Path Architect"));
			if (tools.length > 0) {
				const tRow = el(doc, "div", "lp-badge-row");
				for (const name of tools) tRow.append(pill(doc, name.replaceAll("_", " "), "lp-pill-subtle"));
				bubble.append(tRow);
			}
			if (text.trim()) {
				const body = el(doc, "div", "lp-arch-body");
				if (role === "assistant") {
					try { mdHandles.push(ctx.ui.mountMarkdown(body, { text }, { signal })); } catch { body.textContent = text; }
				} else {
					body.textContent = text;
				}
				bubble.append(body);
			}
			logEl.append(bubble);
		}

		if (snapshot.partial) {
			const pText = extractMessageText(snapshot.partial as { content?: unknown });
			const pTools = extractToolNames(snapshot.partial as { content?: unknown });
			const live = el(doc, "article", "lp-arch-msg is-assistant is-streaming");
			live.append(el(doc, "div", "lp-arch-role lp-mono", "Path Architect · streaming…"));
			if (pTools.length > 0) {
				const tRow = el(doc, "div", "lp-badge-row");
				for (const name of pTools) tRow.append(pill(doc, name.replaceAll("_", " "), "lp-pill-warning"));
				live.append(tRow);
			}
			if (pText.trim()) {
				const body = el(doc, "div", "lp-arch-body");
				try { mdHandles.push(ctx.ui.mountMarkdown(body, { text: pText }, { signal })); } catch { body.textContent = pText; }
				live.append(body);
			}
			logEl.append(live);
		} else if (snapshot.status === "running") {
			const working = el(doc, "article", "lp-arch-msg is-assistant is-streaming");
			working.append(el(doc, "div", "lp-arch-role lp-mono", "Path Architect · working…"));
			logEl.append(working);
		}

		if (snapshot.error) {
			logEl.append(el(doc, "p", "lp-inline-error", snapshot.error));
		}
		logEl.scrollTop = logEl.scrollHeight;
	};

	const send = async () => {
		const text = draft.trim();
		if (!text || isBusy() || disposed || signal.aborted) return;
		sending = true;
		cb.onError(null);
		updateComposer();
		try {
			if (!snapshot) {
				const created = await rpcCall(ctx, "architect.create", currentPathId ? { pathId: currentPathId } : {});
				snapshot = created.snapshot;
			}
			const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			draft = "";
			const res = await rpcCall(ctx, "architect.send", {
				chatId: snapshot.id,
				text,
				requestId,
				...(currentPathId ? { pathId: currentPathId } : {}),
			});
			snapshot = res.snapshot;
			renderLog();
		} catch (e) {
			cb.onError(`Architect error: ${describeError(e)}`);
		} finally {
			sending = false;
			updateComposer();
		}
	};

	const abort = async () => {
		if (!snapshot) return;
		try {
			await rpcCall(ctx, "architect.abort", { chatId: snapshot.id });
		} catch (e) {
			cb.onError(describeError(e));
		}
	};

	fileInput.addEventListener("change", async () => {
		const file = fileInput.files?.[0];
		fileInput.value = "";
		if (!file) return;
		uploadStatus.textContent = `Converting ${file.name}…`;
		try {
			const converted = await ctx.documents.toMarkdown(file, { signal });
			const saved = await rpcCall(ctx, "sources.upload", { name: file.name, markdown: converted.markdown });
			uploadStatus.textContent = saved.deduplicated ? `Reused "${file.name}"` : `Uploaded "${file.name}"`;
		} catch (e) {
			uploadStatus.textContent = "";
			cb.onError(`Upload failed: ${describeError(e)}`);
		}
	});

	header.append(
		el(doc, "span", "lp-field-label", "Path Architect"),
		statusEl,
		btn(doc, "New draft", () => startNewDraft(), { variant: "ghost", size: "xs" }),
	);
	uploadRow.append(
		fileInput,
		btn(doc, "Upload PDF / Text", () => fileInput.click(), { variant: "outline", size: "xs", icon: ICONS.upload }),
		uploadStatus,
	);
	root.append(header, logEl, uploadRow, composerHost);
	container.append(root);

	try {
		composerHandle = ctx.ui.mountStandardComposer(composerHost, buildComposerProps(), { signal });
	} catch {
		// Minimal DOM fallback for linkedom tests lacking host StandardComposer
		const ta = el(doc, "textarea", "lp-textarea");
		ta.rows = 3;
		ta.placeholder = "Describe your learning goal…";
		ta.addEventListener("input", () => { draft = ta.value; });
		const sBtn = btn(doc, "Send", () => { void send(); }, { variant: "primary", size: "sm" });
		composerHost.append(ta, sBtn);
	}

	const loadForPath = async (p: LearningPath | null, chatIdOverride?: string | null) => {
		const seq = ++loadSeq;
		currentPathId = p?.id ?? null;
		try {
			const query = chatIdOverride ? { chatId: chatIdOverride } : p ? { pathId: p.id } : {};
			const res = await rpcCall(ctx, "architect.get", query);
			if (disposed || signal.aborted || seq !== loadSeq) return;
			snapshot = res.snapshot;
			if (!userPickedModel && res.model) {
				model = { provider: res.model.provider, id: res.model.id };
				thinking = res.model.thinkingLevel as ThinkingLevel | undefined;
			}
			renderLog();
			updateComposer();
		} catch (e) {
			if (seq === loadSeq) cb.onError(describeError(e));
		}
	};

	const startNewDraft = (seedText?: string) => {
		loadSeq++;
		snapshot = null;
		currentPathId = null;
		if (seedText !== undefined) draft = seedText;
		renderLog();
		updateComposer();
	};

	const prefillPrompt = (text: string) => {
		draft = text;
		updateComposer();
	};

	const onProgress = (chatId: string) => {
		if (!snapshot || snapshot.id !== chatId || disposed || signal.aborted) return;
		void rpcCall(ctx, "architect.get", { chatId }).then((res) => {
			if (disposed || signal.aborted || !res.snapshot) return;
			snapshot = res.snapshot;
			renderLog();
			updateComposer();
		}).catch(() => {});
	};

	const activeChatId = () => snapshot?.id ?? null;

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		for (const h of mdHandles.reverse()) h.dispose();
		mdHandles = [];
		composerHandle?.dispose();
		composerHandle = null;
		container.replaceChildren();
	};
	signal.addEventListener("abort", dispose, { once: true });

	return { loadForPath, startNewDraft, prefillPrompt, onProgress, activeChatId, dispose };
}
