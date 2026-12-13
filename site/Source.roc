## The compiler uses UTF-8 byte offsets. CodeMirror uses UTF-16 positions.
## Build the complete map once for all spans in a source. Every byte of a
## multibyte scalar points back to that scalar's first UTF-16 unit.
Source := [].{
	positions : List(U8) -> List(U32)
	positions = |bytes| {
		var $units = 0.U32
		var $start = 0.U32
		var $out = List.with_capacity(bytes.len() + 1)
		for byte in bytes {
			if byte < 128 or byte >= 192 {
				$start = $units
				$units = $units + (if (byte >= 240) 2 else 1)
			}
			$out = $out.append($start)
		}
		$out.append($units)
	}

	is_name : Str, Bool -> Bool
	is_name = |value, allow_effect| {
		bytes = value.to_utf8()
		first = bytes.first() ?? return False
		if (first < 'a' or first > 'z') return False
		end = if (allow_effect and value.ends_with("!")) bytes.len() - 1 else bytes.len()
		bytes.take_first(end).all(|b| (b >= 'a' and b <= 'z') or (b >= 'A' and b <= 'Z') or (b >= '0' and b <= '9') or b == '_')
	}

	is_empirical : Str, Bool -> Bool
	is_empirical = |message, titled| {
		(titled or message.starts_with("**Unused Branch**\n"))
			and message.contains("was not taken during compile-time evaluation.")
			and message.contains("This warning is empirical;")
	}

	transform : U32, Str -> Str
	transform = |op, value| match op {
		20 | 21 => if (is_name(value, op == 21)) "ok" else ""
		22 | 23 => if (is_empirical(value, op == 23)) "hide" else ""
		_ => crash "unknown source operation"
	}
}

## An empirical unused branch warning can be hidden when its title is separate.
expect Source.is_empirical("The branch was not taken during compile-time evaluation. This warning is empirical;", True)
