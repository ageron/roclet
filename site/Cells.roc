import Draft
import Attachments

## Notebook interactions. The host keeps opaque keys, CodeMirror editors,
## snapshots and attachment handles. Only positions and metadata cross into Roc.
Cells := [].{

	## Anchor and focus are one-based. Zero means the key is no longer present.
	## The range returned to the browser is a zero-based, half-open slice.
	Selection : { anchor : U32, focus : U32 }
	Gesture : [Reconcile(U32), Select(U32), Up(U32), Down(U32), All]

	select : Selection,
	{
		count : U32,
		gesture : Gesture,
		extend : Bool,
	} -> Selection
	select = |before, { count, gesture, extend }| {
		if (count == 0) return { anchor: 0, focus: 0 }
		match gesture {
			All => { anchor: 1, focus: count }
			Reconcile(previous) => {
				focus = if (before.focus == 0) previous.max(1).min(count) else before.focus
				{ anchor: if (before.anchor == 0) focus else before.anchor, focus }
			}
			_ => {
				focus = match gesture {
					Select(index) => index
					Up(amount) => if (amount >= before.focus) 1 else before.focus - amount
					Down(amount) => before.focus + amount.min(count - before.focus)
					_ => crash "invalid gesture"
				}
				{ anchor: if (extend and before.anchor != 0) before.anchor else focus, focus }
			}
		}
	}

	range : Selection -> List(U32)
	range = |{ anchor, focus }| {
		first = anchor.min(focus)
		[anchor, focus, if (first == 0) 0 else first - 1, if (first == 0) 0 else anchor.max(focus)]
	}

	## The browser encodes generated sections as zero. Insertions are relative
	## to editable cells, with append just before any trailing generated code.
	insertion : List(U32), U32 -> U32
	insertion = |kinds, at| {
		var $visible = 0
		var $after = 0
		var $index = 0.U32
		for kind in kinds {
			if kind != 0 {
				if ($visible == at) return $index
				$visible = $visible + 1
				$after = $index + 1
			}
			$index = $index + 1
		}
		$after
	}

	## Return a permutation of physical cell positions. Shift the neighbouring
	## editable cell across the block, keeping generated sections fixed.
	reorder : List(U32),
	{
		start : U32,
		width : U32,
		down : Bool,
	} -> List(U32)
	reorder = |kinds, { start, width, down }| {
		var $slots = List.with_capacity(kinds.len())
		var $index = 0.U32
		for kind in kinds {
			if kind != 0 {
				$slots = $slots.append($index)
			}
			$index = $index + 1
		}
		count = $slots.len().to_u32_wrap()
		if (width == 0 or start >= count or width > count - start) return []
		past = start + width
		if ((down and past == count) or (!down and start == 0)) return []
		var $result = List.with_capacity(kinds.len())
		var $slot = 0.U32
		for kind in kinds {
			if kind == 0 {
				$result = $result.append($result.len().to_u32_wrap())
			} else {
				source = if down {
					if ($slot == start) past else if ($slot > start and $slot <= past) $slot - 1 else $slot
				} else {
					if ($slot == past - 1) start - 1 else if ($slot + 1 >= start and $slot < past) $slot + 1 else $slot
				}
				$result = $result.append($slots.get(source.to_u64()) ?? crash "missing visible slot")
				$slot = $slot + 1
			}
		}
		$result
	}

	## For a single selected cell, merge with the next editable cell.
	## Kinds 1/2 are code/Markdown; 3/4 indicate nonempty attributes.
	merge : List(U32), { start : U32, width : U32 } -> [Skip, Mixed, Attributes, Merge(U32, List(U32))]
	merge = |kinds, { start, width }| {
		if (width == 0) return Skip
		var $slot = 0.U32
		var $indices = []
		var $attrs = 0.U32
		var $kind = 0.U32
		var $index = 0.U32
		for value in kinds {
			if value != 0 {
				if $slot >= start {
					kind = value % 2
					if (!$indices.is_empty() and $kind != kind) return Mixed
					$kind = kind
					if value > 2 {
						if ($attrs != 0) return Attributes
						$attrs = $index + 1
					}
					$indices = $indices.append($index)
					if ($indices.len() == width.max(2).to_u64()) return Merge($attrs, $indices)
				}
				$slot = $slot + 1
			}
			$index = $index + 1
		}
		Skip
	}

	max_cells : U32
	max_cells = 500
	max_bytes : U32
	max_bytes = 256 * 1024

	## JSON parsing and byte counts are supplied by the browser. Decide whether
	## to accept text, require the versioned payload or reject without parsing.
	paste : {
		bytes : U32,
		versioned : Bool,
		structured : Bool,
	} -> [Empty, Plain, Decode, TooLarge, Unsupported]
	paste = |{ bytes, versioned, structured }| {
		if (bytes > Cells.max_bytes) return TooLarge
		if (versioned) return Decode
		if (structured) return Unsupported
		if (bytes == 0) Empty else Plain
	}

	## Keep the newest contiguous suffix. A single oversized snapshot still
	## permits undo. Count each serialized record and its delimiter once.
	drop_history : List(U32) -> U32
	drop_history = |sizes| {
		var $keep = 0.U64
		var $cost = 1.U64
		for i in (0.U64).until(sizes.len().min(Draft.history_limit.to_u64())) {
			size = sizes.get(sizes.len() - 1 - i) ?? crash "history slot"
			$cost = $cost + size.to_u64() + 1
			if (i != 0 and $cost > 4 * 1024 * 1024) break
			$keep = $keep + 1
		}
		(sizes.len() - $keep).to_u32_wrap()
	}

	## The worker reuses a baseline only within the same live notebook.
	## Manual requests supersede automatic work and force a full run unless
	## the user chose a particular cell.
	Run : {
		automatic : Bool,
		previous_automatic : Bool,
		selected : Bool,
		same_interaction : Bool,
		same_save : Bool,
	}

	begin : Run -> {
		soft : Bool,
		force_all : Bool,
		reuse_interaction : Bool,
		reuse_save : Bool,
	}
	begin = |request| {
		soft: request.automatic and request.previous_automatic,
		force_all: !request.automatic and !request.selected,
		reuse_interaction: request.automatic and request.same_interaction,
		reuse_save: request.same_save,
	}

	## Only result counts cross the boundary. Diagnostics and output payloads
	## stay with the browser's display layer.
	Summary : {
		status : [Success, Partial, Diagnostic, Failure],
		check : Bool,
		values : U32,
		errors : U32,
		tests : U32,
		failed : U32,
		ms : U32,
	}
	summary : Summary -> Str
	summary = |result| {
		if (result.check) return if (result.status == Success) "Ready · run to evaluate" else "Needs attention"
		values = if (result.values == 1) "1 result" else "${result.values.to_str()} results"
		if result.failed != 0 {
			failed = if (result.failed == 1) "1 failed test" else "${result.failed.to_str()} failed tests"
			return "Needs attention · ${failed} · ${values}"
		}
		match result.status {
			Success => {
				current = "Current · ${values} · ${result.ms.to_str()} ms"
				if (result.tests == 0) return current
				tests = if (result.tests == 1) "1 test" else "${result.tests.to_str()} tests"
				"${current} · ${tests} passed"
			}
			Partial => "Current · ${values} · ${result.errors.to_str()} failed"
			Diagnostic => "Needs attention · no current results"
			Failure => "Run failed · no current results"
		}
	}

	flag : Bool -> U32
	flag = |value| if (value) 1 else 0

	## Compact command wire for web/notebook/edit-cells.mjs and web/notebook/edit-model.mjs.
	## No text, clipboard payloads or browser identifiers are serialized here.
	dispatch : List(U32) -> List(U32)
	dispatch = |args| match args {
		[op, count, anchor, focus, value, extend] if op <= 4 => {
			gesture = match op {
				0 => Reconcile(value)
				1 => Select(value)
				2 => Up(value)
				3 => Down(value)
				_ => All
			}
			if (op == 1 and (value == 0 or value > count)) return []
			Cells.range(
				Cells.select(
					{ anchor, focus },
					{
						count,
						gesture,
						extend: extend == 1,
					},
				),
			)
		}
		[5, position, .. as kinds] => [Cells.insertion(kinds, position)]
		[6, start, width, down, .. as kinds] => Cells.reorder(
			kinds,
			{
				start,
				width,
				down: down == 1,
			},
		)
		[7, start, width, .. as kinds] => match Cells.merge(kinds, { start, width }) {
			Skip => []
			Mixed => [1]
			Attributes => [2]
			Merge(attributes, indices) => [0, attributes].concat(indices)
		}
		[8, override, .. as collapsed] => [
			if override == 2 {
				if (collapsed.all(|v| v == 1)) 0 else 1
			} else override,
		]
		[9, bytes, versioned, structured] => match Cells.paste({
			bytes,
			versioned: versioned == 1,
			structured: structured == 1,
		}) {
			Empty => [0]
			Plain => [1]
			Decode => [2]
			TooLarge => [3]
			Unsupported => [4]
		}
		[10, .. as kinds] => [if (!kinds.is_empty() and kinds.len() <= Cells.max_cells.to_u64() and kinds.all(|k| k == 1 or k == 2)) 1 else 0]
		[11, count, bytes] => [if (count <= Cells.max_cells and bytes <= Cells.max_bytes) 1 else 0]
		[12, .. as sizes] => [Cells.drop_history(sizes)]
		[16, automatic, previous, selected, interaction, saved_revision] => {
			plan = Cells.begin({
				automatic: automatic == 1,
				previous_automatic: previous == 1,
				selected: selected == 1,
				same_interaction: interaction == 1,
				same_save: saved_revision == 1,
			})
			[Cells.flag(plan.soft), Cells.flag(plan.force_all), Cells.flag(plan.reuse_interaction), Cells.flag(plan.reuse_save)]
		}
		[19, state, check, values, errors, tests, failed, ms] => {
			status = match state {
				1 => Success
				2 => Partial
				3 => Diagnostic
				_ => Failure
			}
			Cells.summary({
				status,
				check: check == 1,
				values,
				errors,
				tests,
				failed,
				ms,
			}).to_utf8().map(|byte| byte.to_u32())
		}
		[20] => [Attachments.max_files, Attachments.max_bytes, Attachments.bundle_bytes, Attachments.history_bytes]
		[21, sources, .. as parts] => match Attachments.paths(sources, parts) {
			Valid => []
			Duplicate(i) => [1, i]
			Overlap(i) => [2, i]
		}
		[22, .. as fields] => match Attachments.metadata(fields) {
			Valid => [0]
			Malformed => [1]
			Oversized => [2]
		}
		[23, limit, current, .. as costs] => [
			Attachments.drop_history({
				limit,
				current,
				costs,
			}),
		]
		[24, .. as words] => Draft.dispatch(words)
		_ => crash "invalid cell command"
	}
}

## Insertion at the end keeps generated code after the editable cells.
expect Cells.insertion([0, 1, 2, 0], 2) == 3
