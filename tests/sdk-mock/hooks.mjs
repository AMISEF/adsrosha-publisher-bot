// Resolve the platform's bare `sdk` imports to the local mocks (tests only).

const MAP = {
  sdk: new URL('./sdk.mjs', import.meta.url).href,
  'sdk/db': new URL('./db.mjs', import.meta.url).href,
  'sdk/api': new URL('./sdk.mjs', import.meta.url).href,
  'sdk/fetch': new URL('./sdk.mjs', import.meta.url).href,
};

export function resolve(specifier, context, nextResolve) {
  if (Object.hasOwn(MAP, specifier)) return { url: MAP[specifier], shortCircuit: true, format: 'module' };
  return nextResolve(specifier, context);
}
