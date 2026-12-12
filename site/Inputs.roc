## User controls and generated InputValues source.
Inputs := [].{
	## Opening or recovering shared data never authorizes code. Loading
	## another draft and losing a compiler both discard the live permission.
	## Return automatic job eligibility and authored script eligibility.
	permissions : List(U32) -> List(U32)
	permissions = |facts| match facts {
		[_, _, _, 1] => [1, 1]
		[0, 0, 0, 0] => [1, 0]
		_ => [0, 0]
	}

	is_finite : F64 -> Bool
	is_finite = |n| !n.is_nan() and !n.is_infinite()

	accept : {
		low : F64,
		high : F64,
		step : F64,
		initial : F64,
		value : F64,
	} -> [Accepted, Rejected]
	accept = |{ low, high, step, initial, value }| {
		if (!(is_finite(low) and is_finite(high) and is_finite(step) and is_finite(initial) and is_finite(value))) return Rejected
		if (low >= high or step <= 0 or initial < low or initial > high or value < low or value > high) return Rejected
		Accepted
	}

	## Each line contains one validated ASCII key and its finite decimal
	## literal. Append in document order to avoid rebuilding nested prefixes.
	source : Str -> Str
	source = |entries| {
		lines = if (entries.is_empty()) [] else entries.split_on("\n")
		param = if (lines.is_empty()) "_key" else "key"
		# Reserve the header, the key/value bytes and the syntax for each
		# conditional, including its closing brace. No geometric reallocations.
		var $body = Str.with_capacity(96 + entries.count_utf8_bytes() + 32 * lines.len())
		$body = $body.concat("InputValues := [].{\n    get : Str, F64 -> F64\n    get = |${param}, default| ")
		for line in lines {
			pair = line.split_first("=") ?? crash "invalid InputValues entry"
			$body = $body.concat("if key == \"${pair.before}\" { ${pair.after} } else { ")
		}
		$body.concat("default").concat(" }".repeat(lines.len())).concat("\n}\n")
	}
}

## With no controls the generated module returns the caller's default.
expect Inputs.source("") == "InputValues := [].{\n    get : Str, F64 -> F64\n    get = |_key, default| default\n}\n"

expect Inputs.permissions([1, 0, 0, 0]) == [0, 0]
expect Inputs.permissions([0, 1, 0, 0]) == [0, 0]
expect Inputs.permissions([0, 0, 1, 0]) == [0, 0]
expect Inputs.permissions([0, 0, 0, 0]) == [1, 0]
expect Inputs.permissions([1, 0, 1, 1]) == [1, 1]
