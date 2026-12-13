/**
 * Bounded circular buffer primitives (borrowed from Claude Code's
 * `src/utils/CircularBuffer.ts` @ 3da94d5).
 *
 * Used for keeping the most recent log entries or stderr tail bytes without
 * unbounded memory growth when external tools emit huge error output.
 */
export class CircularBuffer<T> {
  private readonly buf: Array<T | undefined>;
  private head = 0;
  private count = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError("CircularBuffer capacity must be a positive integer");
    }
    this.buf = new Array(capacity);
  }

  get size(): number {
    return this.count;
  }

  push(item: T): void {
    const idx = (this.head + this.count) % this.capacity;
    if (this.count < this.capacity) {
      this.buf[idx] = item;
      this.count++;
    } else {
      this.buf[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  toArray(): T[] {
    const out: T[] = [];
    for (let i = 0; i < this.count; i++) {
      out.push(this.buf[(this.head + i) % this.capacity] as T);
    }
    return out;
  }

  clear(): void {
    this.buf.fill(undefined);
    this.head = 0;
    this.count = 0;
  }
}

/**
 * Keeps the last `maxBytes` of a byte stream (tail-preserving) so fatal error
 * stack traces at the end of noisy tool stderr are never dropped on overflow.
 */
export class TailByteBuffer {
  private chunks: Uint8Array[] = [];
  private total = 0;
  truncated = false;

  constructor(readonly maxBytes: number) {}

  push(chunk: Uint8Array): void {
    if (chunk.length === 0 || this.maxBytes <= 0) return;
    if (chunk.length >= this.maxBytes) {
      this.chunks = [chunk.subarray(chunk.length - this.maxBytes)];
      this.total = this.maxBytes;
      this.truncated = true;
      return;
    }
    this.chunks.push(chunk);
    this.total += chunk.length;
    while (this.total > this.maxBytes && this.chunks.length > 0) {
      this.truncated = true;
      const excess = this.total - this.maxBytes;
      const first = this.chunks[0]!;
      if (first.length <= excess) {
        this.chunks.shift();
        this.total -= first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.total -= excess;
      }
    }
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks);
  }
}
