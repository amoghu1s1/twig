/**
 * Silent in-place inline SVG repair service: runs the visualMaker render-and-look
 * loop directly against a persisted assistant message's ```svg block and patches
 * that block in place without injecting user/steer messages or disturbing active
 * turns, tool calls, or docks.
 */
import { runVisualMaker, type VisualMakerOptions } from "../agent/subagents/visual-maker.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { ANTIGRAVITY_PROVIDER } from "../agent/antigravity/constants.ts";
import {
	cleanRepairedInlineSvg,
	emit,
	findInlineSvgInMessages,
	modelsNotConfigured,
	providerKeyMissing,
	replaceInlineSvgInMessages,
	resolveRoleSpec,
	ROLE_SLOT,
} from "../core/index.ts";
import type { ChatStore } from "../core/ports.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { stores } from "./stores.ts";

export interface RepairInlineSvgInput {
	source: string;
	messageId?: string;
	partId?: string;
}

export interface RepairInlineSvgDeps {
	chatStore?: Pick<ChatStore, "getChat" | "saveMessages">;
	resolveVisualEngine?: () => Promise<PiEngine | { status: number; body: Record<string, unknown> }>;
	runMaker?: typeof runVisualMaker;
	headless?: VisualMakerOptions["headless"];
	abortSignal?: AbortSignal;
}

export type RepairInlineSvgOutcome =
	| { status: 200; body: { ok: true; svg: string; messageId?: string } }
	| { status: number; body: Record<string, unknown> };

async function defaultResolveVisualEngine(): Promise<PiEngine | { status: number; body: Record<string, unknown> }> {
	const settings = stores.settingsStore.readSettings();
	const spec = resolveRoleSpec("visualMaker", settings);
	const slot = ROLE_SLOT.visualMaker;
	if (!spec) {
		return { status: 503, body: { ...modelsNotConfigured([slot]) } };
	}
	if (spec.provider === ANTIGRAVITY_PROVIDER) {
		await refreshConnectionCatalog(ANTIGRAVITY_PROVIDER).catch(() => undefined);
	}
	if (!providerKeyPresent(spec.provider)) {
		return { status: 503, body: { ...providerKeyMissing(spec.provider, [slot]) } };
	}
	const engine = piEngineForSpec(
		spec,
		true,
		undefined,
		() => stores.settingsStore.readSettings()?.models?.[slot]?.cacheRetention,
	);
	return engine;
}

export async function repairInlineSvgInChat(
	chatId: string,
	input: RepairInlineSvgInput,
	deps: RepairInlineSvgDeps = {},
): Promise<RepairInlineSvgOutcome> {
	const chatStore = deps.chatStore ?? stores.chatStore;
	const initial = chatStore.getChat(chatId);
	if (!initial) {
		return { status: 404, body: { error: "Unknown chat" } };
	}

	const located = findInlineSvgInMessages(initial.messages, {
		messageId: input.messageId,
		partId: input.partId,
		originalSvg: input.source,
	});
	if (!located) {
		return { status: 400, body: { error: "Could not locate that inline SVG in this session." } };
	}

	const engineOrErr = await (deps.resolveVisualEngine ?? defaultResolveVisualEngine)();
	if ("status" in engineOrErr) {
		return engineOrErr;
	}

	const runMaker = deps.runMaker ?? runVisualMaker;
	const result = await runMaker(
		{
			brief: "Repair the inline SVG figure in place while keeping transparent background and theme-aware currentColor ink.",
			inlineRepair: {
				brokenSvg: input.source,
				surroundingContext: located.surroundingContext || undefined,
			},
		},
		{
			engine: engineOrErr,
			headless: deps.headless,
			maxIterations: 6,
			chatId,
			abortSignal: deps.abortSignal,
		},
	);

	if (deps.abortSignal?.aborted) {
		return { status: 499, body: { error: "Repair cancelled." } };
	}

	const repairedSvg = result.svg ? cleanRepairedInlineSvg(result.svg) : null;
	if (!repairedSvg) {
		return {
			status: 502,
			body: { error: result.notes?.replace(/^FAILED:\s*/i, "") || "The figure could not be repaired." },
		};
	}

	// Re-read the latest record right before writing so concurrent turns or
	// learner actions that landed while Visual Maker worked are never clobbered.
	const latest = chatStore.getChat(chatId);
	if (!latest) {
		return { status: 404, body: { error: "Unknown chat" } };
	}
	const patched = replaceInlineSvgInMessages(latest.messages, {
		messageId: located.messageId,
		partId: input.partId,
		originalSvg: input.source,
		repairedSvg,
	});
	if (!patched.replaced) {
		return { status: 409, body: { error: "The figure changed before the repair could be saved." } };
	}

	chatStore.saveMessages(chatId, patched.messages);
	emit("record-changed", { chatId });
	return {
		status: 200,
		body: { ok: true, svg: repairedSvg, messageId: patched.matchedMessageId },
	};
}
