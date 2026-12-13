## Files in a draft and in undo history. The host interns path components
## and owns the immutable blobs. Neither file contents nor hashes enter Roc.
Attachments := [].{
	max_files : U32
	max_files = 128
	max_bytes : U32
	max_bytes = 16 * 1024 * 1024
	bundle_bytes : U32
	bundle_bytes = 40 * 1024 * 1024
	history_bytes : U32
	history_bytes = 64 * 1024 * 1024

	## Paths arrive as sequences of positive component IDs, terminated by
	## zero. Project files come first. A node can have many children or
	## be a file, but an attachment cannot occupy a file or its descendants.
	Conflict : [Valid, Duplicate(U32), Overlap(U32)]
	Node : [Fresh, Directory, File]
	paths : U32, List(U32) -> Conflict
	paths = |sources, parts| {
		var $edges = Dict.with_capacity(parts.len())
		var $nodes = [Directory]
		var $node = 0.U64
		var $index = 0.U32
		for part in parts {
			state = $nodes.get($node) ?? crash "invalid attachment path node"
			if part == 0 {
				if $index >= sources {
					if (state == File) return Duplicate($index - sources)
					if (state == Directory) return Overlap($index - sources)
				}
				$nodes = $nodes.set($node, File) ?? crash "missing terminal"
				$index = $index + 1
				$node = 0
			} else {
				if (state == File and $index >= sources) return Overlap($index - sources)
				if state == Fresh {
					$nodes = $nodes.set($node, Directory) ?? crash "missing parent"
				}
				key = ($node, part)
				match $edges.get(key) {
					Ok(next) => {
						$node = next
					}
					Err(_) => {
						$node = $nodes.len()
						$edges = $edges.insert(key, $node)
						$nodes = $nodes.append(Fresh)
					}
				}
			}
		}
		Valid
	}

	## The browser caps oversized values before narrowing to U32. Sum in U64
	## so even the first invalid entry after a full notebook cannot wrap.
	metadata : List(U32) -> [Valid, Malformed, Oversized]
	metadata = |fields| {
		var $total = 0.U64
		for i in (0.U64).until(fields.len() // 3) {
			base = i * 3
			size = fields.get(base) ?? crash "missing size"
			mime = fields.get(base + 1) ?? crash "missing MIME length"
			shape = fields.get(base + 2) ?? crash "missing shape"
			if (mime > 256 or shape != 1) return Malformed
			$total = $total + size.to_u64()
			if ($total > Attachments.max_bytes.to_u64()) return Oversized
		}
		Valid
	}

	## Costs are the bytes newly retained by each revision, newest first.
	## The current draft is always kept, even when over the history budget.
	drop_history : {
		limit : U32,
		current : U32,
		costs : List(U32),
	} -> U32
	drop_history = |{ limit, current, costs }| {
		var $bytes = current.to_u64()
		for i in (0.U64).until(costs.len()) {
			size = costs.get(i) ?? crash "missing undo cost"
			$bytes = $bytes + size.to_u64()
			if ($bytes > limit.to_u64()) return (costs.len() - i).to_u32_wrap()
		}
		0
	}
}
