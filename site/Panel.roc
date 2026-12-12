import Workbench

## Small presentation decisions for synchronous notebook edits. Only the
## status, event name or selection size crosses the boundary, never cells.
Panel := [].{
	Status : { text : Str, error : Bool, updating : Bool }

	status : Str, Bool, Bool -> Status
	status = |raw, deferred, auto| {
		pending = deferred and (raw.starts_with("Needs attention") or raw.starts_with("Run failed · no current results"))
		text = if (pending) "Editing · results pending" else raw
		updating = raw.starts_with("Saving before evaluation") or raw.starts_with("Running") or (auto and raw.starts_with("Changed"))
		{ text, updating, error: Workbench.transform(3, text) != "" }
	}

	selection : Bool, Bool, Bool, Str -> Str
	selection = |active, notebook, editing, count| {
		if (!active or !notebook) return ""
		if (editing) return "Editing · Esc to select cell"
		match count {
			"0" => "No cells · A or B to insert"
			"1" => "Cell selected · Enter to edit"
			_ => "${count} cells selected · ⌘ / Ctrl C, X, V"
		}
	}

	## A slider event marks old observations immediately but coalesces the
	## expensive repaint. Text edits must clear previous diagnostics now.
	refresh : Str, Bool, Bool -> Str
	refresh = |reason, has_result, automatic| match reason {
		"input" => "invalidate"
		"preview" | "result" | "edit" | "diagnostics" => "render"
		"status" if !has_result => if (automatic) "defer" else "render"
		_ => ""
	}

	## Status messages can contain newlines. Use fixed-width flag prefixes
	## and reserve newline-separated fields for the constant labels only.
	transform : U32, Str -> Str
	transform = |op, value| {
		first = op.bitwise_and(1) != 0
		second = op.bitwise_and(2) != 0
		if op < 64 {
			s = status(value, first, second)
			error = if (s.error) "1" else "0"
			updating = if (s.updating) "1" else "0"
			return "${error}${updating}${s.text}"
		}
		match op {
			64 | 65 => {
				error = if (Workbench.transform(1, value) != "") "1" else "0"
				join = if (first and value != "") " · " else ""
				"${error}${join}${value}"
			}
			66 | 67 => {
				unit = if (value == "1") "cell" else "cells"
				action = if (first) "cut" else "copied"
				"${value} ${unit} ${action}"
			}
			68 | 69 | 70 | 71 => refresh(value, first, second)
			80 | 81 => {
				title = if (first) "From an earlier run. Updating…" else "From an earlier run. Awaiting an update."
				state = if (first) "updating" else "awaiting update"
				suffix = "from an earlier run, ${state}"
				"${title}\nResult ${suffix}\nTests ${suffix}\nDebug ${suffix}"
			}
			82 | 83 => if (!first and (value == "ok" or value == "partial")) "Debug · current result" else "Debug · failed run"
			84 | 85 => {
				action = if (first) "Expand" else "Collapse"
				"Move ${value} cells up\nMove ${value} cells down\nMerge ${value} cells\n${action} ${value} cells"
			}
			_ => selection(first, second, op.bitwise_and(4) != 0, value)
		}
	}
}
