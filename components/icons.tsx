import type * as React from "react";

/**
 * Bespoke in-house SVG icon kit for Twig.
 *
 * House style: 24x24 grid, 1.75px stroke in currentColor, architectural
 * square caps and miter joins for rectilinear forms, round caps on open
 * circular arcs, and a stable `data-icon` attribute on every <svg> element.
 */

export type SvgIcon = React.ComponentType<React.SVGProps<SVGSVGElement>>;
export type LucideIcon = SvgIcon;

export interface SvgIconProps extends React.SVGProps<SVGSVGElement> {
	size?: number | string;
}

interface IconGeometry {
	cap?: "square" | "round" | "butt";
	join?: "miter" | "round" | "bevel";
}

function createIcon(dataIcon: string, content: React.ReactNode, geometry?: IconGeometry) {
	const defaultCap = geometry?.cap ?? "square";
	const defaultJoin = geometry?.join ?? "miter";
	function Icon({
		className,
		size = 24,
		width,
		height,
		fill = "none",
		stroke = "currentColor",
		strokeWidth = 1.75,
		strokeLinecap = defaultCap,
		strokeLinejoin = defaultJoin,
		"aria-hidden": ariaHidden = "true",
		...props
	}: SvgIconProps) {
		return (
			<svg
				viewBox="0 0 24 24"
				width={width ?? size}
				height={height ?? size}
				fill={fill}
				stroke={stroke}
				strokeWidth={strokeWidth}
				strokeLinecap={strokeLinecap}
				strokeLinejoin={strokeLinejoin}
				aria-hidden={ariaHidden}
				data-icon={dataIcon}
				className={className}
				{...props}
			>
				{content}
			</svg>
		);
	}
	Icon.displayName = dataIcon;
	return Icon;
}

function Dot({ x, y }: { x: number; y: number }) {
	return <rect x={x} y={y} width={1.75} height={1.75} fill="currentColor" stroke="none" />;
}

export const ActivityIcon = /*#__PURE__*/ createIcon(
	"activity",
	<path d="M2.5 12H6l3-7 5 14 3.5-7h4" />,
);

export const AlertTriangleIcon = /*#__PURE__*/ createIcon(
	"alert-triangle",
	<>
		<path d="M12 3.5 21 19.5H3L12 3.5Z" />
		<path d="M12 9.5v4" />
		<Dot x={11.125} y={15.75} />
	</>,
	{ join: "round" },
);

export const ArchiveIcon = /*#__PURE__*/ createIcon(
	"archive",
	<>
		<rect x="3" y="4" width="18" height="4.5" />
		<path d="M5 8.5V20h14V8.5" />
		<path d="M9.5 13h5" />
	</>,
);

export const ArrowDownIcon = /*#__PURE__*/ createIcon(
	"arrow-down",
	<>
		<path d="M12 4.5v14.5" />
		<path d="m6.5 13.5 5.5 5.5 5.5-5.5" />
	</>,
);

export const ArrowDownRightIcon = /*#__PURE__*/ createIcon(
	"arrow-down-right",
	<>
		<path d="M7 7 17 17" />
		<path d="M17 8.5V17H8.5" />
	</>,
);

export const ArrowLeftIcon = /*#__PURE__*/ createIcon(
	"arrow-left",
	<>
		<path d="M19.5 12H5" />
		<path d="m10.5 6.5-5.5 5.5 5.5 5.5" />
	</>,
);

export const ArrowRightIcon = /*#__PURE__*/ createIcon(
	"arrow-right",
	<>
		<path d="M4.5 12H19" />
		<path d="m13.5 6.5 5.5 5.5-5.5 5.5" />
	</>,
);
export const ArrowRight = ArrowRightIcon;

export const ArrowUpRight = /*#__PURE__*/ createIcon(
	"arrow-up-right",
	<>
		<path d="M7 17 17 7" />
		<path d="M8.5 7H17v8.5" />
	</>,
);

export const BookIcon = /*#__PURE__*/ createIcon(
	"book",
	<>
		<path d="M5 3.5h14v17H7a2 2 0 0 1-2-2v-15Z" />
		<path d="M5 17h14" />
		<path d="M8.5 3.5V17" />
	</>,
);

export const BookOpenIcon = /*#__PURE__*/ createIcon(
	"book-open",
	<>
		<path d="M12 8v12" />
		<path d="M3 5h6a3 3 0 0 1 3 3v12a2.5 2.5 0 0 0-2.5-2.5H3V5Z" />
		<path d="M21 5h-6a3 3 0 0 0-3 3v12a2.5 2.5 0 0 1 2.5-2.5H21V5Z" />
	</>,
);

export const BookOpenTextIcon = /*#__PURE__*/ createIcon(
	"book-open-text",
	<>
		<path d="M12 8v12" />
		<path d="M3 5h6a3 3 0 0 1 3 3v12a2.5 2.5 0 0 0-2.5-2.5H3V5Z" />
		<path d="M21 5h-6a3 3 0 0 0-3 3v12a2.5 2.5 0 0 1 2.5-2.5H21V5Z" />
		<path d="M6 9.5h3" />
		<path d="M6 13h3" />
		<path d="M15 9.5h3" />
		<path d="M15 13h3" />
	</>,
);

export const BotIcon = /*#__PURE__*/ createIcon(
	"bot",
	<>
		<path d="M12 3.5V7" />
		<rect x="4.5" y="7" width="15" height="13" />
		<path d="M2 12.5h2.5" />
		<path d="M19.5 12.5H22" />
		<path d="M9.5 12v2" />
		<path d="M14.5 12v2" />
	</>,
);

export const CalculatorIcon = /*#__PURE__*/ createIcon(
	"calculator",
	<>
		<rect x="4.5" y="3" width="15" height="18" />
		<rect x="7.5" y="6" width="9" height="3.5" />
		<path d="M8 13h1.5" />
		<path d="M11.25 13h1.5" />
		<path d="M14.5 13H16" />
		<path d="M8 16.5h1.5" />
		<path d="M11.25 16.5h1.5" />
		<path d="M14.5 16.5H16" />
	</>,
);

export const CheckIcon = /*#__PURE__*/ createIcon(
	"check",
	<path d="m5 12.5 4.5 4.5L19 7" />,
);

export const CheckCircle2Icon = /*#__PURE__*/ createIcon(
	"check-circle-2",
	<>
		<circle cx="12" cy="12" r="9" />
		<path d="m8.5 12.25 2.25 2.25 4.75-4.75" />
	</>,
);

export const CheckSquareIcon = /*#__PURE__*/ createIcon(
	"check-square",
	<>
		<rect x="4" y="4" width="16" height="16" />
		<path d="m8.5 12.25 2.25 2.25 4.75-4.75" />
	</>,
);

export const ChevronDownIcon = /*#__PURE__*/ createIcon(
	"chevron-down",
	<path d="m6 9 6 6 6-6" />,
);

export const ChevronLeftIcon = /*#__PURE__*/ createIcon(
	"chevron-left",
	<path d="m15 6-6 6 6 6" />,
);

export const ChevronRightIcon = /*#__PURE__*/ createIcon(
	"chevron-right",
	<path d="m9 6 6 6-6 6" />,
);
export const ChevronRight = ChevronRightIcon;

export const ChevronUpIcon = /*#__PURE__*/ createIcon(
	"chevron-up",
	<path d="m6 15 6-6 6 6" />,
);

export const CircleAlertIcon = /*#__PURE__*/ createIcon(
	"circle-alert",
	<>
		<circle cx="12" cy="12" r="9" />
		<path d="M12 8v4.5" />
		<Dot x={11.125} y={15.125} />
	</>,
);

export const CircleIcon = /*#__PURE__*/ createIcon(
	"circle",
	<circle cx="12" cy="12" r="9" />,
);

export const CircleXIcon = /*#__PURE__*/ createIcon(
	"circle-x",
	<>
		<circle cx="12" cy="12" r="9" />
		<path d="m9 9 6 6" />
		<path d="m15 9-6 6" />
	</>,
);
export const CircleX = CircleXIcon;

export const ClipboardCheckIcon = /*#__PURE__*/ createIcon(
	"clipboard-check",
	<>
		<rect x="8.5" y="2.5" width="7" height="3.5" />
		<path d="M8.5 4.5H5v16.5h14V4.5h-3.5" />
		<path d="m9 13 2 2 4.5-4.5" />
	</>,
);

export const CloudIcon = /*#__PURE__*/ createIcon(
	"cloud",
	<path d="M17.5 18H7a4.5 4.5 0 0 1-.8-8.93A6 6 0 0 1 17.8 8.2 4 4 0 0 1 17.5 18Z" />,
	{ cap: "round", join: "round" },
);

export const CompassIcon = /*#__PURE__*/ createIcon(
	"compass",
	<>
		<circle cx="12" cy="12" r="9" />
		<polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5" />
	</>,
);

export const CopyIcon = /*#__PURE__*/ createIcon(
	"copy",
	<>
		<rect x="9" y="9" width="11" height="11" />
		<path d="M9 15H4V4h11v5" />
	</>,
);

export const CornerDownLeftIcon = /*#__PURE__*/ createIcon(
	"corner-down-left",
	<>
		<path d="M19 5v9H6" />
		<path d="m10 10-4 4 4 4" />
	</>,
);
export const CornerDownLeft = CornerDownLeftIcon;

export const CornerDownRightIcon = /*#__PURE__*/ createIcon(
	"corner-down-right",
	<>
		<path d="M5 5v9h13" />
		<path d="m14 10 4 4-4 4" />
	</>,
);

export const DownloadIcon = /*#__PURE__*/ createIcon(
	"download",
	<>
		<path d="M12 3.5V15" />
		<path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
		<path d="M4 16v4h16v-4" />
	</>,
);

export const DumbbellIcon = /*#__PURE__*/ createIcon(
	"dumbbell",
	<>
		<path d="m9.5 14.5 5-5" />
		<polygon points="11.5 6.5 13.5 4.5 19.5 10.5 17.5 12.5" />
		<path d="m16.5 4.5 1.5-1.5 3 3-1.5 1.5" />
		<polygon points="4.5 13.5 6.5 11.5 12.5 17.5 10.5 19.5" />
		<path d="M4.5 16.5 3 18l3 3 1.5-1.5" />
	</>,
);

export const EllipsisIcon = /*#__PURE__*/ createIcon(
	"ellipsis",
	<>
		<Dot x={4.5} y={11.125} />
		<Dot x={11.125} y={11.125} />
		<Dot x={17.75} y={11.125} />
	</>,
);

export const EraserIcon = /*#__PURE__*/ createIcon(
	"eraser",
	<>
		<path d="m7 20-4-4 10-10 6.5 6.5L12 20H7Z" />
		<path d="M7 20h14" />
		<path d="m6.5 12.5 6.5 6.5" />
	</>,
);

export const ExternalLinkIcon = /*#__PURE__*/ createIcon(
	"external-link",
	<>
		<path d="M14 4h6v6" />
		<path d="M10 14 20 4" />
		<path d="M18 13v7H4V6h7" />
	</>,
);

export const EyeIcon = /*#__PURE__*/ createIcon(
	"eye",
	<>
		<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
		<circle cx="12" cy="12" r="2.75" />
	</>,
);

export const EyeOffIcon = /*#__PURE__*/ createIcon(
	"eye-off",
	<>
		<path d="M9.9 5.9A9.5 9.5 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.8 16.8 0 0 1-3.3 4.1" />
		<path d="M6.2 7.5A16.7 16.7 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.4 9.4 0 0 0 3.7-.7" />
		<path d="M9.8 9.9a3 3 0 0 0 4.3 4.3" />
		<path d="M3 3l18 18" />
	</>,
);

export const File = /*#__PURE__*/ createIcon(
	"file",
	<>
		<path d="M6 3h8l5 5v13H6V3Z" />
		<path d="M14 3v5h5" />
	</>,
);

export const FileArchive = /*#__PURE__*/ createIcon(
	"file-archive",
	<>
		<path d="M6 3h8l5 5v13H6V3Z" />
		<path d="M14 3v5h5" />
		<path d="M11 6.5v1" />
		<path d="M11 10v1" />
		<path d="M11 13.5v1" />
		<rect x="9.5" y="16.5" width="3" height="2.25" />
	</>,
);

export const FileAudio = /*#__PURE__*/ createIcon(
	"file-audio",
	<>
		<path d="M6 3h8l5 5v13H6V3Z" />
		<path d="M14 3v5h5" />
		<path d="M9.5 14v3" />
		<path d="M12.5 11.5v6" />
		<path d="M15.5 13v4" />
	</>,
);

export const FileCode = /*#__PURE__*/ createIcon(
	"file-code",
	<>
		<path d="M6 3h8l5 5v13H6V3Z" />
		<path d="M14 3v5h5" />
		<path d="m10.5 13-2 2 2 2" />
		<path d="m14.5 13 2 2-2 2" />
	</>,
);

export const FileImage = /*#__PURE__*/ createIcon(
	"file-image",
	<>
		<path d="M6 3h8l5 5v13H6V3Z" />
		<path d="M14 3v5h5" />
		<circle cx="10" cy="12" r="1.25" />
		<path d="m19 18-4.5-4.5L9.5 18.5" />
	</>,
);

export const FilePlus2Icon = /*#__PURE__*/ createIcon(
	"file-plus-2",
	<>
		<path d="M6 12V3h8l5 5v13h-8" />
		<path d="M14 3v5h5" />
		<path d="M6 15.5v5.5" />
		<path d="M3.25 18.25h5.5" />
	</>,
);

export const FileSpreadsheet = /*#__PURE__*/ createIcon(
	"file-spreadsheet",
	<>
		<path d="M6 3h8l5 5v13H6V3Z" />
		<path d="M14 3v5h5" />
		<rect x="9" y="11.5" width="7" height="6" />
		<path d="M9 14.5h7" />
		<path d="M12.5 11.5v6" />
	</>,
);

export const FileSymlinkIcon = /*#__PURE__*/ createIcon(
	"file-symlink",
	<>
		<path d="M6 12V3h8l5 5v13H6v-2" />
		<path d="M14 3v5h5" />
		<path d="M4 19.5c1.5-3 4-4.5 7-4.5" />
		<path d="m9 12 3 3-3 3" />
	</>,
);

export const FileTextIcon = /*#__PURE__*/ createIcon(
	"file-text",
	<>
		<path d="M6 3h8l5 5v13H6V3Z" />
		<path d="M14 3v5h5" />
		<path d="M9.5 12.5h6" />
		<path d="M9.5 16.5h6" />
	</>,
);
export const FileText = FileTextIcon;

export const FileVideo = /*#__PURE__*/ createIcon(
	"file-video",
	<>
		<path d="M6 3h8l5 5v13H6V3Z" />
		<path d="M14 3v5h5" />
		<polygon points="10.5 12 15.5 15 10.5 18 10.5 12" />
	</>,
);

export const FocusIcon = /*#__PURE__*/ createIcon(
	"focus",
	<>
		<circle cx="12" cy="12" r="3" />
		<path d="M8 4H4v4" />
		<path d="M16 4h4v4" />
		<path d="M4 16v4h4" />
		<path d="M20 16v4h-4" />
	</>,
);

export const FolderIcon = /*#__PURE__*/ createIcon(
	"folder",
	<path d="M3 6h6l2 2h10v11H3V6Z" />,
);
export const Folder = FolderIcon;

export const FolderOpenIcon = /*#__PURE__*/ createIcon(
	"folder-open",
	<>
		<path d="M3 19V6h6l2 2h8v3" />
		<path d="m3 19 3-8h16l-3 8H3Z" />
	</>,
);

export const FolderPlusIcon = /*#__PURE__*/ createIcon(
	"folder-plus",
	<>
		<path d="M3 6h6l2 2h10v11H3V6Z" />
		<path d="M12 11v5" />
		<path d="M9.5 13.5h5" />
	</>,
);

export const GraduationCapIcon = /*#__PURE__*/ createIcon(
	"graduation-cap",
	<>
		<polygon points="12 4 22 9 12 14 2 9 12 4" />
		<path d="M6 11v5.5c0 1.5 2.7 3 6 3s6-1.5 6-3V11" />
		<path d="M20 10v6" />
	</>,
);

export const GripVertical = /*#__PURE__*/ createIcon(
	"grip-vertical",
	<>
		<Dot x={8.25} y={4.5} />
		<Dot x={14} y={4.5} />
		<Dot x={8.25} y={11.125} />
		<Dot x={14} y={11.125} />
		<Dot x={8.25} y={17.75} />
		<Dot x={14} y={17.75} />
	</>,
);

export const HammerIcon = /*#__PURE__*/ createIcon(
	"hammer",
	<>
		<path d="m14 11-9.5 9.5" />
		<path d="m11 7 2-2 6 6-2 2" />
		<path d="m13 5 3.5-1.5 4 4L19 11" />
	</>,
);

export const FlagIcon = /*#__PURE__*/ createIcon(
	"flag",
	<>
		<path d="M5 20.5V4" />
		<path d="M5 4.5h13l-2.5 4.5L18 13.5H5" />
	</>,
);

export const HighlighterIcon = /*#__PURE__*/ createIcon(
	"highlighter",
	<>
		<path d="m9 11-5 5v3h3l5-5" />
		<path d="m14.5 3.5 6 6-8.5 8.5-6-6 8.5-8.5Z" />
	</>,
);

export const KeyIcon = /*#__PURE__*/ createIcon(
	"key",
	<>
		<circle cx="7.5" cy="15.5" r="4" />
		<path d="m10.5 12.5 9-9" />
		<path d="m16.5 6.5 2.5 2.5" />
		<path d="m14 9 2 2" />
	</>,
);

export const KeyboardIcon = /*#__PURE__*/ createIcon(
	"keyboard",
	<>
		<rect x="2.5" y="5.5" width="19" height="13" />
		<path d="M6 9.5h1.5" />
		<path d="M10.5 9.5H12" />
		<path d="M15 9.5h3" />
		<path d="M6 12.5h3" />
		<path d="M12 12.5h1.5" />
		<path d="M16.5 12.5H18" />
		<path d="M7.5 15.5h9" />
	</>,
);

export const LayersIcon = /*#__PURE__*/ createIcon(
	"layers",
	<>
		<polygon points="12 3 21 8 12 13 3 8 12 3" />
		<path d="m3 12.5 9 5 9-5" />
		<path d="m3 17 9 5 9-5" />
	</>,
);

export const LibraryIcon = /*#__PURE__*/ createIcon(
	"library",
	<>
		<path d="M4.5 20V6" />
		<path d="M8.5 20V4" />
		<path d="M12.5 20V8" />
		<path d="m16 6 4 13.5" />
		<path d="M3 20h18" />
	</>,
);

export const LightbulbIcon = /*#__PURE__*/ createIcon(
	"lightbulb",
	<>
		<path d="M9 17.5h6" />
		<path d="M10 20.5h4" />
		<path d="M12 3.5a5.75 5.75 0 0 0-3.5 10.3c.65.5 1 1.25 1 2.05V16h5v-.15c0-.8.35-1.55 1-2.05A5.75 5.75 0 0 0 12 3.5Z" />
	</>,
	{ cap: "round", join: "round" },
);

export const ListTreeIcon = /*#__PURE__*/ createIcon(
	"list-tree",
	<>
		<path d="M21 6H10" />
		<path d="M21 12h-9" />
		<path d="M21 18h-9" />
		<path d="M4 5v13h3.5" />
		<path d="M4 12h3.5" />
	</>,
);

export const Loader2Icon = /*#__PURE__*/ createIcon(
	"loader-2",
	<path d="M21 12a9 9 0 1 1-6.219-8.56" />,
	{ cap: "round" },
);

export const MoreHorizontalIcon = /*#__PURE__*/ createIcon(
	"more-horizontal",
	<>
		<Dot x={4.125} y={11.125} />
		<Dot x={11.125} y={11.125} />
		<Dot x={18.125} y={11.125} />
	</>,
);

export const MapIcon = /*#__PURE__*/ createIcon(
	"map",
	<>
		<polygon points="3 6 9 3.5 15 6 21 3.5 21 18 15 20.5 9 18 3 20.5 3 6" />
		<path d="M9 3.5V18" />
		<path d="M15 6v14.5" />
	</>,
);

export const MaximizeIcon = /*#__PURE__*/ createIcon(
	"maximize",
	<>
		<path d="M8 4H4v4" />
		<path d="M16 4h4v4" />
		<path d="M4 16v4h4" />
		<path d="M20 16v4h-4" />
	</>,
);

export const MessageCircleQuestionIcon = /*#__PURE__*/ createIcon(
	"message-circle-question",
	<>
		<path d="M12 21a9 9 0 1 0-7.8-4.5L3 21l4.5-1.2A8.96 8.96 0 0 0 12 21Z" />
		<path d="M9.5 9.25a2.5 2.5 0 0 1 4.75.75c0 1.5-2.25 2-2.25 3.25" />
		<Dot x={11.125} y={15.75} />
	</>,
);
export const MessageCircleQuestion = MessageCircleQuestionIcon;

export const MessageCircleReplyIcon = /*#__PURE__*/ createIcon(
	"message-circle-reply",
	<>
		<path d="M12 21a9 9 0 1 0-7.8-4.5L3 21l4.5-1.2A8.96 8.96 0 0 0 12 21Z" />
		<path d="m10 9-3 3 3 3" />
		<path d="M7 12h6a2.5 2.5 0 0 1 2.5 2.5V15" />
	</>,
);

export const MessageSquareIcon = /*#__PURE__*/ createIcon(
	"message-square",
	<path d="M4 4h16v12H8l-4 4V4Z" />,
);

export const MessagesSquareIcon = /*#__PURE__*/ createIcon(
	"messages-square",
	<>
		<path d="M4 4h11v8H7l-3 3V4Z" />
		<path d="M15 8h5v10l-3-3H9v-3" />
	</>,
);

export const MicIcon = /*#__PURE__*/ createIcon(
	"mic",
	<>
		<rect x="9" y="3" width="6" height="10" rx="3" />
		<path d="M5 10v2a7 7 0 0 0 14 0v-2" />
		<path d="M12 19v2" />
		<path d="M9 21h6" />
	</>,
);
export const Mic = MicIcon;

export const MinusIcon = /*#__PURE__*/ createIcon(
	"minus",
	<path d="M5 12h14" />,
);

export const MoveUpRightIcon = /*#__PURE__*/ createIcon(
	"move-up-right",
	<>
		<path d="M5 19 19 5" />
		<path d="M11 5h8v8" />
	</>,
);

export const NotebookPenIcon = /*#__PURE__*/ createIcon(
	"notebook-pen",
	<>
		<path d="M15 3H5v18h14v-6" />
		<path d="M3 7h4" />
		<path d="M3 12h4" />
		<path d="M3 17h4" />
		<path d="m18.5 4.5 2.5 2.5-7 7-3 .5.5-3 7-7Z" />
	</>,
);

export const NotebookTextIcon = /*#__PURE__*/ createIcon(
	"notebook-text",
	<>
		<rect x="5" y="3" width="15" height="18" />
		<path d="M3 7h4" />
		<path d="M3 12h4" />
		<path d="M3 17h4" />
		<path d="M10 8.5h6" />
		<path d="M10 12h6" />
		<path d="M10 15.5h4" />
	</>,
);

export const PaletteIcon = /*#__PURE__*/ createIcon(
	"palette",
	<>
		<path d="M12 21a9 9 0 1 1 9-9c0 2.2-1.8 3.5-3.5 3.5h-1.8a1.5 1.5 0 0 0-1.5 1.5c0 .8.4 1.3.7 1.8.4.6 0 2.2-2.9 2.2Z" />
		<Dot x={7.5} y={10} />
		<Dot x={10.5} y={6.5} />
		<Dot x={15} y={8} />
	</>,
);

export const PanelLeftCloseIcon = /*#__PURE__*/ createIcon(
	"panel-left-close",
	<>
		<rect x="3" y="4" width="18" height="16" />
		<path d="M9 4v16" />
		<path d="m16 9.5-2.5 2.5 2.5 2.5" />
	</>,
);

export const PanelLeftIcon = /*#__PURE__*/ createIcon(
	"panel-left",
	<>
		<rect x="3" y="4" width="18" height="16" />
		<path d="M9 4v16" />
	</>,
);

export const PanelLeftOpenIcon = /*#__PURE__*/ createIcon(
	"panel-left-open",
	<>
		<rect x="3" y="4" width="18" height="16" />
		<path d="M9 4v16" />
		<path d="m14 9.5 2.5 2.5-2.5 2.5" />
	</>,
);

export const PanelRightCloseIcon = /*#__PURE__*/ createIcon(
	"panel-right-close",
	<>
		<rect x="3" y="4" width="18" height="16" />
		<path d="M15 4v16" />
		<path d="m8 9.5 2.5 2.5L8 14.5" />
	</>,
);

export const PaperclipIcon = /*#__PURE__*/ createIcon(
	"paperclip",
	<path d="m16 6-7.5 7.5a2.12 2.12 0 0 0 3 3L19 9a4.24 4.24 0 0 0-6-6L5.5 10.5a6.36 6.36 0 0 0 9 9L20 14" />,
);

export const PenToolIcon = /*#__PURE__*/ createIcon(
	"pen-tool",
	<>
		<path d="m12 19 7-7 3 3-7 7-3-3Z" />
		<path d="m18 13-1.5-7.5L3 3l2.5 13.5L13 18l5-5Z" />
		<path d="m3 3 7.5 7.5" />
		<circle cx="11.5" cy="11.5" r="1.5" />
	</>,
);

export const PencilIcon = /*#__PURE__*/ createIcon(
	"pencil",
	<>
		<path d="M16.5 3.5 20.5 7.5 8.5 19.5 4 20l.5-4.5L16.5 3.5Z" />
		<path d="m14 6 4 4" />
	</>,
);
export const Pencil = PencilIcon;

export const PencilLineIcon = /*#__PURE__*/ createIcon(
	"pencil-line",
	<>
		<path d="M16.5 3.5 20.5 7.5 8.5 19.5 4 20l.5-4.5L16.5 3.5Z" />
		<path d="m14 6 4 4" />
		<path d="M13 20h7" />
	</>,
);

export const PencilRulerIcon = /*#__PURE__*/ createIcon(
	"pencil-ruler",
	<>
		<path d="M13 7 8 2 2 8l5 5" />
		<path d="m11 17 5 5 6-6-5-5" />
		<path d="M18.5 3.5 20.5 5.5 7.5 18.5 4 20l1.5-3.5L18.5 3.5Z" />
	</>,
);

export const PinIcon = /*#__PURE__*/ createIcon(
	"pin",
	<>
		<path d="M12 17v4.5" />
		<path d="M9 10.5V5H7V3h10v2h-2v5.5l2.5 3.5v2H6.5v-2L9 10.5Z" />
	</>,
);
export const Pin = PinIcon;

export const PinOff = /*#__PURE__*/ createIcon(
	"pin-off",
	<>
		<path d="M12 17v4.5" />
		<path d="M9 5V3h8v2h-2v5.5l2.5 3.5v2h-.5" />
		<path d="M10.5 16H6.5v-2L9 10.5V9" />
		<path d="M3.5 3.5 20.5 20.5" />
	</>,
);

export const PlayIcon = /*#__PURE__*/ createIcon(
	"play",
	<polygon points="6 4 20 12 6 20 6 4" />,
);

export const PlugIcon = /*#__PURE__*/ createIcon(
	"plug",
	<>
		<path d="M12 21.5V17" />
		<path d="M9 8V3" />
		<path d="M15 8V3" />
		<path d="M6 8h12v4a6 6 0 0 1-12 0V8Z" />
	</>,
);

export const PlusIcon = /*#__PURE__*/ createIcon(
	"plus",
	<>
		<path d="M12 5v14" />
		<path d="M5 12h14" />
	</>,
);

export const PuzzleIcon = /*#__PURE__*/ createIcon(
	"puzzle",
	<path d="M4.5 6.5h4.5a2 2 0 1 1 4 0h4.5v4.5a2 2 0 1 1 0 4v4.5H13a2 2 0 1 0-4 0H4.5V15a2 2 0 1 0 0-4V6.5Z" />,
);

export const QuoteIcon = /*#__PURE__*/ createIcon(
	"quote",
	<>
		<path d="M4 12h6V6H4v6Zm6 0v2a4 4 0 0 1-4 4" />
		<path d="M14 12h6V6h-6v6Zm6 0v2a4 4 0 0 1-4 4" />
	</>,
);
export const Quote = QuoteIcon;

export const Redo2Icon = /*#__PURE__*/ createIcon(
	"redo-2",
	<>
		<path d="m15 14 4-4-4-4" />
		<path d="M19 10H9a5 5 0 0 0 0 10h3" />
	</>,
);

export const RefreshCw = /*#__PURE__*/ createIcon(
	"refresh-cw",
	<>
		<path d="M20 11a8 8 0 0 0-13.66-5.66L4 7.5" />
		<path d="M4 3.5v4h4" />
		<path d="M4 13a8 8 0 0 0 13.66 5.66L20 16.5" />
		<path d="M20 20.5v-4h-4" />
	</>,
	{ cap: "round", join: "round" },
);

export const RepeatIcon = /*#__PURE__*/ createIcon(
	"repeat",
	<>
		<path d="m16 3 3 3-3 3" />
		<path d="M5 11V6h14" />
		<path d="m8 21-3-3 3-3" />
		<path d="M19 13v5H5" />
	</>,
);

export const RotateCcwIcon = /*#__PURE__*/ createIcon(
	"rotate-ccw",
	<>
		<path d="M4 12a8 8 0 1 0 2.34-5.66L4 8.5" />
		<path d="M4 4v4.5h4.5" />
	</>,
	{ cap: "round", join: "round" },
);

export const ScrollTextIcon = /*#__PURE__*/ createIcon(
	"scroll-text",
	<>
		<path d="M8 20H5a2 2 0 0 1-2-2v-1h13v1a2 2 0 0 0 2 2H8Z" />
		<path d="M6 17V5a2 2 0 0 1 2-2h11v2a2 2 0 0 0-2 2v10" />
		<path d="M19 3a2 2 0 0 1 2 2v1h-4" />
		<path d="M9.5 8h4.5" />
		<path d="M9.5 11.5h4.5" />
	</>,
);

export const SearchIcon = /*#__PURE__*/ createIcon(
	"search",
	<>
		<circle cx="10.5" cy="10.5" r="6.5" />
		<path d="m15.5 15.5 4.5 4.5" />
	</>,
);

export const SendIcon = /*#__PURE__*/ createIcon(
	"send",
	<>
		<path d="M20.5 3.5 3.5 10.5l6.5 3 3 6.5 7.5-16.5Z" />
		<path d="m10 13.5 10.5-10" />
	</>,
	{ join: "round" },
);

export const SettingsIcon = /*#__PURE__*/ createIcon(
	"settings",
	<>
		<circle cx="12" cy="12" r="3" />
		<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
	</>,
	{ cap: "round", join: "round" },
);
export const Settings = SettingsIcon;

export const ShieldCheckIcon = /*#__PURE__*/ createIcon(
	"shield-check",
	<>
		<path d="M12 3 4.5 6v6c0 4.8 3.2 7.8 7.5 9 4.3-1.2 7.5-4.2 7.5-9V6L12 3Z" />
		<path d="m9 12 2 2 4-4" />
	</>,
);

export const SlashIcon = /*#__PURE__*/ createIcon(
	"slash",
	<path d="M19 5 5 19" />,
);

export const SlidersHorizontalIcon = /*#__PURE__*/ createIcon(
	"sliders-horizontal",
	<>
		<path d="M3.5 6h5" />
		<path d="M12.5 6h8" />
		<path d="M10.5 3.5v5" />
		<path d="M3.5 12h11" />
		<path d="M18.5 12h2" />
		<path d="M16.5 9.5v5" />
		<path d="M3.5 18h3" />
		<path d="M10.5 18h10" />
		<path d="M8.5 15.5v5" />
	</>,
);

export const SparklesIcon = /*#__PURE__*/ createIcon(
	"sparkles",
	<>
		<path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z" />
		<path d="M19 16v3" />
		<path d="M17.5 17.5h3" />
		<path d="M5 4v2.5" />
		<path d="M3.75 5.25h2.5" />
	</>,
);

export const SquareIcon = /*#__PURE__*/ createIcon(
	"square",
	<rect x="4" y="4" width="16" height="16" />,
);
export const Square = SquareIcon;

export const TagIcon = /*#__PURE__*/ createIcon(
	"tag",
	<>
		<path d="M12.5 3H4v8.5l8.5 8.5L21 11.5 12.5 3Z" />
		<Dot x={7.5} y={7} />
	</>,
);

export const Trash2Icon = /*#__PURE__*/ createIcon(
	"trash-2",
	<>
		<path d="M4 6h16" />
		<path d="M9 6V3.5h6V6" />
		<path d="M6 6v14.5h12V6" />
		<path d="M10 10.5v6" />
		<path d="M14 10.5v6" />
	</>,
);

export const TrashIcon = /*#__PURE__*/ createIcon(
	"trash",
	<>
		<path d="M4 6h16" />
		<path d="M9 6V3.5h6V6" />
		<path d="M6 6v14.5h12V6" />
	</>,
);

export const TriangleIcon = /*#__PURE__*/ createIcon(
	"triangle",
	<polygon points="12 4 21 19 3 19" />,
);

// Right angle at bottom-right; consumers such as ScratchpadPanel apply -scale-x-100 when flipping.
export const TriangleRightIcon = /*#__PURE__*/ createIcon(
	"triangle-right",
	<polygon points="20 4 20 20 4 20" />,
);

export const TypeIcon = /*#__PURE__*/ createIcon(
	"type",
	<>
		<path d="M5 7V4h14v3" />
		<path d="M12 4v16" />
		<path d="M9 20h6" />
	</>,
);

export const Undo2Icon = /*#__PURE__*/ createIcon(
	"undo-2",
	<>
		<path d="m9 14-4-4 4-4" />
		<path d="M5 10h10a5 5 0 0 1 0 10h-3" />
	</>,
);

export const UploadIcon = /*#__PURE__*/ createIcon(
	"upload",
	<>
		<path d="M12 15V3.5" />
		<path d="m7.5 8 4.5-4.5L16.5 8" />
		<path d="M4 16v4h16v-4" />
	</>,
);

export const Volume2Icon = /*#__PURE__*/ createIcon(
	"volume-2",
	<>
		<polygon points="3 9.5 8 9.5 13 4.5 13 19.5 8 14.5 3 14.5 3 9.5" />
		<path d="M16.5 8.5a5 5 0 0 1 0 7" />
		<path d="M19.5 6a8.5 8.5 0 0 1 0 12" />
	</>,
	{ cap: "round" },
);

export const VolumeXIcon = /*#__PURE__*/ createIcon(
	"volume-x",
	<>
		<polygon points="3 9.5 8 9.5 13 4.5 13 19.5 8 14.5 3 14.5 3 9.5" />
		<path d="m16.5 9.5 5 5" />
		<path d="m21.5 9.5-5 5" />
	</>,
);

export const WandSparklesIcon = /*#__PURE__*/ createIcon(
	"wand-sparkles",
	<>
		<path d="m3.5 20.5 12-12" />
		<path d="m13 7.5 3.5 3.5" />
		<path d="m18.5 2.5.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" />
		<path d="M6 5v2" />
		<path d="M5 6h2" />
		<path d="M19 13v2" />
		<path d="M18 14h2" />
	</>,
);

export const WaypointsIcon = /*#__PURE__*/ createIcon(
	"waypoints",
	<>
		<circle cx="12" cy="4.5" r="2.25" />
		<circle cx="5" cy="12" r="2.25" />
		<circle cx="19" cy="12" r="2.25" />
		<circle cx="12" cy="19.5" r="2.25" />
		<path d="m10.4 6.1-3.8 4.3" />
		<path d="M7.25 12h9.5" />
		<path d="m17.4 13.6-3.8 4.3" />
	</>,
);

export const WrenchIcon = /*#__PURE__*/ createIcon(
	"wrench",
	<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.1-3.1a5.5 5.5 0 0 1-7.4 7.4L6.3 20.7a2.1 2.1 0 0 1-3-3l7.1-7.1a5.5 5.5 0 0 1 7.4-7.4l-3.1 3.1Z" />,
	{ cap: "round", join: "round" },
);

export const XIcon = /*#__PURE__*/ createIcon(
	"x",
	<>
		<path d="M6 6 18 18" />
		<path d="M18 6 6 18" />
	</>,
);
export const X = XIcon;

export const ZoomInIcon = /*#__PURE__*/ createIcon(
	"zoom-in",
	<>
		<circle cx="10.5" cy="10.5" r="6.5" />
		<path d="m15.5 15.5 4.5 4.5" />
		<path d="M10.5 7.5v6" />
		<path d="M7.5 10.5h6" />
	</>,
);

export const ZoomOutIcon = /*#__PURE__*/ createIcon(
	"zoom-out",
	<>
		<circle cx="10.5" cy="10.5" r="6.5" />
		<path d="m15.5 15.5 4.5 4.5" />
		<path d="M7.5 10.5h6" />
	</>,
);
