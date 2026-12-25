"use client";

import { CheckSquareIcon, ShieldCheckIcon } from "@/components/icons";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
	PRACTICE_COACHING_LEVELS,
	PRACTICE_DEPTHS,
	PRACTICE_PRESENTATIONS,
	type PracticeCoachingLevel,
	type PracticeDepth,
	type PracticePresentation,
	type PracticeSessionMeta,
} from "@/src/core";
import { cn } from "@/lib/utils";

const COACHING_LABELS: Record<PracticeCoachingLevel, { label: string; title: string }> = {
	socratic: { label: "Socratic", title: "Strict tiny hints; never auto-ends on failure" },
	balanced: { label: "Balanced", title: "Escalates smoothly; offers reveal or step-down after 2–3 stuck tries" },
	direct: { label: "Direct", title: "Immediate correction and solution reveal after a miss" },
};

const DEPTH_LABELS: Record<PracticeDepth, { label: string; title: string }> = {
	recall: { label: "Quick", title: "Fast 1–2 decision-point recall and discrimination checks" },
	adaptive: { label: "Adaptive", title: "Warm-up, interleaving, and difficulty stepping" },
	deep: { label: "Deep", title: "Rich multi-step composition, derivations, and code challenges" },
};

const PRESENTATION_LABELS: Record<PracticePresentation, { label: string; title: string }> = {
	auto: { label: "Auto", title: "Vary between abstract theory and concrete applied framing" },
	theory: { label: "Theory", title: "Formal and conceptual problem framing" },
	applied: { label: "Applied", title: "Concrete scenarios, calculations, and debugging" },
};

function dialOptions<T extends string>(
	testIdPrefix: string,
	options: readonly T[],
	labels: Record<T, { label: string; title: string }>,
) {
	return options.map((opt) => ({
		value: opt,
		label: labels[opt].label,
		title: labels[opt].title,
		testId: `${testIdPrefix}-${opt}`,
	}));
}

/**
 * Compact Practice v2 session controls mounted below/inside the session header:
 * Coaching · Depth · Style · Verify toggle · Wrap up.
 */
export function PracticeToolbar({
	meta,
	onChange,
	onWrapUp,
	wrapUpDisabled,
	disabled,
}: {
	meta: PracticeSessionMeta;
	onChange: (patch: Partial<PracticeSessionMeta>) => void;
	onWrapUp: () => void;
	wrapUpDisabled?: boolean;
	disabled?: boolean;
}) {
	return (
		<div
			data-testid="practice-toolbar"
			className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-background px-4 py-1.5"
		>
			<div className="mx-auto flex w-full max-w-[46rem] flex-wrap items-center gap-2">
				<SegmentedControl
					size="sm"
					ariaLabel="Coaching level"
					options={dialOptions("practice-dial-coaching", PRACTICE_COACHING_LEVELS, COACHING_LABELS)}
					value={meta.coaching}
					disabled={disabled}
					onChange={(coaching) => onChange({ coaching })}
				/>
				<SegmentedControl
					size="sm"
					ariaLabel="Difficulty and depth"
					options={dialOptions("practice-dial-depth", PRACTICE_DEPTHS, DEPTH_LABELS)}
					value={meta.depth}
					disabled={disabled}
					onChange={(depth) => onChange({ depth })}
				/>
				<SegmentedControl
					size="sm"
					ariaLabel="Presentation style"
					options={dialOptions("practice-dial-style", PRACTICE_PRESENTATIONS, PRESENTATION_LABELS)}
					value={meta.presentation}
					disabled={disabled}
					onChange={(presentation) => onChange({ presentation })}
				/>
				<button
					type="button"
					data-testid="practice-dial-verify"
					aria-pressed={meta.verifySolutions}
					disabled={disabled}
					title="Sanity-check posed problems with your Cheap model before displaying them"
					onClick={() => onChange({ verifySolutions: !meta.verifySolutions })}
					className={cn(
						"flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 font-ui text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
						meta.verifySolutions
							? "border-primary/50 bg-primary/10 text-foreground"
							: "border-border/70 text-muted-foreground hover:text-foreground",
					)}
				>
					<ShieldCheckIcon className="size-3.5" aria-hidden />
					Verify
				</button>
				<button
					type="button"
					data-testid="practice-wrap-up"
					disabled={wrapUpDisabled}
					title={wrapUpDisabled ? "Conclude the active problem and wait for the turn to finish before wrapping up" : "Generate a session recap and remedial Teach recommendations"}
					onClick={onWrapUp}
					className="ml-auto flex cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-card px-2.5 py-0.5 font-ui text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
				>
					<CheckSquareIcon className="size-3.5 text-primary" aria-hidden />
					Wrap up
				</button>
			</div>
		</div>
	);
}

/** Compact initial dial selector shown on /chat/new?mode=practice above the draft composer. */
export function PracticeDraftDials({
	meta,
	onChange,
	disabled,
}: {
	meta: PracticeSessionMeta;
	onChange: (next: PracticeSessionMeta) => void;
	disabled?: boolean;
}) {
	return (
		<div
			data-testid="practice-draft-dials"
			className="pointer-events-auto mb-2 flex flex-wrap items-center gap-1.5"
		>
			<SegmentedControl
				size="sm"
				ariaLabel="Coaching level"
				options={dialOptions("practice-draft-coaching", PRACTICE_COACHING_LEVELS, COACHING_LABELS)}
				value={meta.coaching}
				disabled={disabled}
				onChange={(coaching) => onChange({ ...meta, coaching })}
			/>
			<SegmentedControl
				size="sm"
				ariaLabel="Difficulty and depth"
				options={dialOptions("practice-draft-depth", PRACTICE_DEPTHS, DEPTH_LABELS)}
				value={meta.depth}
				disabled={disabled}
				onChange={(depth) => onChange({ ...meta, depth })}
			/>
			<SegmentedControl
				size="sm"
				ariaLabel="Presentation style"
				options={dialOptions("practice-draft-style", PRACTICE_PRESENTATIONS, PRESENTATION_LABELS)}
				value={meta.presentation}
				disabled={disabled}
				onChange={(presentation) => onChange({ ...meta, presentation })}
			/>
			<button
				type="button"
				data-testid="practice-draft-verify"
				aria-pressed={meta.verifySolutions}
				disabled={disabled}
				title="Sanity-check posed problems with your Cheap model before displaying them"
				onClick={() => onChange({ ...meta, verifySolutions: !meta.verifySolutions })}
				className={cn(
					"flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 font-ui text-xs font-medium transition-colors disabled:opacity-50",
					meta.verifySolutions
						? "border-primary/50 bg-primary/10 text-foreground"
						: "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
				)}
			>
				<ShieldCheckIcon className="size-3.5" aria-hidden />
				Verify
			</button>
		</div>
	);
}
