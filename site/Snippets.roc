# Snippets only depend on notebook code, input keys and the selected
# template. Preview DOM, package fetching and CodeMirror stay in the host.
Snippets := [].{
	Template : {
		id : Str,
		category : Str,
		content : Str,
	}
	Search : {
		category : Str,
		words : List(Str),
		selected : Str,
		entries : List(Template),
	}
	Matches : { ids : List(Str), selected : Str }

	search : Search -> Matches
	search = |query| {
		var $ids = []
		for template in query.entries {
			if (query.category == "all" or template.category == query.category) and query.words.all(|word| template.content.contains(word)) {
				$ids = $ids.append(template.id)
			}
		}
		{ ids: $ids, selected: if ($ids.contains(query.selected)) query.selected else ($ids.first() ?? "") }
	}

	# One-based button positions. Zero is the search field or an unhandled key.
	Navigation : {
		key : Str,
		position : U32,
		count : U32,
	}
	navigate : Navigation -> U32
	navigate = |{ key, position, count }| {
		if (count == 0) return 0
		match key {
			"ArrowDown" => position.min(count - 1) + 1
			"ArrowUp" => position.max(2) - 1
			"Home" => 1
			"End" => count
			_ => 0
		}
	}

	Dependency : {
		label : Str,
		alias : Str,
		repository : Str,
		url : Str,
		modules : List(Str),
	}
	Request : {
		preamble : Str,
		code : Str,
		keys : List(Str),
		parts : List(Str),
		deps : List(Dependency),
	}
	Recipe : {
		preamble : Str,
		source : Str,
		added : List(Str),
	}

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

	Failure : [InvalidHeader, Unavailable(Str), NameTaken(Str)]

	prepare : Request -> Try(Recipe, Failure)
	prepare = |request| {
		initial = if (request.preamble == "") "app [main!] {}" else request.preamble
		header = tokens(initial)
		var $preamble = if (header.any(|t| t.value == "app")) initial else "app [main!] {}\n${initial}"
		# Stream notebook tokens into the name set. Only header edits need
		# an indexed list of token positions.
		var $used = scan(request.code, { initial: Set.empty(), visit: reserve })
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
			record = package_record({ preamble: $preamble, repository: dep.repository })?
			var $alias = record.alias
			if $alias == "" and dep.modules.any(|name| !aliases.contains(name)) {
				if (dep.url == "") return Err(Unavailable(dep.label))
				$alias = unique($used, dep.alias)
				$used = $used.insert($alias)
				$preamble = insert_package(
					$preamble,
					{
						record,
						alias: $alias,
						url: dep.url,
					},
				)
				$added = $added.append(dep.label)
			}
			for name in dep.modules {
				match aliases.get(name) {
					Ok(existing) if existing.owner == "" or existing.owner == $alias => {
						$names = $names.insert(name, existing.local)
					}
					_ => {
						if ($used.contains(name)) return Err(NameTaken(name))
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
		Ok({
			preamble: $preamble,
			source: Str.join_with($out, ""),
			added: $added,
		})
	}

	transform : U32, Str -> Str
	transform = |op, value| match op {
		50 => {
			query : Search
			query = Json.parse(value) ?? crash "invalid search request"
			Json.to_str(search(query))
		}
		51 => {
			picker : Navigation
			picker = Json.parse(value) ?? crash "invalid navigation request"
			navigate(picker).to_str()
		}
		52 => {
			input : Request
			input = Json.parse(value) ?? return Json.to_str({ error: "Could not read snippet inputs." })
			match prepare(input) {
				Ok(recipe) => Json.to_str(recipe)
				Err(failure) => {
					message = match failure {
						InvalidHeader => "Add a valid app header before inserting this snippet."
						Unavailable(label) => "${label} is unavailable in this distribution."
						NameTaken(name) => "The name ${name} is already used. Rename it before inserting this snippet."
					}
					Json.to_str({ error: message })
				}
			}
		}
		_ => crash "unknown snippet query"
	}
}

Token : {
	value : Str,
	start : U64,
	end : U64,
}

slice : List(U8), { start : U64, end : U64 } -> Str
slice = |bytes, { start, end }| Str.from_utf8(bytes.sublist({ start, len: end - start })) ?? crash "Snippets.slice: token split a UTF-8 scalar"

unquote : Str -> Str
unquote = |value| {
	bytes = value.to_utf8()
	if (bytes.len() < 2 or !value.ends_with("\"")) return ""
	slice(bytes, { start: 1, end: bytes.len() - 1 })
}

is_identifier_start : U8 -> Bool
is_identifier_start = |b| (b >= 'A' and b <= 'Z') or (b >= 'a' and b <= 'z') or b == '_'

reserve : Set(Str), Token -> Set(Str)
reserve = |used, token| {
	if (token.value.starts_with("\"")) return used.insert(unquote(token.value))
	first = token.value.to_utf8().first() ?? return used
	if (!is_identifier_start(first) or token.value.ends_with("!")) return used
	used.insert(token.value)
}

tokens : Str -> List(Token)
tokens = |value| scan(value, { initial: [], visit: |out, token| out.append(token) })

# Only the app record, aliases, existing identifiers and quoted widget keys
# matter. Escaped quotes, comments and braces in strings are never delimiters.
scan : Str, { initial : a, visit : (a, Token -> a) } -> a
scan = |value, { initial, visit }| {
	bytes = value.to_utf8()
	var $out = initial
	var $at = 0.U64
	while $at < bytes.len() {
		start = $at
		first = bytes.get($at) ?? crash "missing byte"
		$at = $at + 1
		if first == '#' {
			while $at < bytes.len() and (bytes.get($at) ?? crash "Snippets.scan: offset outside source") != '\n' {
				$at = $at + 1
			}
		} else if first > 32 {
			if first == '"' {
				var $quoted = True
				while $quoted and $at < bytes.len() {
					b = bytes.get($at) ?? crash "Snippets.scan: offset outside source"
					$at = $at + 1
					if b == '\\' and $at < bytes.len() {
						$at = $at + 1
					}
					if b == '"' {
						$quoted = False
					}
				}
			} else if is_identifier_start(first) {
				var $more = True
				while $more and $at < bytes.len() {
					b = bytes.get($at) ?? crash "Snippets.scan: offset outside source"
					$more = is_identifier_start(b) or (b >= '0' and b <= '9') or b == '!'
					if $more {
						$at = $at + 1
					}
				}
			}
			if first < 128 {
				$out = visit($out, { start, end: $at, value: slice(bytes, { start, end: $at }) })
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

PackageRecord : {
	start : U64,
	end : U64,
	alias : Str,
}

package_record : { preamble : Str, repository : Str } -> Try(PackageRecord, [InvalidHeader])
package_record = |{ preamble, repository }| {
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
			after = items.get(i + 1) ?? return Err(InvalidHeader)
			if after.value.starts_with("\"") and after.value.contains("github.com/${repository}/") {
				$alias = before.value
			}
		}
	}
	Err(InvalidHeader)
}

insert_package : Str,
{
	record : PackageRecord,
	alias : Str,
	url : Str,
} -> Str
insert_package = |preamble, { record, alias, url }| {
	bytes = preamble.to_utf8()
	lead = slice(bytes, { start: 0, end: record.start })
	body = slice(bytes, { start: record.start, end: record.end })
	tail = slice(bytes, { start: record.end, end: bytes.len() })
	existing = if (body.trim() == "") "" else match body.split_first("\n") {
		Ok(line) if line.before.trim() == "" => "${line.after.trim_end()}\n"
		_ => "    ${body.trim()}\n"
	}
	"${lead}\n    ${alias}: \"${url}\",\n${existing}${tail}"
}

## A broken app header keeps its own failure even if the package is unavailable.
expect package_record({ preamble: "app [main!] {", repository: "owner/repo" }) == Err(InvalidHeader)

## An unavailable dependency produces an error object with the package name.
expect {
	request : Snippets.Request
	request = {
		preamble: "",
		code: "",
		keys: [],
		parts: [],
		deps: [
			{
				label: "Display",
				alias: "display",
				repository: "owner/repo",
				url: "",
				modules: ["Display"],
			},
		],
	}
	Snippets.transform(52, Json.to_str(request)) == Json.to_str({ error: "Display is unavailable in this distribution." })
}

## An unfinished string with a multibyte scalar does not reserve a partial key.
expect {
	recipe = Snippets.prepare({
		preamble: "",
		code: "\"cat猫",
		keys: [],
		parts: ["", "cat"],
		deps: [],
	})?
	recipe.source == "cat"
}
