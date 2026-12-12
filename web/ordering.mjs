// Stable, most-significant-byte-first radix order. Each pass consumes one
// byte from every remaining key. An explicit stack handles long common paths.
function ordered(items, byteAt) {
  const result = [];
  const pending = [{items, depth: 0}];
  while (pending.length) {
    const {items, depth} = pending.pop();
    if (items.length === 1) {
      result.push(items[0]);
      continue;
    }
    const buckets = [];
    for (const item of items) {
      const byte = byteAt(item, depth);
      if (byte === undefined) result.push(item); // shorter prefix first
      else (buckets[byte] ??= []).push(item);
    }
    for (let i = buckets.length - 1; i >= 0; --i) {
      if (buckets[i]) pending.push({items: buckets[i], depth: depth + 1});
    }
  }
  return result;
}

// Match JavaScript's default UTF-16 ordering, including surrogate pairs.
export function byText(items, key = item => item) {
  return ordered(items, (item, depth) => {
    const text = key(item), index = Math.floor(depth / 2);
    if (index >= text.length) return undefined;
    const unit = text.charCodeAt(index);
    return depth % 2 ? unit & 255 : unit >>> 8;
  });
}

// Descending numeric order. Positive IEEE doubles have ascending magnitude
// bits, negative doubles the reverse. Equal timestamps keep database order.
export function descendingByNumber(items, key) {
  const view = new DataView(new ArrayBuffer(8));
  return ordered(items, (item, depth) => {
    if (depth === 8) return undefined;
    const value = Number(key(item)) || 0;
    view.setFloat64(0, value);
    const byte = view.getUint8(depth);
    return value < 0 ? byte : byte ^ (depth === 0 ? 127 : 255);
  });
}
