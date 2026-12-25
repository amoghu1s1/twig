import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const chipButtonVariants = cva(
	"inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border font-ui text-xs font-medium transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-45",
	{
		variants: {
			variant: {
				/** Calm top-bar / toolbar trigger: borderless at rest, crisp on hover/active. */
				quiet:
					"border-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground aria-pressed:border-border aria-pressed:bg-accent aria-pressed:text-foreground aria-expanded:border-border aria-expanded:bg-accent aria-expanded:text-foreground",
				/** Explicit bordered chip for filters and active toggles. */
				outline:
					"border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:border-ring aria-pressed:bg-accent aria-pressed:text-foreground aria-expanded:border-ring aria-expanded:bg-accent aria-expanded:text-foreground",
			},
			size: {
				sm: "h-6 px-2",
				default: "h-7 px-2.5",
			},
		},
		defaultVariants: {
			variant: "quiet",
			size: "default",
		},
	},
);

export type ChipButtonProps = React.ComponentProps<"button"> &
	VariantProps<typeof chipButtonVariants>;

export function ChipButton({
	className,
	variant,
	size,
	type = "button",
	...props
}: ChipButtonProps) {
	return (
		<button
			type={type}
			data-slot="chip-button"
			className={cn(chipButtonVariants({ variant, size }), className)}
			{...props}
		/>
	);
}

export { chipButtonVariants };
