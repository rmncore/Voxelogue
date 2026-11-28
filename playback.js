import { createWorld } from './world.js';

const episode = JSON.parse(document.getElementById('episode').textContent);
const canvas = document.getElementById('world');
const draw = createWorld(canvas, episode);
const root = document.getElementById('root');
const captionCatalog = JSON.parse(document.getElementById('caption-presets').textContent);
const captionPresets = new Map(captionCatalog.presets.map(preset => [preset.id, preset]));
const captionClips = [...root.querySelectorAll('.caption')].map(element => ({
  element,
  start: Number(element.dataset.start),
  duration: Number(element.dataset.duration),
  words: [...element.querySelectorAll('.caption-word')],
  inPreset: captionPresets.get(element.dataset.captionIn),
  outPreset: captionPresets.get(element.dataset.captionOut),
  loopPreset: captionPresets.get(element.dataset.captionLoop),
}));
const overlay = document.createElement('canvas');
// This full-frame canvas holds the outgoing shot during an intentional dissolve.
overlay.dataset.layoutAllowOverflow = '';
overlay.width = canvas.width;
overlay.height = canvas.height;
overlay.style.cssText = 'position:absolute; inset:0; z-index:1; pointer-events:none; display:none';
root.appendChild(overlay);
const overlayContext = overlay.getContext('2d');
const playhead = { seconds: 0 };
const clamp01 = value => Math.max(0, Math.min(1, value));
const smoothOut = value => 1 - (1 - value) ** 3;
const springOut = value => 1 - Math.exp(-6.2 * value) * Math.cos(9.2 * value);
const px = value => `${value.toFixed(2)}px`;

function clearMotion(element) {
  element.style.transform = '';
  element.style.filter = '';
  element.style.letterSpacing = '';
  element.style.color = '';
  element.style.textShadow = '';
  element.style.opacity = '';
}

function orderedIndex(preset, index, count) {
  if (preset.family === 'center-pop') return Math.abs(index - (count - 1) / 2);
  if (preset.family === 'backspace') return count - index - 1;
  return index;
}

function presetProgress(preset, elapsed, duration, index, count) {
  const span = Math.max(0.08, duration * 0.72);
  const maxStagger = count > 1 ? duration * 0.45 / (count - 1) : 0;
  const stagger = Math.min(Number(preset.stagger) || 0, maxStagger);
  return clamp01((elapsed - orderedIndex(preset, index, count) * stagger) / span);
}

function motionPose(preset, progress, index, count, role, elapsed) {
  const family = preset.family;
  const amount = Number(preset.amount) || 0;
  const eased = smoothOut(progress);
  const spring = springOut(progress);
  const direction = index % 2 === 0 ? -1 : 1;
  let transform = '';
  let opacity = 1;
  let filter = '';
  let letterSpacing = '';
  let color = '';
  let textShadow = '';

  if (role === 'loop') {
    const period = Math.max(0.22, Number(preset.duration) || 1.5);
    const phase = elapsed * Math.PI * 2 / period + index * (Number(preset.stagger) || 0.04) * 4;
    switch (family) {
      case 'wave': transform = `translate3d(0, ${px(Math.sin(phase) * amount)}, 0)`; break;
      case 'float': transform = `translate3d(0, ${px(Math.sin(phase) * amount)}, 0) rotate(${(Math.sin(phase) * 1.2).toFixed(2)}deg)`; break;
      case 'ripple': transform = `scale(${(1 + Math.sin(phase) * amount).toFixed(4)})`; break;
      case 'hop': transform = `translate3d(0, ${px(-Math.max(0, Math.sin(phase)) * amount)}, 0)`; break;
      case 'wobble': transform = `rotate(${(Math.sin(phase) * amount).toFixed(2)}deg)`; break;
      case 'nervous': {
        const tick = Math.floor(elapsed * 12 + index * 0.37);
        const jitter = Math.sin(tick * 17.17 + index * 4.3) * amount;
        transform = `translate3d(${px(jitter)}, ${px(Math.sin(tick * 8.1) * amount * 0.55)}, 0)`;
        break;
      }
      case 'shimmer': {
        const glow = 3 + (Math.sin(phase) + 1) * 4;
        textShadow = `0 0 ${glow.toFixed(1)}px rgba(255, 220, 167, 0.52)`;
        break;
      }
      case 'glitch': {
        const tick = Math.floor(elapsed * 7.5 + index * 0.11);
        const flicker = Math.sin(tick * 41.7 + index) * amount;
        transform = `translate3d(${px(flicker)}, 0, 0) skewX(${(flicker * 0.35).toFixed(2)}deg)`;
        break;
      }
    }
    return { transform, opacity, filter, letterSpacing, color, textShadow };
  }

  if (role === 'in') {
    switch (family) {
      case 'rise': transform = `translate3d(0, ${px((1 - eased) * Math.min(30, amount * 76))}, 0)`; opacity = eased; break;
      case 'pop':
      case 'center-pop': {
        const start = 1 - Math.min(0.38, amount);
        transform = `scale(${(start + spring * (1 - start)).toFixed(4)})`;
        opacity = eased;
        break;
      }
      case 'drop': transform = `translate3d(0, ${px(-(1 - spring) * Math.min(42, amount * 92))}, 0) rotate(${((1 - spring) * 3 * direction).toFixed(2)}deg)`; opacity = eased; break;
      case 'blur': transform = `scale(${(1 + amount * (1 - eased)).toFixed(4)})`; filter = `blur(${px((1 - eased) * 7)})`; opacity = eased; break;
      case 'flip': transform = `perspective(560px) rotateX(${((1 - eased) * amount * direction).toFixed(2)}deg)`; opacity = eased; break;
      case 'swing': transform = `rotate(${((1 - spring) * amount * direction).toFixed(2)}deg)`; opacity = eased; break;
      case 'assemble': transform = `translate3d(${px((1 - eased) * amount * 90 * direction)}, ${px((1 - eased) * amount * -52)}, 0) rotate(${((1 - eased) * 12 * direction).toFixed(2)}deg) scale(${(0.92 + eased * 0.08).toFixed(4)})`; opacity = eased; break;
      case 'type': opacity = progress >= 0.98 ? 1 : 0; break;
      case 'resolve': transform = `translate3d(0, ${px((1 - eased) * 5)}, 0)`; filter = `blur(${px((1 - eased) * 3)})`; opacity = eased; break;
      case 'stretch': transform = `scale(${(1 - amount * (1 - eased)).toFixed(4)}, ${(1 + amount * 0.45 * (1 - eased)).toFixed(4)})`; opacity = eased; break;
      case 'slide': transform = `translate3d(${px(-(1 - eased) * Math.min(44, amount * 180))}, 0, 0)`; opacity = eased; break;
      case 'zoom': transform = `scale(${(1 + amount * (1 - eased)).toFixed(4)})`; filter = `blur(${px((1 - eased) * 4)})`; opacity = eased; break;
      case 'tumble': transform = `translate3d(0, ${px((1 - eased) * -8)}, 0) rotate(${((1 - eased) * amount * direction).toFixed(2)}deg) scale(${(0.88 + eased * 0.12).toFixed(4)})`; opacity = eased; break;
      case 'unfold': transform = `perspective(560px) rotateY(${((1 - eased) * amount * direction).toFixed(2)}deg)`; opacity = eased; break;
      case 'track': transform = `scaleX(${(1.08 - eased * 0.08).toFixed(4)})`; opacity = eased; break;
      case 'slam': transform = `translate3d(0, ${px((1 - spring) * -30)}, 0) scale(${(1.035 - eased * 0.035).toFixed(4)})`; opacity = eased; break;
      case 'ink': color = `rgb(${Math.round(255 - 48 * (1 - eased))}, ${Math.round(255 - 96 * (1 - eased))}, ${Math.round(255 - 130 * (1 - eased))})`; opacity = eased; break;
      case 'sparkle': transform = `scale(${(0.92 + eased * 0.08).toFixed(4)})`; filter = `blur(${px((1 - eased) * 2.5)})`; opacity = eased; break;
      case 'jelly': transform = `scale(${(1 - amount * 0.42 * (1 - spring)).toFixed(4)}, ${(1 + amount * 0.38 * (1 - spring)).toFixed(4)})`; opacity = eased; break;
    }
    return { transform, opacity, filter, letterSpacing, color, textShadow };
  }

  switch (family) {
    case 'sink': transform = `translate3d(0, ${px(eased * amount * 90)}, 0)`; filter = `blur(${px(eased * 4)})`; opacity = 1 - eased; break;
    case 'blow': transform = `translate3d(${px(eased * amount * 190)}, ${px(eased * -amount * 32)}, 0) rotate(${(eased * 4 * direction).toFixed(2)}deg)`; opacity = 1 - eased; break;
    case 'shrink': transform = `scale(${(1 - eased * amount * 0.75).toFixed(4)})`; opacity = 1 - eased; break;
    case 'dissolve': transform = `scale(${(1 - eased * amount * 0.22).toFixed(4)})`; filter = `blur(${px(eased * 4)})`; opacity = 1 - eased; break;
    case 'fall': transform = `translate3d(0, ${px(eased * amount * 150)}, 0) rotate(${(eased * 7 * direction).toFixed(2)}deg)`; opacity = 1 - eased; break;
    case 'flip-out': transform = `perspective(560px) rotateX(${(eased * amount * direction).toFixed(2)}deg)`; opacity = 1 - eased; break;
    case 'backspace': opacity = 1 - eased; break;
    case 'evaporate': transform = `translate3d(0, ${px(eased * -amount * 100)}, 0) scale(${(1 + eased * 0.12).toFixed(4)})`; filter = `blur(${px(eased * 4)})`; opacity = 1 - eased; break;
  }
  return { transform, opacity, filter, letterSpacing, color, textShadow };
}

function applyPose(element, pose) {
  element.style.transform = pose.transform;
  element.style.opacity = String(pose.opacity);
  element.style.filter = pose.filter;
  element.style.letterSpacing = pose.letterSpacing;
  element.style.color = pose.color;
  element.style.textShadow = pose.textShadow;
}

function renderCaptionEffects(seconds) {
  captionClips.forEach((clip, clipIndex) => {
    const { element: caption, start, duration, words, inPreset, outPreset, loopPreset } = clip;
    const age = seconds - start;
    clearMotion(caption);
    for (const word of words) clearMotion(word);
    if (age < 0) {
      caption.style.opacity = '0';
      return;
    }

    const openingCaption = clipIndex === 0;
    const fadeDelay = openingCaption ? Math.min(0.28, Math.max(0, (duration - 1.15) * 0.15)) : 0;
    const fadeDuration = openingCaption
      ? Math.min(0.62, Math.max(0.12, (duration - 0.40) * 0.26))
      : Math.min(0.08, duration);
    caption.style.opacity = inPreset ? '1' : String(clamp01((age - fadeDelay) / fadeDuration));

    if (inPreset) {
      const effectDuration = Math.min(Number(inPreset.duration), Math.max(0.16, duration * 0.48));
      const targets = inPreset.unit === 'line' ? [caption] : words;
      targets.forEach((target, index) => {
        const progress = presetProgress(inPreset, age, effectDuration, index, targets.length);
        applyPose(target, motionPose(inPreset, progress, index, targets.length, 'in', age));
      });
    }

    const outDuration = outPreset
      ? Math.min(Number(outPreset.duration), Math.max(0.16, duration * 0.42)) : 0;
    const outStart = duration - outDuration;
    if (outPreset && age >= outStart) {
      const targets = outPreset.unit === 'line' ? [caption] : words;
      const exitElapsed = age - outStart;
      targets.forEach((target, index) => {
        const progress = presetProgress(outPreset, exitElapsed, outDuration, index, targets.length);
        applyPose(target, motionPose(outPreset, progress, index, targets.length, 'out', exitElapsed));
      });
    } else if (loopPreset && age < outStart) {
      const introDuration = inPreset ? Math.min(Number(inPreset.duration), Math.max(0.16, duration * 0.48)) : fadeDelay + fadeDuration;
      if (age >= introDuration) {
        const targets = loopPreset.unit === 'line' ? [caption] : words;
        targets.forEach((target, index) => {
          applyPose(target, motionPose(loopPreset, 1, index, targets.length, 'loop', age - introDuration));
        });
      }
    }
  });
}

function drawFrame() {
  const t = playhead.seconds;
  const beat = episode.beats.find(item => t < item.end) ?? episode.beats.at(-1);
  const dissolve = beat.dissolve;
  const elapsed = t - beat.start;
  if (dissolve && elapsed < dissolve.seconds) {
    draw(beat.start, { ...beat, shot: dissolve.from, cuts: [] });
    overlayContext.clearRect(0, 0, overlay.width, overlay.height);
    overlayContext.drawImage(canvas, 0, 0);
    overlay.style.opacity = 1 - elapsed / dissolve.seconds;
    overlay.style.display = 'block';
  } else {
    overlay.style.display = 'none';
  }
  const shot = draw(t, beat);
  if (root.dataset.shot !== shot) root.dataset.shot = shot;
  renderCaptionEffects(t);
}
let paintErrorPending = false;
function paint() {
  try {
    drawFrame();
  } catch (error) {
    // A seek caller can catch a synchronous draw failure and otherwise keep
    // the previous canvas frame. Surface the error as a browser page error so
    // the HyperFrames validation gate fails instead of approving stale frames.
    window.__voxelRenderError = String(error?.message ?? error);
    if (!paintErrorPending) {
      paintErrorPending = true;
      setTimeout(() => {
        paintErrorPending = false;
        throw error;
      }, 0);
    }
    throw error;
  }
}
const timeline = window.gsap.timeline({ paused: true });
timeline.to(playhead, { seconds: episode.duration, duration: episode.duration, ease: 'none' });
const seek = timeline.seek;
timeline.seek = function (...args) {
  const result = seek.apply(this, args);
  paint();
  return result;
};
timeline.eventCallback('onUpdate', paint);
paint();
(window.__timelines ??= {}).voxel = timeline;
