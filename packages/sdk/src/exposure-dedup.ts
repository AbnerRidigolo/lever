/**
 * Fixed-size LRU of exposure keys (Q11): the collector gets one exposure per user, experiment and
 * variant while the key is remembered. A `Set` keeps insertion order, so the first key is always the
 * least recently used.
 */
export class ExposureDedup {
  private readonly keys = new Set<string>();

  constructor(private readonly maxSize: number) {}

  /** True when the key was already remembered; either way the key becomes the most recent. */
  seen(key: string): boolean {
    const known = this.keys.delete(key);
    this.keys.add(key);
    if (this.keys.size > this.maxSize) {
      const oldest = this.keys.values().next();
      if (!oldest.done) this.keys.delete(oldest.value);
    }
    return known;
  }
}
