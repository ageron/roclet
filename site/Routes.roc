## Query parameters are UTF-8 bytes. Encoding a filename cannot inject a
## second parameter or fragment, even when a notebook id comes from v1 data.
Routes :: [].{
	component : Str -> Str
	component = |value| {
		bytes = value.to_utf8()
		var $extra = 0.U64
		for b in bytes {
			if !is_plain(b) {
				$extra = $extra + 2
			}
		}
		if $extra == 0 {
			return value
		}
		var $encoded = List.with_capacity(bytes.len() + $extra)
		for b in bytes {
			if is_plain(b) {
				$encoded = $encoded.append(b)
			} else {
				$encoded = $encoded.append('%').append(hex(b // 16)).append(hex(b % 16))
			}
		}
		Str.from_utf8($encoded) ?? crash "invalid encoded ASCII"
	}

	editor : [Notebook, Project], Str -> Str
	editor = |route, id| {
		key = if (route == Notebook) "notebook" else "file"
		"web/edit.html?${key}=${component(id)}"
	}

	share : Str, Str -> Str
	share = |reference, filename| {
		base = "https://ageron.github.io/roclet/web/edit.html?gist=${component(reference)}"
		if (filename.is_empty()) base else "${base}&gistFile=${component(filename)}"
	}
}

is_plain : U8 -> Bool
is_plain = |b| (b >= 'a' and b <= 'z') or (b >= 'A' and b <= 'Z') or (b >= '0' and b <= '9') or b == '-' or b == '_' or b == '.' or b == '~'

hex : U8 -> U8
hex = |n| if (n < 10) '0' + n else 'A' + (n - 10)

expect Routes.editor(Project, "foo/猫.roc&new=1") == "web/edit.html?file=foo%2F%E7%8C%AB.roc%26new%3D1"
