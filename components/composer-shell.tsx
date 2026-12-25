import * as React from "react";
import { cn } from "@/lib/utils";

/** Shared recessed input shell for chat, question, and practice composers. */
export function ComposerShell({
	label,
	children,
	footer,
	className,
	...props
}: React.ComponentProps<"div"> & {
	label?: string;
	footer?: React.ReactNode;
}) {
	return (
		<div
			data-slot="composer-shell"
			className={cn(
				"lh-surface-sunken rounded-xl border border-border transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30",
				className,
			)}
			{...props}
		>
			{label && (
				<div className="px-3 pt-2 font-ui text-xs font-medium text-muted-foreground">
					{label}
				</div>
			)}
			{children}
			{footer && (
				<div className="flex items-center justify-between gap-2 px-2 pb-1.5 pt-0.5">
					{footer}
				</div>
			)}
		</div>
	);
}
