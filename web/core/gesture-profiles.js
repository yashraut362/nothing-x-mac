// Gesture layouts per model family: which gestures each bud has and the
// actions each gesture can be set to. Codes are what the earbuds use.
// Referenced from ear-web (CMF Buds 2 Plus / CMF Buds 2 / CMF Buds Pro 2 pages).

// "Noise Control" is one choice in the UI but several codes on the wire,
// depending on which modes tap and hold cycles through.
const NOISE_CONTROL = 'noise';

// [noise cancellation, transparency, off] -> code (at least two must be on)
const NOISE_CYCLE_CODES = [
  { code: 10, cycle: { anc: true, transparency: true, off: true } },
  { code: 20, cycle: { anc: false, transparency: true, off: true } },
  { code: 21, cycle: { anc: true, transparency: false, off: true } },
  { code: 22, cycle: { anc: true, transparency: true, off: false } },
];
const DEFAULT_NOISE_CODE = 22;

const isNoiseCode = (code) => NOISE_CYCLE_CODES.some((n) => n.code === code);
function noiseCodeForCycle(cycle) {
  return NOISE_CYCLE_CODES.find((n) => n.cycle.anc === Boolean(cycle.anc)
    && n.cycle.transparency === Boolean(cycle.transparency)
    && n.cycle.off === Boolean(cycle.off))?.code ?? null;
}

const PROFILES = {
  // Tap gestures on each bud (left = device 2, right = device 3).
  cmfTap: {
    sides: { left: 2, right: 3 },
    slots: [
      {
        key: 'doubleTap', label: 'Double Tap', type: 2,
        actions: [[2, 'Play/Pause'], [8, 'Skip Back'], [9, 'Skip Forward'], [11, 'Voice Assistant'], [1, 'Off']],
      },
      {
        key: 'tripleTap', label: 'Triple Tap', type: 3,
        actions: [[8, 'Skip Back'], [9, 'Skip Forward'], [11, 'Voice Assistant'], [1, 'Off']],
      },
      {
        key: 'tapHold', label: 'Tap and Hold', type: 7,
        actions: [[NOISE_CONTROL, 'Noise Control'], [11, 'Voice Assistant'], [1, 'Off']],
      },
      {
        key: 'doubleTapHold', label: 'Double Tap and Hold', type: 9,
        actions: [[18, 'Volume Up'], [19, 'Volume Down'], [11, 'Voice Assistant'], [1, 'Off']],
      },
    ],
  },
};

// The Buds Pro 2 charging case is device 4. Media and call gestures use
// separate button groups, so two records can share the same gesture type.
const CASE_MEDIA = [[2, 'Play/Pause'], [8, 'Skip Back'], [9, 'Skip Forward'],
  [11, 'Voice Assistant'], [17, 'Toggle Low Latency'], [1, 'Off']];
const CASE_SLOTS = [
  { key: 'press', label: 'Press', button: 1, type: 1, actions: CASE_MEDIA },
  { key: 'doublePress', label: 'Double Press', button: 1, type: 2, actions: CASE_MEDIA },
  { key: 'triplePress', label: 'Triple Press', button: 1, type: 3, actions: CASE_MEDIA },
  { key: 'pressHold', label: 'Press and Hold', button: 1, type: 7,
    actions: [[NOISE_CONTROL, 'Noise Control'], ...CASE_MEDIA.slice(3)] },
  { key: 'rotate', label: 'Rotate', button: 1, type: 10, actions: [[23, 'Volume'], [1, 'Off']] },
  { key: 'answer', label: 'Double Press · Calls', button: 9, type: 2,
    actions: [[3, 'Answer'], [25, 'Answer / Toggle Microphone'], [1, 'Off']] },
  { key: 'hangUp', label: 'Triple Press · Calls', button: 9, type: 3,
    actions: [[26, 'Hang Up / Decline'], [1, 'Off']] },
];

// -> { sides, slots: [{ key, label, type, actions: [{ value, label }] }], noiseCycles } or null
// noiseCycles maps each noise cycle code to { anc, transparency, off } for the UI.
function gestureCapabilities(profileName, smartDial = false) {
  const profile = PROFILES[profileName];
  if (!profile) return null;
  const toSlot = ({ actions, ...slot }) => ({
    ...slot,
    actions: actions.map(([value, label]) => ({ value, label })),
  });
  return {
    sides: smartDial ? { ...profile.sides, case: 4 } : profile.sides,
    noiseCycles: Object.fromEntries(NOISE_CYCLE_CODES.map(({ code, cycle }) => [code, cycle])),
    slots: profile.slots.map(toSlot),
    caseSlots: smartDial ? CASE_SLOTS.map(toSlot) : [],
  };
}

export {
  NOISE_CONTROL,
  DEFAULT_NOISE_CODE,
  isNoiseCode,
  noiseCodeForCycle,
  gestureCapabilities,
};
