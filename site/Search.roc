import Cells

## The browser supplies Unicode-aware ECMAScript match and capture offsets.
## No prefix, suffix or capture is copied before the entire plan is accepted.
Search := [].{
	max_hits : U32
	max_hits = 10000

	# A KMP failure table keeps literal search linear on overlapping prefixes.
	# Inputs use UTF-16 units with a sentinel above 0xffff between cells.
	literal : List(U32), List(U32) -> List(U32)
	literal = |query, source| {
		size = query.len()
		if (size == 0) return []
		var $table = List.with_capacity(size).append(0.U64)
		var $length = 0.U64
		for unit in query.drop_first(1) {
			while $length > 0 and query.get($length) != Ok(unit) {
				$length = $table.get($length - 1) ?? crash "failure table"
			}
			if query.get($length) == Ok(unit) {
				$length = $length + 1
			}
			$table = $table.append($length)
		}
		var $at = 0.U64
		var $matched = 0.U64
		var $hits = []
		for unit in source {
			$at = $at + 1
			while $matched > 0 and query.get($matched) != Ok(unit) {
				$matched = $table.get($matched - 1) ?? crash "prefix"
			}
			if query.get($matched) == Ok(unit) {
				$matched = $matched + 1
			}
			if $matched == size {
				$hits = $hits.append(($at - size).to_u32_wrap())
				if ($hits.len() > max_hits.to_u64()) return $hits
				$matched = 0
			}
		}
		$hits
	}

	# Each hit supplies its removed byte length, count, then ranges tagged
	# 0 for source and 1 for replacement. Byte lengths come from indexed
	# UTF-16 boundaries. Sum in U64, including untouched bytes exactly once.
	plan : U32, List(U32) -> List(U32)
	plan = |bytes, ranges| {
		var $kept = bytes.to_u64()
		var $added = 0.U64
		var $at = 0.U64
		var $hits = 0.U32
		var $out = [1.U32]
		while $at < ranges.len() {
			removed = ranges.get($at) ?? return []
			count = ranges.get($at + 1) ?? return []
			if ($hits == max_hits or removed.to_u64() > $kept) return []
			$hits = $hits + 1
			$kept = $kept - removed.to_u64()
			before = $added
			$out = $out.append(count)
			$at = $at + 2
			for _ in (0.U64).until(count.to_u64()) {
				tag = ranges.get($at) ?? return []
				from = ranges.get($at + 1) ?? return []
				to = ranges.get($at + 2) ?? return []
				size = ranges.get($at + 3) ?? return []
				if (tag > 1 or from > to or to - from > size) return []
				$added = $added + size.to_u64()
				if ($added > Cells.max_bytes.to_u64()) return []
				$out = $out.append(tag).append(from).append(to)
				$at = $at + 4
			}
			single = bytes.to_u64() - removed.to_u64() + ($added - before)
			$out = $out.append(if (single <= Cells.max_bytes.to_u64()) 1 else 0)
		}
		if ($kept + $added > Cells.max_bytes.to_u64()) [] else $out
	}

	dispatch : List(U32) -> List(U32)
	dispatch = |args| match args {
		[0] => [max_hits, Cells.max_bytes]
		[1, n, i, backwards] if i < n and n <= max_hits => [(i + (if (backwards == 1) n - 1 else 1)) % n]
		[2, size, .. as text] if size.to_u64() <= text.len() => literal(text.take_first(size.to_u64()), text.drop_first(size.to_u64()))
		[3, bytes, .. as ranges] => plan(bytes, ranges)
		_ => []
	}
}

expect Search.literal([1, 1, 2], [1, 1, 1, 2, 1, 1, 2]) == [1, 4]
expect Search.dispatch([1, 3, 0, 1]) == [2]
expect Search.plan(4, [1, 1, 0, 0, 2, 4]) == [1, 1, 0, 0, 2, 1]
expect Search.plan(262144, [1, 1, 0, 0, 2, 4]) == []
expect Search.plan(0, [1, 0]) == []
