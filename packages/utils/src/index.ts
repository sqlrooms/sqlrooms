/**
 * {@include ../README.md}
 * @packageDocumentation
 */

// Everything that works without React. Add new exports there, not here,
// unless they need React.
export * from './core';

export {
  renderComponentToString,
  renderComponentToDomElement,
} from './render-component';
