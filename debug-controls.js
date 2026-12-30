import FaucetPlacer from "./faucet-placer.js";
import { STABILITY_LIMITS } from "./stability-limits.js";

// Percentage. Above this the summed pushes of all neighbours can overshoot, see collision-pass.js.
const SAFE_STIFFNESS = 50;

export default class Controls {

  constructor(engine, fps, canvas) {
    this.engine = engine;
    this.canvas = canvas;
    this.fps = fps;
    this.running = engine.running();

    // For measuring the achieved physics steps per second over one-second windows.
    this.statsWindowStart = performance.now();
    this.statsWindowStartStep = engine.step;
    this.stepsPerSecond = 0;
    this.peakStepsInFlight = 0;
  }

  update() {
    
    this.debugButton.textContent = `debug: ${this.engine._debug}`;
    this.ips.textContent = `speed: ${this.engine._speed}`;
    this.stiffnessWarning.style.display = this.engine.stiffness > SAFE_STIFFNESS ? '' : 'none';
    this.stepCountDiv.textContent = `step: ${this.engine.step}`;

    const { particleCount, maxParticles, faucets } = this.engine;
    this.particleCountDiv.textContent = `particles: ${particleCount.toLocaleString()} / ${maxParticles.toLocaleString()}`;
    // Faucets stop pouring when the particle buffer is full.
    this.particleCountDiv.style.backgroundColor = faucets.length > 0 && particleCount >= maxParticles ? "#f88" : "white";
    this.addFaucetButton.textContent = this.faucetPlacer.active ? 'Cancel adding faucet' : 'Add faucet';
    this.faucetPlacer.updateHint();
    this.removeFaucetsButton.textContent = `Remove faucets (${faucets.length})`;
    this.removeFaucetsButton.disabled = faucets.length === 0;

    const now = performance.now();
    const elapsed = now - this.statsWindowStart;
    if (elapsed >= 1000) {
      this.stepsPerSecond = Math.round((this.engine.step - this.statsWindowStartStep) * 1000 / elapsed);
      this.peakStepsInFlight = this.engine.maxStepsInFlight;
      this.engine.resetMaxStepsInFlight();
      this.statsWindowStart = now;
      this.statsWindowStartStep = this.engine.step;
    }

    const target = Math.round(this.engine.targetStepsPerSecond());
    const running = this.engine.running();
    // Below ~95% of the target the simulation is visibly running in slow motion.
    const lagging = running && this.stepsPerSecond < target * 0.95;

    this.fpsDiv.textContent = `render: ${this.fps.getFPS()} fps`;
    this.physicsDiv.textContent = running
      ? `physics: ${this.stepsPerSecond} / ${target} steps/s`
      : `physics: stopped`;
    this.physicsDiv.style.backgroundColor = lagging ? "#f88" : "white";
    this.gpuQueueDiv.textContent = `gpu backlog: ${this.peakStepsInFlight} steps`;
    // A peak of a few steps is normal; more means the GPU isn't keeping up with the submits.
    this.gpuQueueDiv.style.backgroundColor = this.peakStepsInFlight > 4 ? "#f88" : "white";

    this._updateStability();
  }

  _updateStability() {
    const { monitoring, stats } = this.engine;
    this.monitoringButton.textContent = `stability monitoring: ${monitoring ? 'on' : 'off'}`;
    const percent = v => `${Math.round(v * 100)}%`;
    const lines = [
      [this.overlapDiv, 'overlapP99', 'overlap p99', percent],
      [this.overlapMaxDiv, 'overlapMax', 'overlap max', percent],
      [this.jitterDiv, 'speedMedian', 'median speed', v => `${v.toFixed(4)} /step`],
      [this.speedLimitedDiv, 'speedLimited', 'speed limited', v => `${(v * 100).toFixed(2)}%`],
      [this.perCellDiv, 'maxPerCell', 'max per cell', v => v],
    ];
    for (const [div, key, label, format] of lines) {
      div.style.display = monitoring ? '' : 'none';
      div.textContent = `${label}: ${stats ? format(stats[key]) : '-'}`;
      div.style.backgroundColor = stats && stats[key] > STABILITY_LIMITS[key] ? "#f88" : "white";
    }
  }

  // A labelled number input. onChange gets the parsed integer, only when it's valid.
  _numberInput(label, value, min, max, onChange) {
    const row = document.createElement('label');
    row.style.display = 'flex';
    row.style.justifyContent = 'space-between';
    row.style.gap = '4px';
    row.style.backgroundColor = "white";
    row.style.borderRadius = "2px";
    row.style.padding = "0 4px";
    row.textContent = label;

    const input = document.createElement('input');
    input.type = 'number';
    input.min = min;
    input.max = max;
    input.value = value;
    input.style.width = '5em';
    input.addEventListener("change", () => {
      const n = parseInt(input.value, 10);
      if (isNaN(n) || n < min || n > max) {
        input.value = value; // put back the last valid value
        return;
      }
      value = n;
      onChange(n);
    });
    row.appendChild(input);
    return row;
  }

  _statDiv() {
    const div = document.createElement('div');
    div.style.backgroundColor = "white";
    div.style.borderRadius = "2px";
    div.style.textAlign = "center";
    div.style.padding = "0 4px";
    return div;
  }

  addControlsToPage() {
    const container = document.createElement('div');
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.gap = '10px';

    this.ips = document.createElement('div');
    this.ips.textContent = `speed: 100`;
    this.ips.style.backgroundColor = "white";
    this.ips.style.borderRadius = "2px";
    this.ips.style.textAlign = "center";

    this.stepCountDiv = document.createElement('div');
    this.stepCountDiv.textContent = `step:`;
    this.stepCountDiv.style.backgroundColor = "white";
    this.stepCountDiv.style.borderRadius = "2px";
    this.stepCountDiv.style.textAlign = "center";

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = 1;
    slider.max = 100;
    slider.value = 100;

    const eng = this.engine;
    slider.addEventListener("input", function () {
      eng.speed(this.value);
    });

    this.debugButton = document.createElement('button');
    this.debugButton.textContent = `debug: ${this.engine._debug}`;
    this.debugButton.addEventListener("click", () => {
      this.engine.debug(!this.engine._debug)
    });

    const startStopButton = document.createElement('button');
    startStopButton.textContent = `running: ${this.running}`;
    startStopButton.addEventListener("click", () => {
      this.running = !this.running;
      startStopButton.textContent = `running: ${this.running}`;
      if(this.running){
        this.engine.start()
      }else{
        this.engine.stop()
      }
    });

    const stepsPerSecondInput = this._numberInput('steps/s', this.engine.stepsPerSecond, this.engine.minStepsPerSecond, 4096,
      n => this.engine.setStepsPerSecond(n));
    const iterationsInput = this._numberInput('solver iterations', this.engine.solverIterations, 1, 64,
      n => this.engine.setSolverIterations(n));

    const stiffnessInput = this._numberInput('stiffness %', this.engine.stiffness, 1, 100,
      n => this.engine.setStiffness(n));
    this.stiffnessWarning = this._statDiv();
    this.stiffnessWarning.textContent = `above ${SAFE_STIFFNESS}%: deep piles can explode`;
    this.stiffnessWarning.style.backgroundColor = "#f88";

    this.faucetPlacer = new FaucetPlacer(this.engine, this.canvas);
    this.addFaucetButton = document.createElement('button');
    this.addFaucetButton.addEventListener("click", () => this.faucetPlacer.toggle());
    const faucetRateInput = this._numberInput('faucet particles/s', this.engine.faucetRate, 1, 1000000,
      n => this.engine.setFaucetRate(n));
    this.removeFaucetsButton = document.createElement('button');
    this.removeFaucetsButton.addEventListener("click", () => this.engine.removeFaucets());

    const resetButton = document.createElement('button');
    resetButton.textContent = 'Reset (empty the box)';
    resetButton.addEventListener("click", () => {
      this.engine.reset();
      // Start a fresh measuring window, the step count went back to 0.
      this.statsWindowStart = performance.now();
      this.statsWindowStartStep = this.engine.step;
    });

    const stepButton = document.createElement('button');
    stepButton.textContent = 'Single Step';    
    stepButton.addEventListener("click", () => {
      this.engine.singleStep()
    });

    const stepToContainer = document.createElement('div');

    // New input box and button for setting step number
    const stepInput = document.createElement('input');
    stepInput.type = 'number';
    stepInput.placeholder = 'Enter step number';
    stepInput.style.backgroundColor = "white";
    stepInput.style.borderRadius = "2px";
    stepInput.style.textAlign = "center";

    const setStepButton = document.createElement('button');
    setStepButton.textContent = 'Step to';
    setStepButton.addEventListener("click", () => {
      const stepNumber = parseInt(stepInput.value, 10);
      if (!isNaN(stepNumber)) {
        this.engine.stepTo(stepNumber);
      }
    });
    stepToContainer.appendChild(setStepButton); // Add button to container
    stepToContainer.appendChild(stepInput); // Add input box to container

    this.fpsDiv = this._statDiv();
    this.physicsDiv = this._statDiv();
    this.gpuQueueDiv = this._statDiv();

    // Only particles that touch another one count for overlap and speed.
    this.overlapDiv = this._statDiv();
    this.overlapMaxDiv = this._statDiv();
    this.jitterDiv = this._statDiv();
    this.speedLimitedDiv = this._statDiv();
    this.perCellDiv = this._statDiv();
    this.monitoringButton = document.createElement('button');
    this.monitoringButton.addEventListener("click", () => this.engine.setMonitoring(!this.engine.monitoring));

    // Read-only. Set the size with ?size= in the URL.
    const sizeDiv = this._statDiv();
    sizeDiv.textContent = `size: ${this.engine.size}`;
    this.particleCountDiv = this._statDiv();

    container.appendChild(sizeDiv);
    container.appendChild(this.particleCountDiv);
    container.appendChild(this.fpsDiv);
    container.appendChild(this.physicsDiv);
    container.appendChild(this.gpuQueueDiv);
    container.appendChild(this.overlapDiv);
    container.appendChild(this.overlapMaxDiv);
    container.appendChild(this.jitterDiv);
    container.appendChild(this.speedLimitedDiv);
    container.appendChild(this.perCellDiv);
    container.appendChild(this.monitoringButton);
    container.appendChild(this.stepCountDiv);
    container.appendChild(this.ips);
    container.appendChild(slider);
    container.appendChild(stepsPerSecondInput);
    container.appendChild(iterationsInput);
    container.appendChild(stiffnessInput);
    container.appendChild(this.stiffnessWarning);
    container.appendChild(this.addFaucetButton);
    container.appendChild(faucetRateInput);
    container.appendChild(this.removeFaucetsButton);
    container.appendChild(this.debugButton);
    container.appendChild(startStopButton);
    container.appendChild(stepButton);
    container.appendChild(stepToContainer);
    container.appendChild(resetButton);

    document.body.appendChild(container);
  }
}