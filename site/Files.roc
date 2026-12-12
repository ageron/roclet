## File, widget, and Gist rules shared by the editor and imported drafts.
Files := [].{
	project_path : Str -> Bool
	project_path = |path| {
		if (path == "Main.roc" or path == "main.roc" or path.is_empty()) return False
		for b in path.to_utf8() {
			if (b < 32 or b == 127 or b == 92 or b == 58) return False
		}
		path.split_on("/").all(|part| part != "" and part != "." and part != "..")
	}

	letter = |b| (b >= 'a' and b <= 'z') or (b >= 'A' and b <= 'Z')
	digit = |b| b >= '0' and b <= '9'

	widget_key : Str -> Bool
	widget_key = |key| {
		bytes = key.to_utf8()
		if (bytes.is_empty() or bytes.len() > 64) return False
		if (!letter(bytes.first() ?? 0)) return False
		bytes.all(|b| letter(b) or digit(b) or b == '-' or b == '_')
	}

	hex : Str -> Bool
	hex = |value| value.to_utf8().all(|b| digit(b) or (b >= 'a' and b <= 'f') or (b >= 'A' and b <= 'F'))

	## The host verifies the URL's scheme, authority and credentials. Only
	## the normalized GitHub pathname enters this parser. Keep revision pins,
	## and strip all page-specific information when sharing a floating ID.
	gist : Str -> Str
	gist = |value| {
		parts = value.split_on("/")
		(owner, id, revision) = match parts {
			[key] => ("", key, "")
			["", key] => ("", key, "")
			["", user, key] => (user, key, "")
			["", user, key, pin] => (user, key, pin)
			_ => return ""
		}
		if (id.to_utf8().len() < 5 or id.to_utf8().len() > 40 or !hex(id)) return ""
		if (revision.is_empty()) return id
		if (owner.is_empty() or revision.to_utf8().len() != 40 or !hex(revision)) return ""
		"https://gist.github.com/${owner}/${id}/${revision}"
	}

	kind : Str -> Str
	kind = |name| {
		lower = name.with_ascii_lowercased()
		if (lower.ends_with(".roc")) return "roc"
		if (lower.ends_with(".md")) return "markdown"
		if (lower.ends_with(".zip")) return "bundle"
		"other"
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
			"roc" | "markdown" => 5
			_ => 0
		}
	}

	download_name : Str -> Str
	download_name = |title| {
		if (title.is_empty()) return "notebook"
		var $out = List.with_capacity(title.to_utf8().len())
		for b in title.to_utf8() {
			if letter(b) or digit(b) or b == '.' or b == '_' or b == ' ' or b == '-' {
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
		10 => if (project_path(value)) "ok" else "invalid"
		11 => if (widget_key(value)) "ok" else "invalid"
		12 => gist(value)
		13 => kind(value)
		14 => priority(value).to_str()
		15 => if (value.starts_with("https:")) "the pinned revision" else "the latest version on GitHub"
		17 => download_name(value)
		18 => bundle_member(value)
		19 => if (value == "roc") ".roc" else ".md"
		_ => crash "unknown file operation"
	}
}
