const SEED_PATTERN = /S[A-Z2-7]{55}/;

/** True when the text holds something shaped like a Stellar secret seed. */
export function containsSeed(text: string): boolean {
  return SEED_PATTERN.test(text);
}

/**
 * Returns a logger that throws instead of printing when a line contains one
 * of the given seeds or anything shaped like a seed.
 */
export function guardedLogger(
  secrets: string[],
  sink: (line: string) => void = (line) => console.log(line),
): (line: string) => void {
  return (line: string) => {
    for (const secret of secrets) {
      if (secret && line.includes(secret)) {
        throw new Error('refusing to print a Stellar secret');
      }
    }
    if (containsSeed(line)) {
      throw new Error('refusing to print a Stellar secret');
    }
    sink(line);
  };
}

/** Error text that is safe to print, with any seed-shaped token removed. */
export function safeErrorText(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback;
  return message.replace(/S[A-Z2-7]{55}/g, '[redacted-seed]');
}
