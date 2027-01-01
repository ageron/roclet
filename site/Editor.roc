# CodeMirror owns document storage, geometry and transactions. This module
# decides what each interaction means from the current selection and line.
Editor := [].{
	Motion : [Line, Page, Edge]
	Route : [Cross, Collapse, Within(Motion)]

	route : Motion,
	{
		extend : Bool,
		ranges : U32,
		empty : Bool,
		boundary : Bool,
	} -> Route
	route = |motion, selection| {
		if !selection.extend {
			if (!selection.empty) return Collapse
			if (selection.ranges == 1 and selection.boundary) return Cross
		}
		Within(motion)
	}

	# Page and edge selections include the boundary line, while Shift+Arrow
	# keeps its horizontal goal even when it reaches the same line.
	is_boundary_included : Motion, { extend : Bool, boundary : Bool } -> Bool
	is_boundary_included = |motion, { extend, boundary }| motion != Line and extend and boundary

	## Offscreen CodeMirror line. Resolve every cursor in one forward pass.
	## The host supplies ascending visual goals, then UTF-16 cluster ends
	## encoded as 2 * end + is_tab. A goal inside a tab snaps to its end.
	## Large goals clamp to the last cluster without padding the line.
	columns : List(U32) -> List(U32)
	columns = |request| match request {
		[tab, count, .. as data] if tab > 0 and count.to_u64() <= data.len() => {
			var $next = count.to_u64()
			var $offset = 0.U32
			var $column = 0.U64
			var $result = List.with_capacity(count.to_u64())
			for word in data.take_first(count.to_u64()) {
				goal = word.to_u64()
				while $column < goal and $next < data.len() {
					cluster = data.get($next) ?? crash "Editor.columns: missing cluster"
					$next = $next + 1
					$offset = cluster // 2
					$column = $column + (if (cluster % 2 == 0) 1 else tab.to_u64() - $column % tab.to_u64())
				}
				$result = $result.append($offset)
			}
			$result
		}
		_ => crash "Editor.columns: invalid tab width or goal count"
	}

	indent : Str -> U32
	indent = |text| {
		var $spaces = 0.U32
		for byte in text.to_utf8() {
			if (byte != '\t' and byte != ' ') return $spaces
			$spaces = $spaces + 1
		}
		0
	}

	home : { position : U32, spaces : U32 } -> U32
	home = |{ position, spaces }| if (position == 0 or position > spaces) spaces else 0

	# Compiler locations are one-based byte columns. CodeMirror positions
	# count UTF-16 code units. Snap partial byte offsets to the scalar start.
	column : Str, { one_based : U32, unit : [Utf8Bytes, Utf16Units] } -> U32
	column = |text, { one_based, unit }| {
		if (one_based <= 1) return 0
		limit = one_based - 1
		var $units = 0.U32
		var $offset = 0.U32
		for byte in text.to_utf8() {
			if byte < 128 or byte >= 192 {
				width = if (byte < 128) 1 else if (byte < 224) 2 else if (byte < 240) 3 else 4
				next = $units + (if (width == 4) 2 else 1)
				$offset = $offset + width
				if ((if (unit == Utf8Bytes) $offset else next) > limit) return $units
				$units = next
			}
		}
		$units
	}

	# Trailing ASCII identifier. Digits are permitted only after a letter
	# or underscore. The returned length works in both UTF-8 and UTF-16.
	prefix : Str -> U32
	prefix = |before| {
		var $size = 0.U32
		for byte in before.to_utf8() {
			letter = (byte >= 'A' and byte <= 'Z') or (byte >= 'a' and byte <= 'z') or byte == '_'
			digit = byte >= '0' and byte <= '9'
			$size = if (letter or (digit and $size > 0)) $size + 1 else 0
		}
		$size
	}

	Key : [Request, Previous, Next, Accept, Dismiss, Refresh]
	Menu : [Pass, Offer, Close, Insert, Select(U32)]
	completion : Key,
	{
		count : U32,
		index : U32,
		code : Bool,
		ranges : U32,
	} -> Menu
	completion = |key, menu| {
		open = menu.count > 0 and menu.index < menu.count
		if key == Request or (open and key == Refresh) {
			if (menu.code and menu.ranges == 1) return Offer
			if (open) return Close
		}
		if (!open) return Pass
		match key {
			Previous => Select(if (menu.index == 0) menu.count - 1 else menu.index - 1)
			Next => Select(if (menu.index + 1 == menu.count) 0 else menu.index + 1)
			Accept => Insert
			Dismiss => Close
			_ => Pass
		}
	}

	# A later document, a newer selection or IME composition makes a
	# deferred cursor correction obsolete, even if the view still has focus.
	is_correction_current : {
		focused : Bool,
		same_doc : Bool,
		same_selection : Bool,
		composing : Bool,
	} -> Bool
	is_correction_current = |view| view.focused and view.same_doc and view.same_selection and !view.composing

	# Capture-phase commands take precedence over CodeMirror only when the
	# panel owns that shortcut. Inputs, buttons and open menus retain native
	# behavior. Escape closes the innermost transient UI before changing modes.
	Shortcut : [
		Pass,
		CloseFind,
		PreviousMatch,
		NextMatch,
		BlurSource,
		CloseMenu,
		FocusHeader,
		FirstCell,
		EditHeader,
		FocusCell,
		Undo,
		Redo,
		Run,
		Split,
		RunCell,
		Advance,
		InsertAndRun,
		SelectAll,
		Merge,
		MoveUp,
		MoveDown,
		Edit,
		Above,
		Below,
		Remove,
		Help,
	]
	Context : {
		modified : Bool,
		shift : Bool,
		alt : Bool,
		composing : Bool,
		editor : [None, Cell, Source, Header],
		notebook : Bool,
		card : Bool,
		native : Bool,
		text : Bool,
		summary : Bool,
		find_bar : Bool,
		search : Bool,
		cells : Bool,
		has_cells : Bool,
		first : Bool,
		find_open : Bool,
		completion_open : Bool,
	}
	shortcut : Str, Context -> Shortcut
	shortcut = |key, ctx| {
		if (ctx.composing) return Pass
		if key == "escape" {
			if (ctx.find_open) return CloseFind
			if (ctx.search) return Pass
			if (ctx.editor == Source) return BlurSource
			if (ctx.completion_open) return CloseMenu
			if (ctx.editor == Header) return FocusHeader
			if (ctx.notebook) return FocusCell
			return Pass
		}
		if (ctx.find_bar and key == "enter") return (if (ctx.shift) PreviousMatch else NextMatch)
		plain = !ctx.modified and !ctx.alt and !ctx.shift
		if ctx.summary and plain {
			if (key == "arrowdown" and ctx.has_cells) return FirstCell
			if (key == "enter") return EditHeader
		}
		if ctx.modified and key == "z" and (ctx.editor != None or (ctx.notebook and ctx.cells)) {
			return if (ctx.shift) Redo else Undo
		}
		if (ctx.editor == Header and ctx.modified and key == "enter") return Run
		if (!ctx.notebook or ctx.native) return Pass
		if ctx.card {
			if (ctx.modified and ctx.shift and (key == "-" or key == "_")) return Split
			if key == "enter" {
				if (ctx.modified) return RunCell
				if (ctx.alt) return InsertAndRun
				if (ctx.shift) return Advance
			}
		}
		if (ctx.text or !ctx.cells) return Pass
		if (ctx.modified and key == "a") return SelectAll
		if (ctx.modified or ctx.alt) return Pass
		match key {
			"m" if ctx.shift => Merge
			"arrowup" if !ctx.shift and ctx.first => FocusHeader
			"arrowup" => MoveUp
			"arrowdown" => MoveDown
			"enter" => Edit
			"a" if !ctx.shift => Above
			"b" if !ctx.shift => Below
			"backspace" | "delete" => Remove
			"?" => Help
			_ => Pass
		}
	}

	shortcut_code : Shortcut -> U32
	shortcut_code = |action| match action {
		Pass => 0
		CloseFind => 1
		PreviousMatch => 2
		NextMatch => 3
		BlurSource => 4
		CloseMenu => 5
		FocusHeader => 6
		FirstCell => 7
		EditHeader => 8
		FocusCell => 9
		Undo => 10
		Redo => 11
		Run => 12
		Split => 13
		RunCell => 14
		Advance => 15
		InsertAndRun => 16
		SelectAll => 17
		Merge => 18
		MoveUp => 19
		MoveDown => 20
		Edit => 21
		Above => 22
		Below => 23
		Remove => 24
		Help => 25
	}

	has_bit : { word : U32, mask : U32 } -> Bool
	has_bit = |{ word, mask }| word.bitwise_and(mask) != 0

	# Synchronous browser ABI. Geometry stays in CodeMirror, so a navigation
	# call requires only scalar arguments. Only text queries send one line.
	decide : U32, U32, U32, U32, U32, U32, Str -> U32
	decide = |op, a, b, c, d, e, text| match op {
		1 => match route(motion_of(a), { extend: b != 0, ranges: c, empty: d != 0, boundary: e != 0 }) {
			Within(Line) => 0
			Within(Page) => 1
			Within(Edge) => 2
			Collapse => 3
			Cross => 4
		}
		2 => if (is_boundary_included(motion_of(a), { extend: b != 0, boundary: c != 0 })) 1 else 0
		3 => indent(text)
		4 => home({ position: a, spaces: b })
		5 => column(text, { one_based: a, unit: if (b != 0) Utf8Bytes else Utf16Units })
		6 => prefix(text)
		7 => match completion(key_of(a), { count: b, index: c, code: d != 0, ranges: e }) {
			Pass => 0
			Offer => 1
			Close => 2
			Insert => 3
			Select(index) => 4 + index
		}
		8 => if (
			is_correction_current({
				focused: a != 0,
				same_doc: b != 0,
				same_selection: c != 0,
				composing: d != 0,
			})
		) 1 else 0
		9 => shortcut_code(
			shortcut(
				text,
				{
					modified: has_bit({ word: a, mask: 1 }),
					shift: has_bit({ word: a, mask: 2 }),
					alt: has_bit({ word: a, mask: 4 }),
					composing: has_bit({ word: a, mask: 8 }),
					editor: match b {
						1 => Cell
						2 => Source
						3 => Header
						_ => None
					},
					notebook: has_bit({ word: c, mask: 1 }),
					card: has_bit({ word: c, mask: 2 }),
					native: has_bit({ word: c, mask: 4 }),
					text: has_bit({ word: c, mask: 8 }),
					summary: has_bit({ word: c, mask: 16 }),
					find_bar: has_bit({ word: c, mask: 32 }),
					search: has_bit({ word: c, mask: 64 }),
					cells: has_bit({ word: d, mask: 1 }),
					has_cells: has_bit({ word: d, mask: 2 }),
					first: has_bit({ word: d, mask: 4 }),
					find_open: has_bit({ word: d, mask: 8 }),
					completion_open: has_bit({ word: d, mask: 16 }),
				},
			),
		)
		_ => crash "unknown editor command"
	}

	motion_of : U32 -> Motion
	motion_of = |code| match code {
		1 => Page
		2 => Edge
		_ => Line
	}

	key_of : U32 -> Key
	key_of = |code| match code {
		0 => Request
		1 => Previous
		2 => Next
		3 => Accept
		4 => Dismiss
		_ => Refresh
	}
}

## A byte position inside a scalar snaps to its first UTF-16 unit.
expect Editor.column("a🙂b", { one_based: 4, unit: Utf8Bytes }) == 1

## Shift and Page Down include the complete boundary line.
expect Editor.is_boundary_included(Page, { extend: True, boundary: True })
