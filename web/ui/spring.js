// A damped spring solved in closed form, the way SwiftUI's springs behave:
// `response` is the period in seconds and `damping` the damping fraction
// (1 = no overshoot). Retargeting mid-flight keeps the current position and
// velocity, so reversing an open or a close bends the motion instead of
// restarting it, and a dropped frame never changes the trajectory.

const POSITION_TOLERANCE = 0.1;
const VELOCITY_TOLERANCE = 2;

export function solveSpring({ displacement, velocity, response, damping }, seconds) {
  const omega = (2 * Math.PI) / response;
  const envelope = Math.exp(-damping * omega * seconds);
  if (damping >= 1) {
    const b = velocity + omega * displacement;
    return {
      displacement: (displacement + b * seconds) * envelope,
      velocity: (velocity - omega * b * seconds) * envelope,
    };
  }
  const decay = damping * omega;
  const frequency = omega * Math.sqrt(1 - damping * damping);
  const amplitude = (velocity + decay * displacement) / frequency;
  const sin = Math.sin(frequency * seconds);
  const cos = Math.cos(frequency * seconds);
  const wave = displacement * cos + amplitude * sin;
  return {
    displacement: envelope * wave,
    velocity: envelope * (frequency * (amplitude * cos - displacement * sin) - decay * wave),
  };
}

export function createSpring(initial) {
  const axes = Object.fromEntries(Object.entries(initial).map(([key, value]) => (
    [key, { position: value, velocity: 0, target: value }]
  )));
  let config = { response: 0.4, damping: 1 };

  return {
    get value() {
      return Object.fromEntries(Object.entries(axes).map(([key, axis]) => [key, axis.position]));
    },
    get target() {
      return Object.fromEntries(Object.entries(axes).map(([key, axis]) => [key, axis.target]));
    },
    get settled() {
      return Object.values(axes).every((axis) => axis.position === axis.target && axis.velocity === 0);
    },
    jump(values) {
      for (const [key, value] of Object.entries(values)) {
        axes[key] = { position: value, velocity: 0, target: value };
      }
    },
    retarget(values, next) {
      config = next;
      for (const [key, value] of Object.entries(values)) axes[key].target = value;
    },
    // Advances by `seconds`; returns true once every axis has come to rest.
    step(seconds) {
      let settled = true;
      for (const axis of Object.values(axes)) {
        if (axis.position === axis.target && axis.velocity === 0) continue;
        const next = solveSpring({
          displacement: axis.position - axis.target, velocity: axis.velocity, ...config,
        }, seconds);
        axis.position = axis.target + next.displacement;
        axis.velocity = next.velocity;
        if (Math.abs(next.displacement) < POSITION_TOLERANCE && Math.abs(next.velocity) < VELOCITY_TOLERANCE) {
          axis.position = axis.target;
          axis.velocity = 0;
        } else {
          settled = false;
        }
      }
      return settled;
    },
  };
}
