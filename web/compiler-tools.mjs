import {byText, descendingByNumber} from './ordering.mjs';
// Semantic locations come exclusively from the checked compiler response.
const bytes = new TextEncoder();
// An empirical branch warning describes the current sample input, not a
// defect in a notebook's error handling. Keep the raw compiler response, but
// omit this specific warning from reader-facing diagnostics and reports.
export function isVisibleDiagnostic(diagnostic) {
  const message=diagnostic.message??'';
  const unusedBranch=diagnostic.title==='Unused Branch' || message.startsWith('**Unused Branch**\n');
  return !(diagnostic.severity==='warning' && unusedBranch
    && message.includes('was not taken during compile-time evaluation.')
    && message.includes('This warning is empirical;'));
}
// The compiler counts UTF-8 bytes and CodeMirror counts UTF-16 code units.
export function utf16Positions(encoded) {
  const positions = new Uint32Array(encoded.length + 1);
  let units = 0;
  for (let i = 0; i < encoded.length;) {
    const lead = encoded[i];
    const length = lead < 128 ? 1 : lead < 224 ? 2 : lead < 240 ? 3 : 4;
    for (let j = 0; j < length; ++j) positions[i++] = units;
    units += length === 4 ? 2 : 1;
  }
  positions[encoded.length] = units;
  return positions;
}

// Mappings are disjoint slices of the generated program. Index the starts
// requested by the compiler and walk each source once to convert byte
// offsets to editor positions, including astral characters.
function locations(result, spans) {
  const requested = new Set(spans.filter(Boolean).map(span => span.start));
  const owners = new Map();
  for (const mapping of result.mappings ?? []) {
    for (let i = mapping.generated_start; i < mapping.generated_end; ++i) {
      if (requested.has(i)) owners.set(i, mapping);
    }
  }
  const offsets = new Map();
  return span => {
    if (!span) return null;
    const m = owners.get(span.start);
    if (!m || span.end > m.generated_end || span.end < span.start) return null;
    const cell = result.model.cells[m.cell];
    if (!offsets.has(m.cell)) {
      offsets.set(m.cell, utf16Positions(bytes.encode(cell.source)));
    }
    const positions = offsets.get(m.cell);
    const base = m.source_start - m.generated_start - cell.body_start;
    const from = positions[span.start + base], to = positions[span.end + base];
    return from == null || to == null ? null : {cell:m.cell, from, to};
  };
}
export function sourceRange(result, span) {
  return locations(result, [span])(span);
}
function visibleDefinitions(result) {
  // Synthetic assertion roots have an empty name region.
  return (result.evaluation?.definitions ?? []).filter(d => !d.name_region || d.name_region.end > d.name_region.start);
}
export function symbols(result) {
  if (!result?.graph) return [];
  const definitions = visibleDefinitions(result);
  const spans = definitions.map(d => [d.name_region, ...(d.references ?? [])]);
  const locate = locations(result, spans.flat());
  return definitions.map((d,i) => ({...d, locations:spans[i].map(locate).filter(Boolean)}));
}
export function symbolAt(result, cell, position) {
  return symbols(result).find(d=>d.locations.some(r=>r.cell===cell && r.from<=position && position<=r.to));
}
export function renameEdits(result, cell, position, name) {
  const d=symbolAt(result,cell,position);
  if (!d) throw new Error('Place the cursor on a checked top-level name.');
  if (!/^[a-z][A-Za-z0-9_]*$/.test(name)) throw new Error('Use a Roc name starting with a lowercase letter.');
  if (name===d.name) return [];
  if (!d.rename_safe || !sourceRange(result,d.name_region)) throw new Error('This binding cannot be renamed safely yet (generated name or record field reference).');
  if (result.evaluation.binders.includes(name)) throw new Error(`“${name}” is already bound in this document; renaming could capture a reference.`);
  const unique=new Map();
  for (const r of d.locations) {
    if (result.model.cells[r.cell].source.slice(r.from,r.to)!==d.name) throw new Error('The checked source has changed. Check again before renaming.');
    unique.set(`${r.cell}:${r.from}:${r.to}`,{...r,insert:name});
  }
  return descendingByNumber(descendingByNumber([...unique.values()], edit => edit.from), edit => edit.cell);
}
export function completionOptions(result, prefix) {
  if (!result?.graph) return [];
  const definitions = visibleDefinitions(result);
  const locate = locations(result, definitions.map(d => d.name_region));
  const options = definitions.filter(d => /^[a-z][A-Za-z0-9_]*!?$/.test(d.name) && d.name.startsWith(prefix) && locate(d.name_region))
    .map(d => ({label:d.name, detail:d.type}));
  return byText(options, option => option.label);
}
