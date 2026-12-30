import type { ReactNode } from "react";

export type BadgeVariant =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "grounded"
  | "advisory"
  | "clarify";

export interface BadgeProps {
  variant?: BadgeVariant;
  size?: "sm" | "md";
  dot?: boolean;
  icon?: ReactNode;
  children: ReactNode;
  title?: string;
  className?: string;
}

export function Badge({
  variant = "neutral",
  size = "sm",
  dot = false,
  icon,
  children,
  title,
  className = "",
}: BadgeProps) {
  return (
    <span
      className={`badge ${variant} ${size === "md" ? "md" : ""} ${className}`.trim()}
      title={title}
    >
      {dot && <span className="badge-dot" aria-hidden="true" />}
      {icon}
      <span>{children}</span>
    </span>
  );
}
