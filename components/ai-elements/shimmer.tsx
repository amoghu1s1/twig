"use client";

import { cn } from "@/lib/utils";
import type { CSSProperties, ElementType } from "react";
import { createElement, memo, useMemo } from "react";

export interface TextShimmerProps {
  children: string;
  as?: ElementType;
  className?: string;
  duration?: number;
  spread?: number;
}

const ShimmerComponent = ({
  children,
  as: Component = "p",
  className,
  duration = 2,
  spread = 2,
}: TextShimmerProps) => {
  const dynamicSpread = useMemo(
    () => (children?.length ?? 0) * spread,
    [children, spread]
  );

  // Wave 4 Part 8.4: the sweeping highlight is the `shimmer-sweep` CSS
  // keyframes in app/globals.css (background-position 100% -> 0%, linear,
  // infinite) instead of a JS-driven motion component. `duration` rides as
  // the inline animationDuration and `spread` as the --spread custom
  // property the gradient classes below consume, exactly as before.
  return createElement(
    Component,
    {
      className: cn(
        "shimmer-sweep relative inline-block bg-[length:250%_100%,auto] bg-clip-text text-transparent",
        "[--bg:linear-gradient(90deg,#0000_calc(50%-var(--spread)),var(--color-background),#0000_calc(50%+var(--spread)))] [background-repeat:no-repeat,padding-box]",
        className
      ),
      style: {
        "--spread": `${dynamicSpread}px`,
        animationDuration: `${duration}s`,
        backgroundImage:
          "var(--bg), linear-gradient(var(--color-muted-foreground), var(--color-muted-foreground))",
      } as CSSProperties,
    },
    children
  );
};

export const Shimmer = memo(ShimmerComponent);
