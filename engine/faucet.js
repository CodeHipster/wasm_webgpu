// Pours new particles into the box, in one direction. All values are in world units (diameters).
//
// A single point can't emit thousands of particles per second without stacking them on top of each other,
// and overlap turns into velocity (the stream would explode). So a faucet is a half circle with its flat
// side towards the direction of the stream, like a bowl that pours out of its opening. Particles start
// on the round side, which is divided into columns that all move in parallel. Two particles never overlap when they leave the nozzle, because:
// - neighbouring columns are at least 1 diameter apart, measured across the stream
// - each column has moved at least 1 diameter along the stream before it gets its next particle
const COLUMN_SPACING = 1.15;
const COLUMN_JITTER = 0.07; // max random offset across the stream. COLUMN_SPACING - 2 * COLUMN_JITTER >= 1
const ROW_SPACING = 1.3;
const ROW_JITTER = 0.15; // max random offset along the stream. ROW_SPACING - 2 * ROW_JITTER >= 1
const MIN_COLUMNS = 5; // so it is still a half circle at low rates

export default class Faucet {

  // (x, y) is the centre of the flat side, (dirX, dirY) the direction of the stream (any length but 0).
  // min/max are the allowed particle centre bounds.
  // random() returns [0, 1), like Math.random.
  constructor(x, y, dirX, dirY, min, max, random = Math.random) {
    this._random = random;
    const length = Math.hypot(dirX, dirY);
    this.x = x;
    this.y = y;
    this.dirX = dirX / length;
    this.dirY = dirY / length;
    this.min = min;
    this.max = max;
    this._due = 0; // particles owed, carries the fraction over to the next step
    this._next = 0; // index in the shuffled column order
    this._order = []; // column numbers in the order in which they are filled
  }

  // The half circle for a given rate: a higher rate needs more columns, so a larger nozzle.
  // It is moved inwards when it was placed close to a wall. (x, y) is the centre of the flat side.
  nozzle(particlesPerSecond, speed) {
    const room = this.max - this.min - 2 * COLUMN_SPACING;
    const maxColumns = Math.max(1, Math.floor(room / COLUMN_SPACING));
    const wanted = Math.max(MIN_COLUMNS, Math.ceil(ROW_SPACING * particlesPerSecond / speed));
    const columns = Math.min(wanted, maxColumns);
    const radius = (columns - 1) / 2 * COLUMN_SPACING;

    // Bounds of the half circle relative to its centre, for one axis. `d` is the direction along that axis.
    // The round side is at the back, so it reaches `radius` against the direction. The flat side only
    // reaches its two corners.
    const inside = (v, d) => {
      const corner = radius * Math.sqrt(Math.max(0, 1 - d * d));
      const up = d < 0 ? radius : corner;
      const down = d > 0 ? radius : corner;
      return Math.min(Math.max(v, this.min + COLUMN_SPACING + down), this.max - COLUMN_SPACING - up);
    };
    return { x: inside(this.x, this.dirX), y: inside(this.y, this.dirY), radius, columns };
  }

  // Particles to add for one physics step: at most `room`, as flat [x, y, prev_x, prev_y] world data.
  // Rate is per simulated second, so the stream looks the same in slow motion.
  emit(particlesPerSecond, stepsPerSecond, speed, room) {
    const { x, y, radius, columns } = this.nozzle(particlesPerSecond, speed);
    // The nozzle can't get wider than the box. Pour less instead of stacking particles.
    const rate = Math.min(particlesPerSecond, columns * speed / ROW_SPACING);

    this._due += rate / stepsPerSecond;
    const due = this._due;
    const count = Math.min(Math.floor(due), room);
    this._due %= 1; // particles that don't fit are dropped, not saved up

    // Fill the columns in random order, otherwise the stream shows slanted lines.
    // The order stays the same every round, so the time between two particles in a column does too.
    if (this._order.length !== columns) {
      this._order = shuffledRange(columns, this._random);
      this._next = 0;
    }

    // Distance travelled per step. Capped so prev_position stays within i32 at very low step rates.
    const travel = Math.min(speed / stepsPerSecond, (this.max - this.min) / 2);
    const clamp = v => Math.min(Math.max(v, this.min), this.max);
    const jitter = size => (this._random() * 2 - 1) * size;

    const data = new Float64Array(count * 4);
    for (let i = 0; i < count; i++) {
      const column = this._order[this._next];
      this._next = (this._next + 1) % columns;
      // Part of this step that has passed since the particle left the nozzle.
      const age = (due - (i + 1)) * stepsPerSecond / rate;

      const offset = column * COLUMN_SPACING - radius;
      const across = offset + jitter(COLUMN_JITTER);
      const along = -Math.sqrt(Math.max(0, radius * radius - offset * offset)) + age * travel + jitter(ROW_JITTER);
      // (-dirY, dirX) is perpendicular to the direction.
      const px = clamp(x + along * this.dirX - across * this.dirY);
      const py = clamp(y + along * this.dirY + across * this.dirX);
      data.set([px, py, px - travel * this.dirX, py - travel * this.dirY], i * 4);
    }
    return data;
  }
}

function shuffledRange(length, random) {
  const values = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}
