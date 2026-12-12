import Attachments

## Notebook interactions. The host keeps opaque keys, CodeMirror editors,
## snapshots and attachment handles. Only positions and metadata cross into Roc.
Cells := [].{

	## Anchor and focus are one-based. Zero means the key is no longer present.
	## The range returned to the browser is a zero-based, half-open slice.
	Selection : { anchor : U32, focus : U32 }
	Gesture : [Reconcile(U32), Select(U32), Up(U32), Down(U32), All]

	select : Selection, U32, Gesture, Bool -> Selection
	select = |before, count, gesture, extend| {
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
		for i in (0.U64).until(kinds.len()) {
			if (kinds.get(i) ?? 0) != 0 {
				if ($visible == at) return i.to_u32_wrap()
				$visible = $visible + 1
				$after = i.to_u32_wrap() + 1
			}
		}
		$after
	}

	## Return a permutation of physical cell positions. Shift the neighbouring
	## editable cell across the block, keeping generated sections fixed.
	reorder : List(U32), U32, U32, Bool -> List(U32)
	reorder = |kinds, start, width, down| {
		var $slots = List.with_capacity(kinds.len())
		for i in (0.U64).until(kinds.len()) {
			if (kinds.get(i) ?? 0) != 0 {
				$slots = $slots.append(i.to_u32_wrap())
			}
		}
		count = $slots.len().to_u32_wrap()
		if (width == 0 or start >= count or width > count - start) return []
		past = start + width
		if ((down and past == count) or (!down and start == 0)) return []
		var $result = List.with_capacity(kinds.len())
		var $slot = 0.U32
		for i in (0.U64).until(kinds.len()) {
			if (kinds.get(i) ?? 0) == 0 {
				$result = $result.append(i.to_u32_wrap())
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
	merge : List(U32), U32, U32 -> [Skip, Mixed, Attributes, Merge(U32, List(U32))]
	merge = |kinds, start, width| {
		if (width == 0) return Skip
		var $slot = 0.U32
		var $indices = []
		var $attrs = 0.U32
		var $kind = 0.U32
		for i in (0.U64).until(kinds.len()) {
			value = kinds.get(i) ?? 0
			if value != 0 {
				if $slot >= start {
					kind = value % 2
					if (!$indices.is_empty() and $kind != kind) return Mixed
					$kind = kind
					if value > 2 {
						if ($attrs != 0) return Attributes
						$attrs = i.to_u32_wrap() + 1
					}
					$indices = $indices.append(i.to_u32_wrap())
					if ($indices.len() == width.max(2).to_u64()) return Merge($attrs, $indices)
				}
				$slot = $slot + 1
			}
		}
		Skip
	}

	max_cells : U32
	max_cells = 500
	max_bytes : U32
	max_bytes = 256 * 1024

	## JSON parsing and byte counts are supplied by the browser. Decide whether
	## to accept text, require the versioned payload or reject without parsing.
	paste : U32, Bool, Bool -> [Empty, Plain, Decode, TooLarge, Unsupported]
	paste = |bytes, versioned, structured| {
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
		for i in (0.U64).until(sizes.len().min(100)) {
			size = sizes.get(sizes.len() - 1 - i) ?? crash "history slot"
			$cost = $cost + size.to_u64() + 1
			if (i != 0 and $cost > 4 * 1024 * 1024) break
			$keep = $keep + 1
		}
		(sizes.len() - $keep).to_u32_wrap()
	}

	Edit : { same_group : Bool, elapsed : U32, composing : Bool, input : Bool }
	History : [Change(Edit), Undo, Redo]
	Plan : { action : [Nothing, Checkpoint, Coalesce, Back, Forward], timer : [Hold, Debounce, Immediate] }

	transition : History, U32, U32 -> Plan
	transition = |event, history, future| match event {
		Undo if history > 0 => { action: Back, timer: Debounce }
		Redo if future > 0 => { action: Forward, timer: Debounce }
		Change(edit) => {
			action = if (history > 0 and edit.same_group and edit.elapsed <= 800) Coalesce else Checkpoint
			timer = if (edit.composing) Hold else if (edit.input) Immediate else Debounce
			{ action, timer }
		}
		_ => { action: Nothing, timer: Hold }
	}

	## Late results can be shown provisionally only for an automatic run
	## from this document and content epoch that improves on both baselines.
	reply : { same_run : Bool, same_draft : Bool, same_revision : Bool, automatic : Bool, same_epoch : Bool, newer_than_published : Bool, newer_than_preview : Bool } -> [Publish, Preview, Drop]
	reply = |event| {
		if (!event.same_draft) return Drop
		if (event.same_run and event.same_revision) return Publish
		if (event.automatic and event.same_epoch and event.newer_than_published and event.newer_than_preview) return Preview
		Drop
	}

	## A timer firing uses the latest auto-run preference. Leaving text editing
	## can flush a pending debounce but must not preempt a run already in flight.
	Clock : { deferred : Bool, pending : Bool, editing : Bool, auto : Bool }
	Tick : [Schedule(Bool), Finish(Bool), Toggle, Fire]
	Timer : [Leave, Cancel, Later, Now, Run, Check]

	schedule : Clock, Tick -> Timer
	schedule = |state, event| match event {
		Finish(flush) if !state.editing or !flush or !state.pending => Leave
		Toggle if !state.auto => Cancel
		_ if state.deferred => Cancel
		Finish(_) | Fire => if (state.auto) Run else Check
		Schedule(True) => Now
		_ => Later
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

	begin : Run -> { soft : Bool, force_all : Bool, reuse_interaction : Bool, reuse_save : Bool }
	begin = |request| {
		soft: request.automatic and request.previous_automatic,
		force_all: !request.automatic and !request.selected,
		reuse_interaction: request.automatic and request.same_interaction,
		reuse_save: request.same_save,
	}

	## A late IndexedDB response cannot claim the current revision was saved.
	Save : [Settled({ same_draft : Bool, same_revision : Bool, latest : Bool, success : Bool }), Download({ complete : Bool, attachments : Bool })]
	saved : Save -> [Ignore, Saved, Failed, Protect]
	saved = |event| match event {
		Settled(status) if status.same_draft and status.latest and status.same_revision => if (status.success) Saved else Failed
		Download(record) if record.complete or !record.attachments => Protect
		_ => Ignore
	}

	## Source/cell mode changes preserve an exact source when possible.
	## Format changes use a cached view only while it still matches the draft.
	View : [Mode({ source : Bool, source_current : Bool }), Format(Bool)]
	view : Bool, View -> [Keep, ShowSource, RenderSource, ParseCells, Restore, Convert]
	view = |same, event| {
		if (same) return Keep
		match event {
			Mode({ source: False, .. }) => ParseCells
			Mode({ source_current: True, .. }) => ShowSource
			Mode(_) => RenderSource
			Format(cached) => if (cached) Restore else Convert
		}
	}

	## Only result counts cross the boundary. Diagnostics and output payloads
	## stay with the browser's display layer.
	Summary : { status : [Success, Partial, Diagnostic, Failure], check : Bool, values : U32, errors : U32, tests : U32, failed : U32, ms : U32 }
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

	## Compact command wire for web/edit-cells.mjs and web/edit-model.mjs.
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
			Cells.range(Cells.select({ anchor, focus }, count, gesture, extend == 1))
		}
		[5, position, .. as kinds] => [Cells.insertion(kinds, position)]
		[6, start, width, down, .. as kinds] => Cells.reorder(kinds, start, width, down == 1)
		[7, start, width, .. as kinds] => match Cells.merge(kinds, start, width) {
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
		[9, bytes, versioned, structured] => match Cells.paste(bytes, versioned == 1, structured == 1) {
			Empty => [0]
			Plain => [1]
			Decode => [2]
			TooLarge => [3]
			Unsupported => [4]
		}
		[10, .. as kinds] => [if (!kinds.is_empty() and kinds.len() <= Cells.max_cells.to_u64() and kinds.all(|k| k == 1 or k == 2)) 1 else 0]
		[11, count, bytes] => [if (count <= Cells.max_cells and bytes <= Cells.max_bytes) 1 else 0]
		[12, .. as sizes] => [Cells.drop_history(sizes)]
		[13, history, future, action, same, elapsed, composing, input] => {
			event = match action {
				1 => Undo
				2 => Redo
				_ => Change({ same_group: same == 1, elapsed, composing: composing == 1, input: input == 1 })
			}
			plan = Cells.transition(event, history, future)
			[
				match plan.action {
					Nothing => 0
					Checkpoint => 1
					Coalesce => 2
					Back => 3
					Forward => 4
				},
				match plan.timer {
					Hold => 0
					Debounce => 1
					Immediate => 2
				},
			]
		}
		[14, same_run, same_draft, same_revision, automatic, same_epoch, published, preview] => {
			decision = Cells.reply({ same_run: same_run == 1, same_draft: same_draft == 1, same_revision: same_revision == 1, automatic: automatic == 1, same_epoch: same_epoch == 1, newer_than_published: published == 1, newer_than_preview: preview == 1 })
			match decision {
				Drop => [0]
				Preview => [1]
				Publish => [2]
			}
		}
		[15, event, option, deferred, pending, editing, auto] => {
			tick = match event {
				0 => Schedule(option == 1)
				1 => Finish(option == 1)
				2 => Toggle
				_ => Fire
			}
			timer = Cells.schedule({ deferred: deferred == 1, pending: pending == 1, editing: editing == 1, auto: auto == 1 }, tick)
			[
				match timer {
					Leave => 0
					Cancel => 1
					Later => 2
					Now => 3
					Run => 4
					Check => 5
				},
				Cells.flag(event == 1 and editing == 1),
			]
		}
		[16, automatic, previous, selected, interaction, saved_revision] => {
			plan = Cells.begin({ automatic: automatic == 1, previous_automatic: previous == 1, selected: selected == 1, same_interaction: interaction == 1, same_save: saved_revision == 1 })
			[Cells.flag(plan.soft), Cells.flag(plan.force_all), Cells.flag(plan.reuse_interaction), Cells.flag(plan.reuse_save)]
		}
		[17, event, a, b, c, d] => {
			message = if (event == 0) Settled({ same_draft: a == 1, same_revision: b == 1, latest: c == 1, success: d == 1 }) else Download({ complete: a == 1, attachments: b == 1 })
			match Cells.saved(message) {
				Ignore => [0]
				Saved => [1]
				Failed => [2]
				Protect => [3]
			}
		}
		[18, event, same, value, current] => {
			message = if (event == 0) Mode({ source: value == 1, source_current: current == 1 }) else Format(value == 1)
			match Cells.view(same == 1, message) {
				Keep => [0]
				ShowSource => [1]
				RenderSource => [2]
				ParseCells => [3]
				Restore => [4]
				Convert => [5]
			}
		}
		[19, state, check, values, errors, tests, failed, ms] => {
			status = match state {
				1 => Success
				2 => Partial
				3 => Diagnostic
				_ => Failure
			}
			Cells.summary({ status, check: check == 1, values, errors, tests, failed, ms }).to_utf8().map(|byte| byte.to_u32())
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
		[23, limit, current, .. as costs] => [Attachments.drop_history(limit, current, costs)]
		_ => crash "invalid cell command"
	}
}
