# Snippets only depend on notebook code, input keys and the selected
# template. Preview DOM, package fetching and CodeMirror stay in the host.
Snippets := [].{
	Entry : { id : Str, category : Str, content : Str }
	Search : { category : Str, words : List(Str), selected : Str, entries : List(Entry) }
	Matches : { ids : List(Str), selected : Str }

	search : Search -> Matches
	search = |query| {
		var $ids = []
		for item in query.entries {
			if (query.category == "all" or item.category == query.category) and query.words.all(|word| item.content.contains(word)) {
				$ids = $ids.append(item.id)
			}
		}
		{ ids: $ids, selected: if ($ids.contains(query.selected)) query.selected else ($ids.first() ?? "") }
	}

	# One-based button positions. Zero is the search field or an unhandled key.
	navigate : Str, U32, U32 -> U32
	navigate = |key, position, count| {
		if (count == 0) return 0
		match key {
			"ArrowDown" => position.min(count - 1) + 1
			"ArrowUp" => position.max(2) - 1
			"Home" => 1
			"End" => count
			_ => 0
		}
	}

	Dependency : { label : Str, alias : Str, repository : Str, url : Str, modules : List(Str) }
	Request : { preamble : Str, code : Str, keys : List(Str), parts : List(Str), deps : List(Dependency) }
	Recipe : { preamble : Str, source : Str, added : List(Str) }

	# Generate the first free name for each distinct template field. The
	# template is curated and fixed, while the notebook may contain many
	# colliding suffixes. Never rescan notebook text for a candidate.
	unique : Set(Str), Str -> Str
	unique = |used, base| {
		if (!used.contains(base)) return base
		var $suffix = 2.U64
		while $suffix <= used.len() + 2 {
			candidate = "${base}_${$suffix.to_str()}"
			if (!used.contains(candidate)) return candidate
			$suffix = $suffix + 1
		}
		crash "name space exhausted"
	}

	prepare : Request -> Try(Recipe, Str)
	prepare = |request| {
		initial = if (request.preamble == "") "app [main!] {}" else request.preamble
		header = tokens(initial)
		var $preamble = if (header.any(|t| t.value == "app")) initial else "app [main!] {}\n${initial}"
		# Stream notebook tokens into the name set. Only header edits need
		# an indexed list of token positions.
		var $used = scan(request.code, Set.empty(), reserve)
		for key in request.keys {
			$used = $used.insert(key)
		}
		for token in header {
			$used = reserve($used, token)
		}
		aliases = read_imports(initial)
		var $added = []
		var $names = Dict.empty()
		for dep in request.deps {
			record = package_record($preamble, dep.repository)?
			var $alias = record.alias
			if $alias == "" and dep.modules.any(|name| !aliases.contains(name)) {
				if (dep.url == "") return Err("${dep.label} is unavailable in this distribution.")
				$alias = unique($used, dep.alias)
				$used = $used.insert($alias)
				$preamble = insert_package($preamble, record, $alias, dep.url)
				$added = $added.append(dep.label)
			}
			for name in dep.modules {
				match aliases.get(name) {
					Ok(existing) if existing.owner == "" or existing.owner == $alias => {
						$names = $names.insert(name, existing.local)
					}
					_ => {
						if ($used.contains(name)) return Err("The name ${name} is already used. Rename it before inserting this snippet.")
						$used = $used.insert(name)
						$names = $names.insert(name, name)
						$preamble = "${$preamble.trim_end()}\nimport ${$alias}.${name}\n"
					}
				}
			}
		}
		# Literal segments alternate with variable, key and module names.
		var $out = []
		for (i, part) in request.parts.iter().with_index() {
			if i % 2 == 0 {
				$out = $out.append(part)
			} else {
				if !$names.contains(part) {
					name = unique($used, part)
					$used = $used.insert(name)
					$names = $names.insert(part, name)
				}
				$out = $out.append($names.get(part) ?? crash "missing snippet field")
			}
		}
		Ok({ preamble: $preamble, source: Str.join_with($out, ""), added: $added })
	}

	transform : U32, Str -> Str
	transform = |op, value| match op {
		50 => {
			query : Search
			query = Json.parse(value) ?? crash "invalid search request"
			Json.to_str(search(query))
		}
		51 => {
			picker : { key : Str, position : U32, count : U32 }
			picker = Json.parse(value) ?? crash "invalid navigation request"
			navigate(picker.key, picker.position, picker.count).to_str()
		}
		52 => {
			input : Request
			input = Json.parse(value) ?? return Json.to_str({ error: "Could not read snippet inputs." })
			match prepare(input) {
				Ok(recipe) => Json.to_str(recipe)
				Err(message) => Json.to_str({ error: message })
			}
		}
		_ => crash "unknown snippet query"
	}
}

Token : { value : Str, start : U64, end : U64 }

slice : List(U8), U64, U64 -> Str
slice = |bytes, start, end| Str.from_utf8_lossy(bytes.sublist({ start, len: end - start }))

unquote : Str -> Str
unquote = |value| {
	bytes = value.to_utf8()
	if (bytes.len() < 2) return ""
	slice(bytes, 1, bytes.len() - 1)
}

letter : U8 -> Bool
letter = |b| (b >= 'A' and b <= 'Z') or (b >= 'a' and b <= 'z') or b == '_'

reserve : Set(Str), Token -> Set(Str)
reserve = |used, token| {
	if (token.value.starts_with("\"")) return used.insert(unquote(token.value))
	if (!letter(token.value.to_utf8().first() ?? 0) or token.value.ends_with("!")) return used
	used.insert(token.value)
}

tokens : Str -> List(Token)
tokens = |value| scan(value, [], |out, token| out.append(token))

# Only the app record, aliases, existing identifiers and quoted widget keys
# matter. Escaped quotes, comments and braces in strings are never delimiters.
scan : Str, a, (a, Token -> a) -> a
scan = |value, initial, visit| {
	bytes = value.to_utf8()
	var $out = initial
	var $at = 0.U64
	while $at < bytes.len() {
		start = $at
		first = bytes.get($at) ?? crash "missing byte"
		$at = $at + 1
		if first == '#' {
			while $at < bytes.len() and (bytes.get($at) ?? 0) != 10 {
				$at = $at + 1
			}
		} else if first > 32 {
			if first == 34 {
				var $quoted = True
				while $quoted and $at < bytes.len() {
					b = bytes.get($at) ?? 0
					$at = $at + 1
					if b == 92 and $at < bytes.len() {
						$at = $at + 1
					}
					if b == 34 {
						$quoted = False
					}
				}
			} else if letter(first) {
				var $more = True
				while $more and $at < bytes.len() {
					b = bytes.get($at) ?? 0
					$more = letter(b) or (b >= '0' and b <= '9') or b == '!'
					if $more {
						$at = $at + 1
					}
				}
			}
			if first < 128 {
				$out = visit($out, { start, end: $at, value: slice(bytes, start, $at) })
			}
		}
	}
	$out
}

Import : { owner : Str, local : Str }

read_imports : Str -> Dict(Str, Import)
read_imports = |preamble| {
	var $aliases = Dict.empty()
	for line in preamble.split_on("\n") {
		if line.trim_start().starts_with("import") {
			(package_name, module_name, local_name) = match tokens(line).map(|t| t.value) {
				["import", name] => ("", name, name)
				["import", name, "as", local] => ("", name, local)
				["import", owner, ".", name] => (owner, name, name)
				["import", owner, ".", name, "as", local] => (owner, name, local)
				_ => ("", "", "")
			}
			if module_name != "" and !$aliases.contains(module_name) {
				$aliases = $aliases.insert(module_name, { owner: package_name, local: local_name })
			}
		}
	}
	$aliases
}

Record : { start : U64, end : U64, alias : Str }

package_record : Str, Str -> Try(Record, Str)
package_record = |preamble, repository| {
	var $app = False
	var $depth = 0.U64
	var $start = 0.U64
	var $alias = ""
	items = tokens(preamble)
	for (i, t) in items.iter().with_index() {
		if t.value == "app" {
			$app = True
		}
		if $app and t.value == "{" {
			if $depth == 0 {
				$start = t.end
			}
			$depth = $depth + 1
		} else if $depth > 0 and t.value == "}" {
			$depth = $depth - 1
			if ($depth == 0) return Ok({ start: $start, end: t.start, alias: $alias })
		} else if $depth == 1 and t.value == ":" and i > 0 and $alias == "" {
			before = items.get(i - 1) ?? crash "missing package key"
			after = items.get(i + 1) ?? return Err("Add a valid app header before inserting this snippet.")
			if after.value.starts_with("\"") and after.value.contains("github.com/${repository}/") {
				$alias = before.value
			}
		}
	}
	Err("Add a valid app header before inserting this snippet.")
}

insert_package : Str, Record, Str, Str -> Str
insert_package = |preamble, record, alias, url| {
	bytes = preamble.to_utf8()
	lead = slice(bytes, 0, record.start)
	body = slice(bytes, record.start, record.end)
	tail = slice(bytes, record.end, bytes.len())
	existing = if (body.trim() == "") "" else match body.split_first("\n") {
		Ok(line) if line.before.trim() == "" => "${line.after.trim_end()}\n"
		_ => "    ${body.trim()}\n"
	}
	"${lead}\n    ${alias}: \"${url}\",\n${existing}${tail}"
}
