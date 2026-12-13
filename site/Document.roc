import Draft

## The notebook's write boundary. The host holds immutable payloads, including
## editor text trees and binary attachments. Only the slots named by a successful
## receipt may change. A rejected or repeated delivery has no effects.
Document := [].{
	Generation : [Generation(U32)]
	Revision : [Revision(U32)]
	Sequence : [Sequence(U32)]
	CellId : [CellId(U32)]
	Command : [
		EditCell(CellId),
		EditSource,
		EditPreamble,
		SetInput,
		SetTitle,
		ReplaceCells,
		InsertSnippet,
		ReplaceSource,
		SetProject,
		SetAttachments,
	]
	Policy : {
		patch : List(U32),
		reason : U32,
		group : Bool,
		current : Bool,
		editor : Bool,
		renew : Bool,
	}

	# Slots 1–3 are scoped to a cell. A source edit always drops old outputs.
	policy : Command, Bool -> Policy
	policy = |command, current| {
		base = { patch: [], reason: 0.U32, group: False, current: False, editor: False, renew: True }
		text = { ..base, reason: 1, editor: True, group: True }
		match command {
			EditCell(CellId(index)) => { ..text, patch: [1, index, 2, 3] }
			EditSource => { ..text, current: True, patch: [4, 5] }
			EditPreamble => { ..text, patch: [6, 7] }
			SetInput => { ..base, current, patch: [8], group: True, reason: 2, renew: False }
			SetTitle => { ..base, current, patch: [9], group: True, reason: 1, renew: False }
			ReplaceCells => { ..base, patch: [10] }
			InsertSnippet => { ..base, patch: [10, 6] }
			ReplaceSource => { ..base, current: True, patch: [4] }
			SetProject => { ..base, current, patch: [11], reason: 3 }
			SetAttachments => { ..base, current, patch: [12], reason: 4 }
		}
	}

	## Ranges use pre-change UTF-16 offsets. The port checks the adjacent
	## units for split surrogates. Selections use post-change offsets and
	## retain direction. A single paste or multi-caret edit is atomic.
	valid : List(U32) -> Bool
	valid = |words| match words {
		[before, after, count, main, .. as data] => {
			if (count == 0 or count > 65536 or before > 0x7FFFFFFF or after > 0x7FFFFFFF) return False
			var $end = 0.U32
			var $removed = 0.U32
			var $inserted = 0.U32
			var $at = 0.U64
			while $at < count.to_u64() * 4 {
				from = data.get($at) ?? return False
				to = data.get($at + 1) ?? return False
				size = data.get($at + 2) ?? return False
				valid_units = data.get($at + 3) ?? return False
				if (valid_units != 1 or from < $end or to < from or to > before or size > 4194304 - $inserted) return False
				$removed = $removed + (to - from)
				$inserted = $inserted + size
				$end = to
				$at = $at + 4
			}
			if (before - $removed + $inserted != after) return False
			ranges = data.drop_first($at)
			if (ranges.len() % 2 != 0 or ranges.len() > 131072 or main.to_u64() * 2 >= ranges.len()) return False
			ranges.all(|offset| offset <= after)
		}
		_ => False
	}

	# The 22-word Draft token and the last receipt belong to one notebook.
	# Sequence zero means no accepted write in this generation.
	dispatch : List(U32) -> List(U32)
	dispatch = |words| match words {
		[last, gen, base, seq, op, index, length, same, elapsed, composing, changed, .. as tail] if tail.len() >= 22 => {
			token = tail.take_first(22)
			generation = token.get(0) ?? return [0]
			revision = token.get(1) ?? return [0]
			if (Generation(gen) != Generation(generation)) return [0]
			if (seq != 0 and Sequence(seq) == Sequence(last) and base < 0xFFFFFFFF and base + 1 == revision) return [2, seq, revision]
			if (Revision(base) != Revision(revision) or last == 0xFFFFFFFF or seq != last + 1) return [0]
			command = match op {
				1 if index < length => EditCell(CellId(index))
				2 => EditSource
				3 => EditPreamble
				4 => SetInput
				5 => SetTitle
				6 => ReplaceCells
				7 => InsertSnippet
				8 => ReplaceSource
				9 => SetProject
				10 => SetAttachments
				_ => return [0]
			}
			plan = policy(command, (token.get(5) ?? 0) == 1)
			if (plan.editor and !valid(tail.drop_first(22))) return [0]
			if (command == SetInput and changed == 0) return [3]
			args = [1, flag(plan.group), same, elapsed, composing, flag(command == SetInput), flag(plan.editor), flag(plan.current)]
			turn = Draft.dispatch(token.concat(args))
			[1, seq, flag(plan.renew), plan.reason].concat(turn).concat(plan.patch)
		}
		_ => [0]
	}

	## The writer orders immutable version handles, newest first in each
	## direction. The browser can release every payload absent from a receipt.
	## A native replay can carry actual records instead of browser handles.
	History(a) : { past : List(a), future : List(a) }
	Movement(a) : [Remember(a), Back(a), Forward(a), Forget(U64)]

	move : History(a), Movement(a) -> (History(a), [Restore(a), Stay])
	move = |history, movement| match movement {
		Remember(before) => ({ past: [before].concat(history.past.take_first(Draft.history_limit.to_u64() - 1)), future: [] }, Stay)
		Forget(count) => ({ ..history, past: history.past.take_first(history.past.len() - count.min(history.past.len())) }, Stay)
		Back(before) => match history.past {
			[version, .. as older] => ({ past: older, future: [before].concat(history.future) }, Restore(version))
			[] => (history, Stay)
		}
		Forward(before) => match history.future {
			[version, .. as newer] => ({ past: [before].concat(history.past), future: newer }, Restore(version))
			[] => (history, Stay)
		}
	}

	revise : List(U32) -> List(U32)
	revise = |request| match request {
		[action, value, count, .. as ids] if count.to_u64() <= ids.len() and ids.len() <= Draft.history_limit.to_u64() => {
			current = { past: ids.take_first(count.to_u64()), future: ids.drop_first(count.to_u64()) }
			event = match action {
				1 if value != 0 => Remember(value)
				3 if value != 0 => Back(value)
				4 if value != 0 => Forward(value)
				5 => Forget(value.to_u64())
				_ => return []
			}
			(next, result) = move(current, event)
			selected = match result {
				Restore(id) => id
				Stay => 0
			}
			[selected, next.past.len().to_u32_wrap()].concat(next.past).concat(next.future)
		}
		_ => []
	}

	# Projection updates have no undo, compiler or revision effects.
	view : List(U32) -> List(U32)
	view = |args| match args {
		[1, index, length] if index < length => [1, index, 2]
		[2] => [5]
		[3] => [7]
		[4] => [13]
		[5] => [10]
		[6] => [14]
		[7, 1, 0] => [10, 6, 15]
		_ => []
	}
}

flag : Bool -> U32
flag = |value| if (value) 1 else 0
