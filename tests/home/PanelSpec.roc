import star.Fuzz
import star.Bench
import star.Target
import Panel

# Edit while a run is pending, inspect previous outputs, then observe the
# next run. Messages may contain user content including Unicode and newlines.
interaction : Str -> Fuzz.Outcome
interaction = |message| {
	part : Panel.Part
	part = { source: "例\n🙂", errors: False, last: "expr", start: 0, end: 8 }
	request : Panel.EditRequest
	request = { event: "merge", target: "", kind: "code", collapsed: False, parts: [part, { ..part, source: message }], at: 0 }
	retype = { ..request, event: "kind", collapsed: True, target: "markdown" }
	changed = Panel.edit(retype) ?? crash "refused a valid change of kind"
	if (changed.kind != "markdown" or changed.collapsed or changed.source != part.source) crash "invalid retype"
	if (Panel.edit({ ..retype, target: "generated" }) != Err(UnsupportedEdit)) crash "accepted invalid target"
	if (Panel.edit({ ..request, kind: "generated" }) != Err(GeneratedCell)) crash "changed generated cell"
	if (Panel.edit({ ..request, event: "unknown" }) != Err(UnsupportedEdit)) crash "accepted invalid action"
	merged : Panel.Patch
	merged = Json.parse(Panel.transform(86, Json.to_str(request))) ?? crash "merge response"
	if (merged.source != "# 例\n# 🙂\n${message}") crash "changed final expression"
	cut : Panel.Patch
	cut = Json.parse(Panel.transform(86, Json.to_str({ ..request, parts: [{ ..part, source: message }], event: "split", at: message.to_utf8().len() // 2 }))) ?? crash "split response"
	if (cut.source.concat(cut.tail.first() ?? crash "missing tail") != message) crash "lost text splitting UTF-16"
	count = (message.to_utf8().len() + 2).to_str()
	failure = "Run failed · no current results\n${message}"
	cases : List((U32, Str, Str))
	cases = [
		(75, "0", "No cells · A or B to insert"),
		(75, "1", "Cell selected · Enter to edit"),
		(79, "1", "Editing · Esc to select cell"),
		(77, "1", ""),
		(78, "1", ""),
		(75, count, "${count} cells selected · ⌘ / Ctrl C, X, V"),
		(67, count, "${count} cells cut"),
		(66, "1", "1 cell copied"),
		(85, count, "Move ${count} cells up\nMove ${count} cells down\nMerge ${count} cells\nExpand ${count} cells"),
		(61, failure, "00Editing · results pending"),
		(60, failure, "10${failure}"),
		(63, "Needs attention", "00Editing · results pending"),
		(61, "Generated code CONFLICT", "10Generated code CONFLICT"),
		(60, "Changed", "00Changed"),
		(62, "Changed", "01Changed"),
		(60, "Running…", "01Running…"),
		(60, "Saving before evaluation…", "01Saving before evaluation…"),
		(82, "partial", "Debug · current result"),
		(83, "partial", "Debug · failed run"),
		(64, "Not saved: ${message}", "1Not saved: ${message}"),
		(65, "Draft unavailable\n${message}", "1 · Draft unavailable\n${message}"),
		(65, "", "0"),
		(65, "Saved", "0 · Saved"),
		(71, "input", "invalidate"),
		(70, "status", "defer"),
		(69, "status", ""),
		(68, "status", "render"),
		(71, "edit", "render"),
		(71, "result", "render"),
		(71, "diagnostics", "render"),
		(71, "preview", "render"),
	]
	for (op, value, expected) in cases {
		actual = Panel.transform(op, value)
		if actual != expected {
			crash "panel operation ${op.to_str()} on ${value} expected ${expected}, got ${actual}"
		}
	}
	Fuzz.keep
}

# Drive the same batch commands used by the browser. Pick a directed range
# and compare the projection against the uncompressed, per-cell facts.
cards : { sample : List(U8), origin : U32, destination : U32, mode : U32 } -> Fuzz.Outcome
cards = |{ sample, origin, destination, mode: raw_mode }| {
	mode = raw_mode % 3
	if (sample.len() > 512) return Fuzz.reject
	count = sample.len().to_u32_wrap()
	if count == 0 {
		if (Panel.dispatch([0, mode, 0, 0, 0]) != [0, 1]) crash "empty selection"
		return Fuzz.keep
	}
	head = destination % count
	anchor = if (mode == 2) head else origin % count
	first = anchor.min(head)
	past = anchor.max(head) + 1
	cells = sample.map(|v| v.to_u32() % 4)
	plan = Panel.dispatch([0, mode, first, past, head + 1].concat(cells))
	if (plan.len() != cells.len() + 2 or (plan.get(0) ?? 0) != past - first) crash "card count"
	var $collapsed = True
	for i in (0.U64).until(cells.len()) {
		row = i.to_u32_wrap()
		kind = cells.get(i) ?? crash "missing cell"
		bits = plan.get(i + 2) ?? crash "missing projection"
		selected = mode != 0 and first <= row and row < past
		editing = selected and mode == 2
		hidden = !editing and kind >= 2
		markdown = kind % 2 == 1
		group = selected and anchor != head
		if row >= first and row < past and kind < 2 {
			$collapsed = False
		}
		if (Panel.has_bit({ bits, mask: 1 }) != selected or Panel.has_bit({ bits, mask: 2 }) != (row == head) or Panel.has_bit({ bits, mask: 4 }) != (row == head and selected)) crash "focus or selection"
		if (Panel.has_bit({ bits, mask: 8 }) != (selected and !editing) or Panel.has_bit({ bits, mask: 16 }) != editing or Panel.has_bit({ bits, mask: 4096 }) != markdown) crash "command or edit"
		expected = if (hidden) 32 else if (editing or !markdown) 64 else 128
		if (bits.bitwise_and(224) != expected) crash "exactly one of expand button, editor or preview"
		if (Panel.has_bit({ bits, mask: 256 }) != group or Panel.has_bit({ bits, mask: 512 }) != (if (group) first == 0 else row == 0) or Panel.has_bit({ bits, mask: 1024 }) != (if (group) past == count else row + 1 == count)) crash "move boundary"
		if (Panel.has_bit({ bits, mask: 2048 }) != (!group and row + 1 == count)) crash "merge boundary"
		target = Panel.dispatch([4, mode, first, past, row + 1])
		if (target != (if (selected) [first, past] else [row, row + 1])) crash "wrong menu target"
	}
	if ((plan.get(1) ?? 0) != (if ($collapsed) 1 else 0)) crash "collapse preference"
	Fuzz.keep
}

# Current values become stale on edit. An old automatic preview may update
# static content, never an interactive slider or an error message. A completed
# run without an output then clears all three retained observation types.
results : List(U8) -> Fuzz.Outcome
results = |events| {
	if (events.len() > 256) return Fuzz.reject
	var $value = False
	var $debug = False
	for event in events {
		kind = event.to_u32() % 6
		input = event >= 128
		previous = (if ($value) 128.U32 else 0) + (if ($debug) 256 else 0)
		saved = 512.U32 + 4096 + 8192
		output = 1.U32 + 2 + 4 + 16 + 32 + (if (input) 8 else 0)
		request : List(U32)
		request = match kind {
			0 => [1, 0, 0, 1, 1, 1, 1, 1, 0, output]
			1 => [1, 0, 1, 0, 0, 0, 0, 0, 0, 1]
			2 => [1, 1, 0, 1, 1, 1, 1, 1, 0, output]
			3 => [1, 0, 0, 3, 0, 0, 0, 0, 0, 1 + 64]
			4 => [1, 0, 0, 1, 1, 1, 1, 1, 0, 1]
			_ => [1, 0, 0, 2, 1, 1, 1, 1, 0, 1 + 2 + 32 + 64]
		}
		cell = (request.get(9) ?? 0) + previous + saved
		args = request.take_first(9).concat([cell, 1024, 1024 + 2048])
		plan = Panel.dispatch(args)
		row = plan.get(1) ?? crash "missing result row"
		if ((plan.get(2) ?? 0) != 2048 or (plan.get(3) ?? 0) != 4096) crash "markdown fallback"
		if kind == 0 or (kind == 2 and !input) {
			$value = True
		} else if kind == 4 {
			$value = False
		}
		if kind == 0 or kind == 2 or kind == 5 {
			$debug = True
		} else if kind == 4 {
			$debug = False
		}
		expected : U32
		expected = match kind {
			0 => 42
			1 | 3 => 21
			2 => if (input) 61 else 63
			4 => 0
			_ => 33
		}
		if (row.bitwise_and(63) != expected) crash "stale or missing observation"
		if (Panel.has_bit({ bits: row, mask: 256 }) == $value or Panel.has_bit({ bits: row, mask: 1024 }) == $value) crash "unverified output obscures value"
		if (Panel.has_bit({ bits: row, mask: 512 }) != (!$debug and (kind == 1 or kind == 3))) crash "imported debug visibility"
		if (Panel.has_bit({ bits: row, mask: 64 }) != (!$value and kind == 3) or Panel.has_bit({ bits: row, mask: 128 }) != (kind == 3 or kind == 5)) crash "diagnostic visibility"
		if ((plan.get(0) ?? 0) != (if (kind == 1) 0 else if (kind == 2) 4 else if (kind == 5) 5 else 7)) crash "global diagnostics"
	}
	source = events.len().to_u32_wrap() % 2
	if (Panel.dispatch([1, 0, 0, 1, 1, 1, 1, 1, source]) != [if (source == 1) 31 else 7]) crash "source representation"
	Fuzz.keep
}

commands : { sample : List(U8), position : U32, width : U32 } -> Fuzz.Outcome
commands = |{ sample, position, width }| {
	if (sample.len() > 512) return Fuzz.reject
	cells = sample.map(|v| v.to_u32() % 3)
	count = cells.keep_if(|v| v > 0).len().to_u32_wrap()
	if count > 0 {
		first = position % count
		size = width % (count - first) + 1
		var $kept = [(first + 1).min(count - size)]
		var $visible = 0.U32
		for i in (0.U64).until(cells.len()) {
			if (cells.get(i) ?? 0) == 0 {
				$kept = $kept.append(i.to_u32_wrap())
			} else {
				$visible = $visible + 1
				if $visible <= first or $visible > first + size {
					$kept = $kept.append(i.to_u32_wrap())
				}
			}
		}
		if (Panel.dispatch([2, first, size].concat(cells)) != $kept) crash "generated cells, order or next focus"
		if (Panel.dispatch([3, count, count, 1, 1, 0, 1]) != [1, 0, 2]) crash "insert invalidates Markdown"
		if (Panel.dispatch([3, count, count, 0, 1, 0, 0]) != [1, 0, 0]) crash "insert and run"
		if (Panel.dispatch([7, 1, count, 0]) != [0] or !Panel.dispatch([7, count, count, 1]).is_empty()) crash "editor boundaries"
	}
	mode = position % 3
	text = width % 2
	clipboard = Panel.dispatch([5, mode, 0, 1, 1, 0, 0, count, text])
	if (clipboard != [if (count > 0 and text == 0 and mode == 1) 1 else 0]) crash "stole text clipboard"
	if (Panel.dispatch([6, mode, 0, 1, 0, 1, 1]) != [0] or Panel.dispatch([6, mode, 1, 1, 0, 1, 1]) != [if (mode == 2) 2 else 1]) crash "blur of a collapsed editor"
	Fuzz.keep
}

edit_case : U64 -> Str
edit_case = |n| {
	part : Panel.Part
	part = { source: "x\n🙂", errors: False, last: "expr", start: 0, end: 6 }
	request : Panel.EditRequest
	request = { event: "merge", target: "", kind: "code", collapsed: False, parts: List.repeat(part, n), at: 0 }
	Json.to_str(request)
}

sizes : List(U64)
sizes = [256, 512, 1024, 2048, 4096]

PanelSpec := [].{
	suite : List(Target)
	suite = [
		Fuzz.target_with({
			name: "panel-cards",
			generator: { sample: Fuzz.list(Fuzz.u8, 80), origin: Fuzz.u32, destination: Fuzz.u32, mode: Fuzz.u32 }.Fuzz,
			test: cards,
			show: Str.inspect,
			examples: [0.U32, 1, 2].map(|mode| Fuzz.example({ name: "mode-${mode.to_str()}", revision: "1", make: || { sample: [0.U8, 3, 2, 1], origin: 3.U32, destination: 1.U32, mode } })),
		}),
		Fuzz.target_with({
			name: "panel-results",
			generator: Fuzz.list(Fuzz.u8, 80),
			test: results,
			show: Str.inspect,
			examples: [Fuzz.example({ name: "edit-preview-clear", revision: "1", make: || [3.U8, 0, 1, 128, 2, 5, 4, 1] })],
		}),
		Fuzz.target_with({
			name: "panel-commands",
			generator: { sample: Fuzz.list(Fuzz.u8, 80), position: Fuzz.u32, width: Fuzz.u32 }.Fuzz,
			test: commands,
			show: Str.inspect,
			examples: [Fuzz.example({ name: "generated-rows", revision: "1", make: || { sample: [1.U8, 0, 1, 2, 0, 2], position: 1.U32, width: 1.U32 } })],
		}),
		Bench.workload({ name: "panel-Edit", cases: sizes, setup: edit_case, run: |request| Panel.transform(86, request), max_growth: Linear }),
		Bench.workload({ name: "panel-Cards", cases: sizes, setup: |n| [0.U32, 1, 0, n.to_u32_wrap(), 1].concat(List.repeat(3, n)), run: Panel.dispatch, max_growth: Linear }),
		Bench.workload({ name: "panel-Results", cases: sizes, setup: |n| [1.U32, 0, 0, 1, 1, 1, 1, 1, 0].concat(List.repeat(55, n)), run: Panel.dispatch, max_growth: Linear }),
		Bench.workload({ name: "panel-Remove", cases: sizes, setup: |n| [2.U32, 0, n.to_u32_wrap() // 2].concat(List.repeat(1, n)), run: Panel.dispatch, max_growth: Linear }),
		Fuzz.target_with({
			name: "panel-status",
			generator: Fuzz.str,
			test: interaction,
			show: Str.inspect,
			examples: [
				Fuzz.example({ name: "empty", revision: "1", make: || "" }),
				Fuzz.example({ name: "multiline", revision: "1", make: || "00\n⚠️ 間違い\r\n" }),
			],
		}),
	]
}
