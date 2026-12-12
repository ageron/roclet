import Routes

## File, widget, and Gist rules shared by the editor and imported drafts.
Files :: [].{
	is_project_path : Str -> Bool
	is_project_path = |path| {
		if (path == "Main.roc" or path == "main.roc" or path.is_empty()) return False
		for b in path.to_utf8() {
			if (b < 32 or b == 127 or b == '\\' or b == ':') return False
		}
		path.split_on("/").all(|part| part != "" and part != "." and part != "..")
	}

	is_widget_key : Str -> Bool
	is_widget_key = |key| {
		bytes = key.to_utf8()
		if (bytes.len() > 64) return False
		first = bytes.first() ?? return False
		if (!is_letter(first)) return False
		bytes.all(|b| is_letter(b) or is_digit(b) or b == '-' or b == '_')
	}

	## Return the index of the preferred notebook. An explicit filename always
	## takes precedence, even over a notebook.roc alongside it.
	priority : Str -> U32
	priority = |name| match name {
		"notebook.roc" => 1
		"notebook.md" => 2
		"Main.roc" => 3
		"main.roc" => 4
		_ => match kind(name) {
			Roc | Markdown => 5
			Bundle | Other => 0
		}
	}

	## A tie stays ambiguous unless a later file has a better rank.
	## Selection and supporting-file classification share one reply.
	manifest : Str, List(Str) -> Str
	manifest = |requested, names| {
		if (names.is_empty() or names.len() > 256) return ""
		var $best = 6.U32
		var $selected = names.len()
		var $roles = List.with_capacity(names.len())
		for name in names {
			if (name.is_empty() or name.contains("\r")) return ""
			rank = priority(name)
			if rank > 0 and rank <= $best and (requested.is_empty() or requested == name) {
				$selected = if (rank == $best) names.len() else $roles.len()
				$best = rank
			}
			$roles = $roles.append(if (kind(name) == Roc) 'P' else 'A')
		}
		if ($selected == names.len()) return ""
		Str.from_utf8($roles.set($selected, 'N') ?? crash "invalid notebook slot") ?? crash "invalid manifest"
	}

	download_name : Str -> Str
	download_name = |title| {
		if (title.is_empty()) return "notebook"
		var $out = List.with_capacity(title.count_utf8_bytes())
		for b in title.to_utf8() {
			if is_letter(b) or is_digit(b) or b == '.' or b == '_' or b == ' ' or b == '-' {
				$out = $out.append(b)
			} else if b >= 240 {
				$out = $out.append('_').append('_')
			} else if b < 128 or b >= 192 {
				$out = $out.append('_')
			}
		}
		Str.from_utf8($out) ?? crash "ASCII output"
	}

	bundle_member : Str -> Str
	bundle_member = |path| match path {
		"notebook.roc" | "notebook.md" | "document.json" | "results.json" | "Display.roc" => "document"
		_ if path.starts_with("project/") => "project"
		_ if path.starts_with("attachments/") => "attachment"
		_ => ""
	}

	transform : U32, Str -> Str
	transform = |op, value| match op {
		10 => if (is_project_path(value)) "ok" else "invalid"
		11 => if (is_widget_key(value)) "ok" else "invalid"
		12 => match Gist.from_path(value) {
			Ok(reference) => reference.to_str()
			Err(_) => ""
		}
		13 => match kind(value) {
			Roc => "roc"
			Markdown => "markdown"
			Bundle => "bundle"
			Other => "other"
		}
		14 => priority(value).to_str()
		15 => if (value.starts_with("https:")) "the pinned revision" else "the latest version on GitHub"
		17 => download_name(value)
		18 => bundle_member(value)
		19 => if (value == "roc") ".roc" else ".md"
		24 => match value.split_on("\n") {
			[requested, .. as names] => manifest(requested, names)
			_ => ""
		}
		25 => match value.split_on("\n") {
			[reference, filename] if filename.is_empty() or priority(filename) != 0 => Routes.share(reference, filename)
			_ => ""
		}
		26 => Routes.editor(Notebook, value)
		_ => crash "unknown file operation"
	}
}

is_letter : U8 -> Bool
is_letter = |b| (b >= 'a' and b <= 'z') or (b >= 'A' and b <= 'Z')

is_digit : U8 -> Bool
is_digit = |b| b >= '0' and b <= '9'

is_hex : Str -> Bool
is_hex = |value| value.to_utf8().all(|b| is_digit(b) or (b >= 'a' and b <= 'f') or (b >= 'A' and b <= 'F'))

Kind : [Roc, Markdown, Bundle, Other]

kind : Str -> Kind
kind = |name| {
	lower = name.with_ascii_lowercased()
	if (lower.ends_with(".roc")) return Roc
	if (lower.ends_with(".md")) return Markdown
	if (lower.ends_with(".zip")) return Bundle
	Other
}

## The browser checks the URL authority. Only a validated reference can
## produce a share link. A floating reference needs no GitHub username.
Gist :: [
	Latest(Str),
	Pinned(
		{
			owner : Str,
			id : Str,
			revision : Str,
		},
	),
].{
	is_eq : _

	from_path : Str -> Try(Gist, [InvalidPath, InvalidId, InvalidRevision])
	from_path = |path| {
		reference = match path.split_on("/") {
			[id] | ["", id] | ["", _, id] | ["", _, id, ""] => Latest(id)
			["", owner, id, revision] => {
				if (owner.is_empty()) return Err(InvalidPath)
				if (revision.count_utf8_bytes() != 40 or !is_hex(revision)) return Err(InvalidRevision)
				Pinned({
					owner,
					id,
					revision,
				})
			}
			_ => return Err(InvalidPath)
		}
		id = match reference {
			Latest(key) => key
			Pinned(pin) => pin.id
		}
		length = id.count_utf8_bytes()
		if (length < 5 or length > 40 or !is_hex(id)) return Err(InvalidId)
		Ok(Gist.(reference))
	}

	to_str : Gist -> Str
	to_str = |Gist.(reference)| match reference {
		Latest(id) => id
		Pinned({ owner, id, revision }) => "https://gist.github.com/${owner}/${id}/${revision}"
	}
}

## A floating Gist discards the owner when building a share link.
expect {
	reference = Gist.from_path("/owner/abcde")?
	reference.to_str() == "abcde"
}

## A pinned Gist keeps both its owner and the exact revision.
expect {
	pin = "a".repeat(40)
	reference = Gist.from_path("/owner/abcde/${pin}")?
	reference.to_str() == "https://gist.github.com/owner/abcde/${pin}"
}

## A bad pin is rejected instead of silently following the latest version.
expect Gist.from_path("/owner/abcde/short") == Err(InvalidRevision)

## Non-hexadecimal ids cannot become share links.
expect Gist.from_path("xyz12") == Err(InvalidId)

## An extra path segment is not a Gist reference.
expect Gist.from_path("/owner/abcde/revision/extra") == Err(InvalidPath)
