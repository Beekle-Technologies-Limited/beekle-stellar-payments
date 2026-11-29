import { inspect } from 'node:util';

/**
 * Holds a credential read from the environment. `String()`, JSON, template
 * strings and `util.inspect` all print `[redacted]`, so a config object can be
 * logged or returned in an error without leaking the value. Call `reveal()`
 * only at the point where the value is sent to its provider.
 */
export class RedactedSecret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return '[redacted]';
  }

  toJSON(): string {
    return '[redacted]';
  }

  [inspect.custom](): string {
    return '[redacted]';
  }
}
