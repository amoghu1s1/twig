"use client";

import { createContext } from "react";

/** Live readiness and tool-availability metadata for inline SVG Fix/Demo
 *  escalation buttons. Leaf module (no heavy imports) matching session-mermaid.ts.
 *
 *  Context values:
 *  - object: live state from ChatView (disable buttons with blockedReason when
 *    !canSendText; hide Demo when !hasDemoTool; adapt Fix prompt when !hasVisualTool).
 *  - null: explicitly suppressed inside non-transcript surfaces (Side Chat,
 *    Readings tray, Question/Practice docks).
 *  - undefined: no explicit provider (legacy/test fallback when ChatActionsContext
 *    is present). */
export interface SvgEscalationState {
	canSendText: boolean;
	blockedReason?: string;
	hasVisualTool: boolean;
	hasDemoTool: boolean;
}

export const SvgEscalationContext = createContext<SvgEscalationState | null | undefined>(undefined);
