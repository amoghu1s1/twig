"use client";

import type { ComponentProps } from "react";

/** The core and controlled plugin pickers share the very same trigger renderer. */
export function ModelPickerPill({ children, ...props }: ComponentProps<"button">) {
	return <button type="button" {...props}
		className="lh-surface-pop flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 font-ui text-xs transition-colors hover:border-border hover:bg-muted">
		<span className="text-card-foreground">{children}</span>
		<span aria-hidden className="text-xs text-muted-foreground">▾</span>
	</button>;
}
