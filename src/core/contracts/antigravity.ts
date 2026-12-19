export const ANTIGRAVITY_PROVIDER = "antigravity";
/** Human label for the Antigravity provider in model menus and refusals. */
export const ANTIGRAVITY_LABEL = "Antigravity";

/** A retryable turn failure message, not an assistant reply or proof of native settlement. */
export const ANTIGRAVITY_TOOL_REQUEST_UNANSWERED = "Antigravity stopped without replying after requesting a tool Twig couldn’t approve. Ask it to use Twig’s tools, or paste the relevant text.";

/** Host-generated terminal errors for a particular historical native pose.
 * They are ordinary error snapshots, not learner answers or dismissals. */
export const ANTIGRAVITY_POSE_UNSYNCHRONIZED = "This Antigravity question or problem is saved, but its native continuation is not synchronized. It cannot be answered in this session.";
export const ANTIGRAVITY_POSE_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this session to check whether the saved question or problem can be resumed.";
export const antigravityPoseErrorId = (messageId: string) => `agy-unsynchronized-${messageId}`;

/** Side answers retain their text when native continuation is unavailable.
 * These host messages are not ordinary provider failures offering Retry. */
export const ANTIGRAVITY_SIDE_UNSYNCHRONIZED = "This Antigravity side answer is saved, but its native continuation is not synchronized. This thread cannot be continued with Antigravity.";
export const ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this side conversation to check whether it can be resumed.";
export function isAntigravitySideContinuationUnavailable(error: string | undefined): boolean {
	return error === ANTIGRAVITY_SIDE_UNSYNCHRONIZED || error === ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE;
}

/** Installation/version and ACP model-catalog probe status. */
export interface AntigravityStatus {
	state: "not-found" | "update-required" | "version-unchecked" | "not-signed-in" | "ready";
	version: string | null;
	minimumVersion: string;
	modelCount: number;
}

// 1.5.18 is the verified baseline supporting `agy acp --stdio --include-default-customizations=false`,
// loopback HTTP MCP servers, and `_meta.antigravity.systemPrompt.append`.
export const ANTIGRAVITY_MINIMUM_VERSION = "1.5.18";
