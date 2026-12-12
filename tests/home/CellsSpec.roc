import star.Fuzz
import star.Bench
import Cells

CellsSpec := [].{
	command : List(U32), List(U32) -> {}
	command = |args, expected| {
		actual = Cells.dispatch(args)
		if (actual != expected) crash "cell command ${Str.inspect(args)} returned ${Str.inspect(actual)}, expected ${Str.inspect(expected)}"
	}

	## Exercise the same numeric commands the browser sends. Model the active
	## end and anchor separately, in zero-based editor coordinates.
	selection : List(U8) -> Fuzz.Outcome
	selection = |events| {
		if (events.len() > 256) return Fuzz.reject
		var $selection = Cells.dispatch([0, 7, 0, 0, 0, 0])
		var $cursor = 0.U32
		var $origin = 0.U32
		for event in events {
			op = event.to_u32() % 4 + 1
			extend = (event.to_u32() // 4) % 2
			amount = event.to_u32() // 8 + 1
			value = if (op == 1) amount.min(7) else amount
			anchor = $selection.get(0) ?? crash "missing anchor"
			focus = $selection.get(1) ?? crash "missing focus"
			$selection = Cells.dispatch([op, 7, anchor, focus, value, extend])
			$cursor = match op {
				1 => value - 1
				2 => $cursor - $cursor.min(amount)
				3 => ($cursor + amount).min(6)
				_ => 6
			}
			if op == 4 {
				$origin = 0
			} else if extend == 0 {
				$origin = $cursor
			}
			if $selection != [$origin + 1, $cursor + 1, $cursor.min($origin), $cursor.max($origin) + 1] {
				crash "selection disagrees with cursor trace"
			}
		}
		# Remove a focused row, then its anchor, then the final row.
		CellsSpec.command([0, 3, 2, 0, 7, 0], [2, 3, 1, 3])
		CellsSpec.command([0, 2, 0, 2, 3, 0], [2, 2, 1, 2])
		CellsSpec.command([0, 0, 0, 0, 2, 0], [0, 0, 0, 0])
		CellsSpec.command([1, 7, 1, 1, 0, 0], [])
		Fuzz.keep
	}

	## Exercise edits, composition, slider changes and undo/redo in one trace.
	history : List(U8) -> Fuzz.Outcome
	history = |events| {
		if (events.len() > 256) return Fuzz.reject
		var $past = 0.U32
		var $future = 0.U32
		var $group = 0.U32
		for raw in events {
			action = raw.to_u32() % 7
			if action < 2 {
				plan = Cells.dispatch([13, $past, $future, action + 1, 0, 0, 0, 0])
				if action == 0 and $past != 0 {
					if (plan != [3, 1]) crash "undo refused"
					$past = $past - 1
					$future = $future + 1
					$group = 0
				} else if action == 1 and $future != 0 {
					if (plan != [4, 1]) crash "redo refused"
					$future = $future - 1
					$past = $past + 1
					$group = 0
				} else if plan != [0, 0] {
					crash "crossed undo boundary"
				}
			} else {
				# 2 performs a structural edit. 3/4 type in one editor.
				# 5 changes a slider. 6 ends the debounce group.
				group = if (action == 2) 0 else if (action == 5) 2 else 1
				same = group != 0 and group == $group
				plan = Cells.dispatch([13, $past, $future, 0, if (same) 1 else 0, if (action == 6) 801 else 800, if (action == 4) 1 else 0, if (action == 5) 1 else 0])
				timer = if (action == 4) 0 else if (action == 5) 2 else 1
				if same and action != 6 {
					if (plan != [2, timer]) crash "lost typing group"
				} else {
					if (plan != [1, timer]) crash "lost checkpoint"
					$past = ($past + 1).min(100)
				}
				$future = 0
				$group = group
			}
		}
		CellsSpec.command([12, 1, 4194304], [1])
		CellsSpec.command([12, 1, 4194300], [0])
		CellsSpec.command([12, 4194305], [0])
		CellsSpec.command([12].concat(List.repeat(1, 103)), [3])
		Fuzz.keep
	}

	## Alternate hidden and visible slots. Check movement by moving the block
	## back through the inverse permutation and verifying all physical slots.
	structure : { slots : List(U8), seed : U32 } -> Fuzz.Outcome
	structure = |{ slots, seed }| {
		if (slots.len() > 256) return Fuzz.reject
		kinds = slots.map(|b| b.to_u32() % 3)
		var $visible = []
		for i in (0.U64).until(kinds.len()) {
			if (kinds.get(i) ?? 0) > 0 {
				$visible = $visible.append(i.to_u32_wrap())
			}
		}
		count = $visible.len().to_u32_wrap()
		start = seed % (count + 1)
		expected = $visible.get(start.to_u64()) ?? match $visible.last() {
			Ok(last) => last + 1
			Err(_) => 0
		}
		if (Cells.dispatch([5, start].concat(kinds)) != [expected]) crash "wrong insertion position"
		width = (seed // 8) % (count + 1)
		order = Cells.dispatch([6, start, width, 1].concat(kinds))
		if width == 0 or start + width >= count {
			if (!order.is_empty()) crash "moved past the document edge"
		} else {
			undo = Cells.dispatch([6, start + 1, width, 0].concat(kinds))
			if (order.len() != kinds.len() or undo.len() != kinds.len()) crash "lost a cell"
			for i in (0.U64).until(order.len()) {
				physical = order.get(i) ?? crash "missing source"
				if (undo.get(physical.to_u64()) != Ok(i.to_u32_wrap())) crash "non-reversible reorder"
				if (kinds.get(i) == Ok(0) and i != physical.to_u64()) crash "generated code moved"
			}
			for j in (0.U64).until($visible.len()) {
				# A cell inside the moved block must follow its predecessor.
				if j >= start.to_u64() and j < (start + width).to_u64() {
					next = $visible.get(j + 1) ?? crash "missing target"
					if (order.get(next.to_u64()) != $visible.get(j)) crash "block changed order"
				}
			}
		}
		CellsSpec.command([7, 0, 1, 1, 0, 3, 0], [0, 3, 0, 2])
		CellsSpec.command([7, 0, 2, 2, 1], [1])
		CellsSpec.command([7, 0, 2, 3, 3], [2])
		CellsSpec.command([7, 1, 1, 2, 2, 0], [])
		CellsSpec.command([8, 2, 1, 1], [0])
		CellsSpec.command([8, 2, 0, 1], [1])
		CellsSpec.command([8, 0, 0, 1], [0])
		Fuzz.keep
	}

	clipboard : { bytes : U32, count : U32, kind : U32 } -> Fuzz.Outcome
	clipboard = |{ bytes, count, kind }| {
		if (count > 1024) return Fuzz.reject
		if (Cells.dispatch([11, count, bytes]) != [if (count > 500 or bytes > 262144) 0 else 1]) crash "wrong notebook limit"
		valid = count > 0 and count <= 500 and (kind == 1 or kind == 2)
		if (Cells.dispatch([10].concat(List.repeat(kind, count.to_u64()))) != [if (valid) 1 else 0]) crash "invalid cell paste"
		plain = Cells.dispatch([9, bytes, 0, 0])
		structured = Cells.dispatch([9, bytes, 0, 1])
		versioned = Cells.dispatch([9, bytes, 1, 1])
		if bytes > 262144 {
			if (plain != [3] or structured != [3] or versioned != [3]) crash "oversized clipboard accepted"
		} else if structured != [4] or versioned != [2] or plain != [if (bytes == 0) 0 else 1] {
			crash "clipboard formats confused"
		}
		Fuzz.keep
	}

	replies : List(U8) -> Fuzz.Outcome
	replies = |events| {
		if (events.len() > 256) return Fuzz.reject
		# Automatic requests share a content epoch. Deliver revisions in
		# arbitrary order, optionally invalidating the epoch with a text edit.
		var $published = 0.U32
		var $preview = 0.U32
		for raw in events {
			revision = raw.to_u32() % 8 + 1
			draft = (raw.to_u32() // 8) % 2
			epoch = (raw.to_u32() // 16) % 2
			automatic = (raw.to_u32() // 32) % 2
			current = if (revision == 8 and epoch == 1) 1 else 0
			decision = Cells.dispatch([14, current, draft, if (revision == 8) 1 else 0, automatic, epoch, if (revision > $published) 1 else 0, if (revision > $preview) 1 else 0])
			if draft == 1 and current == 1 {
				if (decision != [2]) crash "lost current evaluation"
				$published = revision
				$preview = 0
			} else if draft == 1 and automatic == 1 and epoch == 1 and revision > $published.max($preview) {
				if (decision != [1]) crash "incorrect automatic preview"
				$preview = revision
			} else if decision != [0] {
				crash "stale evaluation escaped"
			}
		}
		Fuzz.keep
	}

	## Replay diagnostics flushes and pending timers against a reference model.
	## Distinguish a delayed check from execution and protect draft identities
	## across overlapping saves and downloads.
	lifecycle : List(U8) -> Fuzz.Outcome
	lifecycle = |events| {
		if (events.len() > 256) return Fuzz.reject
		var $pending = False
		var $editing = False
		var $auto = False
		for raw in events {
			code = raw.to_u32()
			event = code % 7
			if event == 0 or event == 1 {
				$editing = True
				CellsSpec.command([15, 0, event, 0, Cells.flag($pending), 1, Cells.flag($auto)], [2 + event, 0])
				$pending = True
			} else if event == 2 or event == 3 {
				$auto = event == 2
				CellsSpec.command([15, 2, 0, 0, Cells.flag($pending), Cells.flag($editing), Cells.flag($auto)], [if ($auto) 2 else 1, 0])
				$pending = $auto
			} else if event == 4 or event == 5 {
				flush = event == 4
				run = flush and $editing and $pending
				CellsSpec.command([15, 1, Cells.flag(flush), 0, Cells.flag($pending), Cells.flag($editing), Cells.flag($auto)], [if (!run) 0 else if ($auto) 4 else 5, Cells.flag($editing)])
				if run {
					$pending = False
				}
				$editing = False
			} else if $pending {
				CellsSpec.command([15, 3, 0, 0, 0, Cells.flag($editing), Cells.flag($auto)], [if ($auto) 4 else 5, 0])
				$pending = False
			}
			a = code % 2
			b = (code // 2) % 2
			c = (code // 4) % 2
			d = (code // 8) % 2
			e = (code // 16) % 2
			CellsSpec.command([16, a, b, c, d, e], [a * b, if (a + c == 0) 1 else 0, a * d, e])
			CellsSpec.command([17, 0, a, b, c, d], [if (a + b + c < 3) 0 else if (d == 1) 1 else 2])
			CellsSpec.command([17, 1, a, b, 0, 0], [if (a == 0 and b == 1) 0 else 3])
			CellsSpec.command([18, 0, a, b, c], [if (a == 1) 0 else if (b == 0) 3 else 2 - c])
			CellsSpec.command([18, 1, a, b, 0], [if (a == 1) 0 else 5 - b])
		}
		CellsSpec.command([15, 0, 1, 1, 0, 0, 1], [1, 0])
		CellsSpec.command([19, 1, 0, 2, 0, 1, 0, 8], "Current · 2 results · 8 ms · 1 test passed".to_utf8().map(|b| b.to_u32()))
		CellsSpec.command([19, 1, 0, 1, 0, 2, 1, 15], "Needs attention · 1 failed test · 1 result".to_utf8().map(|b| b.to_u32()))
		CellsSpec.command([19, 1, 1, 0, 0, 0, 0, 0], "Ready · run to evaluate".to_utf8().map(|b| b.to_u32()))
		Fuzz.keep
	}

	## Interned component 1 is a shared directory, followed by distinct leaves.
	attachment_paths : U64 -> List(U32)
	attachment_paths = |count| (0.U64).until(count).fold([21.U32, 0], |paths, i| paths.append(1).append(i.to_u32_wrap() + 2).append(0))

	attachments : { count : U32, bytes : U32, choice : U32 } -> Fuzz.Outcome
	attachments = |{ count, bytes, choice }| {
		if (count > 256) return Fuzz.reject
		list = CellsSpec.attachment_paths(count.to_u64())
		CellsSpec.command(list, [])
		if count > 0 {
			leaf = choice % count + 2
			CellsSpec.command(list.concat([1, leaf, 0]), [1, count])
			CellsSpec.command(list.concat([1, leaf, 7, 0]), [2, count])
			CellsSpec.command(list.concat([1, 0]), [2, count])
		}
		CellsSpec.command([21, 2, 1, 2, 0, 1, 3, 0, 1, 2, 0], [1, 0])
		CellsSpec.command([21, 1, 1, 2, 0, 1, 2, 3, 0], [2, 0])
		CellsSpec.command([22, bytes, 256, 1], [if (bytes > 16777216) 2 else 0])
		CellsSpec.command([22, 16777216, 0, 1, bytes, 1, 1], [if (bytes == 0) 0 else 2])
		CellsSpec.command([22, 0, 257, 1], [1])
		CellsSpec.command([22, 0, 10, 0], [1])
		# A new blob costs bytes, later references to the same blob cost zero.
		budget = choice % 128
		kept = budget.min(count)
		CellsSpec.command([23, budget, 0].concat(List.repeat(1, count.to_u64())), [count - kept])
		CellsSpec.command([23, 20, 8, 0, 8, 0, 8], [1])
		Fuzz.keep
	}

	sizes : List(U64)
	sizes = [256, 512, 1024, 2048, 4096]

	suite = [
		Fuzz.target_with({ name: "cell-selection", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "extend-reverse-all", revision: "1", make: || [24.U8, 6, 6, 13, 253, 3, 2] })], test: selection, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-history", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "type-compose-undo", revision: "1", make: || [0.U8, 3, 4, 3, 6, 5, 5, 0, 0, 1, 2, 1] })], test: history, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-structure", generator: { slots: Fuzz.list(Fuzz.u8, 80), seed: Fuzz.u32 }.Fuzz, examples: [Fuzz.example({ name: "move-over-generated", revision: "1", make: || { slots: [1.U8, 0, 2, 1, 0, 2, 0, 1], seed: 18.U32 } })], test: structure, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-clipboard", generator: { count: Fuzz.u32_in(0, 510), bytes: Fuzz.u32_in(0, 270000), kind: Fuzz.u32_in(0, 3) }.Fuzz, examples: [499.U32, 500, 501].map(|n| Fuzz.example({ name: "limit-${n.to_str()}", revision: "1", make: || { count: n, bytes: 262144.U32 + n - 500, kind: 1.U32 } })), test: clipboard, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-replies", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "latest-first", revision: "1", make: || [57.U8, 59, 58, 29, 55, 63, 62] })], test: replies, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-lifecycle", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "timer-and-save", revision: "1", make: || [0.U8, 4, 2, 6, 1, 5, 6, 3, 7, 15, 31, 17] })], test: lifecycle, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-attachments", generator: { count: Fuzz.u32_in(0, 128), bytes: Fuzz.u32, choice: Fuzz.u32 }.Fuzz, examples: [0.U32, 16777216, 16777217, 4294967295].map(|n| Fuzz.example({ name: "bytes-${n.to_str()}", revision: "1", make: || { count: 128.U32, bytes: n, choice: 45.U32 } })), test: attachments, show: Str.inspect }),
		Bench.workload({ name: "cell-Attachments", cases: sizes, setup: attachment_paths, run: Cells.dispatch, max_growth: Linear }),
		Bench.workload({ name: "cell-Reorder", cases: sizes, setup: |n| [6.U32, 1, n.to_u32_wrap() // 2, 1].concat(List.repeat(1, n)), run: Cells.dispatch, max_growth: Linear }),
		Bench.workload({ name: "cell-Insertion", cases: sizes, setup: |n| [5.U32, n.to_u32_wrap()].concat(List.repeat(1, n)), run: Cells.dispatch, max_growth: Linear }),
	]
}
