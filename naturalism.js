// Natural acting and secondary physics for the voxel rigs.
//
// Every function here is a pure function of time. The renderer seeks frames
// out of order, so nothing may depend on the previous frame. Physics is
// evaluated by convolving a driver signal (itself a pure function of time)
// with the impulse response of a damped spring, which gives the same lag,
// overshoot and settle as a step-by-step simulation without keeping state.

export function hash1(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function seedFrom(text) {
  let h = 2166136261;
  for (const char of String(text)) {
    h ^= char.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10007) / 37.1;
}

// Smooth value noise in [-1, 1].
export function smoothNoise(t, seed = 0) {
  const i = Math.floor(t);
  const f = t - i;
  const u = f * f * (3 - 2 * f);
  const a = hash1(i + seed * 57.3) * 2 - 1;
  const b = hash1(i + 1 + seed * 57.3) * 2 - 1;
  return a + (b - a) * u;
}

// Eyelid closure in [0, 1]: a fast close, a short hold and a slower open.
function lidShape(dt) {
  if (dt < 0 || dt > 0.19) return 0;
  if (dt < 0.055) return dt / 0.055;
  if (dt < 0.085) return 1;
  return 1 - (dt - 0.085) / 0.105;
}

// Irregular blinks 1.9-5.1 s apart with occasional double blinks, plus any
// forced blinks (for example at the start of a head turn or an action).
export function blinkClosure(t, seed = 0, forced = []) {
  let closure = 0;
  let start = 0.7 + 1.4 * hash1(seed * 3.1);
  for (let i = 0; start <= t + 0.01; i++) {
    const r = hash1(i * 1.37 + seed * 11.9);
    closure = Math.max(closure, lidShape(t - start));
    if (r > 0.8) closure = Math.max(closure, lidShape(t - start - 0.24));
    start += 1.9 + 3.2 * r;
  }
  for (const at of forced) closure = Math.max(closure, lidShape(t - at));
  return closure;
}

// Saccadic gaze: the eyes hold a point for 0.9-2.8 s, then move to the next
// in about 90 ms. Returns offsets in [-1, 1].
export function saccadeGaze(t, seed = 0) {
  let start = 0;
  let previous = { x: 0, y: 0 };
  for (let i = 0; i < 2000; i++) {
    const r = hash1(i * 2.17 + seed * 5.3);
    const duration = 0.9 + 1.9 * r;
    const target = {
      x: (hash1(i * 3.91 + seed * 1.7) * 2 - 1) * (r > 0.5 ? 0.3 : 0.7),
      y: (hash1(i * 7.13 + seed * 2.9) * 2 - 1) * 0.4,
    };
    if (t < start + duration) {
      const k = Math.min(1, Math.max(0, (t - start) / 0.09));
      const s = k * k * (3 - 2 * k);
      return { x: previous.x + (target.x - previous.x) * s, y: previous.y + (target.y - previous.y) * s };
    }
    previous = target;
    start += duration;
  }
  return previous;
}

// Damped spring follow of driver(t). frequency is in Hz, damping is the
// damping ratio. Returns { value, lag } where value is the spring's position
// and lag = value - driver(t) (the secondary motion to add on top).
export function springFollow(driver, t, frequency = 2.4, damping = 0.4, window = 1.4, dt = 1 / 60) {
  const omega = 2 * Math.PI * frequency;
  const zeta = Math.min(0.95, damping);
  const omegaD = omega * Math.sqrt(1 - zeta * zeta);
  let sum = 0;
  let weights = 0;
  for (let tau = dt * 0.5; tau < window; tau += dt) {
    const g = Math.exp(-zeta * omega * tau) * Math.sin(omegaD * tau);
    sum += g * driver(t - tau);
    weights += g;
  }
  const value = weights > 1e-6 ? sum / weights : driver(t);
  return { value, lag: value - driver(t) };
}

// Positive bump when the signal rises above its recent average: a stressed
// syllable or the start of a word.
export function onset(signal, t) {
  let average = 0;
  for (let k = 1; k <= 6; k++) average += signal(t - 0.04 * k);
  average /= 6;
  return Math.max(0, signal(t) - average);
}

// Pendulum sway for hanging set pieces: a natural period from the rope
// length, with slowly varying amplitude so it never looks metronomic.
export function pendulumAngles(t, length, amplitude, seed = 0) {
  const omega = Math.sqrt(9.8 / Math.max(0.2, length));
  const envelope = 0.65 + 0.35 * smoothNoise(t * 0.23, seed + 4.2);
  return {
    x: amplitude * envelope * Math.sin(omega * t + seed),
    z: 0.6 * amplitude * envelope * Math.sin(omega * 1.013 * t + seed * 1.7 + 1.1),
  };
}

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Low-pass a per-frame sample array (for example 30 fps speech energy) with
// a Gaussian kernel. Raw energy jumps every frame; driving the head and body
// from it makes the characters shake, so body motion uses this instead.
export function smoothSamples(samples, rate, t, sigma = 0.075, end = Infinity) {
  if (!samples?.length || t < -3 * sigma || t > Math.min(end, samples.length / rate) + 3 * sigma) return 0;
  const center = t * rate - 0.5;
  const reach = Math.ceil(3 * sigma * rate);
  let sum = 0;
  let weights = 0;
  for (let i = Math.floor(center) - reach; i <= Math.ceil(center) + reach; i++) {
    const d = (i - center) / rate;
    const w = Math.exp(-0.5 * (d / sigma) ** 2);
    const inside = i >= 0 && i < samples.length && (i + 0.5) / rate < end;
    sum += w * (inside ? samples[i] ?? 0 : 0);
    weights += w;
  }
  return sum / weights;
}
