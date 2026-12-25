"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
	value: T;
	label: string;
	title?: string;
	testId?: string;
}

export function SegmentedControl<T extends string>({
	value,
	options,
	onChange,
	ariaLabel,
	testId,
	size = "default",
	fullWidth = false,
	disabled = false,
	className,
}: {
	value: T;
	options: readonly SegmentedOption<T>[];
	onChange: (next: T) => void;
	ariaLabel: string;
	testId?: string;
	size?: "sm" | "default";
	fullWidth?: boolean;
	disabled?: boolean;
	className?: string;
}) {
	return (
		<div
			role="group"
			aria-label={ariaLabel}
			data-testid={testId}
			data-slot="segmented-control"
			className={cn(
				"inline-flex items-center gap-0.5 rounded-md border border-(--lh-border-subtle) lh-surface-sunken p-0.5",
				size === "sm" ? "h-7" : "h-8",
				fullWidth && "flex w-full",
				className,
			)}
		>
			{options.map((option) => {
				const active = option.value === value;
				return (
					<button
						key={option.value}
						type="button"
						data-testid={option.testId}
						aria-pressed={active}
						title={option.title}
						disabled={disabled}
						onClick={() => {
							if (!active && !disabled) onChange(option.value);
						}}
						className={cn(
							"flex h-full cursor-pointer items-center justify-center rounded-sm font-ui text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
							size === "sm" ? "px-2" : "px-2.5",
							fullWidth && "flex-1",
							active
								? "bg-card text-foreground shadow-xs"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						{option.label}
					</button>
				);
			})}
		</div>
	);
}
