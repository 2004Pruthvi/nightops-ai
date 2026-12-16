// Phase 2 does not initialize any clients or access credentials.
export function loadOmegaSdk() {
  return import('@future-agi/omega-sdk');
}
