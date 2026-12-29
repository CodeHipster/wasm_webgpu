// Pours new particles into the box from a fixed point. All values are in world units (diameters).
//
// A single point can't emit thousands of particles per second without stacking them on top of each other,
// and overlap turns into velocity (the stream would explode). So a faucet is a horizontal nozzle that
// is filled left to right, row after row, while the rows above it move down. The nozzle is just wide
// enough that a row has moved SPACING down by the time the next one starts.
const SPACING = 1.1;
const JITTER = 0.05; // max offset per particle, so columns aren't perfectly aligned. SPACING - 2 * JITTER >= 1

export default class Faucet {

  // min/max are the allowed particle centre bounds.
  constructor(x, y, min, max) {
    this.x = x;
    this.y = y;
    this.min = min;
    this.max = max;
    this._due = 0; // particles owed, carries the fraction over to the next step
    this._column = 0; // position in the row that is being filled
  }

  // Particles to add for one physics step: at most `room`, as flat [x, y, prev_x, prev_y] world data.
  // Rate is per simulated second, so the stream looks the same in slow motion.
  emit(particlesPerSecond, stepsPerSecond, speed, room) {
    this._due += particlesPerSecond / stepsPerSecond;
    const due = this._due;
    const count = Math.min(Math.floor(due), room);
    this._due %= 1; // particles that don't fit are dropped, not saved up

    const boxWidth = this.max - this.min;
    // In a small box a high rate needs more columns than fit. The rows then overlap.
    const columns = Math.max(1, Math.min(Math.ceil(SPACING * particlesPerSecond / speed), Math.floor(boxWidth / SPACING)));
    const width = (columns - 1) * SPACING;
    // Slide the nozzle inwards when it was placed close to a side wall.
    const left = Math.min(Math.max(this.x - width / 2, this.min), this.max - width);
    // Distance travelled per step. Capped so prev_position stays within i32 at very low step rates.
    const fall = Math.min(speed / stepsPerSecond, boxWidth / 2);

    const clamp = v => Math.min(Math.max(v, this.min), this.max);
    const jitter = () => (Math.random() * 2 - 1) * JITTER;
    const data = new Float64Array(count * 4);
    for (let i = 0; i < count; i++) {
      this._column = (this._column + 1) % columns;
      // Part of this step that has passed since the particle left the nozzle.
      const age = (due - (i + 1)) * stepsPerSecond / particlesPerSecond;
      const x = clamp(left + this._column * SPACING + jitter());
      const y = clamp(this.y - age * fall + jitter());
      data.set([x, y, x, y + fall], i * 4);
    }
    return data;
  }
}
