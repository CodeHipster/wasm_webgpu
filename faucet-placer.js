const SVG = "http://www.w3.org/2000/svg";
const MIN_DRAG = 10; // css pixels. A shorter drag is a click: the faucet points straight down.

// The "add faucet" mode: press on the canvas to choose the place, drag to aim, release to add the faucet.
// The mode turns off after adding one faucet, or with Escape.
// The preview is an svg on top of the page, in css pixels. World coordinates have y pointing up.
export default class FaucetPlacer {

  constructor(engine, canvas) {
    this.engine = engine;
    this.canvas = canvas;
    this.active = false;
    this._start = null; // where the pointer went down, in css pixels
    this._addOverlay();

    canvas.addEventListener("pointerdown", (event) => {
      if (!this.active || this._start || event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId); // keep aiming outside the canvas
      this._pointerId = event.pointerId;
      this._start = { x: event.clientX, y: event.clientY };
      this._drawPreview(event);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (this._isAiming(event)) this._drawPreview(event);
    });
    canvas.addEventListener("pointerup", (event) => {
      if (!this._isAiming(event)) return;
      const { x, y, dirX, dirY } = this._aim(event);
      this.engine.addFaucet(x, y, dirX, dirY);
      this._setActive(false);
    });
    canvas.addEventListener("pointercancel", (event) => {
      if (this._isAiming(event)) this._stopAiming();
    });
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this._setActive(false);
    });
  }

  toggle() {
    this._setActive(!this.active);
  }

  updateHint() {
    const empty = this.engine.particleCount === 0 && this.engine.faucets.length === 0;
    let hint = "";
    if (this.active) {
      hint = this._start ? "Release to add the faucet" : "Press where you want the faucet, then drag to aim";
    } else if (empty) {
      hint = 'The box is empty. Press "Add faucet" to start';
    }
    if (this._hint.textContent !== hint) this._hint.textContent = hint;
    const rect = this.canvas.getBoundingClientRect();
    this._hint.setAttribute("x", rect.left + rect.width / 2);
    this._hint.setAttribute("y", rect.top + 40);
  }

  _setActive(active) {
    this.active = active;
    this.canvas.style.cursor = active ? "crosshair" : "";
    this.canvas.style.touchAction = active ? "none" : ""; // a drag should aim, not scroll the page
    this._stopAiming();
  }

  _isAiming(event) {
    return this._start !== null && event.pointerId === this._pointerId;
  }

  _stopAiming() {
    this._start = null;
    this._preview.setAttribute("d", "");
  }

  // Position and direction in world units.
  _aim(event) {
    const rect = this.canvas.getBoundingClientRect();
    const size = this.engine.size;
    const x = (this._start.x - rect.left) / rect.width * size;
    const y = (1 - (this._start.y - rect.top) / rect.height) * size;
    const dragX = event.clientX - this._start.x;
    const dragY = event.clientY - this._start.y;
    if (Math.hypot(dragX, dragY) < MIN_DRAG) return { x, y, dirX: 0, dirY: -1 };
    return { x, y, dirX: dragX, dirY: -dragY };
  }

  // Draws the half circle at its real size and place, round side at the back,
  // with an arrow in the direction of the stream.
  _drawPreview(event) {
    const { x, y, dirX, dirY } = this._aim(event);
    const nozzle = this.engine.previewFaucet(x, y, dirX, dirY);

    const rect = this.canvas.getBoundingClientRect();
    const scale = rect.width / this.engine.size; // css pixels per world unit
    const cx = rect.left + nozzle.x * scale;
    const cy = rect.bottom - nozzle.y * scale;
    const r = Math.max(nozzle.radius * scale, 4); // keep it visible
    const length = Math.hypot(dirX, dirY);
    const dx = dirX / length;
    const dy = -dirY / length;

    // Point at a distance along the stream, and across it.
    const point = (along, across) => `${cx + along * dx - across * dy} ${cy + along * dy + across * dx}`;
    const tip = 50;
    this._preview.setAttribute("d",
      `M ${point(0, -r)} A ${r} ${r} 0 0 0 ${point(0, r)} Z ` +
      `M ${point(0, 0)} L ${point(tip, 0)} ` +
      `M ${point(tip - 10, -8)} L ${point(tip, 0)} L ${point(tip - 10, 8)}`);
  }

  _addOverlay() {
    const svg = document.createElementNS(SVG, "svg");
    svg.style.cssText = "position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none;";

    this._preview = document.createElementNS(SVG, "path");
    this._preview.setAttribute("fill", "none");
    this._preview.setAttribute("stroke", "orange");
    this._preview.setAttribute("stroke-width", "2");

    this._hint = document.createElementNS(SVG, "text");
    this._hint.setAttribute("fill", "white");
    this._hint.setAttribute("text-anchor", "middle");
    this._hint.style.font = "18px sans-serif";

    svg.append(this._preview, this._hint);
    document.body.appendChild(svg);
  }
}
