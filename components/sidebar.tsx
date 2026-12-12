"use client";

import { useId, createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { HostDialog } from "@/components/host-dialog";
import { DeleteSessionDialog } from "@/components/delete-session-dialog";
import dynamic from "next/dynamic";
import {
	SESSION_TAGS_CHANGED_EVENT,
	SESSION_TAGS_KEY,
	addSessionTag,
	allSessionTags,
	deleteSessionTags,
	loadSessionTags,
	normalizeTag,
	removeSessionTag,
	saveSessionTags,
	type SessionTagsMap,
} from "@/components/session-tags";
import type { AppearanceMode, ChatDeleteMode } from "@/src/core";
import { ArchiveIcon, BookOpenIcon, CircleXIcon, DumbbellIcon, FlaskConicalIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PinIcon, PlusIcon, SearchIcon, SettingsIcon, TagIcon, XIcon } from "lucide-react";
import { ActivitySection, toBlobs, useActivity } from "@/components/activity-dock";
import { CoverageMenuBlock } from "@/components/extraction-coverage";
import { LhMark } from "@/components/lh-mark";
import { ReviewNavRow } from "@/components/review-nav-row";
import { BrailleSpinner } from "@/components/braille-spinner";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { ScratchpadHost } from "@/components/scratchpad/scratchpad-host";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { fuzzyScore } from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { getSwrJson, invalidateSwr } from "@/components/swr-cache";
import type { ChatListItem } from "@/src/core";
import { kbdEventForAction } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { PluginWidgets } from "@/components/plugins";
import { PluginSidebarActions } from "@/components/plugin-chrome";
import { HostContentRootContext, HostRouteLifetimeProvider } from "@/components/host-content-root";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { InteractionLayersProvider, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";

/**
 * Toggleable sidebar — NOT a modal drawer: no backdrop, no focus theft. It
 * sits inline next to the content and can stay open while working in a
 * session. Open state persists across pages (provider lives in the root
 * layout) and across reloads (localStorage).
 */

const STORAGE_KEY = "lh:sidebar-open";

/*
 * Narrow-window behavior (owner, 2026-09-17): below SIDEBAR_AUTOCLOSE the
 * sidebar would squeeze the page below the 640px window floor (the two
 * numbers compose: 640 + 288 sidebar = 928), so it auto-closes — and
 * auto-RESTORES when the window widens again (owner choice: the sidebar
 * pops back, not a manual re-open). The whole behavior is one expression:
 * rendered = pref && !narrow, where pref is the persisted user choice.
 * Manual closes persist and stay closed; auto-close does not touch the
 * preference. Opening the sidebar while narrow asks the Electron shell to
 * widen the window to the threshold (window.lh.expandWindow, IPC in
 * electron/main.cjs) — the resize listener flips `narrow` and the sidebar
 * appears. In the plain browser there is no window to widen and no
 * suppression — a narrow tab opens the sidebar if the user says so.
 *
 * Mirrors SIDEBAR_AUTOCLOSE in electron/main.cjs — keep in sync.
 */
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge } from "@/src/core";
import type { UpdateState } from "@/components/settings/update-settings.tsx";
import { FilePathDropZone } from "@/components/file-path-drop-zone";
const SIDEBAR_AUTOCLOSE = 928;

// Module scope, guarded for SSR (the server has no navigator).
const IS_ELECTRON = typeof navigator !== "undefined" && navigator.userAgent.includes("Electron");

/** Wave 4 Part 7.3: the palette chunk loads on first Mod+P, not at shell
 *  mount. `next/dynamic` must be called at module top level (Next lazy-loading
 *  guide). No `ssr: false` needed: the gate below renders it only after a
 *  client-side event, so it is never server-rendered either way. */
const LazyCommandPalette = dynamic(
	() => import("@/components/command-palette").then((mod) => mod.CommandPalette),
);

/** Tiny gate in place of the always-mounted palette: it replicates the
 *  palette's own trigger — `CommandPalette` toggles on
 *  `kbdEventForAction("command-palette")` (`lh:kbd-command-palette`, dispatched
 *  by KeyboardShortcuts on Mod+P) — but only until the lazy chunk mounts it.
 *  The first event mounts the palette with `initialOpen` forwarded; further
 *  events while the chunk loads keep flipping that prop, and once mounted the
 *  palette's own listener owns every toggle (`initialOpen` is read only on
 *  mount, so the gate's later flips are inert). */
function CommandPaletteGate() {
	const [started, setStarted] = useState(false);
	const [initialOpen, setInitialOpen] = useState(false);
	useEffect(() => {
		const onToggle = () => {
			setStarted(true);
			setInitialOpen((prev) => !prev);
		};
		const eventName = kbdEventForAction("command-palette");
		window.addEventListener(eventName, onToggle);
		return () => window.removeEventListener(eventName, onToggle);
	}, []);
	if (!started) return null;
	return <LazyCommandPalette initialOpen={initialOpen} />;
}

declare global {
	interface Window {
		/** Preload bridge (electron/preload.cjs) — Electron only, absent in the browser. */
		lh?: {
			/** Read-only host OS; determines the native-control gutter. */
			platform?: string;
			/** Resolve an OS-backed File without copying/uploading its contents. */
			getPathForFile?: (file: File) => string;
			/** Choose one original directory path, without reading its contents. */
			chooseAttachmentFolder?: () => Promise<string | null>;
			/** External Next desktop-dev uses the server's web connections. */
			subscriptionTransport?: "desktop" | "web";
			openSubscriptionBrowser?: (action: string) => Promise<void>;
			chatgpt?: ChatGPTControlBridge;
			subscriptions?: NativeSubscriptionControlBridge;
			expandWindow: () => void;
			/** Native chrome follows the appearance (light/system wave): main
			 *  sets themeSource and repaints the window background / overlay. */
			setAppearance?: (a: { mode: AppearanceMode; background: string | null }) => void;
			/** The zoom truth (owner round 7): subscribes to "lh:zoom" pushes; returns unsubscribe. */
			onZoom?: (cb: (factor: number) => void) => () => void;
			getZoom?: () => Promise<number>;
			/** Observational update events and a snapshot for late subscribers. */
			onUpdateStatus?: (cb: (status: UpdateState) => void) => () => void;
			getUpdateState?: () => Promise<UpdateState>;
			/** Explicit manual check also downloads and stages available updates. */
			checkForUpdates?: () => Promise<void>;
			installUpdate?: () => void;
			onOpenSettings?: (cb: (section: string) => void) => () => void;
		};
	}
}

const SidebarContext = createContext<{ open: boolean; toggle: () => void }>({
	open: false,
	toggle: () => {},
});

export function useSidebar() {
	return useContext(SidebarContext);
}

export function SidebarProvider({ children }: { children: React.ReactNode }) {
	useEffect(() => {
		const bridge = window.lh?.chatgpt;
		if (!bridge) return;
		const off = bridge.onChange(() => notifySettingsSaved("keys"));
		notifySettingsSaved("keys"); // cover changes missed before this root-lifetime subscription
		return off;
	}, []);
	// Start closed so server and client first-render agree (no hydration
	// mismatch); the stored value is applied after mount.
	const [open, setOpen] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		// Electron shell detection (merged chrome, 2026-09-17): keys the
		// .lh-electron CSS (app/globals.css) that turns the header bands
		// into the window's drag surface. Post-mount only — server HTML
		// and first client render must agree (no hydration mismatch),
		// and in the plain browser the class never appears.
		if (IS_ELECTRON) {
			document.documentElement.classList.add("lh-electron");
			document.documentElement.dataset.lhPlatform = window.lh?.platform ?? "";
		}

		// THE ZOOM TRUTH (owner round 7, 2026-10-05): ⌘±/⌘0 zoom the UI
		// (Electron zoomFactor) while the native traffic lights stay
		// physical-fixed — the CSS gutter lengths divide by this factor so
		// their RENDERED size never moves. getZoom covers the first-paint
		// race; every later change arrives as an lh:zoom push.
		const setZoomVar = (factor: number) =>
			document.documentElement.style.setProperty("--lh-zoom", String(factor));
		const off = window.lh?.onZoom?.(setZoomVar);
		void window.lh?.getZoom?.().then(setZoomVar);

		const stored = localStorage.getItem(STORAGE_KEY);
		// Default: open (first run introduces the sidebar).
		setOpen(stored === null ? true : stored === "1");
		setMounted(true);
		return () => off?.();
	}, []);

	// Narrow-window auto-close/auto-restore (see SIDEBAR_AUTOCLOSE note):
	// fires only on actual resizes — a boolean compare, no layout work.
	// Both this and the mount effect land before the first paint, so a
	// narrow window never flashes the open sidebar on load.
	useEffect(() => {
		if (!IS_ELECTRON) return; // plain-browser tabs open freely
		const onResize = () => setNarrow(window.innerWidth < SIDEBAR_AUTOCLOSE);
		onResize();
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	const toggle = useCallback(() => {
		// Opening while narrow (auto-closed, or the user's own closed-at-
		// narrow): ask the shell to widen to the threshold — the resize
		// listener flips `narrow` and the sidebar appears. The preference
		// persists like any other open, so a restart at a narrow width
		// still auto-restores when widened.
		if (narrow && !open) {
			localStorage.setItem(STORAGE_KEY, "0");
			setOpen(true);
			window.lh?.expandWindow();
			return;
		}
		setOpen((v) => {
			localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
			return !v;
		});
	}, [narrow, open]);

	// ⌘B: the global shortcut dispatches kbdEventForAction("toggle-sidebar")
	// and the context answers on exactly that name — the shared spelling
	// is the fix for the interlude bug (the listener sat on the pre-
	// convention name "lh:toggle-sidebar" while the dispatcher sent
	// "lh:kbd-toggle-sidebar", so ⌘B silently did nothing; owner
	// 2026-09-25).
	useEffect(() => {
		const event = kbdEventForAction("toggle-sidebar");
		const onToggle = () => toggle();
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle]);

	return (
		<SidebarContext.Provider value={{ open: open && !narrow, toggle }}>
			{/* transitions gated on mount: no slide-in flash on page load */}
			<div className={cn("flex h-dvh", mounted && "[&_.sidebar-motion]:transition-[width,margin,opacity]")}>{children}</div>
		</SidebarContext.Provider>
	);
}

/** Hamburger for page headers — only visible when the sidebar is closed.
 *
 *  Owner, round 6c: the toggle is ALWAYS MOUNTED, owning a slot whose
 *  width+margin animate in LOCKSTEP with the sidebar's own width
 *  transition (same duration-200, same easing, both gated on mount) —
 *  before, it mounted/unmounted in one frame, so its 48px footprint
 *  (button + gap) popped and dragged the title and chips sideways while
 *  the sidebar was still mid-slide. When open the slot is exactly zero
 *  (w-0 -mr-3: width 0, the negative margin cancels the header's gap-3),
 *  so resting layouts are pixel-identical to the old conditional render.
 *  The icon fades with the slot and is clipped by it as it collapses —
 *  no popping in either direction. */
export function SidebarToggle() {
	const { open, toggle } = useSidebar();
	const { feed } = useActivity();
	const activeCount = useMemo(() => toBlobs(feed).length, [feed]);
	return (
		<span
			className={cn(
				"sidebar-motion lh-no-drag relative inline-flex h-9 shrink-0 items-center gap-1.5 overflow-hidden duration-200",
				open ? "w-0 -mr-3" : activeCount > 0 ? "w-auto mr-0 lh-closed-toggle" : "w-9 mr-0 lh-closed-toggle",
			)}
		>
			<Hint label="Open sidebar" action="toggle-sidebar">
			<Button
				variant="ghost"
				size="icon"
				aria-label="Open sidebar"
				aria-hidden={open}
				tabIndex={open ? -1 : 0}
				onClick={toggle}
				className={cn("sidebar-motion shrink-0 duration-200", open ? "pointer-events-none opacity-0" : "opacity-100")}
			>
				{/* Owner, round 6: size-4, SAME as the close glyph — the toggle
				    must not grow when the sidebar is closed (it did: size-5 here).
				    The small look is the standard, both directions. */}
				<PanelLeftOpenIcon className="size-4" />
			</Button>
			</Hint>
			{!open && activeCount > 0 && (
				<button
					type="button"
					data-testid="closed-sidebar-activity"
					onClick={toggle}
					aria-label={`${activeCount} background ${activeCount === 1 ? "process" : "processes"} running — open sidebar`}
					title={`${activeCount} background ${activeCount === 1 ? "process" : "processes"} running — click to open sidebar`}
					className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border/80 bg-card/70 px-2 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<BrailleSpinner />
					<span className="tabular-nums">{activeCount}</span>
				</button>
			)}
		</span>
	);
}

/**
 * The row's status indicator (owner, minimal-color round): the braille
 * spinner, ONLY while a teach turn is in flight — monochrome motion, the
 * terminal's own glyph, existing exactly as long as the work does and
 * vanishing the moment it ends. Every other state renders NOTHING:
 * phases only advance (all sessions end in Teaching — phase-as-signal was
 * decoration, now retired app-wide), and question-pending is the dominant
 * RESTING state of real sessions — a resting state has no scan value, so
 * the meta line's "Waiting for input" text carries it. Idle is the
 * absence of a signal, by design.
 */
function SessionStatus({ busy }: { busy: boolean }) {
	if (!busy) return null;
	return <BrailleSpinner />;
}

/** Compact "how long ago": "just now", "5m ago", "3h ago", "2d ago",
 *  then a plain date. How long a session has been WAITING matters more
 *  than an absolute timestamp. Beyond a week the date renders ISO
 *  (YYYY-MM-DD, zero-padded) — the international standard: unambiguous
 *  in any locale and it sorts (owner, typography round 5; the old
 *  M/D/YYYY was the US convention. A user-locale setting can come later
 *  — trivial, a format function swap). Pure — exported for tests. */
export function timeAgo(iso: string, now = new Date()): string {
	const ms = now.getTime() - new Date(iso).getTime();
	if (ms < 60_000) return "just now";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m ago`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d ago`;
	const date = new Date(iso);
	const mm = String(date.getMonth() + 1).padStart(2, "0");
	const dd = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${mm}-${dd}`;
}

/** The row's second line: the state when a state exists (waiting/working),
 *  otherwise just how long ago. The message count is DROPPED (owner,
 *  typography round 5): it informed no decision — clutter. messageCount
 *  still rides the API payload, so this is a one-line flip back if it's
 *  ever wanted. */
function sessionMeta(chat: ChatListItem): string {
	if (chat.compacting) return `Compacting context · ${timeAgo(chat.updatedAt)}`;
	if (chat.pendingQuestion) return `Waiting for input · ${timeAgo(chat.updatedAt)}`;
	if ((chat.kind ?? "teach") === "practice" && chat.pendingProblem) {
		return `Problem waiting · ${timeAgo(chat.updatedAt)}`;
	}
	if (chat.busy) return "Working…";
	return timeAgo(chat.updatedAt);
}

/**
 * One session row: the status spinner (only while working), then title +
 * state-aware meta. Exported for render tests — pure function of the
 * list item.
 */
export const SessionRow = memo(function SessionRow({
	chat,
	active,
	pinned = false,
	tags,
	onOpen,
	kbdSelected = false,
	onContextMenu,
}: {
	chat: ChatListItem;
	active: boolean;
	pinned?: boolean;
	tags?: readonly string[];
	onOpen: (id: string) => void;
	/** Keyboard-cycle highlight (shortcut wave A: Alt+↑/↓ + Alt+Enter) —
	 *  visually distinct from the active session, which stays filled. */
	kbdSelected?: boolean;
	/** Right-click opens the context menu (wave 6: Rename / Delete). */
	onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>, chat: ChatListItem) => void;
}) {
	return (
		<button
			type="button"
			onClick={() => onOpen(chat.id)}
			onContextMenu={onContextMenu ? (e) => onContextMenu(e, chat) : undefined}
			data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
			className={cn(
				"relative mb-0.5 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent",
				active && "bg-accent",
				kbdSelected && !active && "bg-accent/60 ring-1 ring-border",
			)}
		>
			<SessionStatus busy={chat.busy || chat.compacting} />
			<span className="min-w-0 flex-1">
				{/* Titles are the learner's/teacher's WORDS — Source Sans 3, the
				    same voice the words were typed in (every input is lh-prose);
				    the meta line below stays JetBrains Mono (machine data). One
				    rule, finally applied to the picker too (owner, typography
				    round): mono = chrome, Source Sans = human words. */}
				<span className="block truncate font-prose text-(length:--lh-prose-size)">{chat.title}</span>
				<span
					className={cn(
						"block text-xs",
						chat.pendingQuestion || ((chat.kind ?? "teach") === "practice" && chat.pendingProblem) || chat.busy || chat.compacting
							? "text-foreground/80"
							: "text-muted-foreground",
					)}
				>
					{sessionMeta(chat)}
				</span>
				{tags && tags.length > 0 && (
					<span data-testid="session-row-tags" className="mt-1 flex flex-wrap items-center gap-1">
						{tags.slice(0, 2).map((tag) => (
							<span
								key={tag}
								data-testid="session-row-tag"
								className="inline-block max-w-[8.5rem] truncate rounded-sm border border-border/60 bg-background/60 px-1.5 py-px text-[10px] leading-tight text-muted-foreground"
							>
								{tag}
							</span>
						))}
						{tags.length > 2 && (
							<span
								data-testid="session-row-tag-overflow"
								className="inline-block rounded-sm px-1 py-px text-[10px] leading-tight text-muted-foreground/80 tabular-nums"
							>
								+{tags.length - 2}
							</span>
						)}
					</span>
				)}
			</span>
			{/* The dumbbell rides the FAR RIGHT (owner round 6, 2026-10-05) —
			    was left of the name; right-aligned keeps the titles flush with
			    the teaching rows and reads cleaner. */}
			{pinned && <PinIcon className="size-3 shrink-0 text-muted-foreground/70" aria-label="Pinned session" />}
			{(chat.kind ?? "teach") === "practice" && (
				<DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-label="Practice session" />
			)}
			{chat.kind === "lab" && (
				<FlaskConicalIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-label="Lab session" />
			)}
			{chat.kind === "capstone" && (
				<ArchiveIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-label="Archived capstone session" />
			)}
		</button>
	);
});

/** The inline-rename row (wave 6): same geometry as SessionRow, but the
 *  title line becomes a text input — select-all on entry (the click means
 *  "replace", the header rename's rule), Enter/blur commits, Esc discards.
 *  The meta line stays so the row never changes height mid-edit. */
export function RenameRow({ chat, onCommit, onCancel }: { chat: ChatListItem; onCommit: (next: string) => void; onCancel: () => void }) {
	const [draft, setDraft] = useState(chat.title);
	const interactions = useOptionalInteractionLayers();
	const inputRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);
	return (
		<div
			data-testid="session-rename-row"
			className="relative mb-0.5 flex w-full items-center rounded-lg bg-accent px-3 py-2"
		>
			{/* NOTHING MOVES (owner, polish round): an idle row renders no
			    status spacer (SessionStatus is null when not busy), so the
			    title starts at the row's own px-3 — 12px in. The old rename
			    row always carried a 14px spacer + gap + the input's border
			    and padding, landing the text ~41px in (and the meta with
			    it). The input here is borderless and padding-free at the
			    exact title x; the underline is the only editing cue. */}
			<span className="flex min-w-0 w-full flex-col">
				<input
					ref={inputRef}
					value={draft}
					spellCheck={false}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={() => onCommit(draft)}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.blur();
						if (e.key === "Escape") {
							if (interactions && !interactions.isElementEligible(e.currentTarget)) return;
							interactions?.claimEscape(e);
							e.stopPropagation(); // discard, not also the sidebar/chat chains
							onCancel();
						}
					}}
					aria-label="Rename session"
					data-testid="session-rename-input"
					className="lh-input w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-foreground outline-none"
				/>
				<span className="block truncate text-xs text-muted-foreground">{sessionMeta(chat)}</span>
			</span>
		</div>
	);
}

/** Modal tag editor for assigning/removing subject & course tags on one session. */
export function SessionTagsDialog({
	chat,
	tags,
	availableTags,
	onAddTag,
	onRemoveTag,
	onClose,
}: {
	chat: Pick<ChatListItem, "id" | "title"> | null;
	tags: readonly string[];
	availableTags: readonly string[];
	onAddTag: (chatId: string, tag: string) => void;
	onRemoveTag: (chatId: string, tag: string) => void;
	onClose: () => void;
}) {
	const headingId = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	const [draft, setDraft] = useState("");

	useEffect(() => {
		setDraft("");
	}, [chat?.id]);

	if (!chat) return null;

	const assignedLower = new Set(tags.map((t) => t.toLowerCase()));
	const submitDraft = () => {
		const norm = normalizeTag(draft);
		if (!norm) {
			onClose();
			return;
		}
		const canonical = availableTags.find((t) => t.toLowerCase() === norm.toLowerCase()) ?? norm;
		onAddTag(chat.id, canonical);
		setDraft("");
	};

	return (
		<HostDialog
			open
			onClose={() => {
				onClose();
				return "closed";
			}}
			initialFocusRef={inputRef}
			aria-labelledby={headingId}
			backdropProps={{
				"data-testid": "session-tags-backdrop",
				className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80 px-4",
			}}
			frame={
				<div
					data-testid="session-tags-dialog"
					className="w-full max-w-sm rounded-xl border bg-card p-4 text-xs shadow-2xl"
					onClick={(e) => e.stopPropagation()}
				/>
			}
		>
			<div className="mb-3 flex items-start justify-between gap-2">
				<div className="min-w-0">
					<div id={headingId} role="heading" aria-level={2} className="flex items-center gap-1.5 text-sm font-medium text-card-foreground">
						<TagIcon className="size-3.5 text-muted-foreground" />
						Subjects / tags
					</div>
					<div className="mt-0.5 truncate font-prose text-xs text-muted-foreground">{chat.title}</div>
				</div>
				<button
					type="button"
					onClick={onClose}
					aria-label="Close subjects dialog"
					className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon className="size-3.5" />
				</button>
			</div>

			<form
				onSubmit={(e) => {
					e.preventDefault();
					submitDraft();
				}}
				className="flex items-center gap-1.5"
			>
				<Input
					ref={inputRef}
					type="text"
					data-testid="tag-editor-input"
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							submitDraft();
						}
					}}
					placeholder="Add subject or tag…"
					aria-label="Add subject or tag"
					className="h-8 flex-1 text-xs"
				/>
				<Button type="submit" size="sm" variant="secondary" data-testid="tag-editor-add" className="h-8 px-2.5 text-xs">
					Add
				</Button>
			</form>

			{tags.length > 0 && (
				<div className="mt-3">
					<div className="mb-1.5 text-[10px] uppercase tracking-widest text-muted-foreground/70">Assigned</div>
					<div className="flex flex-wrap gap-1.5">
						{tags.map((tag) => (
							<span
								key={tag}
								data-testid="tag-editor-assigned"
								className="inline-flex items-center gap-1 rounded-md border border-border bg-accent/60 px-2 py-0.5 text-xs text-foreground"
							>
								<span className="max-w-[12rem] truncate">{tag}</span>
								<button
									type="button"
									data-testid="tag-editor-remove"
									data-tag={tag}
									aria-label={`Remove ${tag}`}
									onClick={() => onRemoveTag(chat.id, tag)}
									className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
								>
									<XIcon className="size-3" />
								</button>
							</span>
						))}
					</div>
				</div>
			)}

			{availableTags.length > 0 && (
				<div className="mt-3">
					<div className="mb-1.5 text-[10px] uppercase tracking-widest text-muted-foreground/70">Existing subjects</div>
					<div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
						{availableTags.map((tag) => {
							const assigned = assignedLower.has(tag.toLowerCase());
							return (
								<button
									key={tag}
									type="button"
									data-testid="tag-editor-toggle"
									data-tag={tag}
									aria-pressed={assigned}
									onClick={() => (assigned ? onRemoveTag(chat.id, tag) : onAddTag(chat.id, tag))}
									className={cn(
										"rounded-md border px-2 py-0.5 text-xs transition-colors",
										assigned
											? "border-foreground/40 bg-accent text-foreground"
											: "border-border/70 bg-background/60 text-muted-foreground hover:bg-accent hover:text-foreground",
									)}
								>
									{tag}
								</button>
							);
						})}
					</div>
				</div>
			)}

			<div className="mt-4 flex justify-end">
				<Button type="button" size="sm" variant="ghost" data-testid="tag-editor-done" onClick={onClose} className="h-7 px-2.5 text-xs">
					Done
				</Button>
			</div>
		</HostDialog>
	);
}

/** The four-way kind filter:
 *  Teaching / Practice / Lab / All — a client-side filter over the
 *  same snapshot, persisted in localStorage, defaulting to All. */
export type SessionKindFilter = "teach" | "all" | "practice" | "lab";
const KIND_FILTER_KEY = "lh:session-kind-filter";
const PINNED_SESSIONS_KEY = "lh:pinned-sessions";

export function SessionsSidebar() {
	const interactions = useInteractionLayers();
	const { open, toggle } = useSidebar();
	const [chats, setChats] = useState<ChatListItem[] | null>(null);
	/* Lowercased-title haystack per chat id, built once per fetch in
	   refresh() (and patched on lh:chat-renamed) so per-keystroke scoring
	   never re-lowercases 522 titles. fuzzyScore lowercases its fields
	   internally anyway, so scoring against the pre-lowered title is
	   identical — it just skips the repeated allocation. */
	const [titleHaystackById, setTitleHaystackById] = useState<Map<string, string>>(() => new Map());
	const [query, setQuery] = useState("");
	const [kindFilter, setKindFilter] = useState<SessionKindFilter>("all");
	const [selectedTag, setSelectedTag] = useState<string | null>(null);
	const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => new Set());
	const [sessionTags, setSessionTags] = useState<SessionTagsMap>({});
	const sessionTagsRef = useRef<SessionTagsMap>(sessionTags);
	sessionTagsRef.current = sessionTags;
	useEffect(() => {
		const stored = window.localStorage.getItem(KIND_FILTER_KEY);
		if (stored === "teach" || stored === "all" || stored === "practice" || stored === "lab") setKindFilter(stored);
		try {
			const rawPins = window.localStorage.getItem(PINNED_SESSIONS_KEY);
			const parsed: unknown = rawPins ? JSON.parse(rawPins) : [];
			if (Array.isArray(parsed)) setPinnedIds(new Set(parsed.filter((x): x is string => typeof x === "string")));
		} catch {
			// Ignore malformed storage.
		}
		setSessionTags(loadSessionTags());
		const syncTags = () => setSessionTags(loadSessionTags());
		const onStorage = (e: StorageEvent) => {
			if (e.key === SESSION_TAGS_KEY) syncTags();
		};
		window.addEventListener(SESSION_TAGS_CHANGED_EVENT, syncTags);
		window.addEventListener("storage", onStorage);
		return () => {
			window.removeEventListener(SESSION_TAGS_CHANGED_EVENT, syncTags);
			window.removeEventListener("storage", onStorage);
		};
	}, []);
	const setFilter = useCallback((f: SessionKindFilter) => {
		setKindFilter(f);
		window.localStorage.setItem(KIND_FILTER_KEY, f);
	}, []);
	const togglePin = useCallback((id: string) => {
		setPinnedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			try {
				window.localStorage.setItem(PINNED_SESSIONS_KEY, JSON.stringify([...next]));
			} catch {
				// Storage blocked: pin stays for this session.
			}
			return next;
		});
	}, []);
	const handleAddTag = useCallback((chatId: string, tag: string) => {
		const next = addSessionTag(sessionTagsRef.current, chatId, tag);
		if (next === sessionTagsRef.current) return;
		sessionTagsRef.current = next;
		setSessionTags(next);
		saveSessionTags(next);
	}, []);
	const handleRemoveTag = useCallback((chatId: string, tag: string) => {
		const next = removeSessionTag(sessionTagsRef.current, chatId, tag);
		if (next === sessionTagsRef.current) return;
		sessionTagsRef.current = next;
		setSessionTags(next);
		saveSessionTags(next);
	}, []);
	const pathname = usePathname();
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();

	/* New session (owner, 2026-09-13): NO POST — the button opens the
	   sessionless draft view; the session is created only when the first
	   message is sent (and that message becomes its title). Search: a
	   client-side filter over the poll snapshot — no server round trip. */
	const newSession = useCallback(() => {
		router.push("/chat/new");
	}, [router]);

	const kindFilteredChats = useMemo(() => {
		if (!chats) return null;
		if (kindFilter === "all") return chats;
		return chats.filter((c) => (c.kind ?? "teach") === kindFilter);
	}, [chats, kindFilter]);

	const tagItems = useMemo(
		() => allSessionTags(sessionTags, kindFilteredChats),
		[sessionTags, kindFilteredChats],
	);
	const allKnownTags = useMemo(
		() => allSessionTags(sessionTags, chats).map((t) => t.tag),
		[sessionTags, chats],
	);

	useEffect(() => {
		if (chats === null || !selectedTag) return;
		if (!tagItems.some((t) => t.tag.toLowerCase() === selectedTag.toLowerCase())) {
			setSelectedTag(null);
		}
	}, [chats, selectedTag, tagItems]);

	/* FUZZY (owner round 8, 2026-10-05): subsequence match ranked by
	 * fuzzyScore — prefix beats word-boundary beats scattered. Empty query
	 * keeps pinned sessions first, then natural recency order. The query
	 * is DEFERRED (Part 6.1): typing echoes urgently while the 522-row
	 * scoring/filtering lands in the deferred render. */
	const deferredQuery = useDeferredValue(query);
	const shown = useMemo(() => {
		const q = deferredQuery.trim();
		let list = kindFilteredChats;
		if (list && selectedTag !== null) {
			const targetLower = selectedTag.toLowerCase();
			list = list.filter((c) => (sessionTags[c.id] ?? []).some((t) => t.toLowerCase() === targetLower));
		}
		if (!list) return list;
		if (!q) {
			if (pinnedIds.size === 0) return list;
			const pinned: typeof list = [];
			const unpinned: typeof list = [];
			for (const c of list) {
				if (pinnedIds.has(c.id)) pinned.push(c);
				else unpinned.push(c);
			}
			return pinned.length > 0 ? [...pinned, ...unpinned] : list;
		}
		return list
			.map((c) => ({ c, score: fuzzyScore(q, titleHaystackById.get(c.id) ?? c.title, ...(sessionTags[c.id] ?? [])) }))
			.filter((r): r is { c: (typeof list)[number]; score: number } => r.score !== null)
			.sort((a, b) => b.score - a.score)
			.map((r) => r.c);
	}, [kindFilteredChats, deferredQuery, selectedTag, pinnedIds, sessionTags, titleHaystackById]);

	const refreshInFlightRef = useRef(false);
	const refresh = useCallback(async () => {
		// In-flight coalesce (S6): event bursts may land several refresh
		// calls at once — one fetch serves them all; anything newer arrives
		// with the next event's fetch.
		if (refreshInFlightRef.current) return;
		refreshInFlightRef.current = true;
		try {
			// SWR (Part 5/6.1): refresh keeps its always-fresh meaning, so it
			// invalidates the shared "chats" entry first (fencing any stale
			// cache/in-flight; mounted hook readers refetch once and join),
			// then reads through getSwrJson, which dedupes onto that fetch
			// and re-caches for hook consumers. getSwrJson alone would serve
			// the cache without fetching and strand this list stale whenever
			// the sidebar is the only consumer. Tags/pins are NOT part of
			// this fetch — they merge at render from their own state.
			invalidateSwr("chats");
			const d = await getSwrJson<{ chats: ChatListItem[] }>("chats", "/api/chats");
			setChats(d.chats);
			setTitleHaystackById(new Map(d.chats.map((c) => [c.id, c.title.toLowerCase()])));
		} catch {
			// a transient failure keeps the last snapshot
			setChats((prev) => prev ?? []);
		} finally {
			refreshInFlightRef.current = false;
		}
	}, []);

	/* Instant rename propagation (2026-09-17): the chat header's rename
	   commits dispatch lh:chat-renamed; patch the snapshot in place instead
	   of waiting for the 2.5s poll. */
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
			// Keep the search haystack in step with the patched title.
			const lower = title.toLowerCase();
			setTitleHaystackById((prev) => {
				if (prev.get(id) === lower) return prev;
				const next = new Map(prev);
				next.set(id, lower);
				return next;
			});
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, []);

	/* INSTANT TURN-STATE (owner, sidebar round 2026-10-02): the open
	   session broadcasts lh:turn-state the instant its turn starts
	   (submitted — the optimistic machine's own flip) and at settle —
	   busy mirrors the server's own definition (isTurnRunning), so the
	   patch is exact: spinner up the moment the action happens, cleared
	   and refetched once at settle (title/order move with turns). The
	   events channel is the backstop for everything only the server
	   knows: other windows, wake turns in unopened sessions. A start on
	   a chat not yet in the snapshot (a brand-new session) = one
	   immediate refresh instead of a patch. */
	const chatsRef = useRef(chats);
	chatsRef.current = chats;
	useEffect(() => {
		const onTurnState = (e: Event) => {
			const { id, running } = (e as CustomEvent<{ id: string; running: boolean }>).detail;
			if (running) {
				if (chatsRef.current?.some((c) => c.id === id)) {
					setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: true } : c)) : prev));
				} else {
					void refresh(); // the brand-new session: it isn't in the snapshot yet
				}
				return;
			}
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: false } : c)) : prev));
			void refresh(); // settle: the server snapshot is now truthful — land it now
		};
		window.addEventListener("lh:turn-state", onTurnState);
		return () => window.removeEventListener("lh:turn-state", onTurnState);
	}, [refresh]);

	/* PUSH (architecture S6, 2026-10-02): the 2.5s poll is RETIRED — the
	   last standing network poll in the app. List truth arrives as
	   events: chats-changed (create/rename/delete — the list-SHAPE
	   writes), and turn-started/turn-settled for EVERY chat (unfiltered:
	   any chat's turn flips busy/order/phase in this list). Announced
	   fetches ride the 250ms trailing debounce (the S4/S5 law); resync
	   (reconnect / dev-restart) is immediate. lh:turn-state +
	   lh:chat-renamed stay for same-tab INSTANTS — local beats any
	   round-trip. */
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scheduleEventRefresh = () => {
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			void refreshRef.current();
		}, 250);
	};
	useServerEvent("chats-changed", scheduleEventRefresh);
	useServerEvent("turn-started", scheduleEventRefresh);
	useServerEvent("turn-settled", scheduleEventRefresh);
	useServerEvent("compaction-changed", scheduleEventRefresh);
	useServerResync(() => void refreshRef.current());
	useEffect(
		() => () => {
			if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		},
		[],
	);

	/* ── Keyboard seams (shortcut wave A, 2026-09-17; search-walk round
	   2026-10-10) ── ⌘⇧F focuses the search field — and THE SEARCH OWNS THE
	   WALK: ↑/↓ cycle the filtered list (wrap — "cycle"), Enter opens the
	   walked row, or the FIRST match when nothing is walked (owner,
	   2026-10-10 — the quick-open pattern: ⌘⇧F, type, Enter, done). The
	   Alt+↑/↓/↵ global cycle was RETIRED the same round: barely used,
	   felt laggy. The selection is a row index into `shown`, so the walk
	   follows whatever the query + kind filter leave. Mouse and keyboard
	   coexist: hovering doesn't claim, a click or an open clears the
	   selection. */
	const [kbdIndex, setKbdIndex] = useState<number | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	/* ── Wave 6 chunk A: context menu + inline rename + deletion ──
	   Right-click a session row → MenuShell: the two management actions
	   first (owner ruling), then — below a hairline — the extraction
	   coverage block (owner-locked redesign 2026-09-24, order refined
	   2026-09-24: Rename/Delete on top, the numbers + manual Extract
	   affordance at the bottom). The anchor is the row that was
	   right-clicked — assigned into a ref before the state flip so the
	   shell measures it on its first (hidden) pass. */
	const [ctxChatId, setCtxChatId] = useState<string | null>(null);
	const ctxAnchorRef = useRef<HTMLElement | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [taggingChat, setTaggingChat] = useState<ChatListItem | null>(null);
	const [deleting, setDeleting] = useState<ChatListItem | null>(null);

	/* Stable row handlers (Part 6.1): SessionRow is memo'd, so its
	   callbacks must not be recreated per row/render. Both take the
	   identity explicitly — (id) / (e, chat) — and read only setters/refs. */
	const openSession = useCallback((id: string) => {
		setKbdIndex(null);
		router.push(`/chat/${id}`);
	}, [router]);

	const openContext = useCallback((e: React.MouseEvent<HTMLButtonElement>, chat: ChatListItem) => {
		e.preventDefault(); // suppress the native menu
		ctxAnchorRef.current = e.currentTarget;
		setCtxChatId(chat.id);
	}, []);

	// The menu contract (agent-section's): any pointerdown outside the menu
	// or its row closes it; Esc is CLAIMED so it never also aborts a turn
	// or folds the sidebar. Right-clicking another row re-anchors: its
	// pointerdown closes this menu, its contextmenu opens the next.
	useEffect(() => {
		if (ctxChatId === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="session-context-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (ctxAnchorRef.current?.contains(target)) return;
			setCtxChatId(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [ctxChatId, interactions]);

	// Inline rename (owner ruling, wave 6): the row swaps to a text input;
	// commit rides the SAME plumbing as the header rename — PUT the title,
	// then lh:chat-renamed patches every listener (this sidebar's own
	// listener patches the snapshot instantly; an open chat header hears
	// it too). Esc discards; empty commit discards (the header's rules).
	const commitRename = useCallback(async (id: string, next: string) => {
		setRenamingId(null);
		const t = next.trim();
		if (t === "") return;
		try {
			const res = await fetch(`/api/chats/${id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: t }),
			});
			if (!res.ok) throw new Error(`rename failed: ${res.status}`);
			window.dispatchEvent(new CustomEvent("lh:chat-renamed", { detail: { id, title: t } }));
		} catch (err) {
			console.error("rename failed:", err); // keep the old title
		}
	}, []);

	// Delete success: patch the list instantly (the poll is the backstop),
	// navigate home if the open session died (the chat view unmounts —
	// drafts die with it, no orphan bubbles), and announce the graph
	// revision so the graph view refetches (deletion is the one writer
	// the status poll can't see — no run ever transitions some→none).
	const onDeleted = useCallback(
		(id: string, _mode: ChatDeleteMode, graphRevision: number) => {
			setDeleting(null);
			setTaggingChat((cur) => (cur?.id === id ? null : cur));
			setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
			const nextTags = deleteSessionTags(sessionTagsRef.current, id);
			if (nextTags !== sessionTagsRef.current) {
				sessionTagsRef.current = nextTags;
				setSessionTags(nextTags);
				saveSessionTags(nextTags);
			}
			if (pathname === `/chat/${id}`) router.push("/");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
		},
		[pathname, router],
	);

	useEffect(() => {
		const onFocusSearch = () => {
			if (interactions.getActiveModal() || interactions.getTopLayer()?.kind === "popup") return;
			if (!open) toggle();
			// A clipped (overflow-hidden) input still focuses — the sidebar's
			// slide-in doesn't gate the keystroke.
			requestAnimationFrame(() => { if (isInteractionScopeEligible(searchRef.current, interactions)) searchRef.current?.focus(); });
		};
		window.addEventListener("lh:kbd-sessions-search", onFocusSearch);
		return () => window.removeEventListener("lh:kbd-sessions-search", onFocusSearch);
	}, [open, toggle, interactions]);

	// Keep the kbd-selected row in view (the rows are the container's only
	// buttons, so the index matches). `open` rides the deps because the
	// list body only mounts while open (Part 6.1 mount gate) — reopening
	// re-runs this so a preserved walk selection scrolls back into view.
	useEffect(() => {
		if (!open || kbdIndex === null) return;
		listRef.current?.querySelectorAll("button")[kbdIndex]?.scrollIntoView({ block: "nearest" });
	}, [kbdIndex, open]);

	useEffect(() => {
		if (!open) return;
		void refresh();
		// Opening + navigation refetch; while open, the events channel owns
		// freshness (S6) — no interval, nothing standing.
	}, [open, pathname, refresh]);

	return (
		<aside
			className={cn("sidebar-motion shrink-0 overflow-hidden duration-200", open ? "w-72" : "w-0")}
			aria-hidden={!open}
		>
			<div className="flex h-full w-72 flex-col border-r bg-background">
				{/* LH wordmark — the owner's header; close toggle sits at the edge.
				    Merged chrome (2026-09-17): in Electron this band is the
				    window's drag surface and starts after the traffic lights
				    (.lh-lights-gutter); in the browser those classes are inert. */}
				<div className="lh-drag lh-lights-gutter flex items-center justify-between px-4 py-3">
					{/* The owner's mark (2026-09-17) replaces the "LH" text — still the
					    home link, still vertically centered by the band's items-center.
					    The 92px .lh-lights-gutter keeps it clear of the traffic lights
					    with the lights' own edge-inset as the gap. */}
					{/* Hover mirrors the ghost toggle buttons (owner ask, 2026-09-17):
					    same size-9 chip geometry, same hover:bg-accent treatment. */}
					<Hint
						// Kept (owner, subtlety round 2026-09-25) but to the RIGHT
						// of the logo, carrying its real shortcut: ⌘G jumps to
						// the graph view (keyboard-shortcuts routes it to "/",
						// the same destination as this logo).
						label="Home"
						action="jump-graph"
						side="right"
					>
						<Link
							href="/"
							aria-label="Home"
							className="lh-no-drag flex size-9 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50"
						>
							<LhMark className="size-6" />
						</Link>
					</Hint>
					<Hint label="Close sidebar" action="toggle-sidebar">
						<Button
							variant="ghost"
							size="icon"
							aria-label="Close sidebar"
							onClick={toggle}
							className="lh-no-drag"
						>
							<PanelLeftCloseIcon className="size-4" />
						</Button>
					</Hint>
				</div>

				{/* Core doors always lead explicit plugin sidebar placements. */}
				<PluginSidebarActions>
					<button
						type="button"
						data-testid="new-session"
						title="Teaching"
						onClick={() => void newSession()}
						className="flex min-w-0 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<PlusIcon className="size-3 shrink-0" />
						<span className="min-w-0 truncate">Teaching</span>
						<span className="sr-only">create a new teaching session</span>
					</button>
					<button
						type="button"
						data-testid="new-session-practice"
						title="Practice"
						onClick={() => router.push("/chat/new?mode=practice")}
						className="flex min-w-0 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<DumbbellIcon className="size-3 shrink-0" />
						<span className="min-w-0 truncate">Practice</span>
						<span className="sr-only">create a new practice session</span>
					</button>
					<button
						type="button"
						data-testid="new-session-lab"
						onClick={() => router.push("/chat/new?mode=lab")}
						className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<FlaskConicalIcon className="size-3" />
						Lab
						<span className="sr-only">create a new lab session</span>
					</button>
					<ReviewNavRow />
					{/* Readings (docs/readings.md): the library of opt-in
					    companion documents — a destination, not a creation door. */}
					<Link
						href="/readings"
						data-testid="nav-readings"
						className={cn(
							"flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
							pathname?.startsWith("/readings") && "bg-accent text-foreground",
						)}
					>
						<BookOpenIcon className="size-3" />
						Readings
					</Link>
					{/* Mistakes (mistakes fork): every miss from every session,
					    with its short analysis — a destination, not a door. */}
					<Link
						href="/mistakes"
						data-testid="nav-mistakes"
						className={cn(
							"flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
							pathname?.startsWith("/mistakes") && "bg-accent text-foreground",
						)}
					>
						<CircleXIcon className="size-3" />
						Mistakes
					</Link>
				</PluginSidebarActions>

				<div className="mx-3 mb-2 flex items-center gap-2">
					<span className="text-xs uppercase tracking-widest text-muted-foreground/70">Sessions</span>
					<Hint label="Search sessions" action="sessions-search" side="bottom">
					<span className="relative flex-1">
						<Input
							ref={searchRef}
							type="text"
							data-testid="session-search"
							value={query}
							onChange={(e) => {
								setQuery(e.target.value);
								// The list reorders under the query every keystroke —
								// a stale walk index would point at the wrong row.
								setKbdIndex(null);
							}}
							// THE SEARCH OWNS THE WALK (owner, 2026-10-10 — the
							// retired Alt+↑/↓/↵ cycle's successor): ↑/↓ cycle the
							// filtered rows (wrap), Enter opens the walked row —
							// or the FIRST match when nothing is walked (the
							// quick-open pattern) — then blurs (focus returns to
							// the app per the Enter law; the query stays for
							// re-searching). Esc leaves the search (owner,
							// keyboard wave): blur back to normal, and claim the
							// key so the window Esc chain (dictation / abort)
							// doesn't also fire.
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									if (!interactions.isElementEligible(e.currentTarget)) return;
									interactions.claimEscape(e);
									e.stopPropagation();
									e.currentTarget.blur();
									return;
								}
								// Modified keys belong to the surface (⇧↵ etc.).
								if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
								const n = shown?.length ?? 0;
								if (n === 0) return;
								if (e.key === "ArrowDown" || e.key === "ArrowUp") {
									// The rows move, not the caret.
									e.preventDefault();
									const dir = e.key === "ArrowDown" ? 1 : -1;
									setKbdIndex((i) =>
										i === null || i >= n ? (dir === 1 ? 0 : n - 1) : (i + dir + n) % n,
										);
									return;
								}
								if (e.key === "Enter") {
									const target = shown![kbdIndex !== null && kbdIndex < n ? kbdIndex : 0];
									if (!target) return;
									e.preventDefault();
									router.push(`/chat/${target.id}`);
									setKbdIndex(null);
									e.currentTarget.blur();
								}
							}}
							placeholder="Search…"
							aria-label="Search sessions"
							className="h-6 rounded-sm border-border bg-background pl-6 text-xs placeholder:text-muted-foreground/60"
						/>
						<SearchIcon className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground/70" />
					</span>
					</Hint>
				</div>

				{/* The three-way filter, HEADING THE LIST (owner round 8b,
				    2026-10-05 — moved below the search): it scopes what the
				    list shows, so it sits directly above it as a caption row;
				    search stays the top muscle-memory target. Order: Teaching /
				    Practice / All — the real modes first, "All" as the escape
				    hatch on the right, mirroring the create-buttons above.
				    Persisted client-side. */}
				<div className="mx-3 flex items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5" data-testid="session-kind-filter">
					{(["teach", "practice", "lab", "all"] as const).map((f) => (
						<button
							key={f}
							type="button"
							data-testid={`kind-filter-${f}`}
							onClick={() => setFilter(f)}
							className={cn(
								"flex-1 rounded-sm px-1.5 py-1 text-[11px] uppercase tracking-wider transition-colors",
								kindFilter === f
									? "bg-accent text-foreground"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{f === "teach" ? "Teaching" : f === "all" ? "All" : f === "lab" ? "Lab" : "Practice"}
						</button>
					))}
				</div>

				{tagItems.length > 0 && (
					<div
						data-testid="session-tag-filter"
						className="mx-3 mt-1.5 flex max-h-20 flex-wrap items-center gap-1 overflow-y-auto"
					>
						<button
							type="button"
							data-testid="tag-filter-all"
							aria-pressed={selectedTag === null}
							onClick={() => {
								setSelectedTag(null);
								setKbdIndex(null);
							}}
							className={cn(
								"rounded-sm px-1.5 py-0.5 font-ui text-[11px] transition-colors",
								selectedTag === null
									? "bg-accent text-foreground"
									: "border border-border/60 text-muted-foreground hover:text-foreground",
							)}
						>
							All
						</button>
						{tagItems.map(({ tag, count }) => {
							const active = selectedTag?.toLowerCase() === tag.toLowerCase();
							return (
								<button
									key={tag}
									type="button"
									data-testid="tag-filter-pill"
									data-tag={tag}
									aria-pressed={active}
									onClick={() => {
										setSelectedTag((cur) => (cur?.toLowerCase() === tag.toLowerCase() ? null : tag));
										setKbdIndex(null);
									}}
									className={cn(
										"inline-flex max-w-full items-center gap-1 rounded-sm px-1.5 py-0.5 font-ui text-[11px] transition-colors",
										active
											? "bg-accent text-foreground"
											: "border border-border/60 text-muted-foreground hover:text-foreground",
									)}
								>
									<span className="truncate">{tag}</span>
									<span className="text-[10px] opacity-70 tabular-nums">{count}</span>
								</button>
							);
						})}
					</div>
				)}

				{/* Mount gate (Part 6.1): the session list body — potentially
				    hundreds of rows — mounts ONLY while open; closed, the
				    aside is a w-0 box and rows cost nothing. Header, search,
				    filters, activity and settings stay mounted as before,
				    and the dialogs/menu below stay outside the gate so an
				    open dialog survives a close. Reopening re-renders from
				    the retained snapshot and the open effect refetches. */}
				{open && (
				<div ref={listRef} className="flex-1 overflow-y-auto p-2">
					{shown === null ? (
						<div className="px-2 py-4 text-xs text-muted-foreground">Loading…</div>
					) : shown.length === 0 ? (
						<div className="px-2 py-4 text-xs text-muted-foreground">
							{deferredQuery.trim() || selectedTag ? "No sessions match." : "No sessions yet."}
						</div>
					) : (
						shown.map((c, i) => {
							const isPinned = pinnedIds.has(c.id);
							const searching = deferredQuery.trim() !== "";
							const showPinnedHeading = !searching && i === 0 && isPinned;
							const prevPinned = i > 0 && pinnedIds.has(shown[i - 1]!.id);
							const showRecentHeading = !searching && !isPinned && i > 0 && prevPinned;
							return (
								<div key={c.id}>
									{showPinnedHeading && (
										<div data-testid="sidebar-pinned-header" className="px-3 pb-1 pt-0.5 text-[10px] uppercase tracking-widest text-muted-foreground/60">
											Pinned
										</div>
									)}
									{showRecentHeading && (
										<div data-testid="sidebar-recent-header" className="px-3 pb-1 pt-2 text-[10px] uppercase tracking-widest text-muted-foreground/60">
											Recent
										</div>
									)}
									{renamingId === c.id ? (
										<RenameRow
											chat={c}
											onCommit={(next) => void commitRename(c.id, next)}
											onCancel={() => setRenamingId(null)}
										/>
									) : (
										<SessionRow
											chat={c}
											active={pathname === `/chat/${c.id}`}
											pinned={isPinned}
											tags={sessionTags[c.id]}
											kbdSelected={i === kbdIndex}
											onOpen={openSession}
											onContextMenu={openContext}
										/>
									)}
								</div>
							);
						})
					)}
				</div>
				)}

					{/* Background agents (owner, sidebar round): the section is
					    ALWAYS here — empty means empty (the header sits alone); it
					    populates and grows when processes run. The session list is
					    flex-1, so this pins to the bottom. Sidebar closed = the
					    learner opted out (no ambient signal, user decision). */}
					<ActivitySection />

					{/* Settings entry (settings-app wave): same row language as
					    New session — quiet, bottom-pinned, opens the centered
					    dialog (also mod+, in the keyboard registry). */}
					<div className="px-3 pb-3 pt-1">
						<Hint label="Settings" action="open-settings" side="right">
							<button
								type="button"
								onClick={() => openSettings()}
								data-testid="settings-entry"
								className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<SettingsIcon className="size-3" />
								Settings
							</button>
						</Hint>
					</div>
				</div>

				{/* The context menu (wave 6 + the extraction-UX redesign): the
				    coverage block above, then exactly two management actions
				    (owner ruling — no more). MenuShell owns placement/focus/arrow
				    cycling; the dismissal effect above owns the contract. */}
				{ctxChatId !== null && (
					<MenuShell onClose={() => { setCtxChatId(null); return "closed"; }}
						anchorRef={ctxAnchorRef}
						testid="session-context-menu"
						preferredSide="down"
						menuClass="flex w-52 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
					>
						{/* The two management actions first, then the extraction block
						    (owner refinement round, 2026-09-24): Rename/Delete stay at the
						    top, the coverage numbers + Extract affordance sit below the
						    hairline — the block is info + a stateful affordance, the
						    actions above it. Fetched on menu open (the block mounts WITH
						    the menu); 409 = benign. Renders nothing on a failed read. */}
						<button
							type="button"
							data-testid="ctx-pin"
							onClick={() => {
								togglePin(ctxChatId);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							{pinnedIds.has(ctxChatId) ? "Unpin" : "Pin to top"}
						</button>
						<button
							type="button"
							data-testid="ctx-rename"
							onClick={() => {
								setRenamingId(ctxChatId);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Rename
						</button>
						{/* Export as Markdown (owner, release polish 2026-10-06): the
					    session-markdown engine's user-facing debut — same-origin
						    anchor download; the route's Content-Disposition names the
						    file. Sits with the management actions, above Delete (the
						    destructive action stays last — the danger-fence law). */}
						<button
							type="button"
							data-testid="ctx-export-md"
							onClick={() => {
								const chatId = ctxChatId;
								setCtxChatId(null);
								const a = document.createElement("a");
								a.href = `/api/chats/${chatId}/markdown`;
								a.download = ""; // the route's filename wins
								document.body.appendChild(a);
								a.click();
								a.remove();
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Export as Markdown…
						</button>
						<button
							type="button"
							data-testid="ctx-tags"
							onClick={() => {
								const target = chats?.find((c) => c.id === ctxChatId);
								if (target) setTaggingChat(target);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Subjects / tags…
						</button>
						<button
							type="button"
							data-testid="ctx-delete"
							onClick={() => {
								const target = chats?.find((c) => c.id === ctxChatId);
								if (target) setDeleting(target);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
						>
							Delete…
						</button>
						<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
						<CoverageMenuBlock chatId={ctxChatId} />
					</MenuShell>
				)}

				<SessionTagsDialog
					chat={taggingChat}
					tags={taggingChat ? (sessionTags[taggingChat.id] ?? []) : []}
					availableTags={allKnownTags}
					onAddTag={handleAddTag}
					onRemoveTag={handleRemoveTag}
					onClose={() => setTaggingChat(null)}
				/>

				{/* The two-option delete dialog (wave 6) — portaled to body
				    by the component itself, lives here for state locality. */}
				<DeleteSessionDialog
					chat={deleting}
					onClose={() => setDeleting(null)}
					onDeleted={onDeleted}
				/>
			</aside>
	);
}

/** The app frame: sidebar inline + content, and the scratchpad sidebar on
 *  the right when it's open. Rendered once in the root layout. */
export function AppShell({ children }: { children: React.ReactNode }) {
	const pageRef = useRef<HTMLElement>(null);
	const [contentRoot, setContentRoot] = useState<HTMLElement | null>(null);
	const pathname = usePathname();
	return (
		<HostRouteLifetimeProvider pathname={pathname}>
		<HostContentRootContext.Provider value={contentRoot}>
			<InteractionLayersProvider><SettingsDialogProvider>
				<SessionsSidebar />
				<FilePathDropZone mainRef={pageRef} onContentRoot={setContentRoot} className="relative min-w-0 flex-1">{children}</FilePathDropZone>
				{/* Alt+P or the bar's pencil button; the page shrinks beside it. */}
				<ScratchpadHost page={pageRef} />
				{/* The single document-level keydown listener (keyboard wave A) —
				    after the content in the tree, but it's window-level so order only
				    matters for the events it dispatches, never for DOM priority. */}
				<KeyboardShortcuts />
				<CommandPaletteGate />
				<PluginWidgets />
			</SettingsDialogProvider></InteractionLayersProvider>
		</HostContentRootContext.Provider>
		</HostRouteLifetimeProvider>
	);
}
