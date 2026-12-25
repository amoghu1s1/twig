"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRightIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { PracticeDockActionBar } from "@/components/practice-dock-actions";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { formatBlockquoteInsertion, type RegisterQuoteTarget } from "@/components/chat/use-quote-router";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { cn } from "@/lib/utils";
import {
	gradePracticeMatch,
	parsePracticeMatchPrompt,
	type PracticeThinkingAction,
} from "@/src/core";

export interface PracticeMatchDockProps {
	problemCallId: string;
	input: unknown;
	expanded: boolean;
	onExpand: () => void;
	onSubmitStructured: (submission: {
		format: "match";
		payload: Record<string, unknown>;
		passed: boolean;
		thinking?: string;
		summaryText: string;
	}) => void;
	onAction: (action: Exclude<PracticeThinkingAction, "submit">, text: string) => void;
	onEscape?: () => void;
	compactionRunning?: boolean;
	disabled?: boolean;
	registerQuoteTarget?: RegisterQuoteTarget;
}

/**
 * Interactive classification / pair-matching dock for `practice_match`.
 * Grades instantaneously via `gradePracticeMatch`, surfacing per-item pass/miss
 * states immediately and keeping mappings editable after a miss.
 */
export function PracticeMatchDock({
	input,
	expanded,
	onExpand,
	onSubmitStructured,
	onAction,
	onEscape,
	compactionRunning = false,
	disabled = false,
	registerQuoteTarget,
}: PracticeMatchDockProps) {
	const parsed = useMemo(() => parsePracticeMatchPrompt(input), [input]);
	const controller = useOptionalInteractionLayers();
	const [mapping, setMapping] = useState<Record<string, string>>({});
	const [thinking, setThinking] = useState("");
	const [lastMissScore, setLastMissScore] = useState<{ right: number; total: number } | null>(null);
	const thinkingRef = useRef(thinking);
	thinkingRef.current = thinking;

	useDictationTarget(
		useCallback((t: string) => {
			const next = joinDictation(thinkingRef.current, t);
			thinkingRef.current = next;
			setThinking(next);
		}, []),
		true,
	);
	const thinkingInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!registerQuoteTarget) return;
		return registerQuoteTarget((quote) => {
			onExpand();
			const next = formatBlockquoteInsertion(thinkingRef.current, quote, { inline: true });
			thinkingRef.current = next;
			setThinking(next);
			window.requestAnimationFrame(() => thinkingInputRef.current?.focus());
		});
	}, [registerQuoteTarget, onExpand]);

	if (!parsed) return null;

	const isDisabled = disabled || compactionRunning;
	const allMatched = parsed.items.every((it) => Boolean(mapping[it.id]));

	const assign = (itemId: string, catId: string) => {
		setMapping((prev) => ({ ...prev, [itemId]: catId }));
		setLastMissScore(null);
	};

	const submit = () => {
		if (!allMatched || isDisabled) return;
		const localGrade =
			parsed.correctMapping !== undefined
				? gradePracticeMatch({ items: parsed.items, correctMapping: parsed.correctMapping }, mapping)
				: null;
		const catLabelById = new Map(parsed.categories.map((c) => [c.id, c.label]));
		const lines = parsed.items.map((it) => {
			const catLabel = catLabelById.get(mapping[it.id] ?? "") ?? mapping[it.id] ?? "—";
			return `${it.prompt} → ${catLabel}`;
		});
		const summaryText = localGrade
			? `${localGrade.score.right}/${localGrade.score.total} matched\n${lines.join("\n")}`
			: lines.join("\n");
		const note = thinkingRef.current.trim();
		setLastMissScore(localGrade && !localGrade.correct ? localGrade.score : null);
		onSubmitStructured({
			format: "match",
			payload: {
				mapping,
			},
			passed: localGrade ? localGrade.correct : false,
			...(note ? { thinking: note } : {}),
			summaryText,
		});
		setThinking("");
	};

	const handleDockAction = (action: Exclude<PracticeThinkingAction, "submit">) => {
		if (isDisabled) return;
		const note = thinkingRef.current.trim();
		if (action === "ask" && !note) {
			thinkingInputRef.current?.focus();
			return;
		}
		onAction(action, note);
		if (action !== "hint") setThinking("");
	};

	return (
		<div data-testid="practice-match-dock">
			{!expanded && (
				<button
					type="button"
					data-testid="practice-dock-collapsed"
					onClick={onExpand}
					className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/50"
				>
					<span className="font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Classify &amp; Match
					</span>
					<span className="min-w-0 flex-1 truncate text-sm text-foreground">{parsed.statement}</span>
					<ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
				</button>
			)}
			<div hidden={!expanded} className="space-y-3 p-2">
				<div data-session-find-root="" className="max-h-[var(--dock-max-h,50dvh)] space-y-2.5 overflow-y-auto px-2 pt-2">
					<div className="font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Classify &amp; Match
					</div>
					<div className="lh-prose text-sm">
						<ToolContentResponse>{parsed.statement}</ToolContentResponse>
					</div>
					<div className="space-y-2">
						{parsed.items.map((item) => {
							const chosen = mapping[item.id];
							return (
								<div
									key={item.id}
									data-testid={`practice-match-item-${item.id}`}
									className="space-y-1.5 rounded-lg border border-border/70 bg-background/50 px-3 py-2"
								>
									<div className="text-sm text-foreground">
										<ToolContentResponse>{item.prompt}</ToolContentResponse>
									</div>
									<div className="flex flex-wrap gap-1.5">
										{parsed.categories.map((cat) => {
											const active = chosen === cat.id;
											return (
												<button
													key={cat.id}
													type="button"
													data-testid={`practice-match-pick-${item.id}-${cat.id}`}
													aria-pressed={active}
													disabled={isDisabled}
													onClick={() => assign(item.id, cat.id)}
													className={cn(
														"cursor-pointer rounded-md border px-2 py-1 text-xs font-medium transition-colors",
														active
															? "border-primary bg-primary text-primary-foreground"
															: "border-border/70 bg-background text-muted-foreground hover:border-border hover:text-foreground",
													)}
												>
													{cat.label}
												</button>
											);
										})}
									</div>
								</div>
							);
						})}
					</div>
					{lastMissScore && (
						<p data-testid="practice-match-miss" role="status" className="text-xs text-error">
							{lastMissScore.right} of {lastMissScore.total} matched — review and try again
						</p>
					)}
				</div>

				<div className="rounded-xl border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50">
					<input
						ref={thinkingInputRef}
						type="text"
						data-testid="practice-match-thinking"
						value={thinking}
						onChange={(e) => setThinking(e.target.value)}
						onKeyDown={(e) => {
							if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
							if (e.key === "Escape" && onEscape) {
								e.preventDefault();
								e.stopPropagation();
								onEscape();
								return;
							}
							if (e.key === "Enter" && !e.shiftKey) {
								e.preventDefault();
								submit();
							}
						}}
						placeholder="Why? (optional)"
						className="w-full bg-transparent px-2.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
					/>
					<PracticeDockActionBar
						disabled={isDisabled}
						onAction={handleDockAction}
						submitButton={
							<Button
								type="button"
								data-testid="practice-send"
								disabled={!allMatched || isDisabled}
								onClick={submit}
								className="h-9 rounded-md px-3.5 text-sm font-medium"
							>
								Check matches
							</Button>
						}
					/>
				</div>
			</div>
		</div>
	);
}
