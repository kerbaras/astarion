// The eight custom flat glyphs of «La Cinta»: 24 grid, 2px stroke, square caps,
// drawn to sit beside Lucide without looking borrowed.
import type { SVGProps } from "react";

type Props = SVGProps<SVGSVGElement> & { size?: number };

function Glyph({ size = 24, children, ...rest }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const D20 = (props: Props) => (
  <Glyph {...props}>
    <path d="M12 2.5 20.5 7.5v9L12 21.5 3.5 16.5v-9z" />
    <path d="M12 7.5 16.5 15h-9z" />
    <path d="M12 2.5v5M3.5 7.5 7.5 15M20.5 7.5 16.5 15M7.5 15 12 21.5 16.5 15" />
  </Glyph>
);

export const Inspiracion = (props: Props) => (
  <Glyph {...props}>
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
    <path d="M12 8.5 15.5 12 12 15.5 8.5 12z" />
  </Glyph>
);

export const Vida = (props: Props) => (
  <Glyph {...props}>
    <path d="M12 20 4 12V7.5L7.5 4 12 8.5 16.5 4 20 7.5V12z" />
  </Glyph>
);

export const Mana = (props: Props) => (
  <Glyph {...props}>
    <path d="M12 3 18 11 12 21 6 11z" />
    <path d="M6 11h12" />
  </Glyph>
);

export const Defensa = (props: Props) => (
  <Glyph {...props}>
    <path d="M4 4h16v8l-8 9-8-9z" />
    <path d="M12 4v17" />
  </Glyph>
);

export const Grimorio = (props: Props) => (
  <Glyph {...props}>
    <path d="M5 3h12v18H5z" />
    <path d="M17 6h2v15H7" />
    <path d="M9 7h4M9 11h4" />
  </Glyph>
);

export const Bolso = (props: Props) => (
  <Glyph {...props}>
    <path d="M4 9h16l-1.5 11h-13z" />
    <path d="M8.5 9V6.5a3.5 3.5 0 0 1 7 0V9" />
    <path d="M10 13h4" />
  </Glyph>
);

/** Ciro: the ribbon with a voice line, the narrator's own mark. */
export const Ciro = (props: Props) => (
  <Glyph {...props}>
    <path d="M6 3h8v18l-4-4-4 4z" />
    <path d="M18 8v8M21 10v4" />
  </Glyph>
);
