import { Ribbon } from "./Ribbon";

/** «Astarion» in Fraunces with the ribbon mark, and «Mesa» as the product lockup. */
export function Wordmark({ size = "md" }: { size?: "md" | "lg" }) {
  return (
    <p className={`wordmark wordmark-${size}`} aria-label="Astarion Mesa">
      <Ribbon height={size === "lg" ? 40 : 28} />
      <span className="wordmark-name">Astarion</span>
      <span className="wordmark-product">Mesa</span>
    </p>
  );
}
