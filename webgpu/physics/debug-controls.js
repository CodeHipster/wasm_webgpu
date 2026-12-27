export default class Controls {

  constructor(engine, fps) {
    this.engine = engine;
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
    this.stepCountDiv.textContent = `step: ${this.engine.step}`;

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

    container.appendChild(this.fpsDiv);
    container.appendChild(this.physicsDiv);
    container.appendChild(this.gpuQueueDiv);
    container.appendChild(this.stepCountDiv);
    container.appendChild(this.ips);
    container.appendChild(slider);
    container.appendChild(this.debugButton);
    container.appendChild(startStopButton);
    container.appendChild(stepButton);
    container.appendChild(stepToContainer);

    document.body.appendChild(container);
  }
}