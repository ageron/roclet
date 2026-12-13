import star.Fuzz
import star.Bench
import Cells
import Document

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

	## Feed the opaque state back exactly as the browser does. The first two
	## words are the snapshot and timer effects, the next three a save stamp.
	initial_draft : List(U32)
	initial_draft = Cells.dispatch([24, 0, 0, 1, 0, 0, 0, 0])

	send : List(U32), List(U32) -> List(U32)
	send = |previous, event| match previous {
		[_, _, .. as token] => Cells.dispatch([24].concat(token).concat(event))
		_ => crash "missing draft state"
	}

	stamp : List(U32) -> List(U32)
	stamp = |turn| match turn {
		[_, _, generation, revision, save, ..] => [generation, revision, save]
		_ => crash "missing draft receipt"
	}

	## Exercise edits, composition, slider changes and undo/redo in one trace.
	history : List(U8) -> Fuzz.Outcome
	history = |events| {
		if (events.len() > 256) return Fuzz.reject
		var $turn = initial_draft
		var $past = 0.U32
		var $future = 0.U32
		var $group = 0.U32
		for raw in events {
			action = raw.to_u32() % 7
			if action < 2 {
				$turn = send($turn, [2, action, 0, 0, 0, 0])
				plan = $turn.take_first(2)
				if action == 0 and $past != 0 {
					if (plan != [3, 2]) crash "undo refused"
					$past = $past - 1
					$future = $future + 1
					$group = 0
				} else if action == 1 and $future != 0 {
					if (plan != [4, 2]) crash "redo refused"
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
				$turn = send($turn, [1, Cells.flag(group != 0), Cells.flag(same), if (action == 6) 801 else 800, Cells.flag(action == 4), Cells.flag(action == 5), 1, 0])
				plan = $turn.take_first(2)
				timer = if (action == 4) 1 else if (action == 5) 3 else 2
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

	## Captured from a real Evaluate turn, before another event can mutate
	## the notebook. The worker returns the original receipt on completion.
	response : List(U32) -> List(U32)
	response = |turn| {
		[25, turn.get(13) ?? crash "missing request token", turn.get(14) ?? crash "missing epoch", turn.get(2) ?? crash "missing generation", turn.get(3) ?? crash "missing revision", turn.get(16) ?? crash "missing request kind"]
	}

	replies : List(U8) -> Fuzz.Outcome
	replies = |events| {
		if (events.len() > 256) return Fuzz.reject
		# Issue a rapid slider drag, one request per value. Deliver the
		# callbacks out of order, including late completions after a manual
		# run, a text edit, a document switch, Stop or a new inspection.
		var $turn = send(initial_draft, [20, 1])
		var $receipts = [response($turn)]
		for _ in (0.U64).until(7) {
			edit = send($turn, [1, 1, 1, 0, 0, 1, 0, 0])
			$turn = send(edit, [20, 1])
			$receipts = $receipts.append(response($turn))
		}
		var $newest = 0.U32
		var $revoked = False
		for raw in events {
			index = raw.to_u32() % 13
			if index >= 8 {
				event = match index {
					8 => [1, 1, 0, 0, 0, 0, 1, 0]
					9 => [0, 8, 1, 0, 0, 0]
					10 => [20, 0]
					11 => [27]
					_ => [21]
				}
				$turn = send($turn, event)
				$revoked = True
				if ($turn.get(18) != Ok(0)) crash "stale preview retained"
			} else {
				reply = $receipts.get(index.to_u64()) ?? crash "unknown revision"
				revision = index + 1
				$turn = send($turn, reply)
				expected = if ($revoked or $newest >= revision) 0 else if (revision == 8) 16 else 15
				if ($turn.first() != Ok(expected)) crash "evaluation publication order"
				if expected != 0 {
					$newest = revision
				}
				token = reply.get(1) ?? crash "missing callback token"
				$turn = send($turn, [23, token])
				if (!$revoked and $newest < 8 and $turn.get(15) != Ok(1)) crash "older callback cleared current activity"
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
		var $turn = initial_draft
		var $pending = False
		var $editing = False
		var $auto = False
		for raw in events {
			code = raw.to_u32()
			event = code % 7
			if event == 0 or event == 1 {
				$editing = True
				$turn = send($turn, [1, 0, 0, 0, 0, event, 1, 0])
				if ($turn.get(1) != Ok(2 + event)) crash "edit failed to arm clock"
				$pending = True
			} else if event == 2 or event == 3 {
				$auto = event == 2
				$turn = send($turn, [16, Cells.flag($auto)])
				if ($turn.get(1) != Ok(if ($auto) 2 else 1)) crash "wrong auto timer"
				$pending = $auto
			} else if event == 4 or event == 5 {
				flush = event == 4
				run = flush and $editing and $pending
				$turn = send($turn, [15, Cells.flag(flush)])
				if ($turn.get(1) != Ok(if (!run) 0 else if ($auto) 4 else 5)) crash "wrong blur action"
				if run {
					$pending = False
				}
				$editing = False
			} else if $pending {
				$turn = send($turn, [17])
				if ($turn.get(1) != Ok(if ($auto) 4 else 5)) crash "wrong timer action"
				$pending = False
			}
			a = code % 2
			b = (code // 2) % 2
			c = (code // 4) % 2
			d = (code // 8) % 2
			e = (code // 16) % 2
			CellsSpec.command([16, a, b, c, d, e], [a * b, if (a + c == 0) 1 else 0, a * d, e])
			if ($turn.get(9) != Ok(Cells.flag($editing)) or $turn.get(23) != Ok(Cells.flag($pending))) crash "timer state differs"
			downloaded = send(initial_draft, [7, a, b, c])
			if (downloaded.get(10) != Ok(Cells.flag(a == 1 or b + c == 0))) crash "incomplete download accepted"
		}
		deferred = Cells.dispatch([24, 1, 0, events.len().to_u32_wrap() + 1, 1, 0, 0, 0])
		held = send(deferred, [14, 1])
		if (held.get(1) != Ok(1) or send(held, [17]).get(1) != Ok(0)) crash "scheduled during startup"
		resumed = send(held, [19])
		if (resumed.get(1) != Ok(2) or send(resumed, [17]).get(1) != Ok(4)) crash "resume failed to arm auto-run"
		CellsSpec.command([19, 1, 0, 2, 0, 1, 0, 8], "Current · 2 results · 8 ms · 1 test passed".to_utf8().map(|b| b.to_u32()))
		CellsSpec.command([19, 1, 0, 1, 0, 2, 1, 15], "Needs attention · 1 failed test · 1 result".to_utf8().map(|b| b.to_u32()))
		CellsSpec.command([19, 1, 1, 0, 0, 0, 0, 0], "Ready · run to evaluate".to_utf8().map(|b| b.to_u32()))
		Fuzz.keep
	}

	## A pending switch owns a receipt. Other actions may supersede it
	## even when neither the document id nor the revision changes.
	transitions : List(U8) -> Fuzz.Outcome
	transitions = |events| {
		if (events.len() > 256) return Fuzz.reject
		var $turn = send(initial_draft, [5])
		var $receipt = stamp($turn)
		var $current = True
		var $saved = False
		var $copy = False
		for raw in events {
			event = raw.to_u32() % 11
			if event == 0 or event == 1 {
				$turn = send($turn, [5])
				$current = event == 0
				if $current {
					$receipt = stamp($turn)
				}
				$saved = False
			} else if event == 2 or event == 3 {
				success = event == 2
				$turn = send($turn, [6].concat($receipt).append(Cells.flag(success)))
				if ($turn.first() != Ok(if (!$current) 0 else if (success) 5 else 6)) crash "wrong save settlement"
				if $current {
					$saved = success
				}
			} else if event < 7 {
				# Source-only with modules, ordinary source or complete bundle.
				$turn = send($turn, [7, Cells.flag(event == 6), 0, Cells.flag(event != 5)])
				$copy = $copy or event != 4
			} else {
				$turn = match event {
					7 => send($turn, [0, 1, 0, 0, 0, 0])
					8 => send($turn, [1, 0, 0, 0, 0, 0, 0, 0])
					_ => {
						auto = Cells.flag(event == 9)
						preference = send($turn, [16, auto])
						target = if ($turn.get(8) == Ok(0)) 1 else 0
						converted = send(preference, [13, 1, target])
						if (converted.get(5) != Ok(auto) or converted.get(1) != Ok(1 + auto)) crash "conversion restored a stale preference"
						converted
					}
				}
				$current = False
				$saved = False
				$copy = False
			}
			decision = send($turn, [8].concat($receipt))
			expected = if (!$current) 0 else if ($saved or $copy) 7 else 8
			if (decision.first() != Ok(expected)) crash "a switch used the wrong save or download"
		}
		example = Cells.dispatch([24, 0, 0, events.len().to_u32_wrap() + 1, 0, 0, 0, 0])
		preparing = send(example, [21])
		waiting = send(preparing, [16, 1])
		if (waiting.get(1) != Ok(1)) crash "preempted the converter"
		token = waiting.get(13) ?? crash "missing inspection token"
		stale = send(waiting, [23, 0])
		if (stale.get(1) != Ok(0) or send(stale, [17]).get(1) != Ok(0)) crash "stale completion started auto-run"
		armed = send(stale, [23, token])
		if (armed.get(1) != Ok(2) or send(armed, [17]).get(1) != Ok(4)) crash "lost pending auto-run"
		cancelled = send(waiting, [16, 0])
		if (send(cancelled, [23, token]).get(1) != Ok(0)) crash "restarted cancelled auto-run"
		mode = send(example, [10, 1])
		if (mode.first() != Ok(10)) crash "lost source render"
		shown = send(mode, [11, 1])
		if (send(shown, [10, 0]).first() != Ok(11)) crash "lost cell parse"
		if (send(example, [12, 1]).first() != Ok(13)) crash "lost conversion"
		markdown = send(example, [13, 1, 1])
		if (send(markdown, [12, 0]).first() != Ok(12)) crash "lost cached format"
		source = send(markdown, [11, 1])
		if (send(source, [12, 0]).first() != Ok(17)) crash "stale cached source escaped"
		exact = send(send(example, [11, 1]), [13, 1, 1])
		if (send(exact, [12, 0]).first() != Ok(12)) crash "lost exact cached source"
		Fuzz.keep
	}

	trace : U64 -> List(U32)
	trace = |n| {
		var $turn = initial_draft
		for _ in (0.U64).until(n) {
			changed = send($turn, [1, 0, 0, 0, 0, 0, 1, 0])
			saving = send(changed, [5])
			undo = send(saving, [2, 0, 0, 0, 0, 0])
			$turn = send(undo, [6].concat(stamp(saving)).append(1))
		}
		$turn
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

	## Send real write envelopes through the same entry point as CodeMirror.
	## The oracle independently checks the output slots and effect counts.
	write : List(U32), U32, U32, List(U32) -> List(U32)
	write = |turn, seq, op, words| {
		gen = turn.get(2) ?? crash "generation"
		base = turn.get(3) ?? crash "revision"
		Document.dispatch([seq - 1, gen, base, seq, op, 0, 1, 0, 0, 0, 1].concat(turn.drop_first(2)).concat(words))
	}

	transactions : U8 -> Fuzz.Outcome
	transactions = |order| {
		six = write(initial_draft, 1, 4, [])
		if (six.drop_first(28) != [8] or six.take_first(6) != [1, 1, 0, 2, 1, 3]) crash "wrong slider mutation"
		start = six.drop_first(4).take_first(24)
		duplicate = Document.dispatch([1, 1, 1, 1, 4, 0, 1, 0, 0, 0, 1].concat(start.drop_first(2)))
		if (duplicate != [2, 1, 2]) crash "lost acknowledgement duplicated edit"
		pending = send(start, [5])
		running = send(pending, [20, 1])
		seven = write(running, 2, 4, [])
		second = seven.drop_first(4).take_first(24)
		late = send(second, [6].concat(stamp(pending)).append(1))
		if (late.get(0) != Ok(0) or late.get(12) != Ok(0)) crash "late save cleaned a newer revision"
		saving = send(late, [5])
		active = send(saving, [20, 1])
		early = order % 2 == 0
		first = send(active, response(if (early) running else active))
		last = send(first, response(if (early) active else running))
		if ((if (early) last else first).get(0) != Ok(16)) crash "current result lost"
		if ((if (early) first else last).get(0) == Ok(16)) crash "late result published"
		current = send(last, [6].concat(stamp(saving)).append(1))
		if (current.get(0) != Ok(5)) crash "current save lost"
		undo = send(current, [2, 0, 0, 0, 0, 0])
		if (undo.get(0) != Ok(3)) crash "missing inverse"
		# Replace one code unit. Reverse selection refers to the new text.
		width = order.to_u32() + 1
		valid = [3.U32, 2 + width, 1, 0, 1, 2, width, 1, 2 + width, 0]
		cell = write(undo, 3, 1, valid)
		if (cell.drop_first(28) != [1, 0, 2, 3]) crash "cell and selection must commit together"
		if (write(undo, 3, 1, [1, 2, 1, 0, 0, 2, 3, 1, 0, 0]) != [0]) crash "bad range accepted"
		if (write(undo, 3, 1, [0, 4194305, 1, 0, 0, 0, 4194305, 1, 0, 0]) != [0]) crash "oversized paste accepted"
		module_change = write(active, 3, 9, [])
		if (module_change.drop_first(28) != [11]) crash "missing module change"
		stale = send(module_change.drop_first(4).take_first(24), response(active))
		if (stale.get(0) != Ok(0)) crash "unchanged text reused a stale module"
		Fuzz.keep
	}

	## A native Roc notebook keeps the payload in the journal. In Wasm the
	## same operation stores a handle to an immutable record and editor tree.
	Version : {
		text : Str,
		units : U32,
		selection : List(U32),
		width : U32,
		module_source : Str,
	}

	replay : List(U8) -> Fuzz.Outcome
	replay = |events| {
		if (events.len() > 96) return Fuzz.reject
		var $live = { text: "A\r\n🙂B", units: 5.U32, selection: [4.U32, 2], width: 5.U32, module_source: "width = 5" }
		empty : Document.History(Version)
		empty = { past: [], future: [] }
		var $journal = empty
		# An independent linear tape truncates at the cursor on a new edit.
		var $tape = [$live]
		var $cursor = 0.U64
		var $turn = initial_draft
		var $sequence = 0.U32
		var $writes = 0.U32
		for event in events {
			choice = event % 5
			before = $live
			same_input = choice == 0 and event.to_u32() == before.width
			back = choice == 3
			possible = if (back) $cursor != 0 else $cursor + 1 < $tape.len()
			if choice < 3 and !same_input {
				# Rendered offsets count CRLF once and the emoji twice.
				n = before.units
				incoming = { ..before, width: event.to_u32(), text: before.text.concat("é"), units: n + 1, selection: [n + 1, n], module_source: "width = ${event.to_str()}" }
				(op, batch, expected) = match choice {
					0 => (4.U32, [], { ..before, width: incoming.width })
					1 => (1, [n, n + 1, 1, 0, n, n, 1, 1, n + 1, n], { ..before, text: incoming.text, units: n + 1, selection: incoming.selection })
					_ => (9, [], { ..before, module_source: incoming.module_source })
				}
				$sequence = $sequence + 1
				receipt = write($turn, $sequence, op, batch)
				if (receipt.take_first(2) != [1, $sequence]) crash "write was not acknowledged"
				$turn = receipt.drop_first(4).take_first(24)
				if ($turn.first() != Ok(1)) crash "lost checkpoint"
				$live = match receipt.drop_first(28) {
					[1, 0, 2, 3] => { ..before, text: incoming.text, units: incoming.units, selection: incoming.selection }
					[8] => { ..before, width: incoming.width }
					[11] => { ..before, module_source: incoming.module_source }
					_ => crash "unknown field in receipt"
				}
				(updated, _) = Document.move($journal, Remember(before))
				$journal = updated
				$tape = $tape.take_first($cursor + 1).append(expected)
				$cursor = $cursor + 1
			} else if choice >= 3 and !possible {
				$turn = send($turn, [2, Cells.flag(!back), 0, 0, 0, 0])
				if ($turn.first() != Ok(0)) crash "crossed history boundary"
			} else if choice >= 3 {
				$turn = send($turn, [2, Cells.flag(!back), 0, 0, 0, 0])
				movement = match $turn.first() {
					Ok(3) => Back(before)
					Ok(4) => Forward(before)
					_ => crash "lost history effect"
				}
				(updated, restore) = Document.move($journal, movement)
				$journal = updated
				$live = match restore {
					Stay => crash "lost history entry"
					Restore(version) => version
				}
				$cursor = if (back) $cursor - 1 else $cursor + 1
			}
			if !same_input and (choice < 3 or possible) {
				$writes = $writes + 1
				if ($turn.get(3) != Ok($writes + 1) or $turn.get(12) != Ok(0)) crash "wrong revision or dirty state"
				if ($tape.get($cursor) != Ok($live)) crash "wrong text, selection, input or project restored"
				if ($journal.past.len() != $cursor or $journal.future.len() + 1 + $cursor != $tape.len()) crash "wrong command availability"
				if ($turn.get(11) != Ok($cursor.to_u32_wrap()) or $turn.get(20) != Ok($journal.future.len().to_u32_wrap())) crash "history counters diverged"
				saving = send($turn, [5])
				$turn = send(saving, [6].concat(stamp(saving)).append(1))
				if ($turn.first() != Ok(5) or $turn.get(12) != Ok(1)) crash "delivery was not durably acknowledged"
			}
		}
		Fuzz.keep
	}

	typing : U64 -> List(U32)
	typing = |n| {
		var $turn = initial_draft
		for step in (0.U64).until(n) {
			at = step.to_u32_wrap()
			next = write($turn, at + 1, 1, [at, at + 1, 1, 0, at, at, 1, 1, at + 1, at + 1])
			$turn = next.drop_first(4).take_first(24)
		}
		$turn
	}

	sizes : List(U64)
	sizes = [256, 512, 1024, 2048, 4096]

	suite = [
		Fuzz.target_with({ name: "document-history", generator: Fuzz.list(Fuzz.u8, 96), examples: [Fuzz.example({ name: "module-slider-undo-redo", revision: "1", make: || [2.U8, 5, 10, 1, 3, 3, 4, 1, 4] })], test: replay, show: Str.inspect }),
		Fuzz.target_with({ name: "document-writes", generator: Fuzz.u8, examples: [Fuzz.example({ name: "older-first", revision: "1", make: || 0.U8 }), Fuzz.example({ name: "newer-first", revision: "1", make: || 1.U8 })], test: transactions, show: Str.inspect }),
		Bench.workload({ name: "document-Typing", cases: sizes, setup: |n| n, run: typing, max_growth: Linear }),
		Fuzz.target_with({
			name: "notebook-transitions",
			generator: Fuzz.list(Fuzz.u8, 80),
			examples: [
				Fuzz.example({ name: "stale-save", revision: "1", make: || [8.U8, 1, 2, 0, 3, 4, 6] }),
				Fuzz.example({ name: "same-revision", revision: "1", make: || [1.U8, 2, 7, 0, 2, 7, 2, 9, 10] }),
				Fuzz.example({ name: "module-recovery", revision: "1", make: || [4.U8, 3, 6, 8, 0, 3] }),
			],
			test: transitions,
			show: Str.inspect,
		}),
		Bench.workload({ name: "notebook-Trace", cases: sizes, setup: |n| n, run: trace, max_growth: Linear }),
		Fuzz.target_with({ name: "cell-selection", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "extend-reverse-all", revision: "1", make: || [24.U8, 6, 6, 13, 253, 3, 2] })], test: selection, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-history", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "type-compose-undo", revision: "1", make: || [0.U8, 3, 4, 3, 6, 5, 5, 0, 0, 1, 2, 1] })], test: history, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-structure", generator: { slots: Fuzz.list(Fuzz.u8, 80), seed: Fuzz.u32 }.Fuzz, examples: [Fuzz.example({ name: "move-over-generated", revision: "1", make: || { slots: [1.U8, 0, 2, 1, 0, 2, 0, 1], seed: 18.U32 } })], test: structure, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-clipboard", generator: { count: Fuzz.u32_in(0, 510), bytes: Fuzz.u32_in(0, 270000), kind: Fuzz.u32_in(0, 3) }.Fuzz, examples: [499.U32, 500, 501].map(|n| Fuzz.example({ name: "limit-${n.to_str()}", revision: "1", make: || { count: n, bytes: 262144.U32 + n - 500, kind: 1.U32 } })), test: clipboard, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-replies", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "latest-first", revision: "2", make: || [1.U8, 0, 5, 7, 6, 7, 9, 3] })], test: replies, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-lifecycle", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "timer-and-save", revision: "1", make: || [0.U8, 4, 2, 6, 1, 5, 6, 3, 7, 15, 31, 17] })], test: lifecycle, show: Str.inspect }),
		Fuzz.target_with({ name: "cell-attachments", generator: { count: Fuzz.u32_in(0, 128), bytes: Fuzz.u32, choice: Fuzz.u32 }.Fuzz, examples: [0.U32, 16777216, 16777217, 4294967295].map(|n| Fuzz.example({ name: "bytes-${n.to_str()}", revision: "1", make: || { count: 128.U32, bytes: n, choice: 45.U32 } })), test: attachments, show: Str.inspect }),
		Bench.workload({ name: "cell-Attachments", cases: sizes, setup: attachment_paths, run: Cells.dispatch, max_growth: Linear }),
		Bench.workload({ name: "cell-Reorder", cases: sizes, setup: |n| [6.U32, 1, n.to_u32_wrap() // 2, 1].concat(List.repeat(1, n)), run: Cells.dispatch, max_growth: Linear }),
		Bench.workload({ name: "cell-Insertion", cases: sizes, setup: |n| [5.U32, n.to_u32_wrap()].concat(List.repeat(1, n)), run: Cells.dispatch, max_growth: Linear }),
	]
}
