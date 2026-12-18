// The notched bookmark ribbon: the only ornament in the system. It marks where
// the story is (current scene, speaker, initiative slot, active tab).
type Props = { tone?: "ember" | "verdigris" | "bone"; className?: string; height?: number };

export function Ribbon({ tone = "ember", className, height = 32 }: Props) {
  const width = Math.round((height * 3) / 8);
  const notch = height / 4;
  return (
    <svg
      className={`ribbon ribbon-${tone}${className ? ` ${className}` : ""}`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      focusable="false"
    >
      <path d={`M0 0H${width}V${height}L${width / 2} ${height - notch}L0 ${height}Z`} fill="currentColor" />
    </svg>
  );
}
