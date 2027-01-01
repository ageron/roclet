import star.Model
import star.Fuzz
import star.Bench
import star.Target
import Editor

# The same CodeMirror fixture as edit-ui-conformance. A measured goal of 7
# survives moving through a short line and between two adjacent editors.
Point : { cell : U32, row : U32, col : U32 }

Selection : { head : Point, anchor : Point, multi : Bool, goal : U32 }

Move : [Up, Down, ShiftUp, ShiftDown, PageUp, PageDown, ShiftPageUp, ShiftEnd, Cursors]

width : U32 -> U32
width = |row| if (row == 1) 1 else 10

forward = |event| event == Down or event == ShiftDown or event == PageDown or event == ShiftEnd

extending = |event| event == ShiftUp or event == ShiftDown or event == ShiftPageUp or event == ShiftEnd

earlier : Point, Point -> Bool
earlier = |a, b| a.row < b.row or (a.row == b.row and a.col < b.col)

step : Selection, Move -> Selection
step = |state, event| {
	if (event == Cursors) return { ..state, multi: !state.multi }
	down = forward(event)
	shift = extending(event)
	p = state.head
	edge = if (down) 2.U32 else 0
	key = match event {
		ShiftEnd => 2.U32
		PageUp | PageDown | ShiftPageUp => 1
		_ => 0
	}
	route = Editor.decide(1, key, if (shift) 1 else 0, if (state.multi) 2 else 1, if (p == state.anchor) 1 else 0, if (p.row == edge) 1 else 0, "")
	head = match route {
		4 if down and p.cell == 0 => { cell: 1, row: 0, col: state.goal }
		4 if !down and p.cell == 1 => { cell: 0, row: 2, col: state.goal }
		4 => { ..p, col: state.goal }
		3 => if (earlier(p, state.anchor) == down) state.anchor else p
		_ => {
			row = if (route != 0 or p.row == edge) edge else if (down) p.row + 1 else p.row - 1
			full = Editor.decide(2, key, if (shift) 1 else 0, if (row == edge) 1 else 0, 0, 0, "") == 1
			col = if (full) (if (down) width(row) else 0) else width(row).min(state.goal)
			{ cell: p.cell, row, col }
		}
	}
	# Collapsing a selection creates a fresh CodeMirror cursor. Its pixel
	# goal is measured at the endpoint on the next motion.
	{ head, anchor: if (shift) state.anchor else head, multi: state.multi, goal: if (route == 3) head.col else state.goal }
}

movement : Model.Machine(Selection, Move)
movement = {
	init: {
		first = { cell: 0, row: 0, col: 7 }
		{ head: first, anchor: first, multi: False, goal: 7 }
	},
	enabled: |_| [Up, Down, ShiftUp, ShiftDown, PageUp, PageDown, ShiftPageUp, ShiftEnd, Cursors],
	step,
	rules: [
		Model.always("range stays inside a document", |s| s.head.cell <= 1 and s.anchor.cell == s.head.cell and s.head.row <= 2 and s.head.col <= width(s.head.row)),
		Model.step_always(
			"only a single empty cursor may cross",
			|{ before, event, after }| {
				if (before.head.cell == after.head.cell) return True
				!before.multi and before.head == before.anchor and !extending(event) and before.head.row == (if (forward(event)) 2 else 0) and after.head.row == 2 - before.head.row and after.head.col == before.goal
			},
		),
		Model.step_always(
			"arrow and page motion retain the measured goal",
			|{ before, event, after }| {
				if (event == Cursors or before.head != before.anchor or extending(event)) return True
				after.head.col == width(after.head.row).min(before.goal)
			},
		),
		Model.step_always(
			"extend retains the anchor and includes the page edge",
			|{ before, event, after }| {
				if (!extending(event)) return True
				before.anchor == after.anchor and match event {
					ShiftEnd => after.head.row == 2 and after.head.col == 10
					ShiftPageUp => after.head.row == 0 and after.head.col == 0
					_ => after.head.col == width(after.head.row).min(before.goal)
				}
			},
		),
		Model.step_always(
			"collapse towards the requested end",
			|{ before, event, after }| {
				if (event == Cursors or extending(event) or before.head == before.anchor) return True
				other = if (after.head == before.head) before.anchor else before.head
				after.anchor == after.head and (after.head == before.anchor or after.head == before.head) and earlier(other, after.head) == forward(event)
			},
		),
		Model.sometimes("enter next editor", |s| s.head.cell == 1 and s.head.row == 0),
		Model.sometimes("extend to end", |s| s.head.col == 10 and s.head != s.anchor),
		Model.sometimes("multiple cursors at the boundary", |s| s.multi and s.head.row == 2),
	],
}

Popup : { count : U32, index : U32, accepted : Bool }

Input : [Open, Markdown, Many, Type, Previous, Next, Accept, Dismiss]

popup_step : Popup, Input -> Popup
popup_step = |menu, event| {
	key = match event {
		Open | Markdown | Many => 0.U32
		Previous => 1
		Next => 2
		Accept => 3
		Dismiss => 4
		Type => 5
	}
	action = Editor.decide(7, key, menu.count, menu.index, if (event == Markdown) 0 else 1, if (event == Many) 2 else 1, "")
	match action {
		0 => { ..menu, accepted: False }
		1 => { count: if (event == Type) 1 else 3, index: 0, accepted: False }
		2 | 3 => { count: 0, index: 0, accepted: action == 3 }
		_ => { ..menu, index: action - 4, accepted: False }
	}
}

popup : Model.Machine(Popup, Input)
popup = {
	init: { count: 0, index: 0, accepted: False },
	enabled: |_| [Open, Markdown, Many, Type, Previous, Next, Accept, Dismiss],
	step: popup_step,
	rules: [
		Model.always("selected row exists", |s| if (s.count == 0) s.index == 0 else s.index < s.count),
		Model.step_always("only accept an open suggestion", |{ before, event, after }| after.accepted == (before.count > 0 and event == Accept)),
		Model.step_always(
			"keys cycle and dismiss without inserting",
			|{ before, event, after }| match event {
				Open => after.count == 3 and after.index == 0
				Many | Markdown | Dismiss | Accept => after.count == 0
				Type => after.index == 0 and after.count == before.count.min(1)
				Next | Previous => {
					if (before.count == 0) return after.count == 0
					delta = if (event == Next) 1 else before.count - 1
					after.count == before.count and after.index == (before.index + delta) % before.count
				}
			},
		),
		Model.sometimes("wrap to the last row", |s| s.index == 2),
		Model.step_sometimes("insert after narrowing", |{ before, event: _, after }| before.count == 1 and after.accepted),
	],
}

# Each block has ten UTF-8 bytes and five UTF-16 units. Exercise valid and
# partial-byte positions, including surrogate pairs, without a second decoder.
text_test : { blocks : U64, sample : U64, text : Str } -> Fuzz.Outcome
text_test = |{ blocks, sample, text }| {
	n = blocks % 128
	mixed = "aé猫🙂".repeat(n + 1)
	offset = sample % 10
	expected = [0.U32, 1, 1, 2, 2, 2, 3, 3, 3, 3].get(offset) ?? crash "offset"
	base = n.to_u32_wrap()
	if Editor.decide(5, base * 10 + offset.to_u32_wrap() + 1, 1, 0, 0, 0, mixed) != base * 5 + expected {
		crash "compiler byte column"
	}
	if Editor.column(mixed, { one_based: base * 5 + 5, unit: Utf16Units }) != base * 5 + 3 {
		crash "split a surrogate pair"
	}
	if Editor.column(mixed, { one_based: U32.highest, unit: Utf8Bytes }) != (base + 1) * 5 {
		crash "out of range"
	}
	indent = " \t".repeat(n)
	spaces = Editor.decide(3, 0, 0, 0, 0, 0, "${indent}猫${text}")
	if spaces != base * 2 or Editor.indent(indent) != 0 {
		crash "indentation"
	}
	if Editor.decide(4, spaces + 1, spaces, 0, 0, 0, "") != spaces or Editor.home({ position: spaces, spaces }) != 0 or Editor.home({ position: 0, spaces }) != spaces {
		crash "smart Home"
	}
	if Editor.decide(6, 0, 0, 0, 0, 0, "${text}🙂123_ab9Z") != 5 or Editor.prefix("${text}.12345") != 0 {
		crash "completion identifier"
	}
	for bits in (0.U32).until(16) {
		if (Editor.decide(8, bits % 2, (bits // 2) % 2, (bits // 4) % 2, bits // 8, 0, "") == 1) != (bits == 7) {
			crash "stale correction"
		}
	}
	Fuzz.keep
}

# Cover the browser's capture phase as well as the focused CodeMirror view.
# Native controls and composition must win before any notebook command.
shortcuts : U64 -> Fuzz.Outcome
shortcuts = |seed| {
	modifiers = (seed % 8).to_u32_wrap()
	for key in ["escape", "enter", "arrowup", "arrowdown", "a", "b", "m", "z", "delete", "backspace", "-", "?"] {
		if Editor.decide(9, modifiers + 8, 1, 11, 3, 0, key) != 0 {
			crash "composition interrupted"
		}
		if Editor.decide(9, modifiers, 0, 4, 0, 0, key) != 0 {
			crash "native input intercepted"
		}
	}
	# Cell editor, focused cell and header summary have different shortcuts.
	if Editor.decide(9, modifiers, 1, 11, 2, 0, "arrowup") != 0 {
		crash "CodeMirror lost arrow"
	}
	if Editor.decide(9, modifiers, 1, 11, 2, 0, "delete") != 0 {
		crash "text deletion removed a cell"
	}
	if Editor.decide(9, modifiers, 1, 11, 2, 0, "a") != 0 {
		crash "text selection selected cells"
	}
	want = [0.U32, 14, 15, 14, 16, 14, 16, 14].get(seed % 8) ?? crash "Enter modifiers"
	if Editor.decide(9, modifiers, 1, 11, 2, 0, "enter") != want {
		crash "incorrect run or insertion"
	}
	if Editor.decide(9, modifiers, 1, 11, 26, 0, "escape") != 1 {
		crash "find takes priority"
	}
	if Editor.decide(9, modifiers, 1, 11, 18, 0, "escape") != 5 {
		crash "close completion"
	}
	if Editor.decide(9, modifiers, 1, 11, 2, 0, "escape") != 9 {
		crash "leave edit mode"
	}
	up = if (modifiers == 0) 6.U32 else if (modifiers == 2) 19 else 0
	if Editor.decide(9, modifiers, 0, 3, 7, 0, "arrowup") != up {
		crash "header and selection boundary"
	}
	down = if (modifiers == 0) 7.U32 else 0
	if Editor.decide(9, modifiers, 0, 20, 2, 0, "arrowdown") != down or Editor.decide(9, modifiers, 0, 20, 0, 0, "arrowdown") != 0 {
		crash "leave header only with cells present"
	}
	Fuzz.keep
}

# Concrete multi-cursor destinations, including duplicate goals, tabs,
# emoji and combining accents. Each "🙂é\t" block has five UTF-16 units.
columns_test : { blocks : U64, tab : U64 } -> Fuzz.Outcome
columns_test = |{ blocks, tab }| {
	n = (blocks % 128).to_u32_wrap()
	stop = 3 + (tab % 14).to_u32_wrap()
	var $goals = [stop, n * 5 + 2]
	var $clusters = []
	var $expected = []
	for i in (0.U32).until(n) {
		base = i * 5
		col = i * stop
		$goals = $goals.concat([col, col + 1, col + 2, col + 3, col + stop])
		$clusters = $clusters.concat([(base + 2) * 2, (base + 4) * 2, (base + 5) * 2 + 1])
		$expected = $expected.concat([base, base + 2, base + 4, base + 5, base + 5])
	}
	request = $goals.concat([n * stop, U32.highest]).concat($clusters)
	if Editor.columns(request) != $expected.concat([n * 5, n * 5]) {
		crash "cursor goals must respect graphemes, tab stops and end of line"
	}
	Fuzz.keep
}

# N cursors jump to columns N through 2N - 1 on a single 2N-unit line.
column_workload : U64 -> List(U32)
column_workload = |size| {
	n = size.to_u32_wrap()
	var $request = List.with_capacity(size * 3 + 2).append(4.U32).append(n)
	for i in n.until(n * 2) {
		$request = $request.append(i)
	}
	for i in (0.U32).until(n * 2) {
		$request = $request.append((i + 1) * 2)
	}
	$request
}

sizes : List(U64)
sizes = [2048, 4096, 8192, 16384, 32768]

EditorSpec := [].{
	suite : List(Target)
	suite = [
		Model.walk_target({
			name: "editor-motion",
			machine: movement,
			examples: [
				Model.walk_example(movement, { name: "short line and back", revision: "1", trace: [Down, Down, Down, Up, Up, Up] }),
				Model.walk_example(movement, { name: "range and collapse", revision: "1", trace: [ShiftDown, ShiftDown, Up, ShiftEnd, ShiftPageUp, Down] }),
				Model.walk_example(movement, { name: "remeasure after collapse", revision: "1", trace: [Down, Up, ShiftEnd, Up, Down, Down, ShiftUp, ShiftPageUp, Up, Up] }),
				Model.walk_example(movement, { name: "multiple cursors", revision: "1", trace: [Cursors, PageDown, Down, Cursors, PageDown, PageUp] }),
			],
		}),
		Model.walk_target({
			name: "editor-completion",
			machine: popup,
			examples: [
				Model.walk_example(popup, { name: "wrap and accept", revision: "1", trace: [Open, Previous, Next, Next, Type, Accept, Accept] }),
				Model.walk_example(popup, { name: "dismiss", revision: "1", trace: [Markdown, Many, Open, Dismiss, Next, Accept] }),
			],
		}),
		Fuzz.target_with({
			name: "editor-text",
			generator: { blocks: Fuzz.u64, sample: Fuzz.u64, text: Fuzz.str }.Fuzz,
			examples: [0.U64, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(|sample| Fuzz.example({ name: "utf8-${sample.to_str()}", revision: "1", make: || { blocks: sample, sample, text: "café_2" } })),
			test: text_test,
			show: Str.inspect,
		}),
		Fuzz.target_with({
			name: "editor-shortcuts",
			generator: Fuzz.u64,
			examples: [0.U64, 1, 2, 3, 4, 5, 6, 7].map(|mask| Fuzz.example({ name: "modifiers-${mask.to_str()}", revision: "1", make: || mask })),
			test: shortcuts,
			show: Str.inspect,
		}),
		Fuzz.target_with({
			name: "editor-columns",
			generator: { blocks: Fuzz.u64, tab: Fuzz.u64 }.Fuzz,
			examples: [0.U64, 1, 2, 127].map(|blocks| Fuzz.example({ name: "clusters-${blocks.to_str()}", revision: "1", make: || { blocks, tab: blocks } })),
			test: columns_test,
			show: Str.inspect,
		}),
		Bench.workload({ name: "editor-Columns", cases: [8192.U64, 16384, 32768, 65536, 131072], setup: column_workload, run: Editor.columns, max_growth: Linear }),
		Bench.workload({ name: "editor-Home", cases: sizes, setup: |n| " ".repeat(n).concat("x"), run: Editor.indent, max_growth: Linear }),
		Bench.workload({ name: "editor-Prefix", cases: sizes, setup: |n| "a".repeat(n).concat("!"), run: Editor.prefix, max_growth: Linear }),
		Bench.workload({ name: "editor-ByteColumn", cases: sizes, setup: |n| "🙂".repeat(n), run: |line| Editor.column(line, { one_based: U32.highest, unit: Utf8Bytes }), max_growth: Linear }),
	]
}
