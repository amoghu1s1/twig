/**
 * The pure plan-tree derivation (Wave 4b bundle split): `latestTree` +
 * `planExists` read only the transcript's tool-plan_* outputs — no layout
 * engine, no React. The layout-backed plan module re-exports them for its
 * remaining importers; chat/chat-top-bar/plan-window import from here so
 * the chat chunk doesn't eagerly pull the layout engine.
 */

import type { PlanTree } from "@/src/core";

/** Minimal structural message slice (same trick as phases.ts). */
export interface PopupMessage {
	parts: ReadonlyArray<{ type: string; state?: string; input?: unknown; output?: unknown }>;
}

/** The latest plan tree in the transcript (latest tool-plan_ output). */
export function latestTree(messages: readonly PopupMessage[]): PlanTree | null {
	for (let m = messages.length - 1; m >= 0; m--) {
		const parts = messages[m]?.parts;
		if (!parts) continue;
		for (let p = parts.length - 1; p >= 0; p--) {
			const part = parts[p]!;
			if (!part.type.startsWith("tool-plan_") || part.state !== "output-available") continue;
			const output = part.output as { tree?: PlanTree } | undefined;
			if (output?.tree && Array.isArray(output.tree.nodes)) return output.tree;
		}
	}
	return null;
}

/** True when the transcript holds a plan tree. Gates the marginalia's
 *  clickable flank (chat.tsx): PlanMarginalia renders null without a
 *  tree, but the WRAPPER button must unmount too — a JSX element is
 *  always truthy, so gating on it alone left a phantom click target in
 *  the bottom-right whenever a question was pending with no plan
 *  (owner report, UI round 2026-10-01). */
export function planExists(messages: readonly PopupMessage[]): boolean {
	const tree = latestTree(messages);
	return !!tree && tree.nodes.length > 0;
}
