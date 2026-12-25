import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import * as Icons from "../components/icons.tsx";

const EXPECTED_ICONS: Record<string, string> = {
	ActivityIcon: "activity",
	AlertTriangleIcon: "alert-triangle",
	ArchiveIcon: "archive",
	ArrowDownIcon: "arrow-down",
	ArrowDownRightIcon: "arrow-down-right",
	ArrowLeftIcon: "arrow-left",
	ArrowRight: "arrow-right",
	ArrowRightIcon: "arrow-right",
	ArrowUpRight: "arrow-up-right",
	BookIcon: "book",
	BookOpenIcon: "book-open",
	BookOpenTextIcon: "book-open-text",
	BotIcon: "bot",
	CalculatorIcon: "calculator",
	CheckCircle2Icon: "check-circle-2",
	CheckIcon: "check",
	CheckSquareIcon: "check-square",
	ChevronDownIcon: "chevron-down",
	ChevronLeftIcon: "chevron-left",
	ChevronRight: "chevron-right",
	ChevronRightIcon: "chevron-right",
	ChevronUpIcon: "chevron-up",
	CircleAlertIcon: "circle-alert",
	CircleIcon: "circle",
	CircleX: "circle-x",
	CircleXIcon: "circle-x",
	ClipboardCheckIcon: "clipboard-check",
	CloudIcon: "cloud",
	CompassIcon: "compass",
	CopyIcon: "copy",
	CornerDownLeft: "corner-down-left",
	CornerDownLeftIcon: "corner-down-left",
	CornerDownRightIcon: "corner-down-right",
	DownloadIcon: "download",
	DumbbellIcon: "dumbbell",
	EllipsisIcon: "ellipsis",
	EraserIcon: "eraser",
	ExternalLinkIcon: "external-link",
	EyeIcon: "eye",
	EyeOffIcon: "eye-off",
	File: "file",
	FileArchive: "file-archive",
	FileAudio: "file-audio",
	FileCode: "file-code",
	FileImage: "file-image",
	FilePlus2Icon: "file-plus-2",
	FileSpreadsheet: "file-spreadsheet",
	FileSymlinkIcon: "file-symlink",
	FileText: "file-text",
	FileTextIcon: "file-text",
	FileVideo: "file-video",
	FlagIcon: "flag",
	FocusIcon: "focus",
	Folder: "folder",
	FolderIcon: "folder",
	FolderOpenIcon: "folder-open",
	FolderPlusIcon: "folder-plus",
	GraduationCapIcon: "graduation-cap",
	GripVertical: "grip-vertical",
	HammerIcon: "hammer",
	HighlighterIcon: "highlighter",
	KeyIcon: "key",
	KeyboardIcon: "keyboard",
	LayersIcon: "layers",
	LibraryIcon: "library",
	LightbulbIcon: "lightbulb",
	ListTreeIcon: "list-tree",
	Loader2Icon: "loader-2",
	MapIcon: "map",
	MaximizeIcon: "maximize",
	MessageCircleQuestion: "message-circle-question",
	MessageCircleQuestionIcon: "message-circle-question",
	MessageCircleReplyIcon: "message-circle-reply",
	MessageSquareIcon: "message-square",
	MessagesSquareIcon: "messages-square",
	Mic: "mic",
	MicIcon: "mic",
	MinusIcon: "minus",
	MoreHorizontalIcon: "more-horizontal",
	MoveUpRightIcon: "move-up-right",
	NotebookPenIcon: "notebook-pen",
	NotebookTextIcon: "notebook-text",
	PaletteIcon: "palette",
	PanelLeftCloseIcon: "panel-left-close",
	PanelLeftIcon: "panel-left",
	PanelLeftOpenIcon: "panel-left-open",
	PanelRightCloseIcon: "panel-right-close",
	PaperclipIcon: "paperclip",
	PenToolIcon: "pen-tool",
	Pencil: "pencil",
	PencilIcon: "pencil",
	PencilLineIcon: "pencil-line",
	PencilRulerIcon: "pencil-ruler",
	Pin: "pin",
	PinIcon: "pin",
	PinOff: "pin-off",
	PlayIcon: "play",
	PlugIcon: "plug",
	PlusIcon: "plus",
	PuzzleIcon: "puzzle",
	Quote: "quote",
	QuoteIcon: "quote",
	Redo2Icon: "redo-2",
	RefreshCw: "refresh-cw",
	RepeatIcon: "repeat",
	RotateCcwIcon: "rotate-ccw",
	ScrollTextIcon: "scroll-text",
	SearchIcon: "search",
	SendIcon: "send",
	Settings: "settings",
	SettingsIcon: "settings",
	ShieldCheckIcon: "shield-check",
	SlashIcon: "slash",
	SlidersHorizontalIcon: "sliders-horizontal",
	SparklesIcon: "sparkles",
	Square: "square",
	SquareIcon: "square",
	TagIcon: "tag",
	Trash2Icon: "trash-2",
	TrashIcon: "trash",
	TriangleIcon: "triangle",
	TriangleRightIcon: "triangle-right",
	TypeIcon: "type",
	Undo2Icon: "undo-2",
	UploadIcon: "upload",
	Volume2Icon: "volume-2",
	VolumeXIcon: "volume-x",
	WandSparklesIcon: "wand-sparkles",
	WaypointsIcon: "waypoints",
	WrenchIcon: "wrench",
	X: "x",
	XIcon: "x",
	ZoomInIcon: "zoom-in",
	ZoomOutIcon: "zoom-out",
};

function renderSvg(
	Component: Icons.SvgIcon | ((props: Icons.SvgIconProps) => React.ReactNode),
	props: Icons.SvgIconProps & Record<`data-${string}`, unknown> = {},
) {
	const html = renderToStaticMarkup(<Component {...props} />);
	const { document } = parseHTML(html);
	const svgs = document.querySelectorAll("svg");
	assert.equal(svgs.length, 1, `expected single <svg>, got: ${html}`);
	return { html, svg: svgs[0]! };
}

describe("components/icons", () => {
	it("exports all 134 required icon components", () => {
		const expectedNames = Object.keys(EXPECTED_ICONS);
		assert.equal(expectedNames.length, 134);

		const exportedComponents = Object.entries(Icons).filter(([, value]) => typeof value === "function");
		assert.equal(exportedComponents.length, 134);

		for (const name of expectedNames) {
			const icon = (Icons as Record<string, unknown>)[name];
			assert.equal(typeof icon, "function", `${name} should be exported as a component`);
		}
	});

	it("renders every exported icon as a valid house-style <svg> with data-icon", () => {
		for (const [name, expectedDataIcon] of Object.entries(EXPECTED_ICONS)) {
			const Icon = (Icons as Record<string, Icons.SvgIcon>)[name]!;
			const { svg } = renderSvg(Icon);

			assert.equal(svg.tagName.toLowerCase(), "svg", name);
			assert.equal(svg.getAttribute("data-icon"), expectedDataIcon, `${name} data-icon`);
			assert.equal(svg.getAttribute("viewBox"), "0 0 24 24", `${name} viewBox`);
			assert.equal(svg.getAttribute("fill"), "none", `${name} fill`);
			assert.equal(svg.getAttribute("stroke"), "currentColor", `${name} stroke`);
			assert.equal(svg.getAttribute("stroke-width"), "1.75", `${name} stroke-width`);
			assert.ok(["square", "round"].includes(svg.getAttribute("stroke-linecap") ?? ""), `${name} stroke-linecap`);
			assert.ok(["miter", "round"].includes(svg.getAttribute("stroke-linejoin") ?? ""), `${name} stroke-linejoin`);
			assert.equal(svg.getAttribute("aria-hidden"), "true", `${name} aria-hidden`);
			assert.ok(svg.children.length > 0, `${name} should contain SVG geometry`);
		}
	});

	it("forwards className and SVG props cleanly across all icons", () => {
		for (const [name, expectedDataIcon] of Object.entries(EXPECTED_ICONS)) {
			const Icon = (Icons as Record<string, Icons.SvgIcon>)[name]!;
			const { svg } = renderSvg(Icon, {
				className: "size-4 text-primary",
				"data-testid": `test-${expectedDataIcon}`,
			});

			assert.equal(svg.getAttribute("data-icon"), expectedDataIcon, name);
			assert.equal(svg.getAttribute("data-testid"), `test-${expectedDataIcon}`, name);
			assert.ok(svg.classList.contains("size-4"), `${name} forwards size-4`);
			assert.ok(svg.classList.contains("text-primary"), `${name} forwards text-primary`);
		}
	});

	it("supports size, strokeWidth, and aria overrides", () => {
		const { svg } = renderSvg(Icons.ChevronLeftIcon, {
			size: 14,
			strokeWidth: 2.5,
			"aria-hidden": false,
			"aria-label": "Previous",
		});

		assert.equal(svg.getAttribute("width"), "14");
		assert.equal(svg.getAttribute("height"), "14");
		assert.equal(svg.getAttribute("stroke-width"), "2.5");
		assert.equal(svg.getAttribute("aria-hidden"), "false");
		assert.equal(svg.getAttribute("aria-label"), "Previous");
	});

	it("aliases paired names to the same component", () => {
		const pairs: Array<[Icons.SvgIcon, Icons.SvgIcon]> = [
			[Icons.ArrowRight, Icons.ArrowRightIcon],
			[Icons.ChevronRight, Icons.ChevronRightIcon],
			[Icons.CircleX, Icons.CircleXIcon],
			[Icons.CornerDownLeft, Icons.CornerDownLeftIcon],
			[Icons.FileText, Icons.FileTextIcon],
			[Icons.Folder, Icons.FolderIcon],
			[Icons.MessageCircleQuestion, Icons.MessageCircleQuestionIcon],
			[Icons.Mic, Icons.MicIcon],
			[Icons.Pencil, Icons.PencilIcon],
			[Icons.Pin, Icons.PinIcon],
			[Icons.Quote, Icons.QuoteIcon],
			[Icons.Settings, Icons.SettingsIcon],
			[Icons.Square, Icons.SquareIcon],
			[Icons.X, Icons.XIcon],
		];

		for (const [shortName, suffixedName] of pairs) {
			assert.equal(shortName, suffixedName);
		}
	});

	it("renders outward/external-link icons with upward-right diagonal geometry", () => {
		for (const Icon of [Icons.ArrowUpRight, Icons.ExternalLinkIcon, Icons.MoveUpRightIcon]) {
			const { html, svg } = renderSvg(Icon);
			assert.ok(svg.querySelectorAll("path").length >= 2);
			assert.match(html, /d="M\d+ \d+ \d+ \d+"/);
		}
	});
});
