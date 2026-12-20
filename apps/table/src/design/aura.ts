// Ciro's Aura: five ribbons of light on a WebGL canvas, ported from the Mesa
// design system's `Mesa.Aura`. One Aura on a screen; elsewhere use NarratorMark.
export type AuraState = "connecting" | "listening" | "thinking" | "speaking";

/** amp, radius, width, bright, sweep, speed, voice, pulse */
const STATES: Record<AuraState, number[]> = {
  connecting: [0.10, 0.300, 0.008, 0.30, 0, 0.5, 0, 1],
  listening: [0.45, 0.300, 0.011, 0.62, 0, 0.5, 0, 0],
  thinking: [0.30, 0.265, 0.012, 0.80, 1, 1.5, 0, 0],
  speaking: [0.85, 0.300, 0.030, 1.00, 0, 1.0, 1, 0],
};

const FRAGMENT = `
precision highp float;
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

type Rgb = [number, number, number];

/** The narrator hue and a second hue worked out from it, so callers pass one colour. */
function palette(input: string): [Rgb, Rgb] {
  let hex = input.replace(/[^0-9a-fA-F]/g, "");
  if (hex.length === 3) hex = hex.replace(/(.)/g, "$1$1");
  if (hex.length !== 6) hex = "F0883E";
  const n = parseInt(hex, 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  const l = (max + min) / 2, s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h2 = (h + (h > 90 && h < 300 ? 42 : -12) + 360) % 360;
  const f = (k: number) => {
    const a = s * Math.min(l, 1 - l), kk = (k + h2 / 30) % 12;
    return l - a * Math.max(-1, Math.min(kk - 3, 9 - kk, 1));
  };
  return [[r, g, b], [f(0), f(8), f(4)]];
}

export type AuraHandle = { set(state: AuraState): void; stop(): void };

/** Draws the Aura on `canvas`; null without WebGL, so the still ring stays. Under reduced motion it draws one frame per state. */
export function drawAura(canvas: HTMLCanvasElement, initial: AuraState, color: string): AuraHandle | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const context = gl;
  const shader = (type: number, source: string) => {
    const created = context.createShader(type)!;
    context.shaderSource(created, source);
    context.compileShader(created);
    return created;
  };
  const program = context.createProgram();
  context.attachShader(program, shader(context.VERTEX_SHADER, "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }"));
  context.attachShader(program, shader(context.FRAGMENT_SHADER, FRAGMENT));
  context.linkProgram(program);
  if (!context.getProgramParameter(program, context.LINK_STATUS)) return null;
  context.useProgram(program);
  context.bindBuffer(context.ARRAY_BUFFER, context.createBuffer());
  context.bufferData(context.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), context.STATIC_DRAW);
  const position = context.getAttribLocation(program, "p");
  context.enableVertexAttribArray(position);
  context.vertexAttribPointer(position, 2, context.FLOAT, false, 0, 0);
  const uniform = (name: string) => context.getUniformLocation(program, name);
  const U = {
    res: uniform("u_res"), time: uniform("u_time"), amp: uniform("u_amp"), radius: uniform("u_radius"), width: uniform("u_width"),
    bright: uniform("u_bright"), sweep: uniform("u_sweep"), c1: uniform("u_c1"), c2: uniform("u_c2"),
  };
  context.viewport(0, 0, canvas.width, canvas.height);

  const [c1, c2] = palette(color);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let state = initial;
  let current: number[] | null = null;
  let clock = 0, last = 0, frameId = 0, dead = false;

  const draw = (dt: number, still: boolean) => {
    const target = STATES[state];
    if (!current || still) current = target.slice();
    const k = 1 - Math.exp(-dt * 5);
    for (let i = 0; i < target.length; i++) current[i] += (target[i] - current[i]) * k;
    clock = still ? 2.4 : clock + dt * current[5];
    const envelope = 0.5 + 0.5 * Math.sin(clock * 6.1) * Math.sin(clock * 2.3 + 1.0);
    const voice = current[6];
    context.clearColor(0, 0, 0, 0);
    context.clear(context.COLOR_BUFFER_BIT);
    context.uniform2f(U.res, canvas.width, canvas.height);
    context.uniform1f(U.time, clock);
    context.uniform1f(U.amp, current[0] * (1 - voice + voice * (0.6 + 0.6 * envelope)));
    context.uniform1f(U.radius, current[1]);
    context.uniform1f(U.width, current[2] * (1 - voice + voice * (0.8 + 0.4 * envelope)));
    context.uniform1f(U.bright, current[3] * (1 - current[7] * 0.6 * (0.5 + 0.5 * Math.sin(clock * 5.2))));
    context.uniform1f(U.sweep, current[4]);
    context.uniform3f(U.c1, ...c1);
    context.uniform3f(U.c2, ...c2);
    context.drawArrays(context.TRIANGLES, 0, 6);
  };
  const kick = () => {
    if (!frameId && !dead) frameId = requestAnimationFrame(frame);
  };
  const frame = (now: number) => {
    frameId = 0;
    if (dead) return;
    const still = reduced.matches;
    // About 35 frames a second is enough for light this soft.
    if (!still && last && now - last < 28) return kick();
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = still ? 0 : now;
    draw(dt, still);
    if (!still) kick();
  };
  reduced.addEventListener("change", kick);
  kick();
  return {
    set(next) {
      state = next;
      kick();
    },
    stop() {
      dead = true;
      reduced.removeEventListener("change", kick);
      if (frameId) cancelAnimationFrame(frameId);
    },
  };
}
