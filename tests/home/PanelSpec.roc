import star.Fuzz
import star.Target
import Panel

# Edit while a run is pending, inspect previous outputs, then observe the
# next run. Messages may contain user content including Unicode and newlines.
interaction : Str -> Fuzz.Outcome
interaction = |message| {
	count = (message.to_utf8().len() + 2).to_str()
	failure = "Run failed · no current results\n${message}"
	cases : List((U32, Str, Str))
	cases = [
		(75, "0", "No cells · A or B to insert"),
		(75, "1", "Cell selected · Enter to edit"),
		(79, "1", "Editing · Esc to select cell"),
		(77, "1", ""),
		(78, "1", ""),
		(75, count, "${count} cells selected · ⌘ / Ctrl C, X, V"),
		(67, count, "${count} cells cut"),
		(66, "1", "1 cell copied"),
		(85, count, "Move ${count} cells up\nMove ${count} cells down\nMerge ${count} cells\nExpand ${count} cells"),
		(61, failure, "00Editing · results pending"),
		(60, failure, "10${failure}"),
		(63, "Needs attention", "00Editing · results pending"),
		(61, "Generated code CONFLICT", "10Generated code CONFLICT"),
		(60, "Changed", "00Changed"),
		(62, "Changed", "01Changed"),
		(60, "Running…", "01Running…"),
		(60, "Saving before evaluation…", "01Saving before evaluation…"),
		(82, "partial", "Debug · current result"),
		(83, "partial", "Debug · failed run"),
		(64, "Not saved: ${message}", "1Not saved: ${message}"),
		(65, "Draft unavailable\n${message}", "1 · Draft unavailable\n${message}"),
		(65, "", "0"),
		(65, "Saved", "0 · Saved"),
		(71, "input", "invalidate"),
		(70, "status", "defer"),
		(69, "status", ""),
		(68, "status", "render"),
		(71, "edit", "render"),
		(71, "result", "render"),
		(71, "diagnostics", "render"),
		(71, "preview", "render"),
	]
	for (op, value, expected) in cases {
		actual = Panel.transform(op, value)
		if actual != expected {
			crash "panel operation ${op.to_str()} on ${value} expected ${expected}, got ${actual}"
		}
	}
	Fuzz.keep
}

PanelSpec := [].{
	suite : List(Target)
	suite = [
		Fuzz.target_with({
			name: "panel-status",
			generator: Fuzz.str,
			test: interaction,
			show: Str.inspect,
			examples: [
				Fuzz.example({ name: "empty", revision: "1", make: || "" }),
				Fuzz.example({ name: "multiline", revision: "1", make: || "00\n⚠️ 間違い\r\n" }),
			],
		}),
	]
}
