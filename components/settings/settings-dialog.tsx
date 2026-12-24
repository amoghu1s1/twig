"use client";
/**
 * THE SETTINGS DIALOG (settings-app wave, 2026-09-20): the thin settings
 * page graduated into the designed surface — a centered modal over
 * everything, left section nav + one scrolling content column.
 *
 * Owner decisions this wave:
 * - Dialog, not a page: opens over whatever screen you're on (the payoff:
 *   appearance edits restyle the chat LIVE behind the dialog). Escape,
 *   backdrop, and ✕ all close. Modal-only — /settings redirects, so
 *   nothing links into a dead surface.
 * - Left section nav in the app's mono chrome, with small decorative
 *   Lucide icons for the built-in sections; active = bg-accent. Icons
 *   inherit the row's color, without a separate palette.
 * - The dialog is surface-agnostic by construction: the sections talk to
 *   /api/settings* and localStorage only, so this shell can be re-mounted
 *   as a true OS window in the Electron round with near-zero churn.
 *
 * The record + the single `write` seam moved here from the thin page:
 * one record instance for the whole dialog, sections write through it,
 * switching sections never refetches.
 */

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
	type RefObject,
} from "react";
import { BotIcon, CheckIcon, KeyIcon, KeyboardIcon, PaletteIcon, PlugIcon, PuzzleIcon, SearchIcon, SettingsIcon, WaypointsIcon, XIcon, type LucideIcon } from "@/components/icons";
import { HostDialog } from "@/components/host-dialog";
import { useInteractionLayers, type CloseOutcome } from "@/components/interaction-layers";
import {
	CURRENT_SETTINGS_VERSION,
	type AgentSettings,
	type AppearanceSettings,
	type CompactionSettings,
	type GraphSettings,
	type PracticeSettings,
	type UserSettings,
} from "@/src/core";
import dynamic from "next/dynamic";
import { useAppearance } from "./appearance.tsx";
import { SettingsSection } from "./controls.tsx";
import type { ModelsSettings } from "@/src/core";
import { MENU_CLOSE_EVENT, MENU_OPEN_EVENT } from "@/components/menu-shell";
import { notifySettingsSaved } from "@/components/settings-signal";
import { Hint } from "@/components/ui/hint";
import { usePlugins } from "@/components/plugins";
import { ChatGPTUIProvider } from "./chatgpt-connection.tsx";
import { NativeSubscriptionUIProvider } from "./subscription-connections.tsx";

/** Wave 4 Part 7.3: the provider and the dialog frame (nav, HostDialog layer,
 *  focus/Escape ownership) stay in this lightweight module — the provider
 *  renders children only until `open()` — while every section body is a
 *  `next/dynamic` chunk that loads only when the dialog opens on it.
 *  `dynamic()` calls are top-level with static paths (Next lazy-loading
 *  guide) and named exports are selected off the loaded module. The default
 *  (SSR-enabled) form is deliberate: sections render only after the
 *  `/api/settings` read resolves client-side, and the SSR-testable body
 *  (`SettingsDialogBody`) keeps its static-markup loading state. */
const UpdateSettings = dynamic(() => import("./update-settings.tsx").then((mod) => mod.UpdateSettings));
const PracticeSettingsRows = dynamic(() => import("./practice-rows.tsx").then((mod) => mod.PracticeSettingsRows));
const AgentSection = dynamic(() => import("./agent-section.tsx").then((mod) => mod.AgentSection));
const KeysSection = dynamic(() => import("./keys-section.tsx").then((mod) => mod.KeysSection));
const AppearanceSection = dynamic(() => import("./appearance-section.tsx").then((mod) => mod.AppearanceSection));
const GraphSection = dynamic(() => import("./appearance-section.tsx").then((mod) => mod.GraphSection));
const KeyboardSection = dynamic(() => import("./keyboard-section.tsx").then((mod) => mod.KeyboardSection));
const PluginsSection = dynamic(() => import("./plugins-section.tsx").then((mod) => mod.PluginsSection));
const PluginSettingsPage = dynamic(() => import("./plugin-settings-page.tsx").then((mod) => mod.PluginSettingsPage));

/** Owner (2026-09-20): hints earn their place — mechanics-explaining
 *  prose is out; only the keyboard note stays (storage location is a
 *  real question users ask). */
const SECTIONS = [
	{ id: "keys", label: "Providers", icon: KeyIcon, group: "Account & Models" },
	{ id: "agent", label: "Agent", icon: BotIcon, group: "Account & Models" },
	{ id: "appearance", label: "Appearance", icon: PaletteIcon, group: "Interface" },
	{ id: "graph", label: "Graph", icon: WaypointsIcon, group: "Workspace" },
	{ id: "keyboard", label: "Keyboard", icon: KeyboardIcon, hint: "Stored on this device", group: "Interface" },
	{ id: "general", label: "General", icon: SettingsIcon, group: "Workspace" },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"] | "plugins" | "core-plugins" | `plugin:${string}`;

interface QuickJumpItem {
	section: SectionId;
	label: string;
	keywords: string;
}

const QUICK_JUMP_ITEMS: readonly QuickJumpItem[] = [
	{ section: "keys", label: "API keys & providers", keywords: "api key openai anthropic google openrouter deepgram custom endpoint" },
	{ section: "keys", label: "Claude Code & Antigravity CLI", keywords: "claude code antigravity acp cli agy external" },
	{ section: "keys", label: "Subscriptions & dictation", keywords: "chatgpt copilot grok subscription voice stt dictation language" },
	{ section: "agent", label: "Model slots & thinking", keywords: "models cheap strong vision thinking level cache retention" },
	{ section: "agent", label: "Tools, web search & file access", keywords: "tools quiz research demo visual pdf graph reader folders sandbox" },
	{ section: "agent", label: "Context compaction & system prompts", keywords: "compaction context budget system prompts instructions" },
	{ section: "appearance", label: "Mode & themes", keywords: "dark light system theme ivory catppuccin gruvbox rose pine export import" },
	{ section: "appearance", label: "Color overrides", keywords: "color background surface border accent bold italic code error success warning" },
	{ section: "appearance", label: "Typography & dyslexia preset", keywords: "font size width line height letter spacing word spacing serif ligatures heading weight dyslexia" },
	{ section: "graph", label: "Graph extraction & rendering", keywords: "graph extraction rendering chunk budget tokens" },
	{ section: "keyboard", label: "Keyboard shortcuts", keywords: "keyboard shortcut keybind rebind chord hotkeys" },
	{ section: "general", label: "Updates & practice defaults", keywords: "auto update practice coaching depth style verify solutions" },
	{ section: "core-plugins", label: "Core plugins", keywords: "anki obsidian rich code blocks core plugins" },
	{ section: "plugins", label: "Community plugins", keywords: "community plugins install authoring permissions" },
];

/** `open(section?, row?)` — the optional ROW deep-links into the Keys
 *  section with that row unfolded (zero-keys wave: the dictation error's
 *  click lands on the Deepgram row). `row` is the KEY ID (the env-var
 *  name, e.g. DEEPGRAM_API_KEY — KeysSection's openRow state), not the
 *  row's testid. */
const DialogContext = createContext<{ open: (section?: string, row?: string) => void }>({ open: () => {} });
// Authority belongs to the persistent Settings host, not a particular field or
// open/close lifetime: a delayed response must not roll back a newer ACK.
interface SettingsWriteOrder {
	issued: number;
	acknowledged: number;
	record?: UserSettings;
	fileAccessError?: string | null;
	listeners: Set<(record: UserSettings, fileAccessError: string | null) => void>;
}
const WriteOrderContext = createContext<RefObject<SettingsWriteOrder> | null>(null);

/** AppShell-level mount: the sidebar row and the mod+, chord call this.
 *  `open(section)` lands the dialog on a specific section (the first-run
 *  setup flow deep-links to Keys when no provider key exists yet). */
export function SettingsDialogProvider({
	children,
}: {
	children: React.ReactNode;
}) {
	const interactions = useInteractionLayers();
	const layerId = useId();
	const writeOrder = useRef<SettingsWriteOrder>({ issued: 0, acknowledged: 0, listeners: new Set() });
	const [show, setShow] = useState(false);
	const [landOn, setLandOn] = useState<SectionId>("keys");
	const [landOnRow, setLandOnRow] = useState<string | null>(null);
	const [navigationRequest, setNavigationRequest] = useState(0);
	const open = useCallback((section?: string, row?: string) => {
		// Returning to this singleton is a bounded request, not a forced pop.
		// Controlled layers may accept closure before React commits it.
		if (interactions.getLayer(layerId) && interactions.popTo(layerId) !== "closed") return;
		interactions.invalidateOpening();
		setNavigationRequest(request => request + 1);
		setLandOn(section ? section as SectionId : "keys");
		setLandOnRow(row ?? null);
		setShow(true);
	}, [interactions, layerId]);
	const close = useCallback((): CloseOutcome => { setShow(false); return "closed"; }, []);
	useEffect(() => window.lh?.onOpenSettings?.((section) => open(section)), [open]);
	useEffect(() => {
		const onPluginSettings = (event: Event) => {
			const pluginId: unknown = (event as CustomEvent<unknown>).detail;
			if (typeof pluginId === "string") open(`plugin:${pluginId}`);
		};
		window.addEventListener("lh:open-plugin-settings", onPluginSettings);
		return () => window.removeEventListener("lh:open-plugin-settings", onPluginSettings);
	}, [open]);
	return (
		<ChatGPTUIProvider><NativeSubscriptionUIProvider><WriteOrderContext.Provider value={writeOrder}><DialogContext.Provider value={{ open }}>
			{children}
			{show && (
				<SettingsDialog onClose={close} initialSection={landOn} initialRow={landOnRow} navigationRequest={navigationRequest} layerId={layerId} />
			)}
		</DialogContext.Provider></WriteOrderContext.Provider></NativeSubscriptionUIProvider></ChatGPTUIProvider>
	);
}

export function useSettingsDialog() {
	return useContext(DialogContext);
}

function SettingsDialog({
	onClose,
	initialSection,
	initialRow,
	navigationRequest,
	layerId,
}: {
	onClose: () => CloseOutcome;
	initialSection: SectionId;
	navigationRequest: number;
	layerId: string;
	/** The keys-section row to unfold (see DialogContext above). */
	initialRow: string | null;
}) {
	// Keep the original visual frame and plain dim backdrop. The shared
	// untransformed boundary also contains this modal's portaled menus.
	return <SettingsDialogBody onClose={onClose} initialSection={initialSection}
		initialRow={initialRow} navigationRequest={navigationRequest}
		renderFrame={frame => <HostDialog open layerId={layerId} ownerId={null}
			onClose={onClose} frame={frame} aria-label="Settings"
			backdropProps={{
				className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80",
				"data-testid": "settings-backdrop",
			}}>{frame.props.children}</HostDialog>} />;
}

/** The dialog without the portal/backdrop — the SSR-testable frame
 *  (portals render nothing under renderToStaticMarkup). */
export function SettingsDialogBody({
	onClose,
	initialSection = "keys",
	initialRow = null,
	navigationRequest = 0,
	renderFrame,
}: {
	onClose: () => void;
	/** The runtime supplies the shared modal shell; standalone SSR retains the frame. */
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
	initialSection?: SectionId;
	/** Repeated opens must retarget even when the requested section is unchanged. */
	navigationRequest?: number;
	/** The keys row to unfold on arrival (null = none). While-open
	 *  retargets follow it exactly like initialSection below. */
	initialRow?: string | null;
}) {
	const { onAppearanceChange } = useAppearance();
	const inheritedWriteOrder = useContext(WriteOrderContext);
	const standaloneWriteOrder = useRef<SettingsWriteOrder>({ issued: 0, acknowledged: 0, listeners: new Set() });
	const writeOrder = inheritedWriteOrder ?? standaloneWriteOrder;
	const { snapshot } = usePlugins();
	const [record, setRecord] = useState<UserSettings | null | undefined>(
		undefined,
	);
	const [error, setError] = useState<string | null>(null);
	const [fileAccessError, setFileAccessError] = useState<string | null>(null);
	// MenuShell open-count — drives the content column's scroll lock.
	const [openMenus, setOpenMenus] = useState(0);
	const contentRef = useRef<HTMLDivElement | null>(null);
	// Scroll-lock (fix wave, owner ruling: the scrollbar MAY stay,
	// scrolling must NOT happen, nothing may move): the content column
	// keeps overflow-y-auto — the scrollbar and every width stay exactly
	// as they are — and while any MenuShell is open, non-passive wheel +
	// touchmove listeners on the column preventDefault. React attaches
	// synthetic wheel/touch passively at the root, so this needs the
	// native-listener ref seam.
	useEffect(() => {
		const el = contentRef.current;
		if (!el || openMenus === 0) return;
		const block = (e: Event) => e.preventDefault();
		el.addEventListener("wheel", block, { passive: false });
		el.addEventListener("touchmove", block, { passive: false });
		return () => {
			el.removeEventListener("wheel", block);
			el.removeEventListener("touchmove", block);
		};
	}, [openMenus]);

	useEffect(() => {
		const onOpen = () => setOpenMenus((n) => n + 1);
		const onClose = () => setOpenMenus((n) => Math.max(0, n - 1));
		window.addEventListener(MENU_OPEN_EVENT, onOpen);
		window.addEventListener(MENU_CLOSE_EVENT, onClose);
		return () => {
			window.removeEventListener(MENU_OPEN_EVENT, onOpen);
			window.removeEventListener(MENU_CLOSE_EVENT, onClose);
		};
	}, []);
	const dialogRef = useRef<HTMLDivElement | null>(null);
	const recordRef = useRef(record);
	recordRef.current = record;
	// Keyboard ownership (the ConnectionDialog precedent): initial focus,
	// a real Tab walk inside the modal, Escape owned by the dialog (unless a
	// field or a menu claimed it first), and focus restored on close. The
	// app-wide Tab suppression otherwise leaves this modal unreachable.
	useEffect(() => {
		const previous = document.activeElement as HTMLElement | null;
		const focusable = () => [
			...(dialogRef.current?.querySelectorAll<HTMLElement>(
				'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
			) ?? []),
		];
		focusable()[0]?.focus();
		const key = (event: KeyboardEvent) => {
			if (event.key !== "Tab") return;
			// A nested dialog (connection sign-in) owns its own trap.
			const focused = document.activeElement;
			if (focused instanceof Element && focused.closest('[role="dialog"]') && !dialogRef.current?.contains(focused)) return;
			const items = focusable();
			const first = items[0];
			const last = items.at(-1);
			if (!first) {
				event.preventDefault();
				return;
			}
			if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
				event.preventDefault();
				last?.focus();
			} else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
				event.preventDefault();
				first.focus();
			}
			// The app-wide Tab handler must not replace this native walk with
			// the composer's text-field cycle.
			event.stopPropagation();
		};
		document.addEventListener("keydown", key, true);
		return () => {
			document.removeEventListener("keydown", key, true);
			if (previous?.isConnected) previous.focus();
		};
	}, []);

	const [active, setActive] = useState<SectionId>(initialSection);
	const [searchQuery, setSearchQuery] = useState("");
	const [savedFlash, setSavedFlash] = useState(false);
	const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	// A deep-link fired while the dialog is ALREADY open changes
	// initialSection under our feet — follow it, or the link silently does
	// nothing.
	useEffect(() => {
		setActive(initialSection);
	}, [initialSection, navigationRequest]);

	useEffect(() => {
		return () => {
			if (savedTimer.current) clearTimeout(savedTimer.current);
		};
	}, []);

	const flashSaved = useCallback(() => {
		setSavedFlash(true);
		if (savedTimer.current) clearTimeout(savedTimer.current);
		savedTimer.current = setTimeout(() => setSavedFlash(false), 1600);
	}, []);

	const enabledPlugins = snapshot.plugins.filter(plugin => plugin.info.enabled);
	const activePluginId = active.startsWith("plugin:") ? active.slice("plugin:".length) : null;
	const activePlugin = enabledPlugins.find(plugin => plugin.info.id === activePluginId);
	// Keep a deep link pending while discovery loads. Once discovery settles,
	// disabled/uninstalled destinations return to management, never stale DOM.
	const missingPlugin = activePluginId !== null && !activePlugin && !snapshot.loading;
	const management = snapshot.plugins.find(plugin => plugin.info.id === activePluginId)?.info.origin === "core" ? "core-plugins" : "plugins";
	useEffect(() => {
		if (missingPlugin) setActive(management);
	}, [missingPlugin, management]);
	const selected = missingPlugin ? management : active;
	useEffect(() => {
		if (contentRef.current) contentRef.current.scrollTop = 0;
	}, [selected]);

	const navSections: { id: SectionId; label: string; icon?: LucideIcon; groupLabel?: string }[] = [
		...SECTIONS.map((s, idx) => ({
			...s,
			groupLabel:
				idx === 0 ? "Account & Models"
				: s.id === "appearance" ? "Interface"
				: s.id === "graph" ? "Workspace"
				: undefined,
		})),
		{ id: "core-plugins", label: "Core plugins", icon: PlugIcon, groupLabel: "Extensions" },
		{ id: "plugins", label: "Community plugins", icon: PuzzleIcon },
		...enabledPlugins.map(plugin => ({ id: `plugin:${plugin.info.id}` as const, label: plugin.info.manifest?.name ?? plugin.info.id })),
	];

	const normalizedSearch = searchQuery.trim().toLowerCase();
	const searchMatches = normalizedSearch
		? QUICK_JUMP_ITEMS.filter(
				(item) =>
					item.label.toLowerCase().includes(normalizedSearch) ||
					item.keywords.includes(normalizedSearch),
			).slice(0, 6)
		: [];

	// Fetch once per dialog mount. 200 {settings: null} is FIRST BOOT
	// (no record = factory everything), not a failure — the error state is
	// a non-200 or a network throw only. Retry re-runs exactly this read.
	const loadSettings = useCallback(() => {
		setRecord(undefined);
		fetch("/api/settings")
			.then((r) =>
				r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`)),
			)
			.then((body: { settings: UserSettings | null; fileAccessError?: string }) => {
				setRecord(body.settings ?? { version: CURRENT_SETTINGS_VERSION });
				setFileAccessError(body.fileAccessError ?? null);
			})
			.catch(() => setRecord(null));
	}, []);
	useEffect(() => {
		loadSettings();
	}, [loadSettings]);

	// Escape closes — the layered-dismiss convention (Esc is dead for the
	// sections' own editors while they hold focus; this listener is the
	// dialog's outer layer).
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented) return;
			// A field or an open menu owns its first Escape. Closing the whole
			// dialog here used to discard in-progress text and commit the field
			// draft through its blur path.
			const target = e.target instanceof Element ? e.target : null;
			if (target?.closest("input, textarea, select, [contenteditable='true'], [data-lh-menu]")) return;
			// THE ONE-ESC LAW (owner, keyboard round 2026-10-06): claim
			// at the document level — the window chain (dictation →
			// abort) must not also act. One Esc, one action.
			e.preventDefault();
			e.stopPropagation();
			onClose();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [onClose]);

	/** ONE writer for the whole dialog: PUT the whole section, keep the
	 *  record mirror in sync, surface route/network errors inline. Writes
	 *  are SERIALIZED — two fast toggles must not race their whole-section
	 *  payloads. The optimistic mirror lands before the request so the next
	 *  click composes from the value the learner just chose.
	 *
	 *  Returns the upstream acknowledgement shape (`boolean`) so plugin
	 *  settings rows and CommitInput can keep a rejected draft, while the
	 *  Twig queue semantics stay authoritative for ordering. */
	const writeQueue = useRef<Promise<void>>(Promise.resolve());
	const write = useCallback(
		(
			section: "general" | "agent" | "models" | "appearance" | "graph" | "compaction" | "practice",
			body: object,
		): Promise<boolean> => {
			let accepted = false;
			const task = writeQueue.current.then(async () => {
				setError(null);
				const before = recordRef.current;
				setRecord((prev) => (prev ? ({ ...prev, [section]: body } as UserSettings) : prev));
				try {
					const res = await fetch(`/api/settings/${section}`, {
						method: "PUT",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					});
					if (!res.ok) {
						const detail = (await res.json().catch(() => ({}))) as {
							error?: string;
						};
						setRecord(before);
						setError(`${section}: ${detail.error ?? res.status}`);
						return;
					}
					// Server truth, never the request body (fix wave, owner repro):
					// the models section clamps pinned thinking levels on write
					// (bd68486) — a swap that rides an unsupported level lands
					// CLAMPED in the record, and the writing surface must show the
					// stored value in this same interaction, not the optimistic one.
					const reply = (await res.json().catch(() => null)) as { settings?: UserSettings; fileAccessError?: string } | null;
					const stored = reply?.settings;
					setFileAccessError(reply?.fileAccessError ?? null);
					setRecord(
						(prev) =>
							stored ?? ({ ...(prev ?? {}), [section]: body }) as UserSettings,
					);
					notifySettingsSaved(section);
					flashSaved();
					if (section === "appearance")
						onAppearanceChange(body as AppearanceSettings);
					accepted = true;
				} catch {
					setRecord(before);
					setError(`${section}: couldn't reach the app server. Try again.`);
				}
			});
			writeQueue.current = task.catch(() => undefined);
			return task.then(() => accepted);
		},
		[onAppearanceChange, flashSaved, writeOrder],
	);

	const frame = (
		<div
			ref={dialogRef}
			role="dialog"
			aria-modal="true"
			aria-label="Settings"
			data-testid="settings-dialog"
			className="settings-dialog-pop lh-surface-dialog flex h-[620px] max-h-[85vh] w-[920px] max-w-[90vw] flex-col overflow-hidden rounded-xl border border-border bg-card"
			onClick={(e) => e.stopPropagation()}
		>
			{/* Header — calm title, inline search jump, saved feedback, close. */}
			<header className="flex h-13 shrink-0 items-center gap-3 border-b border-border/80 bg-card px-5">
				<h2 className="font-title text-xl tracking-tight text-foreground">Settings</h2>
				<div className="relative ml-2 w-56">
					<SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
					<input
						ref={searchInputRef}
						type="search"
						value={searchQuery}
						onChange={(e) => setSearchQuery(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && searchMatches[0]) {
								e.preventDefault();
								setActive(searchMatches[0].section);
								setSearchQuery("");
							} else if (e.key === "Escape" && searchQuery) {
								e.preventDefault();
								e.stopPropagation();
								setSearchQuery("");
							}
						}}
						placeholder="Jump to setting…"
						aria-label="Jump to setting"
						data-testid="settings-search"
						className="h-7 w-full rounded-md border border-border/70 bg-background/80 pl-8 pr-2 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-ring"
					/>
					{searchMatches.length > 0 && (
						<div
							role="listbox"
							aria-label="Matching settings"
							className="lh-surface-pop lh-pop-enter absolute left-0 top-full z-40 mt-1.5 w-72 rounded-lg border border-border bg-popover p-1 text-xs"
						>
							{searchMatches.map((item) => {
								const sec = navSections.find((n) => n.id === item.section);
								return (
									<button
										key={`${item.section}:${item.label}`}
										type="button"
										onClick={() => {
											setActive(item.section);
											setSearchQuery("");
										}}
										className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent"
									>
										<span className="truncate font-medium text-foreground">{item.label}</span>
										<span className="shrink-0 text-muted-foreground">{sec?.label ?? item.section}</span>
									</button>
								);
							})}
						</div>
					)}
				</div>
				{savedFlash && (
					<span
						role="status"
						data-testid="settings-saved-indicator"
						className="ml-auto inline-flex items-center gap-1 rounded-sm border border-border/70 bg-background/70 px-2 py-0.5 font-ui text-xs text-success"
					>
						<CheckIcon className="size-3" />
						Saved
					</span>
				)}
				<Hint
						// Esc closes through the shared interaction owner.
						label="Close"
						binding="escape"
						side="left"
					>
						<button
					type="button"
					aria-label="Close settings"
					data-testid="settings-close"
					className={`${savedFlash ? "" : "ml-auto "}flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground`}
					onClick={onClose}
				>
					<XIcon className="size-3.5" />
				</button>
					</Hint>
			</header>

			<div className="flex min-h-0 flex-1">
				{/* Left nav — calm grouped Source Sans 3 rail with ↑/↓ keyboard navigation. */}
				<nav
					aria-label="Settings sections"
					data-testid="settings-nav"
					onKeyDown={(e) => {
						if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
						const idx = navSections.findIndex((s) => s.id === selected);
						if (idx < 0) return;
						e.preventDefault();
						const nextIdx = (idx + (e.key === "ArrowDown" ? 1 : -1) + navSections.length) % navSections.length;
						const nextSection = navSections[nextIdx];
						if (!nextSection) return;
						setActive(nextSection.id);
						const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-testid="settings-nav-${nextSection.id}"]`);
						btn?.focus();
					}}
					className="flex min-h-0 w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border/80 bg-background/35 p-2.5"
				>
					{navSections.map((s, index) => {
						const isPluginItem = s.id.startsWith("plugin:");
						return (
							<div key={s.id} className="shrink-0">
								{index === SECTIONS.length && <hr className="my-2 border-border/60" />}
								{s.groupLabel && (
									<div className={`px-2.5 pb-1 text-xs font-medium text-muted-foreground/70 ${index === 0 ? "pt-0.5" : "pt-2.5"}`}>
										{s.groupLabel}
									</div>
								)}
								<button
									type="button"
									data-testid={`settings-nav-${s.id}`}
									aria-current={selected === s.id}
									className={`flex w-full items-center gap-2 break-words rounded-md px-2.5 py-1.5 text-left font-ui text-sm transition-colors ${
										isPluginItem ? "pl-5 text-xs " : ""
									}${
										selected === s.id
											? "bg-accent font-medium text-foreground"
											: "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
									}`}
									onClick={() => setActive(s.id)}
								>
									{s.icon && <s.icon aria-hidden="true" focusable="false" className="size-3.5 shrink-0" />}
									<span className="min-w-0 truncate">{s.label}</span>
								</button>
								{s.id === "plugins" && enabledPlugins.length > 0 && <hr className="my-2 border-border/60" />}
							</div>
						);
					})}
				</nav>

				{/* Content column — one section at a time, this scrolls — and
				    LOCKS while any MenuShell is open (owner ruling: no
				    scrolling with a dropdown down; MenuShell announces
				    open/close, the count keeps overlap honest). The lock
				    intercepts wheel/touch instead of hiding the scrollbar —
				    nothing may shift when the lock engages. */}
				<div
					ref={contentRef}
					className="min-w-0 flex-1 overflow-y-auto"
					data-testid="settings-content"
				>
					{error && !activePluginId && selected !== "plugins" && selected !== "core-plugins" && (
						<p
							role="alert"
							className="m-4 rounded-sm border border-error/40 px-3 py-2 text-xs text-error"
							data-testid="settings-error"
						>
							{error}
						</p>
					)}
					{selected === "plugins" || selected === "core-plugins" ? <PluginsSection origin={selected === "core-plugins" ? "core" : "community"} onOpenSettings={pluginId => setActive(`plugin:${pluginId}`)} />
						: activePlugin ? (
							<PluginSettingsPage
								key={`${activePlugin.info.id}/${activePlugin.info.revision}`}
								plugin={activePlugin}
								onBack={() => setActive(activePlugin.info.origin === "core" ? "core-plugins" : "plugins")}
							/>
						)
							: activePluginId !== null ? <p role="status" className="px-6 py-5 text-xs text-muted-foreground">Loading plugins…</p>
								: record === undefined ? (
						<p className="px-6 py-5 text-xs text-muted-foreground/70">
							Loading settings…
						</p>
					) : record === null ? (
						<div role="alert" className="flex items-center gap-3 px-6 py-5 text-xs text-muted-foreground/70">
							<span className="min-w-0 flex-1">Settings could not be loaded.</span>
							<button type="button" onClick={loadSettings} className="rounded-sm px-2 py-1 text-foreground hover:bg-accent">
								Retry
							</button>
						</div>
					) : (
						<div>
							{active === "general" && (
								<SettingsSection
									title="General"
									testid="section-general"
								>
									<UpdateSettings
										autoUpdate={record.general?.autoUpdate ?? true}
										onAutoUpdateChange={(on) =>
											void write("general", { ...record.general, autoUpdate: on })
										}
									/>
									<PracticeSettingsRows
										practice={record.practice}
										onPracticeChange={(next: PracticeSettings) => write("practice", next)}
									/>
								</SettingsSection>
							)}
							{active === "keys" && (
								<SettingsSection title="Providers" testid="section-keys">
									<KeysSection initialRow={initialRow ?? undefined} />
								</SettingsSection>
							)}
							{active === "agent" && (
								<SettingsSection
									title="Agent"
									testid="section-agent"
								>
									<AgentSection
										agent={record.agent}
										fileAccessError={fileAccessError}
										models={record.models}
										graph={record.graph}
										compaction={record.compaction}
										onModelsChange={(next: ModelsSettings) =>
											void write("models", next)
										}
										onSectionChange={(next: AgentSettings) =>
											write("agent", next)
										}
										onCompactionChange={(next: CompactionSettings) =>
											write("compaction", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "appearance" && (
								<SettingsSection
									title="Appearance"
									testid="section-appearance"
								>
									<AppearanceSection
										appearance={record.appearance}
										onSectionChange={(next: AppearanceSettings) =>
											write("appearance", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "graph" && (
								<SettingsSection
									title="Graph"
									testid="section-graph"
								>
									<GraphSection
										graph={record.graph}
										onSectionChange={(next: GraphSettings) =>
											write("graph", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "keyboard" && (
								<SettingsSection
									title="Keyboard"
									hint="Stored on this device"
									testid="section-keyboard"
								>
									<KeyboardSection />
								</SettingsSection>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
	return renderFrame ? renderFrame(frame) : frame;
}
