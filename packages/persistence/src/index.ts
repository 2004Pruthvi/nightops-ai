// Load the published memory SDK only when a persistence adapter needs it.
export function loadOmegaMemory() {
  return import('@future-agi/omega-memory');
}
