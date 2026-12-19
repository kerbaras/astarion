// The notched bookmark ribbon: the brand's only device, and one per screen. It
// marks where the story is: the current scene, the acting slot, the current goal.
export function Ribbon({ size, className }: { size?: "short" | "long" | "lg"; className?: string }) {
  return <span className={`a-ribbon${size ? ` a-ribbon--${size}` : ""}${className ? ` ${className}` : ""}`} aria-hidden />;
}
