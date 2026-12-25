import {ReadableStream, TransformStream, WritableStream} from 'node:stream/web';
import {TextDecoder, TextEncoder} from 'node:util';
import {deserialize, serialize} from 'node:v8';

const globals: Record<string, unknown> = {
  TextEncoder,
  TextDecoder,
  ReadableStream,
  WritableStream,
  TransformStream,
  structuredClone: <T>(value: T): T => deserialize(serialize(value)),
};

for (const [key, value] of Object.entries(globals)) {
  if (typeof (globalThis as Record<string, unknown>)[key] === 'undefined') {
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    });
  }
}

if (typeof HTMLCanvasElement !== 'undefined') {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({
      measureText: (text: string) => ({width: text.length * 7}),
      font: '',
      save: () => undefined,
      restore: () => undefined,
      clearRect: () => undefined,
      fillRect: () => undefined,
      beginPath: () => undefined,
      closePath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      stroke: () => undefined,
      fill: () => undefined,
      arc: () => undefined,
      translate: () => undefined,
      scale: () => undefined,
      rotate: () => undefined,
      setTransform: () => undefined,
      fillText: () => undefined,
      strokeText: () => undefined,
      clip: () => undefined,
      rect: () => undefined,
      createLinearGradient: () => ({addColorStop: () => undefined}),
      createRadialGradient: () => ({addColorStop: () => undefined}),
    }),
  });
}
