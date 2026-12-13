import star.Fuzz
import star.Bench
import star.Target
import Formats

request : Formats.Model -> Formats.Request
request = |model| match model.job {
	Working(_, req) => req
	_ => crash "missing document request"
}

response : Str -> Formats.Response
response = |source| {
	status: "ok",
	elapsed: 7,
	cells: ["code", "generated"],
	has_model: True,
	has_source: True,
	source: "# Header\n${source}",
	preamble: "app [main!] {}",
	metadata: source,
	events: [{ kind: "dbg", message: source }],
	diagnostics: [],
	failure: "",
	details: "{}",
}

many_messages : U64 -> Formats.Response
many_messages = |n| {
	base = response("")
	{
		..base,
		events: List.repeat({ kind: "dbg", message: "α + β" }, n),
		diagnostics: List.repeat({ title: "Type mismatch", message: "expected Str" }, n),
	}
}

# A successful conversion changes views. The previous view stays exact until
# an edit, including whitespace and Markdown's hidden Roc configuration.
views : Str -> Fuzz.Outcome
views = |source| {
	original = Formats.edit(Formats.initial, source)
	pending = Formats.perform(original, Convert)
	first = request(pending)
	if first.action != "view" or first.source != source or first.target != "markdown" or first.context != Plain {
		crash "incorrect Roc to Markdown request"
	}
	reply = response(source)
	converted = Formats.answered(pending, pending.job, Ok(Done(reply)))
	if converted.view.format != Markdown or converted.view.source != reply.source or converted.output != "dbg: ${source}" {
		crash "missing converted text or debug output"
	}
	back = Formats.perform(converted, Convert)
	if back.view != original.view or back.job != Idle or back.output != "" or back.details != "" {
		crash "switching formats lost the original text"
	}
	again = Formats.perform(back, Convert)
	if again.view != converted.view or again.job != Idle {
		crash "alternate view was not retained across switches"
	}
	updated = Formats.edit(again, "Edited\n${source}")
	next = request(Formats.perform(updated, Convert))
	if next.context != Saved({ preamble: reply.preamble, metadata: source }) or next.target != "roc" or next.source != updated.view.source {
		crash "Markdown edits must keep context and invalidate the Roc view"
	}
	invalid = { ..reply, status: "diagnostic", has_source: False, diagnostics: [{ title: "invalid", message: source }] }
	for has_source in [False, True] {
		failed = Formats.completed(updated, { action: Convert, reply: { ..invalid, has_source } })
		if failed.view != updated.view or !failed.output.ends_with("invalid: ${source}") {
			crash "a failed conversion replaced the editable view"
		}
	}
	reopened = Formats.reinterpret(converted, "roc")
	if reopened.view.context != Plain or reopened.alternate != NoAlternate {
		crash "reinterpreting text resurrected an older view"
	}
	preview = Formats.perform(updated, Preview)
	if request(preview).target != "roc" or Formats.completed(preview, { action: Preview, reply }).generated != reply.source {
		crash "preview should emit runnable Roc"
	}
	save = Formats.perform(updated, Save)
	if request(save).target != "markdown" or Formats.completed(save, { action: Save, reply }).download.last() != Posted({ filename: "notebook.md", source: reply.source }) {
		crash "save should export the current format"
	}
	if Formats.completed(save, { action: Save, reply: invalid }).download.last() != Unposted {
		crash "missing source must not trigger a download"
	}
	Fuzz.keep
}

FormatsSpec := [].{
	suite : List(Target)
	suite = [
		Bench.workload({
			name: "formats-Messages",
			cases: [128.U64, 256, 512, 1024, 2048],
			setup: many_messages,
			run: Formats.response_text,
			max_growth: Linear,
		}),
		Fuzz.target_with({
			name: "formats-views",
			generator: Fuzz.str,
			test: views,
			show: Str.inspect,
			examples: [
				Fuzz.example({ name: "empty", revision: "1", make: || "" }),
				Fuzz.example({ name: "whitespace", revision: "1", make: || "# %%\r\n# 風 🐝 \r\n\t  \n" }),
			],
		}),
	]
}
