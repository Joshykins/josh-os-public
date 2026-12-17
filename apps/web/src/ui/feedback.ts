export type Reward = "tap" | "decide" | "complete";

// --- sound -------------------------------------------------------------------

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function audio(): { ctx: AudioContext; out: AudioNode } | null {
  try {
    if (!ctx) {
      ctx = new AudioContext();
      master = ctx.createGain();
      master.gain.value = 0.9;
      const soften = ctx.createBiquadFilter();
      soften.type = "lowpass";
      soften.frequency.value = 5200;
      master.connect(soften).connect(ctx.destination);
    }
    if (ctx.state === "suspended") void ctx.resume();
    return { ctx, out: master! };
  } catch {
    return null;
  }
}

function note(
  freq: number,
  delay: number,
  length: number,
  volume: number,
  type: OscillatorType = "sine",
): void {
  const a = audio();
  if (!a) return;
  const at = a.ctx.currentTime + delay;
  const osc = a.ctx.createOscillator();
  const gain = a.ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(a.out);
  osc.start(at);
  osc.stop(at + length + 0.02);
}

// Only decisions and finished work make a sound; ordinary taps stay quiet.
const sounds: Record<Reward, () => void> = {
  tap() {},
  decide() {
    note(659.25, 0, 0.16, 0.055, "triangle");
    note(987.77, 0.07, 0.22, 0.05, "triangle");
  },
  complete() {
    const chord = [523.25, 659.25, 783.99, 1046.5];
    chord.forEach((freq, i) => {
      note(freq, i * 0.055, 0.75, 0.05, "sine");
      note(freq * 2, i * 0.055, 0.4, 0.012, "triangle");
    });
  },
};

const BUZZ: Record<Reward, number | number[]> = { tap: 4, decide: 12, complete: [10, 40, 20] };

export function reward(kind: Reward, _at: Element | { x: number; y: number }): void {
  sounds[kind]();
  navigator.vibrate?.(BUZZ[kind]);
}

export function installFeedback(): () => void {
  function onDown(event: PointerEvent): void {
    const control = (event.target as Element | null)?.closest?.("button, a, [role='button'], [role='tab']");
    if (control && !control.closest("[data-reward]")) reward("tap", control);
  }
  document.addEventListener("pointerdown", onDown, { passive: true });
  return () => document.removeEventListener("pointerdown", onDown);
}
