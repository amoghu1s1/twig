"use client";

import { useCallback, useRef } from "react";

export type QuoteInsertHandler = (quote: string) => void;
export type RegisterQuoteTarget = (handler: QuoteInsertHandler) => () => void;

export function formatBlockquoteInsertion(
	current: string,
	quote: string,
	opts?: { inline?: boolean },
): string {
	if (opts?.inline) {
		const normalized = quote.replace(/\s*\n+\s*/g, " ").trim();
		const prefix = current.trim() ? `${current.replace(/\s*$/, "")} ` : "";
		return `${prefix}> "${normalized}" `;
	}
	const prefix = current.trim() ? `${current.replace(/\s*$/, "")}\n\n` : "";
	return `${prefix}> ${quote.replace(/\n/g, "\n> ")}\n\n`;
}

/**
 * Coordinates selection-quoting between `SideSelectionAsk` and whichever input
 * currently owns the bottom dock (an active Practice dock thinking box or the
 * main session composer).
 */
export function useQuoteRouter(fallback: QuoteInsertHandler): {
	registerQuoteTarget: RegisterQuoteTarget;
	handleQuote: QuoteInsertHandler;
} {
	const activeTargetRef = useRef<QuoteInsertHandler | null>(null);
	const fallbackRef = useRef(fallback);
	fallbackRef.current = fallback;

	const registerQuoteTarget = useCallback<RegisterQuoteTarget>((handler) => {
		activeTargetRef.current = handler;
		return () => {
			if (activeTargetRef.current === handler) activeTargetRef.current = null;
		};
	}, []);

	const handleQuote = useCallback<QuoteInsertHandler>((quote) => {
		if (activeTargetRef.current) activeTargetRef.current(quote);
		else fallbackRef.current(quote);
	}, []);

	return { registerQuoteTarget, handleQuote };
}
