import type { CSSProperties } from "react";

export type LoaderSize = "inline" | "default" | "large";

/**
 * One loading indicator for the whole app: the rotating mark and ONE short phrase.
 *
 * `inline` belongs in dense rows, `default` in dialogs and setup, and `large` on boot and session-start
 * surfaces. The text remains the accessible signal when animation is reduced or colours are forced.
 */
export function Loader({
  text,
  size = "default",
  className = "",
  style,
}: {
  text: string;
  size?: LoaderSize | undefined;
  className?: string | undefined;
  style?: CSSProperties | undefined;
}) {
  return (
    <span
      className={`loader-step${size === "default" ? "" : ` is-${size}`}${className === "" ? "" : ` ${className}`}`}
      role="status"
      aria-live="polite"
      style={style}
    >
      <span className="loader" aria-hidden="true" />
      <span className="loader-step-text">{text}</span>
    </span>
  );
}
