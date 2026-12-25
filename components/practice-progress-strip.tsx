"use client";

import { useMemo, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, RotateCcwIcon } from "@/components/icons";
import { foldPracticeLedger, type LhMessage, type TargetPracticeStatus } from "@/src/core";
import { StatusBadge } from "@/components/ui/status-badge";

const STATUS_BADGE: Record<TargetPracticeStatus, { label: string; color?: string }> = {
	solid: { label: "Solid", color: "var(--lh-success)" },
	shaky: { label: "Shaky", color: "var(--lh-warning)" },
	missed: { label: "Missed", color: "var(--lh-error)" },
	untested: { label: "Untested" },
};

const MODE_SHORT: Record<string, string> = {
	recall: "R",
	discrimination: "D",
	composition: "C",
};

/**
 * Slim clickable progress strip mounted beneath PracticeToolbar:
 * displays live problem/target/retest counts from `foldPracticeLedger`
 * and expands to show per-target mastery & modes tested.
 */
export function PracticeProgressStrip({ messages }: { messages: readonly LhMessage[] }) {
	const [open, setOpen] = useState(false);
	const ledger = useMemo(() => foldPracticeLedger(messages), [messages]);

	if (ledger.problemsAttempted === 0 && ledger.targets.length === 0 && ledger.topics.length === 0) return null;

	const rows = ledger.targets.length > 0 ? ledger.targets : ledger.topics;
	const touched = ledger.targets.filter((t) => t.attempts > 0).length;
	const parts: string[] = [
		`${ledger.problemsAttempted} ${ledger.problemsAttempted === 1 ? "problem" : "problems"}`,
	];
	if (ledger.targets.length > 0) {
		parts.push(`${touched}/${ledger.targets.length} targets touched`);
	} else {
		parts.push(`${ledger.problemsSolved} solved cleanly`);
	}
	if (ledger.retestQueue.length > 0) {
		parts.push(`${ledger.retestQueue.length} to retest`);
	}

	const expandable = rows.length > 0 || ledger.retestQueue.length > 0;

	return (
		<div data-testid="practice-progress-strip" className="border-b border-border/50 bg-background px-4">
			<div className="mx-auto w-full max-w-[46rem]">
				<button
					type="button"
					data-testid="practice-progress-toggle"
					aria-expanded={open}
					disabled={!expandable}
					onClick={() => setOpen((v) => !v)}
					className="flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 text-left font-ui text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:hover:text-muted-foreground"
				>
					{expandable &&
						(open ? <ChevronDownIcon className="size-3.5 shrink-0" /> : <ChevronRightIcon className="size-3.5 shrink-0" />)}
					<span className="tabular-nums">{parts.join(" · ")}</span>
				</button>
				{open && (
					<div data-testid="practice-progress-panel" className="mb-2 space-y-2 rounded-lg border bg-card p-3 text-xs">
						{rows.length > 0 && (
							<div className="space-y-1.5">
								{rows.map((t) => {
									const st = STATUS_BADGE[t.status];
									return (
										<div key={t.id} className="flex items-center gap-2">
											<StatusBadge text={st.label} color={st.color} />
											<span className="min-w-0 flex-1 truncate font-medium text-foreground">{t.name}</span>
											{t.modesTested.length > 0 && (
												<span className="font-mono text-xs text-muted-foreground">
													{t.modesTested.map((m) => MODE_SHORT[m] ?? m).join(" · ")}
												</span>
											)}
											{t.needsRetest && (
												<span className="inline-flex items-center gap-1 text-xs text-warning">
													<RotateCcwIcon className="size-3" /> retest
												</span>
											)}
										</div>
									);
								})}
							</div>
						)}
						{ledger.retestQueue.length > 0 && (
							<div className={rows.length > 0 ? "border-t border-border/60 pt-2 text-xs text-muted-foreground" : "text-xs text-muted-foreground"}>
								<span className="font-medium text-foreground">Queued for fresh-surface retest: </span>
								{ledger.retestQueue.map((r) => r.targetNames.join(", ") || r.topic || "untagged").join("; ")}
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
}
