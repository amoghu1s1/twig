"use client";

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { ChatActionsContext } from "@/components/chat";
import { useServerEventOptional } from "@/components/server-events";

/**
 * Persisted brightness-invert state for VisualOutputCard and DemoOutputCard.
 *
 * A newly delivered subagent steer can appear in the transcript mid-turn (over
 * SSE) before persistTurn writes it to disk. If the learner toggles contrast
 * immediately, POST /api/chats/:id/artifact-ui returns 400 until the turn
 * settles. Rather than snapping the display toggle back off, keep the learner's
 * choice active immediately and flush it once turn-settled / record-changed
 * lands the steer on disk.
 */
export function useArtifactInvert(messageId: string | undefined, initialInverted: boolean): {
	inverted: boolean;
	toggleInverted: (next: boolean) => void;
} {
	const actions = useContext(ChatActionsContext);
	const chatId = actions?.chatId;
	const [inverted, setInverted] = useState(initialInverted);
	const desiredRef = useRef<boolean | null>(null);
	const retryPendingRef = useRef(false);
	const inFlightRef = useRef(false);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		if (desiredRef.current === null) {
			setInverted(initialInverted);
		} else if (initialInverted === desiredRef.current && !retryPendingRef.current) {
			desiredRef.current = null;
		}
	}, [initialInverted]);

	const flushPersist = useCallback((target: boolean) => {
		if (!chatId || !messageId) return;
		inFlightRef.current = true;
		retryPendingRef.current = false;
		void fetch(`/api/chats/${encodeURIComponent(chatId)}/artifact-ui`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ input: { messageId, inverted: target } }),
		})
			.then((res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				if (!mountedRef.current) return;
				inFlightRef.current = false;
				if (desiredRef.current !== null && desiredRef.current !== target) {
					// Learner toggled again while this write was in flight: send the latest value.
					flushPersist(desiredRef.current);
				} else {
					desiredRef.current = null;
					retryPendingRef.current = false;
				}
			})
			.catch(() => {
				if (!mountedRef.current) return;
				inFlightRef.current = false;
				// Keep the learner's visual toggle active and retry once the steer lands on disk.
				if (desiredRef.current !== null) {
					retryPendingRef.current = true;
				}
			});
	}, [chatId, messageId]);

	const retryIfPending = useCallback((payload: { chatId: string }) => {
		if (payload.chatId !== chatId) return;
		if (retryPendingRef.current && !inFlightRef.current && desiredRef.current !== null) {
			flushPersist(desiredRef.current);
		}
	}, [chatId, flushPersist]);

	useServerEventOptional("turn-settled", retryIfPending);
	useServerEventOptional("record-changed", retryIfPending);

	const toggleInverted = useCallback((next: boolean) => {
		setInverted(next);
		if (!chatId || !messageId) return;
		desiredRef.current = next;
		retryPendingRef.current = false;
		if (!inFlightRef.current) {
			flushPersist(next);
		}
	}, [chatId, messageId, flushPersist]);

	return { inverted, toggleInverted };
}
