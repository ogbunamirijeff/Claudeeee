/** Everything is synthesised; nothing starts until the first key or click. */
export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private wind!: GainNode;
  private rain!: GainNode;
  private tyre!: GainNode;
  private windF!: BiquadFilterNode;
  private noise!: AudioBuffer;
  private tickAt = 0;
  muted = false;

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const c = (this.ctx = new AudioContext());
    this.master = c.createGain();
    this.master.gain.value = this.muted ? 0 : 0.7;
    this.master.connect(c.destination);
    this.noise = c.createBuffer(1, c.sampleRate * 3, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const loop = (type: BiquadFilterType, freq: number, q: number) => {
      const s = c.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      const f = c.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = c.createGain();
      g.gain.value = 0;
      s.connect(f).connect(g).connect(this.master);
      s.start(0, Math.random() * 2);
      return { f, g };
    };
    const w = loop('bandpass', 380, 0.6);
    this.wind = w.g;
    this.windF = w.f;
    this.rain = loop('highpass', 2600, 0.3).g;
    this.tyre = loop('lowpass', 210, 0.5).g;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.05);
  }

  update(
    speed: number,
    coasting: boolean,
    grounded: boolean,
    rough: boolean,
    rain: number,
    wheel: number,
  ) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const v = Math.abs(speed);
    this.wind.gain.setTargetAtTime(Math.min(0.32, (v / 16) ** 2 * 0.32), t, 0.12);
    this.windF.frequency.setTargetAtTime(260 + v * 45, t, 0.12);
    this.rain.gain.setTargetAtTime(rain * 0.16, t, 0.3);
    this.tyre.gain.setTargetAtTime(
      grounded ? Math.min(0.5, (v / 14) * (rough ? 0.55 : 0.2)) : 0,
      t,
      0.05,
    );
    // Freewheel ticks while coasting.
    if (coasting && grounded && v > 1) {
      const n = Math.floor((wheel * 24) / (Math.PI * 2));
      if (n !== this.tickAt) {
        this.tickAt = n;
        this.blip(3300, 0.012, 0.035, 'square');
      }
    }
  }

  private blip(freq: number, dur: number, gain: number, type: OscillatorType, to = freq) {
    if (!this.ctx) return;
    const c = this.ctx;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(to, c.currentTime + dur);
    g.gain.setValueAtTime(gain, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    o.connect(g).connect(this.master);
    o.start();
    o.stop(c.currentTime + dur + 0.02);
  }

  bell() {
    // Two strikes of a small brass dome: inharmonic partials.
    for (const at of [0, 0.13])
      for (const [f, g, d] of [
        [2093, 0.2, 1.3],
        [3480, 0.1, 0.9],
        [5310, 0.06, 0.5],
        [2107, 0.12, 1.2],
      ])
        setTimeout(() => this.blip(f, d, g, 'sine'), at * 1000);
  }
  thud(k: number) {
    this.blip(130, 0.13, 0.5 * k, 'sine', 48);
    this.burst(0.09, 700, 0.3 * k);
  }
  splash() {
    this.burst(0.8, 1400, 0.5);
  }
  thunder(delay: number) {
    setTimeout(() => {
      this.burst(3.2, 130, 1.3);
      this.burst(1.4, 260, 0.5);
    }, delay * 1000);
  }
  private burst(dur: number, freq: number, gain: number) {
    if (!this.ctx) return;
    const c = this.ctx;
    const s = c.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.exponentialRampToValueAtTime(gain, c.currentTime + Math.min(0.12, dur * 0.1));
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(0, Math.random());
    s.stop(c.currentTime + dur + 0.05);
  }
}
