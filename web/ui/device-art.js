import { capabilitiesForName } from '../core/models.js';

const portraits = new Map([
  ['CMF Buds Pro 2', 'cmf-buds-pro-2.webp'],
  ['Nothing Ear (a)', 'nothing-ear-a.webp'],
]);

export function devicePortrait(name, model = capabilitiesForName(name).model) {
  const file = portraits.get(model);
  return file ? new URL(`../assets/devices/${file}`, import.meta.url).href : null;
}
