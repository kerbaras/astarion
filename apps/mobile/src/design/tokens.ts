/** The Mesa tokens from apps/table/src/design/tokens.css, for React Native styles. */
export const color = {
  ground: "#0d1117",
  surface: "#161b22",
  surface2: "#21262d",
  scrim: "rgba(1, 4, 9, 0.62)",
  ink: "#e6edf3",
  inkSoft: "#c9d1d9",
  ink2: "#9198a1",
  ink3: "#7d8590",
  onInk: "#0d1117",
  rule: "#21262d",
  edge: "#30363d",
  edgeStrong: "#484f58",
  mark: "#6e7681",
  narrator: "#f0883e",
  live: "#3fb950",
  danger: "#ff7b72",
  magic: "#4493f8",
} as const;

export const space = { 1: 4, "6px": 6, 2: 8, "10px": 10, 3: 12, "14px": 14, 4: 16, "18px": 18, 5: 20, 6: 24, 12: 48 } as const;

export const radius = { xs: 4, tail: 6, sm: 14, bubble: 18, md: 20, lg: 28, full: 999 } as const;

export const inset = { x: 20 } as const;

export const font = {
  sans: "MonaSans_400Regular",
  sansMedium: "MonaSans_500Medium",
  sansSemibold: "MonaSans_600SemiBold",
  mono: "GeistMono_400Regular",
  monoMedium: "GeistMono_500Medium",
} as const;

/** The type styles from tokens.css: family, size and line height. */
export const type = {
  display: { fontFamily: font.sansSemibold, fontSize: 32, lineHeight: 37 },
  title: { fontFamily: font.sansSemibold, fontSize: 26, lineHeight: 31 },
  headingLg: { fontFamily: font.sansSemibold, fontSize: 22, lineHeight: 26 },
  heading: { fontFamily: font.sansSemibold, fontSize: 20, lineHeight: 24 },
  wordmark: { fontFamily: font.sansSemibold, fontSize: 19, lineHeight: 27 },
  narration: { fontFamily: font.sans, fontSize: 16, lineHeight: 24 },
  narrationStrong: { fontFamily: font.sansSemibold, fontSize: 16, lineHeight: 24 },
  body: { fontFamily: font.sans, fontSize: 15, lineHeight: 22 },
  bodySm: { fontFamily: font.sans, fontSize: 14, lineHeight: 20 },
  meta: { fontFamily: font.sans, fontSize: 13, lineHeight: 18 },
  micro: { fontFamily: font.sans, fontSize: 12, lineHeight: 16 },
  barTitle: { fontFamily: font.sansSemibold, fontSize: 16, lineHeight: 20 },
  actionLg: { fontFamily: font.sansSemibold, fontSize: 16, lineHeight: 22 },
  action: { fontFamily: font.sansSemibold, fontSize: 14, lineHeight: 20 },
  link: { fontFamily: font.sansMedium, fontSize: 14, lineHeight: 20 },
  rowTitle: { fontFamily: font.sansMedium, fontSize: 15, lineHeight: 20 },
  rowTitleStrong: { fontFamily: font.sansSemibold, fontSize: 15, lineHeight: 20 },
  tab: { fontFamily: font.sansMedium, fontSize: 15, lineHeight: 21 },
  tabSelected: { fontFamily: font.sansSemibold, fontSize: 15, lineHeight: 21 },
  chip: { fontFamily: font.sansMedium, fontSize: 13, lineHeight: 18 },
  label: { fontFamily: font.mono, fontSize: 11, lineHeight: 14, letterSpacing: 0.88, textTransform: "uppercase" },
  count: { fontFamily: font.mono, fontSize: 13, lineHeight: 16 },
  readout: { fontFamily: font.mono, fontSize: 14, lineHeight: 20 },
  figure: { fontFamily: font.monoMedium, fontSize: 16, lineHeight: 22 },
  figureXl: { fontFamily: font.monoMedium, fontSize: 20, lineHeight: 24 },
} as const;

export const size = { target: 44, discSm: 36, discMd: 40, discLg: 48, discXl: 52, chip: 32, action: 56, row: 60 } as const;
