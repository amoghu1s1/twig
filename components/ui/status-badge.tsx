import { cn } from "@/lib/utils";

/** Plain-text, noninteractive badge; callers supply any meaning and color. */
export function StatusBadge({ text, color }: { text: string; color?: string }) {
	return (
		<span
			data-slot="status-badge"
			className={cn(
				"rounded-sm border border-border/70 bg-card px-1.5 py-0.5 font-ui text-xs font-medium",
				color === undefined && "text-muted-foreground",
			)}
			style={color === undefined ? undefined : {
				color,
				borderColor: `color-mix(in oklab, ${color} 32%, var(--border))`,
			}}
		>
			{text}
		</span>
	);
}
