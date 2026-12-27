// One display clock for decorative animation only. Jobs, media, timers and
// the first window paint must never wait for a frame on this clock.
const interval = 1000 / 60;
let paused = false;
let pending = 0;
let next = 0;
let sequence = 0;
const callbacks = new Map();

function schedule() {
  if (!paused && !pending && callbacks.size) pending = requestAnimationFrame(tick);
}

function tick(now) {
  pending = 0;
  if (paused) return;
  if (now + 0.5 >= next) {
    // Keep fractional time across refreshes (notably at 144 Hz and 180 Hz).
    next = next && now < next + interval ? next + interval : now + interval;
    for (const id of Array.from(callbacks.keys())) {
      const callback = callbacks.get(id);
      if (!callback) continue;
      callbacks.delete(id);
      try { callback(now); } catch (error) { console.error(error); }
    }
  }
  schedule();
}

export function requestEffectFrame(callback) {
  const id = ++sequence;
  callbacks.set(id, callback);
  schedule();
  return id;
}

export function cancelEffectFrame(id) {
  callbacks.delete(id);
  if (!callbacks.size && pending) {
    cancelAnimationFrame(pending);
    pending = 0;
  }
}

export function pauseEffects(value) {
  if (paused === value) return;
  paused = value;
  if (pending) cancelAnimationFrame(pending);
  pending = 0;
  next = 0;
  schedule();
}
