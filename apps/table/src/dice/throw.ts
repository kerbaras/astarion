// A thrown handful of dice tumbling across the screen. Purely cosmetic: the
// faces come from `land`, with what the engine (or the table) already rolled,
// and until then the dice keep tumbling.

export type ThrownDie = {
  id: number;
  /** The die's shape: a percentile pair is two d10s. */
  sides: number;
  x: number;
  y: number;
  /** Rotation of the die's outline, in radians. */
  angle: number;
  /** Rotation of the number, kept upright against the outline's symmetry. */
  labelAngle: number;
  /** The face on top now: a random one mid-tumble, the rolled one once it lands. */
  label: string;
  /** False for a die Ventaja or Desventaja drops. */
  kept: boolean;
};

/** Dice of one type in a throw, e.g. 3d4. */
export type DiceGroup = { sides: number; count: number };
/** What a group rolled: one face per die, and the die a Ventaja or Desventaja keeps. */
export type LandedGroup = { sides: number; faces: readonly number[]; kept?: number };

export type ThrowOptions = {
  width: number;
  height: number;
  groups: readonly DiceGroup[];
  /** Die size in px; by default it shrinks as the handful grows. */
  size?: number;
  random?: () => number;
};

/** A d100 is a tens die (00–90) and a units d10 (0–9); 00 and 0 read 100. */
type Kind = "die" | "tens" | "units";
type Part = { sides: number; kind: Kind; face: number };
type Body = ThrownDie & { kind: Kind; vx: number; vy: number; spin: number; face: number; rolled: number | null; travel: number };

/** Velocity kept per second of rolling, as a decay rate. */
const DRAG = 1.5;
const SPIN_DRAG = 1.2;
/** Share of speed a die keeps when it hits an edge or another die. */
const RESTITUTION = 0.72;
/** Below this speed (px/s) a die with a known face starts landing. */
const LANDING_SPEED = 90;
/** Below this speed a die still waiting for its face gets nudged again. */
const NUDGE_SPEED = 160;
const REST_SPEED = 4;
/** How far a die rolls before another face comes up. */
const FACE_EVERY = 0.8;
const MAX_STEP_S = 1 / 30;
/** More dice than this crowd the screen; the rest of a big roll is only in its result. */
export const MAX_DICE = 20;

/** Rotational symmetry of each die's outline: the number turns upright at these steps. */
export const DIE_SYMMETRY: Record<number, number> = { 4: 3, 6: 4, 8: 2, 10: 2, 12: 5, 20: 6 };

/** 76px for a handful, smaller as more dice share the screen. */
export function dieSize(count: number) {
  return count <= 6 ? 76 : Math.max(48, Math.round(76 * Math.sqrt(6 / count)));
}

function parts(sides: number, face?: number): Part[] {
  if (sides !== 100) return [{ sides, kind: "die", face: face ?? 0 }];
  const value = face ?? 0;
  return [{ sides: 10, kind: "tens", face: Math.floor((value % 100) / 10) }, { sides: 10, kind: "units", face: value % 10 }];
}

function faceLabel(kind: Kind, face: number) {
  return kind === "tens" ? String(face * 10).padStart(2, "0") : String(face);
}

export class DiceThrow {
  #width: number;
  #height: number;
  readonly size: number;
  readonly #random: () => number;
  #bodies: Body[];
  #nextId = 0;
  #settled = false;

  constructor({ width, height, groups, size, random = Math.random }: ThrowOptions) {
    this.#width = width;
    this.#height = height;
    this.#random = random;
    const thrown = groups.flatMap(({ sides, count }) => Array.from({ length: count }, () => parts(sides))).flat().slice(0, MAX_DICE);
    this.size = size ?? dieSize(thrown.length);
    this.#bodies = thrown.map((part, index) => this.#throw(part, index, thrown.length, 1));
    this.#updateLabels();
  }

  get dice(): readonly ThrownDie[] {
    return this.#bodies;
  }

  /** Every die has landed on its rolled face and stopped. */
  get settled() {
    return this.#settled;
  }

  /**
   * Gives the dice their rolled faces. A rolled die takes a thrown die of its shape;
   * one the throw lacks joins it from the bottom edge, and a thrown die nothing rolled leaves.
   */
  land(groups: readonly LandedGroup[]) {
    const rolled = groups.flatMap(({ sides, faces, kept }) =>
      faces.flatMap((face, index) => parts(sides, face).map((part) => ({ ...part, kept: kept === undefined || index === kept }))))
      .slice(0, MAX_DICE);
    const free = [...this.#bodies];
    this.#bodies = rolled.map((part, index) => {
      const at = free.findIndex((body) => body.sides === part.sides && body.kind === part.kind);
      const body = at < 0 ? this.#throw(part, index, rolled.length, 0.7) : free.splice(at, 1)[0];
      body.rolled = part.face;
      body.kept = part.kept;
      return body;
    });
    this.#settled = false;
    this.#updateLabels();
  }

  resize(width: number, height: number) {
    this.#width = width;
    this.#height = height;
    for (const body of this.#bodies) this.#clamp(body);
  }

  /** Advances the throw by `dt` seconds. Returns how many times a die hit an edge, for haptics. */
  step(dt: number): number {
    if (this.#settled) return 0;
    let bounces = 0;
    for (let left = Math.max(0, dt); left > 0; left -= MAX_STEP_S) bounces += this.#advance(Math.min(left, MAX_STEP_S));
    this.#updateLabels();
    return bounces;
  }

  // Thrown from the bottom edge, up and across, the way a hand flicks dice onto a table.
  #throw({ sides, kind }: Part, index: number, count: number, force: number): Body {
    const reach = Math.max(this.#width, this.#height);
    const heading = -Math.PI / 2 + (this.#random() - 0.5) * 1.3;
    const speed = reach * (1.7 + this.#random() * 0.6) * force;
    const row = Math.min(count, Math.max(1, Math.floor(this.#width / (this.size * 1.1))));
    const body: Body = {
      id: this.#nextId++,
      sides,
      kind,
      x: this.#width / 2 + ((index % row) - (row - 1) / 2) * this.size * 1.1,
      y: this.#height - this.size * (1 + Math.floor(index / row) * 1.1),
      vx: Math.cos(heading) * speed,
      vy: Math.sin(heading) * speed,
      angle: this.#random() * Math.PI * 2,
      labelAngle: 0,
      spin: (this.#random() < 0.5 ? -1 : 1) * (9 + this.#random() * 6),
      face: this.#randomFace(kind, sides),
      label: "",
      kept: true,
      rolled: null,
      travel: 0,
    };
    this.#clamp(body);
    return body;
  }

  #advance(dt: number): number {
    const radius = this.size / 2;
    let bounces = 0;
    const drag = Math.exp(-DRAG * dt);
    for (const body of this.#bodies) {
      body.vx *= drag;
      body.vy *= drag;
      body.x += body.vx * dt;
      body.y += body.vy * dt;
      const speed = Math.hypot(body.vx, body.vy);
      body.travel += speed * dt;

      // Off an edge: the speed into it flips, and the scrape along it sets the die spinning.
      if (body.x < radius || body.x > this.#width - radius) {
        body.vx = -body.vx * RESTITUTION;
        body.spin += Math.sign(body.x < radius ? -body.vy : body.vy) * Math.abs(body.vy) * 0.02;
        bounces++;
      }
      if (body.y < radius || body.y > this.#height - radius) {
        body.vy = -body.vy * RESTITUTION;
        body.spin += Math.sign(body.y < radius ? body.vx : -body.vx) * Math.abs(body.vx) * 0.02;
        bounces++;
      }
      this.#clamp(body);

      if (body.rolled === null && speed < NUDGE_SPEED) this.#nudge(body);
      if (speed > LANDING_SPEED && body.travel > this.size * FACE_EVERY) {
        body.travel = 0;
        body.face = this.#randomFace(body.kind, body.sides, body.face);
      }
    }
    this.#collide(radius);
    this.#spinAndRest(dt);
    return bounces;
  }
  // Dice that touch push apart and trade the speed along the line between them.
  #collide(radius: number) {
    for (let i = 0; i < this.#bodies.length; i++) {
      for (let j = i + 1; j < this.#bodies.length; j++) {
        const a = this.#bodies[i], b = this.#bodies[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const distance = Math.hypot(dx, dy) || 0.001;
        const overlap = radius * 2 - distance;
        if (overlap <= 0) continue;
        const nx = dx / distance, ny = dy / distance;
        a.x -= nx * overlap / 2; a.y -= ny * overlap / 2;
        b.x += nx * overlap / 2; b.y += ny * overlap / 2;
        this.#clamp(a);
        this.#clamp(b);
        const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        if (closing <= 0) continue;
        const impulse = closing * (1 + RESTITUTION) / 2;
        a.vx -= impulse * nx; a.vy -= impulse * ny;
        b.vx += impulse * nx; b.vy += impulse * ny;
        a.spin += impulse * 0.01;
        b.spin -= impulse * 0.01;
      }
    }
  }

  #spinAndRest(dt: number) {
    let resting = 0;
    for (const body of this.#bodies) {
      const speed = Math.hypot(body.vx, body.vy);
      const landing = body.rolled !== null && speed < LANDING_SPEED;
      if (!landing) {
        body.spin *= Math.exp(-SPIN_DRAG * dt);
        body.angle += body.spin * dt;
        continue;
      }
      body.face = body.rolled!;
      // A landing die rocks onto its nearest flat side and comes to rest.
      const step = (Math.PI * 2) / (DIE_SYMMETRY[body.sides] ?? 1);
      const target = Math.round(body.angle / step) * step;
      body.spin += ((target - body.angle) * 120 - body.spin * 14) * dt;
      body.angle += body.spin * dt;
      const slow = Math.exp(-6 * dt);
      body.vx *= slow;
      body.vy *= slow;
      if (speed < REST_SPEED && Math.abs(target - body.angle) < 0.01 && Math.abs(body.spin) < 0.08) {
        body.vx = body.vy = body.spin = 0;
        body.angle = target;
        resting++;
      }
    }
    this.#settled = this.#bodies.length > 0 && resting === this.#bodies.length;
  }

  #nudge(body: Body) {
    const heading = this.#random() * Math.PI * 2;
    const speed = Math.max(this.#width, this.#height) * (0.6 + this.#random() * 0.4);
    body.vx = Math.cos(heading) * speed;
    body.vy = Math.sin(heading) * speed;
    body.spin += (this.#random() - 0.5) * 12;
  }

  #clamp(body: Body) {
    const radius = this.size / 2;
    body.x = Math.min(Math.max(body.x, radius), Math.max(radius, this.#width - radius));
    body.y = Math.min(Math.max(body.y, radius), Math.max(radius, this.#height - radius));
  }

  #updateLabels() {
    for (const body of this.#bodies) {
      body.label = faceLabel(body.kind, body.face);
      const step = (Math.PI * 2) / (DIE_SYMMETRY[body.sides] ?? 1);
      body.labelAngle = body.angle - Math.round(body.angle / step) * step;
    }
  }

  #randomFace(kind: Kind, sides: number, not?: number) {
    const low = kind === "die" ? 1 : 0;
    const face = Math.floor(this.#random() * sides) + low;
    return face === not ? ((face - low + 1) % sides) + low : face;
  }
}

/** The die a roll keeps, by index: Ventaja keeps the higher of two, Desventaja the lower. */
export function keptIndex(faces: readonly number[], mode?: "normal" | "ventaja" | "desventaja") {
  if (faces.length < 2 || !mode || mode === "normal") return undefined;
  const pick = mode === "ventaja" ? Math.max(...faces) : Math.min(...faces);
  return faces.indexOf(pick);
}

/** A roll result's dice as landings; a group known only by its sum has no faces to land on. */
export function landedGroups(groups: readonly { sides: number; faces: number[] | null; mode?: "normal" | "ventaja" | "desventaja" }[]): LandedGroup[] {
  return groups.flatMap(({ sides, faces, mode }) => (faces ? [{ sides, faces, kept: keptIndex(faces, mode) }] : []));
}

/**
 * Each die's silhouette as SVG paths on a 24×24 box, drawn like the
 * design system's `d20-facets` icon: an outline and its facet lines.
 */
export const DIE_SHAPES: Record<number, { outline: string; facets: string[] }> = {
  4: { outline: "M12 3 21.5 19.5H2.5Z", facets: ["M12 3v11.5", "M2.5 19.5 12 14.5l9.5 5"] },
  6: { outline: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z", facets: [] },
  8: { outline: "M12 2.5 21 12l-9 9.5L3 12Z", facets: ["M3 12h18", "M12 2.5 8 12l4 9.5 4-9.5Z"] },
  10: { outline: "M12 2.5 21 10.5 12 21.5 3 10.5Z", facets: ["M3 10.5 12 14l9-3.5", "M12 14v7.5", "M12 2.5 7.5 12", "M12 2.5 16.5 12"] },
  12: { outline: "M12 2.5 21.5 9.4 17.9 20.6H6.1L2.5 9.4Z", facets: ["M12 6.5 16.3 9.6 14.6 14.7H9.4L7.7 9.6Z", "M12 2.5v4", "M21.5 9.4l-5.2.2", "M17.9 20.6l-3.3-5.9", "M6.1 20.6l3.3-5.9", "M2.5 9.4l5.2.2"] },
  20: {
    outline: "M12 2.5 20.2 7.25v9.5L12 21.5 3.8 16.75v-9.5Z",
    facets: ["M12 7.5 16.6 15.4H7.4Z", "M12 2.5v5", "m3.8 16.75 3.6-1.35", "m20.2 16.75-3.6-1.35", "M3.8 7.25 12 7.5l8.2-.25",
      "M7.4 15.4 12 21.5l4.6-6.1", "M3.8 7.25l3.6 8.15", "M20.2 7.25l-3.6 8.15"],
  },
};

export const dieShape = (sides: number) => DIE_SHAPES[sides] ?? DIE_SHAPES[20];
