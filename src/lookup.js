import lookupData from './lookup-data.json';

// Prefix index over the historical samples.
//
// The index is built in small, cooperatively-scheduled chunks so a cold open never
// runs one long synchronous task on the main thread (each chunk stays well under a
// frame). Two complementary maps are produced in a single linear pass per row:
//   byKey   - every prefix of the normalized valve number (row.key), so a user can
//             type a broad prefix (K900) or an exact valve number (K900-2-137)
//   byLabel - every prefix of the normalized full label, preserving the original
//             label-prefix lookup behavior (e.g. "阀门编号·k900" or "机房蒸发冷却交接")
//
// Entries are appended in place rather than rebuilding a fresh array per prefix,
// which keeps the work linear instead of quadratic. lookupData is traversed in
// order and keys are unique, so every stored list keeps its original numbering and
// order with no duplicate references.
const CHUNK = 800;
const byKey = new Map();
const byLabel = new Map();

const addPrefix = (map, prefix, value) => {
  const bucket = map.get(prefix);
  if (bucket) bucket.push(value);
  else map.set(prefix, [value]);
};

function indexSlice(start, end) {
  for (let i = start; i < end; i++) {
    const row = lookupData[i];
    const value = row.key;
    const key = value.normalize('NFKC').toLowerCase();
    for (let e = 1; e <= key.length; e++) addPrefix(byKey, key.slice(0, e), value);
    const label = row.label.normalize('NFKC').toLowerCase();
    for (let e = 1; e <= label.length; e++) addPrefix(byLabel, label.slice(0, e), value);
  }
}

// Resolves once the full index is available. The build is driven by macrotask
// messages (MessageChannel) rather than microtasks: microtasks scheduled during
// module evaluation all drain inside the same task and would not shorten it,
// whereas each message is a separate task, so no individual main-thread task can
// run long. MessageChannel has no setTimeout minimum-delay clamp.
let readyResolve;
const ready = new Promise(resolve => { readyResolve = resolve; });
let built = false;
const channel = new MessageChannel();

function build() {
  let cursor = 0;
  channel.port2.onmessage = () => {
    const end = Math.min(cursor + CHUNK, lookupData.length);
    indexSlice(cursor, end);
    cursor = end;
    if (cursor < lookupData.length) {
      channel.port1.postMessage(null);
    } else {
      built = true;
      readyResolve();
    }
  };
  channel.port1.postMessage(null);
}
build();

const matchNormalized = normalized =>
  byKey.get(normalized) ?? byLabel.get(normalized) ?? [];

// Synchronous prefix lookup. Once the build finishes this returns the complete,
// correctly-ordered matches; indexReady resolves when that point is reached.
// Returns the stored list directly so callers always read the original ordering
// (callers must not mutate it). String coercion keeps the window-exposed API safe
// for non-string console arguments.
export function lookupMatches(input) {
  return matchNormalized(String(input).normalize('NFKC').toLowerCase());
}

export const indexReady = ready;
