import Workbench

## Selection, execution and presentation policy for a notebook panel.
Panel := [].{

	## The browser owns the editor and display handles for a cell. A paint
	## passes only facts about those handles. Return one word per row so DOM
	## updates never need to call back into Roc for individual cells.
	has_bit : { bits : U32, mask : U32 } -> Bool
	has_bit = |{ bits, mask }| bits.bitwise_and(mask) != 0

	flag : Bool, U32 -> U32
	flag = |value, mask| if (value) mask else 0

	Mode : [Inactive, Selected, Editing]
	mode : U32 -> Mode
	mode = |value| match value {
		0 => Inactive
		1 => Selected
		2 => Editing
		_ => crash "unknown panel mode"
	}

	Selection : {
		mode : Mode,
		first : U32,
		past : U32,
		focus : U32,
	}
	is_member : Selection, U32 -> Bool
	is_member = |selected, row| selected.mode != Inactive and row >= selected.first and row < selected.past

	## Editable positions are zero-based. Focus follows Cells.select and is
	## one-based so a missing key can be represented by zero. A group command
	## only affects the range when the action menu belongs to that range.
	cards : Selection, List(U32) -> List(U32)
	cards = |selected, cells| {
		count = cells.len().to_u32_wrap()
		width = selected.past - selected.first
		var $all_collapsed = True
		for i in selected.first.to_u64().until(selected.past.to_u64()) {
			if !has_bit({ bits: cells.get(i) ?? crash "Panel.cards: selection outside cells", mask: 2 }) {
				$all_collapsed = False
				break
			}
		}
		var $rows = List.with_capacity(cells.len() + 2)
		$rows = $rows.append(width).append(flag($all_collapsed, 1))
		var $position = 0.U32
		for cell in cells {
			markdown = has_bit({ bits: cell, mask: 1 })
			active = is_member(selected, $position)
			focused = $position + 1 == selected.focus
			editing = active and selected.mode == Editing
			collapsed = has_bit({ bits: cell, mask: 2 }) and !editing
			group = active and width > 1
			first = if (group) selected.first else $position
			past = if (group) selected.past else $position + 1
			preview = markdown and !editing and !collapsed
			$rows = $rows.append(
				flag(active, 1) + flag(focused, 2) + flag(active and focused, 4)
					+ flag(active and !editing, 8) + flag(editing, 16)
					+ flag(collapsed, 32) + flag(!collapsed and !preview, 64) + flag(preview, 128)
					+ flag(group, 256) + flag(first == 0, 512) + flag(past == count, 1024)
					+ flag(!group and past == count, 2048) + flag(markdown, 4096),
			)
			$position = $position + 1
		}
		$rows
	}

	## Retain keeps the previous observation, marked stale. Preview publishes
	## a provisional result. A slider must never jump back to a previous input
	## just because an older automatic evaluation finished during a drag.
	Observation : [Clear, Retain, Current, Preview]
	observation : {
		present : Bool,
		cleared : Bool,
		preview : Bool,
	} -> Observation
	observation = |{ present, cleared, preview }| {
		if (present) return if (preview) Preview else Current
		if (cleared) Clear else Retain
	}
	code : Observation -> U32
	code = |choice| match choice {
		Clear => 0
		Retain => 1
		Current => 2
		Preview => 3
	}

	Run : {
		preview : Bool,
		deferred : Bool,
		status : [Ok, Partial, Diagnostic, Other],
		graph : Bool,
		evaluation : Bool,
		checked : Bool,
		values : Bool,
		source : Bool,
	}
	results : Run, List(U32) -> List(U32)
	results = |run, cells| {
		diagnostics = !run.preview and !run.deferred
		transcript = diagnostics or run.status == Ok
		readable = run.graph or run.status == Ok
		evaluated = readable and run.checked and run.values
		var $rows = List.with_capacity(cells.len() + 1)
		$rows = $rows.append(
			flag(diagnostics, 1) + flag(diagnostics and run.status != Partial, 2)
				+ flag(transcript, 4) + flag(run.source, 8) + flag(run.source and run.status == Ok, 16),
		)
		for cell in cells {
			if !has_bit({ bits: cell, mask: 1 }) {
				# Markdown has no executable observations. Render parser events
				# first, falling back to literal source until they are ready.
				$rows = $rows.append(if (has_bit({ bits: cell, mask: 2048 })) 4096 else flag(has_bit({ bits: cell, mask: 1024 }), 2048))
			} else {
				removed = evaluated and !has_bit({ bits: cell, mask: 2 })
				value = readable and has_bit({ bits: cell, mask: 4 })
				interactive = has_bit({ bits: cell, mask: 8 })
				error = has_bit({ bits: cell, mask: 64 })
				display = if (value and interactive and run.preview) Retain else observation({
					present: value,
					cleared: removed,
					preview: run.preview,
				})
				tests = observation({
					present: has_bit({ bits: cell, mask: 16 }),
					cleared: evaluated,
					preview: run.preview,
				})
				debug = observation({
					present: transcript and has_bit({ bits: cell, mask: 32 }),
					cleared: value or removed,
					preview: run.preview,
				})
				empty = display == Clear or (display == Retain and !has_bit({ bits: cell, mask: 128 }))
				no_debug = debug == Clear or (debug == Retain and !has_bit({ bits: cell, mask: 256 }))
				import_debug = no_debug and (run.preview or !run.evaluation) and has_bit({ bits: cell, mask: 8192 })
				$rows = $rows.append(
					code(display) + 4 * code(tests) + 16 * code(debug)
						+ flag(empty and diagnostics and run.status == Diagnostic, 64)
						+ flag(diagnostics and error, 128) + flag(empty and has_bit({ bits: cell, mask: 512 }), 256)
						+ flag(import_debug, 512) + flag(empty and has_bit({ bits: cell, mask: 4096 }), 1024)
						+ flag(error, 8192),
				)
			}
		}
		$rows
	}

	## Return a permutation of surviving physical cells and the one-based
	## editable position to focus after deletion. Generated rows survive.
	remove : {
		first : U32,
		width : U32,
		cells : List(U32),
	} -> List(U32)
	remove = |{ first, width, cells }| {
		var $order = List.with_capacity(cells.len() + 1).append(0)
		var $position = 0.U32
		var $index = 0.U32
		for kind in cells {
			if kind == 0 or $position < first or $position - first >= width {
				$order = $order.append($index)
			}
			if kind != 0 {
				$position = $position + 1
			}
			$index = $index + 1
		}
		if (width == 0 or first >= $position or width > $position - first) return []
		$order.set(0, (first + 1).min($position - width)) ?? crash "missing deletion focus"
	}

	## Each run resolves its focus change first. Insertions invalidate the
	## rendered Markdown, which must then be parsed again.
	run_cell : {
		position : U32,
		count : U32,
		markdown : Bool,
		advance : Bool,
		insert : Bool,
		rendered : Bool,
	} -> List(U32)
	run_cell = |{ position, count, markdown, advance, insert, rendered }| {
		if (position == 0 or position > count) return []
		add = insert or (advance and position == count)
		focus = if (add) 0 else if (advance) position + 1 else if (markdown) position else 0
		[flag(add, 1), focus, if (!markdown) 0 else if (rendered and !add) 1 else 2]
	}

	## Fixed headers and trailing cell words correspond to the named host
	## adapters in edit-cells.mjs. Opaque keys, output text and DOM references
	## never need to be serialized to render the notebook.
	dispatch : List(U32) -> List(U32)
	dispatch = |args| match args {
		[0, state, first, past, focus, .. as rows] => cards(
			{
				mode: mode(state),
				first,
				past,
				focus,
			},
			rows,
		)
		[1, preview, deferred, status_code, graph, evaluation, checked, values, source, .. as rows] => results(
			{
				preview: preview == 1,
				deferred: deferred == 1,
				status: match status_code {
					1 => Ok
					2 => Partial
					3 => Diagnostic
					_ => Other
				},
				graph: graph == 1,
				evaluation: evaluation == 1,
				checked: checked == 1,
				values: values == 1,
				source: source == 1,
			},
			rows,
		)
		[2, first, width, .. as rows] => remove({
			first,
			width,
			cells: rows,
		})
		[3, position, count, markdown, advance, insert, rendered] => run_cell({
			position,
			count,
			markdown: markdown == 1,
			advance: advance == 1,
			insert: insert == 1,
			rendered: rendered == 1,
		})
		[4, state, first, past, position] => {
			if (position == 0) return [0, 0]
			index = position - 1
			if (
				is_member(
					{
						mode: mode(state),
						first,
						past,
						focus: 0,
					},
					index,
				)
			) [first, past] else [index, position]
		}
		[5, state, loading, notebook, inside, native, paste, selected, text] => {
			if (mode(state) != Selected or loading == 1 or notebook == 0 or inside == 0 or native == 1) return [0]
			[flag(paste == 1 or (selected > 0 and text == 0), 1)]
		}
		[6, state, same, connected, inside, current, collapsed] => {
			if (same == 0 or connected == 0 or inside == 1) return [0]
			[if (mode(state) == Editing and current == 1 and collapsed == 1) 2 else 1]
		}
		[7, position, count, forward] => {
			if (forward == 1) return if (position < count) [position + 1] else []
			if (position == 0) [] else [position - 1]
		}
		_ => crash "invalid panel command"
	}

	## Structural edits carry only the affected sources and final parser
	## spans. A single request handles the entire merge. Preserve definitions,
	## syntax errors and the final cell's expression verbatim.
	Part : {
		source : Str,
		errors : Bool,
		last : Str,
		start : U64,
		end : U64,
	}
	EditRequest : {
		event : Str,
		target : Str,
		at : U64,
		kind : Str,
		collapsed : Bool,
		parts : List(Part),
	}
	Patch : {
		kind : Str,
		collapsed : Bool,
		source : Str,
		tail : List(Str),
	}

	comment : Part -> Str
	comment = |part| {
		if (part.errors or part.last != "expr" or part.start >= part.end) return part.source
		bytes = part.source.to_utf8()
		if (part.end > bytes.len()) return part.source
		before = Str.from_utf8(bytes.take_first(part.start)) ?? return part.source
		value = Str.from_utf8(bytes.sublist({ start: part.start, len: part.end - part.start })) ?? return part.source
		after = Str.from_utf8(bytes.drop_first(part.end)) ?? return part.source
		lines = value.split_on("\n").map(|line| "# ${line}")
		commented = Str.join_with(lines, "\n")
		"${before}${commented}${after}"
	}

	## CodeMirror cursor offsets count UTF-16 units. If an offset happens
	## to fall inside a surrogate pair, split before the scalar.
	split : Str, U64 -> { head : Str, tail : Str }
	split = |source, at| {
		bytes = source.to_utf8()
		var $units = 0.U64
		for (index, byte) in bytes.iter().with_index() {
			if byte < 128 or byte >= 192 {
				$units = $units + (if (byte >= 240) 2 else 1)
				if $units > at {
					before = Str.from_utf8(bytes.take_first(index)) ?? crash "invalid split"
					after = Str.from_utf8(bytes.drop_first(index)) ?? crash "invalid split"
					return { head: before, tail: after }
				}
			}
		}
		{ head: source, tail: "" }
	}

	Kind : [Code, Markdown]
	EditError : [EmptySelection, GeneratedCell, UnsupportedEdit]
	Change : [Retype(Kind), Split(U64), Merge]

	kind_of : Str -> Try(Kind, [UnsupportedEdit])
	kind_of = |name| match name {
		"code" => Ok(Code)
		"markdown" => Ok(Markdown)
		_ => Err(UnsupportedEdit)
	}

	kind_name : Kind -> Str
	kind_name = |kind| match kind {
		Code => "code"
		Markdown => "markdown"
	}

	# Decode names only at the JSON boundary. Each edit then carries just
	# the arguments it needs, and there is always a first editable cell.
	edit : EditRequest -> Try(Patch, EditError)
	edit = |request| {
		first = request.parts.first() ?? return Err(EmptySelection)
		kind = kind_of(request.kind) ?? return Err(GeneratedCell)
		change : Change
		change = match request.event {
			"kind" => Retype(kind_of(request.target)?)
			"split" => Split(request.at)
			"merge" => Merge
			_ => return Err(UnsupportedEdit)
		}
		base : Patch
		base = {
			kind: kind_name(kind),
			collapsed: request.collapsed,
			source: first.source,
			tail: [],
		}
		match change {
			Retype(target) => Ok({ ..base, kind: kind_name(target), collapsed: False })
			Split(at) => {
				{ head, tail } = split(first.source, at)
				Ok({ ..base, source: head, tail: [tail] })
			}
			Merge => {
				var $sources = List.with_capacity(request.parts.len())
				for (index, part) in request.parts.iter().with_index() {
					literal = index + 1 == request.parts.len() or kind == Markdown
					$sources = $sources.append(if (literal) part.source else comment(part))
				}
				Ok({ ..base, source: Str.join_with($sources, "\n") })
			}
		}
	}

	Status : {
		text : Str,
		error : Bool,
		updating : Bool,
	}

	status : Str, { deferred : Bool, auto : Bool } -> Status
	status = |raw, { deferred, auto }| {
		pending = deferred and (raw.starts_with("Needs attention") or raw.starts_with("Run failed · no current results"))
		text = if (pending) "Editing · results pending" else raw
		updating = raw.starts_with("Saving before evaluation") or raw.starts_with("Running") or (auto and raw.starts_with("Changed"))
		{ text, updating, error: Workbench.transform(3, text) != "" }
	}

	selection : {
		active : Bool,
		notebook : Bool,
		editing : Bool,
		count : Str,
	} -> Str
	selection = |{ active, notebook, editing, count }| {
		if (!active or !notebook) return ""
		if (editing) return "Editing · Esc to select cell"
		match count {
			"0" => "No cells · A or B to insert"
			"1" => "Cell selected · Enter to edit"
			_ => "${count} cells selected · ⌘ / Ctrl C, X, V"
		}
	}

	## A slider event marks old observations immediately but coalesces the
	## expensive repaint. Text edits must clear previous diagnostics now.
	refresh : Str, { has_result : Bool, automatic : Bool } -> Str
	refresh = |reason, { has_result, automatic }| match reason {
		"input" => "invalidate"
		"preview" | "result" | "edit" | "diagnostics" => "render"
		"status" if !has_result => if (automatic) "defer" else "render"
		_ => ""
	}

	## Status messages can contain newlines. Use fixed-width flag prefixes
	## and reserve newline-separated fields for the constant labels only.
	transform : U32, Str -> Str
	transform = |op, value| {
		first = op.bitwise_and(1) != 0
		second = op.bitwise_and(2) != 0
		if op < 64 {
			s = status(value, { deferred: first, auto: second })
			error = if (s.error) "1" else "0"
			updating = if (s.updating) "1" else "0"
			return "${error}${updating}${s.text}"
		}
		match op {
			64 | 65 => {
				error = if (Workbench.transform(1, value) != "") "1" else "0"
				join = if (first and value != "") " · " else ""
				"${error}${join}${value}"
			}
			66 | 67 => {
				unit = if (value == "1") "cell" else "cells"
				action = if (first) "cut" else "copied"
				"${value} ${unit} ${action}"
			}
			68 | 69 | 70 | 71 => refresh(value, { has_result: first, automatic: second })
			80 | 81 => {
				title = if (first) "From an earlier run. Updating…" else "From an earlier run. Awaiting an update."
				state = if (first) "updating" else "awaiting update"
				suffix = "from an earlier run, ${state}"
				"${title}\nResult ${suffix}\nTests ${suffix}\nDebug ${suffix}"
			}
			82 | 83 => if (!first and (value == "ok" or value == "partial")) "Debug · current result" else "Debug · failed run"
			84 | 85 => {
				action = if (first) "Expand" else "Collapse"
				"Move ${value} cells up\nMove ${value} cells down\nMerge ${value} cells\n${action} ${value} cells"
			}
			86 => {
				request : EditRequest
				request = Json.parse(value) ?? return Json.to_str({ error: "Could not read the selected cells." })
				match edit(request) {
					Ok(patch) => Json.to_str(patch)
					Err(failure) => {
						message = match failure {
							EmptySelection => "Choose a cell to edit."
							GeneratedCell => "Generated cells cannot be edited."
							UnsupportedEdit => "Unsupported cell edit."
						}
						Json.to_str({ error: message })
					}
				}
			}
			_ => selection({
				active: first,
				notebook: second,
				editing: op.bitwise_and(4) != 0,
				count: value,
			})
		}
	}
}

## Generated cell edits report an error object the browser can read.
expect {
	request : Panel.EditRequest
	request = {
		event: "split",
		target: "",
		at: 0,
		kind: "generated",
		collapsed: False,
		parts: [
			{
				source: "",
				last: "",
				start: 0,
				end: 0,
				errors: False,
			},
		],
	}
	Panel.transform(86, Json.to_str(request)) == Json.to_str({ error: "Generated cells cannot be edited." })
}

## Splitting inside a UTF-16 surrogate pair keeps the whole scalar on the right.
expect Panel.split("a🙂b", 2) == { head: "a", tail: "🙂b" }
