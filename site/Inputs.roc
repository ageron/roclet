## User controls and generated InputValues source.
Inputs := [].{
	finite : F64 -> Bool
	finite = |n| !n.is_nan() and !n.is_infinite()

	accept : F64, F64, F64, F64, F64 -> U32
	accept = |low, high, step, initial, value| {
		if (!(finite(low) and finite(high) and finite(step) and finite(initial) and finite(value))) return 0
		if (low >= high or step <= 0 or initial < low or initial > high or value < low or value > high) return 0
		1
	}

	## Each line contains one validated ASCII key and its finite decimal
	## literal. Append in document order to avoid rebuilding nested prefixes.
	source : Str -> Str
	source = |entries| {
		lines = if (entries.is_empty()) [] else entries.split_on("\n")
		param = if (lines.is_empty()) "_key" else "key"
		# Reserve the header, the key/value bytes and the syntax for each
		# conditional, including its closing brace. No geometric reallocations.
		var $body = Str.with_capacity(96 + entries.to_utf8().len() + 32 * lines.len())
		$body = $body.concat("InputValues := [].{\n    get : Str, F64 -> F64\n    get = |${param}, default| ")
		for line in lines {
			pair = line.split_first("=") ?? crash "invalid InputValues entry"
			$body = $body.concat("if key == \"${pair.before}\" { ${pair.after} } else { ")
		}
		$body.concat("default").concat(" }".repeat(lines.len())).concat("\n}\n")
	}
}
