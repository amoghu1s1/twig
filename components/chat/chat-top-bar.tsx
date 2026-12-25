"use client";

import type { MutableRefObject, RefObject } from "react";
import { ArchiveIcon, BookOpenIcon, DumbbellIcon, WaypointsIcon } from "@/components/icons";
import { ChipButton } from "@/components/ui/chip-button";
import { TopBar } from "@/components/top-bar";
import { Hint } from "@/components/ui/hint";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { SessionOutlineChip, type SessionHeadingItem } from "@/components/session-outline";
import { useOptionalChatHighlights } from "@/components/highlights";
import { NotesChip } from "@/components/notes-panel";
import { CoverageRing } from "@/components/extraction-coverage";
import { PhaseChip } from "@/components/phase-divider";
import { PluginSessionTopBarActions } from "@/components/plugin-chrome";
import { PracticeToolbar } from "@/components/practice-toolbar";
import { PracticeProgressStrip } from "@/components/practice-progress-strip";
import { latestTree } from "@/components/plan-tree";
import type { useReadingsTray } from "@/components/readings/readings-tray";
import type {
	LhMessage,
	LhViewMessage,
	PersistedChatKind,
	Phase3,
	PluginActionContext,
	PracticeSessionMeta,
} from "@/src/core";

export function OutlineChipWithHighlights({
	messages,
	planTree,
	planJumpTargets,
	onJumpMessage,
	onJumpHeading,
	onJumpCard,
}: {
	messages: readonly LhViewMessage[];
	planTree: ReturnType<typeof latestTree>;
	planJumpTargets: ReadonlyMap<string, string>;
	onJumpMessage: (messageId: string) => void;
	onJumpHeading: (heading: SessionHeadingItem) => void;
	onJumpCard: (cardId: string) => void;
}) {
	const hl = useOptionalChatHighlights();
	return (
		<SessionOutlineChip
			messages={messages}
			planTree={planTree}
			planJumpTargets={planJumpTargets}
			highlights={hl?.highlights ?? []}
			onJumpMessage={onJumpMessage}
			onJumpHeading={onJumpHeading}
			onJumpCard={onJumpCard}
			onJumpHighlight={(h) => hl?.jumpToHighlight(h)}
		/>
	);
}

export function ChatTopBar({
	chatId,
	kind,
	messages,
	nativeMessages,
	renaming,
	setRenaming,
	titleText,
	titleDraft,
	setTitleDraft,
	titleInputRef,
	commitRename,
	readingsEnabled,
	readingsTray,
	planTree,
	planJumpTargets,
	onOpenPlan,
	onJumpMessage,
	onJumpHeading,
	onJumpCard,
	coverageTick,
	phases,
	actionContext,
	captureActionContext,
	refreshPluginActions,
	practiceMeta,
	onChangePracticeDial,
	onWrapUpPractice,
	wrapUpDisabled,
}: {
	chatId: string;
	kind: PersistedChatKind | undefined;
	messages: readonly LhViewMessage[];
	nativeMessages: readonly LhMessage[];
	renaming: boolean;
	setRenaming: (v: boolean) => void;
	titleText: string;
	titleDraft: string;
	setTitleDraft: (v: string) => void;
	titleInputRef: RefObject<HTMLInputElement | null>;
	commitRename: (draft: string) => Promise<void> | void;
	readingsEnabled: boolean;
	readingsTray: ReturnType<typeof useReadingsTray>;
	planTree: ReturnType<typeof latestTree>;
	planJumpTargets: ReadonlyMap<string, string>;
	onOpenPlan: () => void;
	onJumpMessage: (messageId: string) => void;
	onJumpHeading: (heading: SessionHeadingItem) => void;
	onJumpCard: (cardId: string) => void;
	coverageTick: number;
	phases: readonly Phase3[];
	actionContext: () => Extract<PluginActionContext, { placement: "top-bar"; surface: "session" }> | undefined;
	captureActionContext: () => PluginActionContext | undefined;
	refreshPluginActions: MutableRefObject<(() => void) | null>;
	practiceMeta: PracticeSessionMeta;
	onChangePracticeDial: (patch: Partial<PracticeSessionMeta>) => void;
	onWrapUpPractice: () => void;
	wrapUpDisabled: boolean;
}) {
	const controller = useOptionalInteractionLayers();
	return (
		<>
			<TopBar
				drag={!renaming}
				onMouseDown={(e) => {
					if (renaming && e.target !== titleInputRef.current) titleInputRef.current?.blur();
				}}
			>
				{renaming ? (
					<>
						<input
							ref={titleInputRef}
							value={titleDraft}
							onChange={(e) => setTitleDraft(e.target.value)}
							onKeyDown={(e) => {
								if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
								if (e.key === "Enter") void commitRename(titleDraft);
								else if (e.key === "Escape") {
									controller?.claimEscape(e);
									e.stopPropagation();
									setRenaming(false);
								}
							}}
							onBlur={() => void commitRename(titleDraft)}
							spellCheck={false}
							data-plugin-chrome-title
							aria-label="Session title"
							title="Rename this session"
							className="lh-no-drag min-w-[8ch] max-w-[70%] shrink-0 border-0 border-b border-border bg-transparent font-title text-3xl tracking-tight caret-current outline-none focus-visible:border-ring [field-sizing:content]"
						/>
						<div className="min-w-4 flex-1" aria-hidden="true" />
					</>
				) : (
					<>
						<Hint label="Rename session" action="rename-session" side="bottom">
							<button
								type="button"
								onClick={() => {
									setTitleDraft(titleText);
									setRenaming(true);
								}}
								data-plugin-chrome-title
								className="lh-no-drag -mx-1.5 min-w-4 shrink cursor-text truncate rounded-md px-1.5 text-left font-title text-3xl tracking-tight transition-colors hover:bg-accent"
							>
								{titleText}
							</button>
						</Hint>
						<div className="min-w-4 flex-1" aria-hidden="true" />
					</>
				)}
				{readingsEnabled && (
					<Hint label={readingsTray.open ? "Close readings" : "Readings: primers, deep dives, recaps"} side="bottom">
						<ChipButton
							data-testid="readings-chip"
							variant="quiet"
							size="sm"
							aria-pressed={readingsTray.open}
							onClick={(e) => {
								blurAfterPointerClick(e);
								if (readingsTray.open) readingsTray.setOpen(false);
								else readingsTray.seam.open();
							}}
							className="lh-no-drag"
						>
							<BookOpenIcon className="size-3.5 text-primary" aria-hidden />
							Readings
							{(readingsTray.readings?.length ?? 0) > 0 && (
								<span className="tabular-nums text-muted-foreground">{readingsTray.readings!.length}</span>
							)}
						</ChipButton>
					</Hint>
				)}
				{planTree && (
					<Hint label="Open the full plan" side="bottom">
						<ChipButton
							data-testid="plan-chip"
							variant="quiet"
							size="sm"
							onClick={(e) => {
								blurAfterPointerClick(e);
								onOpenPlan();
							}}
							className="lh-no-drag"
						>
							<WaypointsIcon className="size-3.5 text-primary" aria-hidden />
							Plan
						</ChipButton>
					</Hint>
				)}
				<OutlineChipWithHighlights
					messages={messages}
					planTree={planTree}
					planJumpTargets={planJumpTargets}
					onJumpMessage={onJumpMessage}
					onJumpHeading={onJumpHeading}
					onJumpCard={onJumpCard}
				/>
				<NotesChip />
				<span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-(--lh-border-subtle)" />
				{kind !== "practice" && kind !== "capstone" && (
					<CoverageRing chatId={chatId} refreshKey={coverageTick} />
				)}
				{kind === "practice" ? (
					<span
						data-testid="phase-chip"
						data-phase="practice"
						aria-hidden="true"
						className="pointer-events-none flex shrink-0 select-none items-center gap-1 text-xs font-medium text-muted-foreground"
					>
						<DumbbellIcon className="size-3" />
						Practice
					</span>
				) : kind === "capstone" ? (
					<span
						data-testid="phase-chip"
						data-phase="capstone"
						aria-hidden="true"
						className="pointer-events-none flex shrink-0 select-none items-center gap-1 text-xs font-medium text-muted-foreground"
					>
						<ArchiveIcon className="size-3" />
						Archived capstone
					</span>
				) : (
					<PhaseChip phase={phases.at(-1) ?? "probe"} />
				)}
				<PluginSessionTopBarActions
					readContext={actionContext}
					captureContext={captureActionContext}
					refreshRef={refreshPluginActions}
				/>
			</TopBar>
			{kind === "practice" && (
				<>
					<PracticeToolbar
						meta={practiceMeta}
						onChange={onChangePracticeDial}
						onWrapUp={onWrapUpPractice}
						wrapUpDisabled={wrapUpDisabled}
					/>
					<PracticeProgressStrip messages={nativeMessages} />
				</>
			)}
		</>
	);
}
