/*
 * The Astarion design system components, typed for the table. A port of the system's
 * components/bundle.js: same markup, same `as-` classes, same props (index.d.ts).
 * The table adds only what a live form needs: `disabled` and `type` on tappable
 * components, refs and focus handlers on the Composer, the mic's hold-to-talk
 * handlers on CallControls, a dialog role on Sheet, and a tap on Toast.
 */
import { Fragment, useEffect, useRef, useState } from "react";
import type {
  CSSProperties, ChangeEvent, FocusEvent, HTMLAttributes, JSX, MouseEvent, ReactNode, Ref,
} from "react";
import { ICONS, ICON_STROKE } from "./icons";

export type IconName = keyof typeof ICONS;
export type NarratorState = "connecting" | "listening" | "thinking" | "speaking";

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

/** A tappable component is a link when it has href and a button otherwise. */
export interface TapProps {
  href?: string;
  onClick?: (event: MouseEvent) => void;
  disabled?: boolean;
  type?: "button" | "submit";
}

function Tap({ tap, className, children, ...extra }: { tap: TapProps; className: string; children?: ReactNode } & HTMLAttributes<HTMLElement>) {
  if (tap.href) return <a className={className} href={tap.href} onClick={tap.onClick} {...extra}>{children}</a>;
  return (
    <button type={tap.type ?? "button"} className={className} onClick={tap.onClick} disabled={tap.disabled} {...extra}>
      {children}
    </button>
  );
}

/* ---------- Icon ---------- */

export function Icon({ name, size = 20, strokeWidth, rotate, title, className }: {
  name: IconName; size?: number; strokeWidth?: number; rotate?: number; title?: string; className?: string;
}) {
  const def: { box?: readonly [number, number]; nodes: readonly (readonly [string, Readonly<Record<string, string>>])[] } = ICONS[name];
  const [w, h] = def.box ?? [24, 24];
  return (
    <svg className={cx("as-icon", className)} width={Math.round(((size * w) / h) * 100) / 100} height={size}
      viewBox={`0 0 ${w} ${h}`} fill="none" stroke="currentColor" strokeWidth={strokeWidth ?? ICON_STROKE[name] ?? 1.75}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden={title ? undefined : true} role={title ? "img" : undefined}
      aria-label={title} style={rotate ? { transform: `rotate(${rotate}deg)` } : undefined}>
      {def.nodes.map(([tag, attrs], index) => {
        const Node = tag as keyof JSX.IntrinsicElements;
        return <Node key={index} {...attrs} />;
      })}
    </svg>
  );
}

/* ---------- Screen, Label, Status ---------- */

export function Screen({ bare, lang = "es", children, style, className }: {
  bare?: boolean; lang?: string; children?: ReactNode; style?: CSSProperties; className?: string;
}) {
  return <div className={cx("as-root", "as-screen", bare && "as-screen--bare", className)} style={style} lang={lang}>{children}</div>;
}

export function Label({ icon, iconSize = 16, iconStroke, mark, as: Tag = "div", children, className, ...rest }: {
  icon?: IconName; iconSize?: number; iconStroke?: number; mark?: boolean; as?: keyof JSX.IntrinsicElements;
  children?: ReactNode; className?: string; htmlFor?: string; "data-entry"?: boolean;
} & Omit<HTMLAttributes<HTMLElement>, "children" | "className">) {
  const Element = Tag as "div";
  return (
    <Element className={cx("as-label", className)} {...rest}>
      {mark && <NarratorMark size={12} />}
      {icon && <Icon name={icon} size={iconSize} strokeWidth={iconStroke} />}
      <span>{children}</span>
    </Element>
  );
}

export function Status({ tone, time, children, className, role }: {
  tone?: "live"; time?: string; children?: ReactNode; className?: string; role?: string;
}) {
  return (
    <div className={cx("as-status", tone === "live" && "as-status--live", className)} role={role}>
      <span className="as-status__dot" aria-hidden="true" />
      <span>{children}</span>
      {time && <span>{time}</span>}
    </div>
  );
}

/* ---------- Narrator: mark, aura, caption ---------- */

export function NarratorMark({ size = 40, className }: { size?: 40 | 30 | 12; className?: string }) {
  return <span className={cx("as-mark", size !== 40 && `as-mark--${size}`, className)} aria-hidden="true" />;
}

const AURA_STATES = {
  connecting: { amp: 0.10, radius: 0.300, width: 0.008, bright: 0.30, sweep: 0, speed: 0.5, voice: 0, pulse: 1 },
  listening: { amp: 0.45, radius: 0.300, width: 0.011, bright: 0.62, sweep: 0, speed: 0.5, voice: 0, pulse: 0 },
  thinking: { amp: 0.30, radius: 0.265, width: 0.012, bright: 0.80, sweep: 1, speed: 1.5, voice: 0, pulse: 0 },
  speaking: { amp: 0.85, radius: 0.300, width: 0.030, bright: 1.00, sweep: 0, speed: 1.0, voice: 1, pulse: 0 },
};
type AuraFrame = (typeof AURA_STATES)[NarratorState];
export const AURA_LABELS: Record<NarratorState, string> = { connecting: "Conectando", listening: "Escuchando", thinking: "Resolviendo", speaking: "Narrando" };
const AURA_FALLBACK = "F0883E";

const AURA_FRAG = `precision highp float;
uniform vec2 u_res;
uniform float u_time, u_amp, u_radius, u_width, u_bright, u_sweep;
uniform vec3 u_c1, u_c2;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float r = length(uv);
  float a = atan(uv.y, uv.x);
  vec3 col = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float ph = fi * 1.731;
    float t = u_time * (0.55 + fi * 0.09);
    float wob = 0.030 * sin(a * 3.0 + t + ph) + 0.016 * sin(a * 5.0 - t * 1.3 + ph * 2.1) + 0.022 * sin(a * 2.0 + t * 0.7 - ph);
    float rad = u_radius + u_amp * wob + (fi - 2.0) * 0.004;
    float tw = 0.3 + 0.7 * pow(abs(sin(a * 1.5 + t * 0.6 + ph * 1.3)), 1.5);
    float wd = u_width * tw;
    float d = abs(r - rad);
    float band = 1.0 - smoothstep(wd * 0.2, wd, d);
    float glow = exp(-d * d / (wd * wd * 5.0 + 0.00002)) * 0.2;
    float m = 0.5 + 0.5 * sin(a * 2.0 + t * 0.9 + ph * 0.7);
    col += mix(u_c1, u_c2, m) * (band * 0.72 + glow);
  }
  float sw = pow(0.5 + 0.5 * cos(a - u_time * 2.6), 5.0);
  col *= mix(1.0, 0.2 + 1.5 * sw, u_sweep);
  col *= u_bright * (0.86 + 0.28 * hash(gl_FragCoord.xy));
  float mxc = max(col.r, max(col.g, col.b));
  col = mix(col / max(mxc, 1.0), vec3(1.0), min(max(mxc - 1.0, 0.0) * 0.3, 0.55));
  gl_FragColor = vec4(col, min(mxc, 1.0));
}`;

/** The accent and a second hue 12 degrees warmer, or 42 degrees on for cool accents. The ring blends the two. */
function auraPalette(raw: string) {
  let hex = raw.trim().replace("#", "");
  if (hex.length === 3) hex = hex.split("").map((ch) => ch + ch).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) hex = AURA_FALLBACK;
  const n = parseInt(hex, 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hue = 0;
  if (d > 0) hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  const l = (mx + mn) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h2 = (hue + (hue > 90 && hue < 300 ? 42 : -12) + 360) % 360;
  const f = (k: number) => {
    const a = s * Math.min(l, 1 - l);
    const kk = (k + h2 / 30) % 12;
    return l - a * Math.max(-1, Math.min(kk - 3, 9 - kk, 1));
  };
  return { c1: [r, g, b] as const, c2: [f(0), f(8), f(4)] as const };
}

/**
 * Ciro. The still ring shows until WebGL draws, and stays when it cannot. While speaking, `level`
 * reads his voice's loudness each frame (0 to 1, null when no voice plays) and the ring swells with it.
 */
export function Aura({ state = "speaking", size = 330, accent, label, grid = true, level, className }: {
  state?: NarratorState; size?: number; accent?: string; label?: string; grid?: boolean; level?: () => number | null; className?: string;
}) {
  const ring = size === 330 ? 204 : size === 200 ? 124 : Math.round(size * 0.618);
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<{ state: NarratorState; accent?: string; level?: () => number | null; kick?: (() => void) | null }>({ state });
  live.current.state = state;
  live.current.accent = accent;
  live.current.level = level;
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return undefined;
    let gl: WebGLRenderingContext | null = null;
    try {
      gl = cv.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    } catch {
      gl = null;
    }
    if (!gl) return undefined;
    const context = gl;
    const shader = (type: number, src: string) => {
      const sh = context.createShader(type)!;
      context.shaderSource(sh, src);
      context.compileShader(sh);
      return sh;
    };
    const prog = context.createProgram()!;
    context.attachShader(prog, shader(context.VERTEX_SHADER, "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }"));
    context.attachShader(prog, shader(context.FRAGMENT_SHADER, AURA_FRAG));
    context.linkProgram(prog);
    if (!context.getProgramParameter(prog, context.LINK_STATUS)) return undefined;
    context.useProgram(prog);
    context.bindBuffer(context.ARRAY_BUFFER, context.createBuffer());
    context.bufferData(context.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), context.STATIC_DRAW);
    const loc = context.getAttribLocation(prog, "p");
    context.enableVertexAttribArray(loc);
    context.vertexAttribPointer(loc, 2, context.FLOAT, false, 0, 0);
    const uniform = (name: string) => context.getUniformLocation(prog, name);
    const u = {
      res: uniform("u_res"), time: uniform("u_time"), amp: uniform("u_amp"), radius: uniform("u_radius"), width: uniform("u_width"),
      bright: uniform("u_bright"), sweep: uniform("u_sweep"), c1: uniform("u_c1"), c2: uniform("u_c2"),
    };
    context.viewport(0, 0, cv.width, cv.height);
    setReady(true);

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let raf = 0, last = 0, clock = 0, heard = 0, dead = false;
    let cur: AuraFrame | null = null;
    let palKey: string | null = null;
    let pal = auraPalette(AURA_FALLBACK);
    const palette = () => {
      const raw = live.current.accent || getComputedStyle(cv).getPropertyValue("--narrator") || AURA_FALLBACK;
      if (raw !== palKey) {
        palKey = raw;
        pal = auraPalette(raw);
      }
      return pal;
    };
    const draw = (dt: number, still: boolean) => {
      const target = AURA_STATES[live.current.state];
      if (!cur || still) cur = { ...target };
      const k = 1 - Math.exp(-dt * 5);
      for (const key of Object.keys(target) as (keyof AuraFrame)[]) cur[key] += (target[key] - cur[key]) * k;
      // A real voice: the ring follows its loudness, rising fast on a stressed word and easing off in a pause.
      const voice = still ? null : live.current.level?.() ?? null;
      if (voice !== null) heard += (voice - heard) * (1 - Math.exp(-dt / (voice > heard ? 0.035 : 0.16)));
      else heard *= Math.exp(-dt / 0.16);
      const real = voice !== null;
      clock = still ? 2.4 : clock + dt * cur.speed * (real ? 0.7 + 1.6 * heard * cur.voice : 1);
      const env = real ? heard : 0.5 + 0.5 * Math.sin(clock * 6.1) * Math.sin(clock * 2.3 + 1.0);
      const amp = cur.amp * (1 - cur.voice + cur.voice * (real ? 0.25 + 1.35 * env : 0.6 + 0.6 * env));
      const width = cur.width * (1 - cur.voice + cur.voice * (real ? 0.5 + 1.0 * env : 0.8 + 0.4 * env));
      const radius = cur.radius + (real ? cur.voice * 0.022 * env : 0);
      const bright = cur.bright * (1 - cur.pulse * 0.6 * (0.5 + 0.5 * Math.sin(clock * 5.2))) * (real ? 1 + cur.voice * (0.4 * env - 0.28) : 1);
      const p = palette();
      context.clearColor(0, 0, 0, 0);
      context.clear(context.COLOR_BUFFER_BIT);
      context.uniform2f(u.res, cv.width, cv.height);
      context.uniform1f(u.time, clock);
      context.uniform1f(u.amp, amp);
      context.uniform1f(u.radius, radius);
      context.uniform1f(u.width, width);
      context.uniform1f(u.bright, bright);
      context.uniform1f(u.sweep, cur.sweep);
      context.uniform3f(u.c1, p.c1[0], p.c1[1], p.c1[2]);
      context.uniform3f(u.c2, p.c2[0], p.c2[1], p.c2[2]);
      context.drawArrays(context.TRIANGLES, 0, 6);
    };
    const kick = () => {
      if (!raf && !dead) raf = requestAnimationFrame(frame);
    };
    // With Reduce Motion on, draw one still frame per change and stop. Otherwise run at about 35 frames a second.
    const frame = (ts: number) => {
      raf = 0;
      if (dead) return;
      const still = mq.matches;
      if (!still && last && ts - last < 28) {
        kick();
        return;
      }
      const dt = last ? Math.min(0.05, (ts - last) / 1000) : 0.016;
      last = still ? 0 : ts;
      draw(dt, still);
      if (!still) kick();
    };
    mq.addEventListener?.("change", kick);
    live.current.kick = kick;
    kick();
    return () => {
      dead = true;
      live.current.kick = null;
      if (raf) cancelAnimationFrame(raf);
      mq.removeEventListener?.("change", kick);
    };
  }, []);

  useEffect(() => {
    live.current.kick?.();
  });

  const style = { "--as-aura-size": `${size}px`, "--as-aura-ring": `${ring}px`, ...(accent ? { "--narrator": accent } : {}) } as CSSProperties;
  return (
    <div className={cx("as-aura", ready && "as-aura--live", className)} style={style}>
      {grid && <div className="as-aura__grid" aria-hidden="true" />}
      <div className="as-aura__ring" aria-hidden="true" />
      <canvas ref={canvas} className="as-aura__canvas" width={660} height={660} role="img"
        aria-label={label ?? `Ciro, el narrador: ${AURA_LABELS[state].toLowerCase()}`} />
    </div>
  );
}

export function Caption({ speaker, said, rest, tone, className }: {
  speaker?: string; said: string; rest?: string; tone?: "waiting"; className?: string;
}) {
  return (
    <div className={cx("as-caption", tone === "waiting" && "as-caption--waiting", className)}>
      {speaker && <Label>{speaker}</Label>}
      <p className="as-caption__line">{said}{rest ? " " : null}{rest ? <span className="as-caption__rest">{rest}</span> : null}</p>
    </div>
  );
}

/* ---------- Table: top bar, seats, controls ---------- */

export function IconButton({ icon, label, iconSize = 20, size, tone, align, strokeWidth, rotate, className, ...tap }: TapProps & {
  icon: IconName; label: string; iconSize?: number; size?: 44 | 48; tone?: "ink" | "muted" | "danger";
  align?: "center" | "start" | "end"; strokeWidth?: number; rotate?: number; className?: string;
}) {
  const cls = cx("as-iconbtn", align === "start" && "as-iconbtn--start", align === "end" && "as-iconbtn--end",
    tone === "muted" && "as-iconbtn--muted", tone === "danger" && "as-iconbtn--danger", size === 48 && "as-iconbtn--48", className);
  return (
    <Tap tap={tap} className={cls} aria-label={label}>
      <Icon name={icon} size={iconSize} strokeWidth={strokeWidth} rotate={rotate} />
    </Tap>
  );
}

export function TopBar({ title, status, time, people, leading = "menu", leadingLabel, leadingHref, onLeading, peopleLabel, peopleHref, onPeople, className }: {
  title: string; status?: string; time?: string; people?: number; leading?: IconName; leadingLabel?: string; leadingHref?: string;
  onLeading?: (event: MouseEvent) => void; peopleLabel?: string; peopleHref?: string; onPeople?: (event: MouseEvent) => void; className?: string;
}) {
  return (
    <div className={cx("as-topbar", className)}>
      <div className="as-topbar__side">
        <IconButton icon={leading} label={leadingLabel ?? "Ver el chat de la mesa"} align="start" href={leadingHref} onClick={onLeading} />
      </div>
      <div className="as-topbar__mid">
        <div className="as-topbar__title">{title}</div>
        {status && <Status tone="live" time={time}>{status}</Status>}
      </div>
      <div className="as-topbar__side as-topbar__side--end">
        {people != null && (
          <Tap tap={{ href: peopleHref, onClick: onPeople }} className="as-topbar__people" aria-label={peopleLabel ?? "La mesa"}>
            <Icon name="users" size={18} />
            <span>{people}</span>
          </Tap>
        )}
      </div>
    </div>
  );
}

export function Avatar({ initial, size = 40, speaking, muted, empty, className }: {
  initial?: string; size?: 36 | 40 | 48 | 52; speaking?: boolean; muted?: boolean; empty?: boolean; className?: string;
}) {
  return (
    <span className={cx("as-avatar", size !== 40 && `as-avatar--${size}`, speaking && "as-avatar--speaking", empty && "as-avatar--empty", className)}
      aria-hidden="true">
      {empty ? <Icon name="plus" size={18} /> : initial}
      {muted && <span className="as-avatar__badge"><Icon name="mic-off" size={11} strokeWidth={2.25} /></span>}
    </span>
  );
}

export interface Seat { initial: string; name: string; speaking?: boolean; muted?: boolean }

export function SeatTray({ seats, className }: { seats: Seat[]; className?: string }) {
  return (
    <div className={cx("as-seattray", className)}>
      {seats.map((seat, index) => (
        <div key={index} className={cx("as-seat", seat.speaking && "as-seat--speaking")}>
          <Avatar initial={seat.initial} size={48} speaking={seat.speaking} muted={seat.muted} />
          <span className="as-seat__name">{seat.name}</span>
        </div>
      ))}
    </div>
  );
}

/** The mic's own events, for hold-to-talk. */
export type MicHandlers = Omit<HTMLAttributes<HTMLButtonElement>, "className" | "children" | "onClick">;

export function CallControls({ muted, onToggleMic, onType, onHangUp, typeHref, hangUpHref, typeLabel = "Escribir", hangUpLabel = "Colgar",
  micLabel, micPressed, micDisabled, micHandlers, className }: {
  muted?: boolean; onToggleMic?: (event: MouseEvent) => void; onType?: (event: MouseEvent) => void; onHangUp?: (event: MouseEvent) => void;
  typeHref?: string; hangUpHref?: string; typeLabel?: string; hangUpLabel?: string;
  micLabel?: string; micPressed?: boolean; micDisabled?: boolean; micHandlers?: MicHandlers; className?: string;
}) {
  return (
    <div className={cx("as-controls", className)}>
      <IconButton icon="keyboard" label={typeLabel} size={48} iconSize={26} onClick={onType} href={typeHref} />
      <button type="button" className={cx("as-mic", muted && "as-mic--muted")} aria-label={micLabel ?? (muted ? "Abrir micrófono" : "Silenciar micrófono")}
        aria-pressed={micPressed ?? Boolean(muted)} disabled={micDisabled} onClick={onToggleMic} {...micHandlers}>
        <Icon name={muted ? "mic-off" : "mic"} size={22} />
      </button>
      <IconButton icon="phone" label={hangUpLabel} size={48} iconSize={26} strokeWidth={1.5} rotate={135} tone="danger" onClick={onHangUp} href={hangUpHref} />
    </div>
  );
}

export function SwipeHandle({ side = "right", label, children, className, ...tap }: TapProps & {
  side?: "right" | "left" | "up"; label: string; children?: ReactNode; className?: string;
}) {
  if (side === "up") {
    return (
      <Tap tap={tap} className={cx("as-handle", "as-handle--up", className)} aria-label={label}>
        <Icon name="chevron-up" size={16} strokeWidth={2} />
        <Label as="span">{children}</Label>
      </Tap>
    );
  }
  return (
    <Tap tap={tap} className={cx("as-handle", `as-handle--${side}`, className)} aria-label={label}>
      <span className="as-handle__bar" aria-hidden="true" />
    </Tap>
  );
}

export function VoiceBars({ className }: { className?: string }) {
  return <span className={cx("as-voice", className)} aria-hidden="true"><i /><i /><i /></span>;
}

/* ---------- Actions ---------- */

export function Button({ variant = "primary", size, chevron, pressed, children, className, ...tap }: TapProps & {
  variant?: "primary" | "outline" | "link"; size?: "md" | "lg"; chevron?: boolean; pressed?: boolean; children?: ReactNode; className?: string;
}) {
  const cls = cx("as-btn", variant !== "primary" && `as-btn--${variant}`, size === "lg" && "as-btn--lg", className);
  return (
    <Tap tap={tap} className={cls} aria-pressed={pressed}>
      <span>{children}</span>
      {chevron && <Icon name="chevron-right" size={16} />}
    </Tap>
  );
}

export function SlideAction({ children, className, ...tap }: TapProps & { children?: ReactNode; className?: string }) {
  return (
    <Tap tap={tap} className={cx("as-slide", className)}>
      <span className="as-slide__knob" aria-hidden="true"><Icon name="arrow-right" size={20} strokeWidth={2} /></span>
      <span className="as-slide__label">{children}</span>
      <span className="as-slide__chevrons" aria-hidden="true">
        <Icon name="chevron-right" size={14} strokeWidth={2.25} />
        <Icon name="chevron-right" size={14} strokeWidth={2.25} />
        <Icon name="chevron-right" size={14} strokeWidth={2.25} />
      </span>
    </Tap>
  );
}

/* ---------- Notices ---------- */

export interface ToastProps {
  strong: string;
  rest?: string;
  initial?: string;
  lead?: "map" | "alert";
  sub?: string;
  flame?: boolean;
  num?: string | number;
  word?: string;
  swipe?: string;
  inverse?: boolean;
  /** A toast that does something when tapped, such as opening the map it announces. */
  onClick?: (event: MouseEvent) => void;
  className?: string;
}

export function Toast({ strong, rest, initial, lead, sub, flame, num, word, swipe, inverse, onClick, className }: ToastProps) {
  const body = (
    <>
      <span className="as-toast__lead" aria-hidden="true">{lead ? <Icon name={lead} size={16} /> : initial}</span>
      <span className="as-toast__text">
        <span className="as-toast__main">
          <b>{strong}</b>{rest ? " " : null}{rest ? <span className="as-toast__dim">{rest}</span> : null}
        </span>
        {sub && (
          <span className="as-toast__sub">{flame && <Icon name="flame" size={12} strokeWidth={2} />}<span>{sub}</span></span>
        )}
      </span>
      {num != null && (
        <span className="as-toast__roll"><span className="as-toast__num">{num}</span><span className="as-toast__word">{word}</span></span>
      )}
      {swipe && <span className="as-toast__swipe"><Icon name="arrow-left" size={14} strokeWidth={2} /><span>{swipe}</span></span>}
    </>
  );
  const cls = cx("as-toast", inverse && "as-toast--inverse", className);
  return onClick
    ? <button type="button" className={cls} onClick={onClick}>{body}</button>
    : <div className={cls} role="status">{body}</div>;
}

export function PrivateAnswer({ question, children, linkLabel, linkTag, onLink, onClose, tag = "Solo vos lo ves", label = "Respuesta privada",
  closeLabel = "Cerrar respuesta", className }: {
  question?: string; children?: ReactNode; linkLabel?: string; linkTag?: string; onLink?: (event: MouseEvent) => void;
  onClose?: (event: MouseEvent) => void; tag?: string; label?: string; closeLabel?: string; className?: string;
}) {
  return (
    <section className={cx("as-private", className)} aria-label={label}>
      <div className="as-private__head">
        <Icon name="eye-off" size={16} />
        <Label as="span">{tag}</Label>
        <IconButton className="as-private__close" icon="x" iconSize={16} tone="muted" label={closeLabel} onClick={onClose} />
      </div>
      {question && <p className="as-private__q">{question}</p>}
      <p className="as-private__a">{children}</p>
      {linkLabel && (
        <button type="button" className="as-private__link" onClick={onLink}>
          <span>{linkLabel}</span>
          {linkTag && <Label as="span">{linkTag}</Label>}
          <Icon name="chevron-right" size={16} />
        </button>
      )}
    </section>
  );
}

export function SceneMap({ title, children, tag = "Mapa de la escena", onExpand, expandLabel = "Ampliar mapa", label = "Mapa", className }: {
  title: string; children?: ReactNode; tag?: string; onExpand?: (event: MouseEvent) => void; expandLabel?: string; label?: string; className?: string;
}) {
  return (
    <section className={cx("as-map", className)} aria-label={label}>
      <div className="as-map__frame">{children}</div>
      <div className="as-map__foot">
        <div className="as-map__text">
          <Label as="span">{tag}</Label>
          <span className="as-map__title">{title}</span>
        </div>
        <IconButton icon="expand" iconSize={18} align="end" label={expandLabel} onClick={onExpand} />
      </div>
    </section>
  );
}

/* ---------- Sheets and lists ---------- */

export function Sheet({ title, count, label, top, onClose, closeHref, closeLabel = "Cerrar", scrimLabel = "Cerrar", scrim = true, sheetRef,
  children, className }: {
  title?: string; count?: number | string; label?: string; top?: number; onClose?: (event: MouseEvent) => void; closeHref?: string;
  closeLabel?: string; scrimLabel?: string; scrim?: boolean; sheetRef?: Ref<HTMLElement>; children?: ReactNode; className?: string;
}) {
  return (
    <>
      {scrim && (onClose || closeHref
        ? <Tap tap={{ href: closeHref, onClick: onClose }} className="as-scrim" aria-label={scrimLabel} tabIndex={-1} />
        : <div className="as-scrim" aria-hidden="true" />)}
      <section ref={sheetRef} className={cx("as-sheet", className)} role="dialog" aria-modal="true" aria-label={label ?? title}
        tabIndex={-1} style={top != null ? { top } : undefined}>
        <span className="as-sheet__grabber" aria-hidden="true" />
        {title && (
          <div className="as-sheet__head">
            <div className="as-sheet__title">
              <h1>{title}</h1>
              {count != null && <span className="as-sheet__count">{count}</span>}
            </div>
            <IconButton icon="x" align="end" label={closeLabel} href={closeHref} onClick={onClose} />
          </div>
        )}
        {children}
      </section>
    </>
  );
}

export function ListRow({ title, meta, leading, trailing, figure, strong, height, divider = true, pressed, className, ...tap }: TapProps & {
  title: ReactNode; meta?: ReactNode; leading?: ReactNode; trailing?: ReactNode; figure?: string | number; strong?: boolean;
  height?: number; divider?: boolean; pressed?: boolean; className?: string;
}) {
  const cls = cx("as-row", divider && "as-row--divider", strong && "as-row--strong", className);
  const style = height ? { height } : undefined;
  const kids = (
    <>
      {leading && <Fragment>{leading}</Fragment>}
      <span className="as-row__text">
        <span className="as-row__title">{title}</span>
        {meta && <span className="as-row__meta">{meta}</span>}
      </span>
      {(figure != null || trailing) && (
        <span className="as-row__trail">
          {figure != null && <span className="as-row__figure">{figure}</span>}
          {trailing}
        </span>
      )}
    </>
  );
  if (tap.onClick || tap.href) return <Tap tap={tap} className={cls} style={style} aria-pressed={pressed}>{kids}</Tap>;
  return <div className={cls} style={style}>{kids}</div>;
}

export function Radio({ checked, className }: { checked?: boolean; className?: string }) {
  return (
    <span className={cx("as-radio", checked && "as-radio--on", className)} aria-hidden="true">
      {checked && <Icon name="check" size={14} strokeWidth={3} />}
    </span>
  );
}

/* ---------- Rolls ---------- */

export function ShakeDie({ children, label, className, ...tap }: TapProps & { children?: ReactNode; label?: string; className?: string }) {
  return (
    <Tap tap={tap} className={cx("as-shake", className)} aria-label={label}>
      <span className="as-shake__art" aria-hidden="true">
        <Icon name="shake-left" size={34} className="as-shake__mark" />
        <Icon name="d20-facets" size={96} className="as-shake__die" />
        <Icon name="shake-right" size={34} className="as-shake__mark" />
      </span>
      <span className="as-shake__prompt">{children}</span>
    </Tap>
  );
}

export function D20Grid({ value, onPick, readout, label, sides = 20, className }: {
  value?: number | null; onPick?: (face: number) => void; readout?: string; label?: string; sides?: number; className?: string;
}) {
  return (
    <div className={className}>
      <div className="as-d20" role="group" aria-label={label}>
        {Array.from({ length: sides }, (_, index) => index + 1).map((face) => (
          <button key={face} type="button" className="as-d20__face" aria-pressed={value === face} onClick={onPick ? () => onPick(face) : undefined}>
            <span className="as-d20__num">{face}</span>
          </button>
        ))}
      </div>
      {readout && <p className="as-d20__readout" aria-live="polite">{readout}</p>}
    </div>
  );
}

export function RollResult({ skill, total, outcome, className }: { skill: string; total: number | string; outcome?: string; className?: string }) {
  return (
    <div className={cx("as-rollresult", className)}>
      <Icon name="d20-outline" size={14} />
      <span>{skill} <b>{total}</b>{outcome ? ` · ${outcome}` : null}</span>
    </div>
  );
}

/* ---------- Character sheet ---------- */

export function Meter({ tag, value, max, icon, tone, label, className }: {
  tag: string; value: number; max: number; icon?: IconName; tone?: "ink" | "magic"; label?: string; className?: string;
}) {
  const top = max || 1;
  const pct = Math.max(0, Math.min(100, Math.round((value / top) * 100)));
  return (
    <div className={cx("as-meter", tone === "magic" && "as-meter--magic", className)} role="meter" aria-label={label ?? tag}
      aria-valuemin={0} aria-valuemax={top} aria-valuenow={value}>
      {icon && <Icon name={icon} size={16} strokeWidth={2} />}
      <span className="as-meter__tag">{tag}</span>
      <div className="as-meter__track"><div className="as-meter__bar" style={{ width: `${pct}%` }} /></div>
      <span className="as-meter__count"><b>{value}</b>/{top}</span>
    </div>
  );
}

export function Tabs<Id extends string>({ items, value, onChange, label, className }: {
  items: (Id | { id: Id; label: string })[]; value?: Id; onChange?: (id: Id) => void; label?: string; className?: string;
}) {
  return (
    <div className={cx("as-tabs", className)} role="tablist" aria-label={label}>
      {items.map((item) => {
        const id = typeof item === "string" ? item : item.id;
        return (
          <button key={id} type="button" role="tab" className="as-tab" aria-selected={value === id} onClick={onChange ? () => onChange(id) : undefined}>
            {typeof item === "string" ? item : item.label}
          </button>
        );
      })}
    </div>
  );
}

export function StatCell({ value, label, selected, span, onClick, className }: {
  value: string; label: string; selected?: boolean; span?: 2 | 3; onClick?: (event: MouseEvent) => void; className?: string;
}) {
  return (
    <button type="button" className={cx("as-stat", span === 3 && "as-stat--span3", className)} aria-pressed={Boolean(selected)} onClick={onClick}>
      <span className="as-stat__value">{value}</span>
      <span className="as-stat__label">{label}</span>
    </button>
  );
}

export function Chip({ icon, children, className }: { icon?: IconName; children?: ReactNode; className?: string }) {
  return (
    <span className={cx("as-chip", className)}>
      {icon && <Icon name={icon} size={14} strokeWidth={2} />}
      <span>{children}</span>
    </span>
  );
}

/* ---------- Chat ---------- */

export function ChatLine({ kind = "player", who, mark = true, strong, children, className }: {
  kind?: "narrator" | "player" | "own"; who?: string; mark?: boolean; strong?: boolean; children?: ReactNode; className?: string;
}) {
  return (
    <div className={cx("as-chat", `as-chat--${kind}`, strong && "as-chat--strong", className)}>
      {who && <Label mark={kind === "narrator" && mark}>{who}</Label>}
      <p className="as-chat__text">{children}</p>
    </div>
  );
}

export function Composer({ character, mode = "character", onToggleMode, value, onChange, onSend, placeholder, inputLabel = "Mensaje para la mesa",
  sendLabel = "Enviar", inputRef, inputId, disabled, modeDisabled, sendDisabled, sendType = "button", maxLength, onFocus, onBlur, className }: {
  character: string; mode?: "character" | "offroll"; onToggleMode?: (event: MouseEvent) => void; value?: string;
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void; onSend?: (event: MouseEvent) => void; placeholder?: string;
  inputLabel?: string; sendLabel?: string; inputRef?: Ref<HTMLInputElement>; inputId?: string; disabled?: boolean;
  modeDisabled?: boolean; sendDisabled?: boolean; sendType?: "button" | "submit"; maxLength?: number;
  onFocus?: (event: FocusEvent<HTMLInputElement>) => void; onBlur?: (event: FocusEvent<HTMLInputElement>) => void; className?: string;
}) {
  const off = mode === "offroll";
  return (
    <div className={cx("as-composer", className)}>
      <button type="button" className="as-composer__mode" aria-pressed={off} disabled={modeDisabled} onClick={onToggleMode}
        aria-label={off ? `Fuera de personaje. Tocá para volver a hablar como ${character}` : `En personaje, como ${character}. Tocá para hablar fuera de personaje`}>
        {off ? "Offroll" : character}
      </button>
      <input ref={inputRef} id={inputId} type="text" className="as-composer__input" aria-label={inputLabel}
        placeholder={placeholder ?? (off ? "Decile algo a la mesa" : `¿Qué hace ${character}?`)} value={value} onChange={onChange}
        disabled={disabled} maxLength={maxLength} onFocus={onFocus} onBlur={onBlur} enterKeyHint="send" autoComplete="off" />
      <button type={sendType} className="as-composer__send" aria-label={sendLabel} disabled={sendDisabled} onClick={onSend}>
        <Icon name="arrow-up" size={18} strokeWidth={2} />
      </button>
    </div>
  );
}
