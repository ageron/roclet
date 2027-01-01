import html.Html exposing [button, details, div, input, label, main, nav, option, p, pre, select, summary, textarea, text]
import html.Attribute as Attr exposing [accept, aria, attribute, id, open, role, type, value]
import html.Event
import pf.Effect
import pf.Sub
import pf.Wire

## The format playground has one active view, one exact alternate view and
## one cancellable operation. Editing invalidates the alternate view while
## retaining the metadata associated with the active Markdown document.
Formats := [].{
	Format : [Roc, Markdown]
	Context : [Plain, Saved({ preamble : Str, metadata : Str })]
	View : {
		source : Str,
		format : Format,
		context : Context,
	}
	Action : [Prepare, Inspect, Check, Run, Convert, Preview, Save]
	Request : {
		action : Str,
		source : Str,
		format : Str,
		target : Str,
		context : Context,
	}
	Job : [Idle, Opening(U32), Working(Action, Request)]
	Response : {
		status : Str,
		elapsed : U32,
		cells : List(Str),
		has_model : Bool,
		has_source : Bool,
		source : Str,
		preamble : Str,
		metadata : Str,
		events : List({ kind : Str, message : Str }),
		diagnostics : List({ title : Str, message : Str }),
		failure : Str,
		details : Str,
	}
	Reply : [
		Done(Response),
		Opened({ name : Str, source : Str }),
		Failed(Str),
	]
	Download : { filename : Str, source : Str }

	Model : {
		view : View,
		alternate : [NoAlternate, Exact(View)],
		job : Job,
		job_id : U64,
		status : Str,
		output : Str,
		generated : Str,
		details : Str,
	}

	Msg : [
		Edited(Str),
		Reinterpreted(Str),
		FileSelected(Attr.FileInfo),
		Perform(Action),
		Stop,
		Answered(U64, Job, Try(Reply, Str)),
	]

	example : Str
	example =
		\\app [main!] {}
		\\
		\\# %%
		\\# # Wall area
		\\# Change the dimensions to update the result.
		\\
		\\# %%
		\\area
		\\
		\\# %%
		\\width = 5
		\\height = 3
		\\
		\\# %%
		\\area = width * height
		\\

	prepare_request : Request
	prepare_request = {
		action: "parse",
		source: "",
		format: "roc",
		target: "roc",
		context: Plain,
	}

	initial : Model
	initial = {
		view: { source: example, format: Roc, context: Plain },
		alternate: NoAlternate,
		job: Working(Prepare, prepare_request),
		job_id: 1,
		status: "Preparing the document engine…",
		output: "",
		generated: "",
		details: "",
	}

	init : Str -> (Model, List(Effect(Msg)))
	init = |_| (initial, [request_effect(1, Prepare, prepare_request)])

	subscriptions : Model -> List(Sub(Msg))
	subscriptions = |_| []

	name : Format -> Str
	name = |format| if (format == Roc) "roc" else "markdown"

	clear : Model, Str -> Model
	clear = |model, status| {
		..model,
		status,
		job: Idle,
		job_id: model.job_id + 1,
		output: "",
		generated: "",
		details: "",
	}

	edit : Model, Str -> Model
	edit = |model, source| {
		next_view = { ..model.view, source }
		{
			..clear(model, "Source changed. Previous results cleared."),
			view: next_view,
			alternate: NoAlternate,
		}
	}

	reinterpret : Model, Str -> Model
	reinterpret = |model, val| {
		format = if (val == "markdown") Markdown else Roc
		next_view = { ..model.view, format, context: Plain }
		{
			..clear(model, "Source interpretation changed."),
			view: next_view,
			alternate: NoAlternate,
		}
	}

	encode_request : Request -> List(U8)
	encode_request = |req| {
		base = Wire.writer({}).str(req.action).str(req.source).str(req.format).str(req.target)
		writer = match req.context {
			Plain => base.u8(0)
			Saved({ preamble, metadata }) => base.u8(1).str(preamble).str(metadata)
		}
		writer.done()
	}

	decode_pair : Wire.Reader -> Try(({ kind : Str, message : Str }, Wire.Reader), Wire.Problem)
	decode_pair = |r| {
		(kind, r1) = r.str_strict()?
		(message, r2) = r1.str_strict()?
		Ok(({ kind, message }, r2))
	}

	decode_diagnostic : Wire.Reader -> Try(({ title : Str, message : Str }, Wire.Reader), Wire.Problem)
	decode_diagnostic = |r| {
		(title, r1) = r.str_strict()?
		(message, r2) = r1.str_strict()?
		Ok(({ title, message }, r2))
	}

	decode_reply : List(U8) -> Try(Reply, Str)
	decode_reply = |bytes| {
		body = Effect.reply(bytes) ? |_| "The document operation failed. Please try again."
		(tag, r0) = Wire.reader(body).u8() ? |_| "Invalid document reply."
		match tag {
			0 => {
				(status, r1) = r0.str_strict() ? |_| "Invalid document reply."
				(elapsed, r2) = r1.u32() ? |_| "Invalid document reply."
				(cells, r3) = r2.list(|r| r.str_strict()) ? |_| "Invalid document reply."
				(has_model, r4) = r3.bool() ? |_| "Invalid document reply."
				(has_source, r5) = r4.bool() ? |_| "Invalid document reply."
				(source, r6) = r5.str_strict() ? |_| "Invalid document reply."
				(preamble, r7) = r6.str_strict() ? |_| "Invalid document reply."
				(metadata, r8) = r7.str_strict() ? |_| "Invalid document reply."
				(events, r9) = r8.list(decode_pair) ? |_| "Invalid document reply."
				(diagnostics, r10) = r9.list(decode_diagnostic) ? |_| "Invalid document reply."
				(failure, r11) = r10.str_strict() ? |_| "Invalid document reply."
				(details, r12) = r11.str_strict() ? |_| "Invalid document reply."
				r12.finish() ? |_| "Trailing bytes in document reply."
				Ok(Done({ status, elapsed, cells, has_model, has_source, source, preamble, metadata, events, diagnostics, failure, details }))
			}
			1 => {
				(file_name, r1) = r0.str_strict() ? |_| "Invalid open reply."
				(source, r2) = r1.str_strict() ? |_| "Invalid open reply."
				r2.finish() ? |_| "Trailing bytes in open reply."
				Ok(Opened({ name: file_name, source }))
			}
			2 => {
				(message, r1) = r0.str_strict() ? |_| "Invalid failure reply."
				r1.finish() ? |_| "Trailing bytes in failure reply."
				Ok(Failed(message))
			}
			_ => Err("Invalid document reply.")
		}
	}

	encode_response : Response -> List(U8)
	encode_response = |res| Wire.writer({})
		.u8(0)
		.str(res.status)
		.u32(res.elapsed)
		.list(res.cells, |w, c| w.str(c))
		.bool(res.has_model)
		.bool(res.has_source)
		.str(res.source)
		.str(res.preamble)
		.str(res.metadata)
		.list(res.events, |w, e| w.str(e.kind).str(e.message))
		.list(res.diagnostics, |w, d| w.str(d.title).str(d.message))
		.str(res.failure)
		.str(res.details)
		.done()

	request_effect : U64, Action, Request -> Effect(Msg)
	request_effect = |job_id, action, request| Effect.call(
		"roclet/formats/request",
		encode_request(request),
		|reply| Answered(job_id, Working(action, request), decode_reply(reply)),
	).with_key("job")

	open_effect : U64, U32 -> Effect(Msg)
	open_effect = |job_id, file_id| Effect.call(
		"roclet/formats/open",
		Wire.writer({}).u32(file_id).done(),
		|reply| Answered(job_id, Opening(file_id), decode_reply(reply)),
	).with_key("job")

	download_effect : Download -> Effect(Msg)
	download_effect = |job| Effect.send(
		"roclet/formats/download",
		Wire.writer({}).str(job.filename).str(job.source).done(),
	)

	perform : Model, Action -> (Model, List(Effect(Msg)))
	perform = |model, action| {
		v = model.view
		format = name(v.format)
		{ operation, target, status } = match action {
			Convert => {
				match model.alternate {
					Exact(previous) => return (
						{
							..clear(model, "Format switched · original text restored."),
							view: previous,
							alternate: Exact(v),
						},
						[Effect.cancel("job")],
					)
					NoAlternate => {}
				}
				{
					operation: "view",
					target: if (v.format == Roc) "markdown" else "roc",
					status: "Converting…",
				}
			}
			Check => { operation: "check", target: format, status: "Checking…" }
			Run => { operation: "run", target: format, status: "Running…" }
			Inspect | Prepare => { operation: "parse", target: format, status: "Inspecting…" }
			Preview => { operation: "export", target: "roc", status: "Preparing runnable Roc…" }
			Save => { operation: "export", target: format, status: "Saving…" }
		}
		context = if (v.format == Markdown) v.context else Plain
		request = { action: operation, format, target, context, source: v.source }
		next = clear(model, status)
		({ ..next, job: Working(action, request) }, [request_effect(next.job_id, action, request)])
	}

	response_text : Response -> Str
	response_text = |reply| {
		events = reply.events.map(|e| if (e.kind == "dbg") "dbg: ${e.message}" else e.message)
		lines = events.concat(reply.diagnostics.map(|d| "${d.title}: ${d.message}"))
		Str.join_with(if (reply.failure.is_empty()) lines else lines.append(reply.failure), "\n")
	}

	completed : Model, { action : Action, reply : Response } -> (Model, List(Effect(Msg)))
	completed = |model, { action, reply }| {
		if action == Prepare {
			if (reply.status == "ok") return (clear(model, "Ready. All operations run locally."), [])
			return (clear(model, if (reply.failure.is_empty()) "Document engine could not start." else reply.failure), [])
		}
		count = reply.cells.drop_if(|kind| kind == "generated").len()
		cells = if (reply.has_model) " · ${count.to_str()} cells" else ""
		status = "${reply.status}${cells} · ${reply.elapsed.to_str()} ms"
		done = {
			..model,
			job: Idle,
			status,
			output: response_text(reply),
			details: reply.details,
		}
		match action {
			Convert if reply.status == "ok" and reply.has_model and reply.has_source => {
				format = if (model.view.format == Roc) Markdown else Roc
				context = Saved({ preamble: reply.preamble, metadata: reply.metadata })
				(
					{
						..done,
						view: { format, source: reply.source, context },
						alternate: Exact(model.view),
					},
					[],
				)
			}
			Preview => ({ ..done, generated: reply.source }, [])
			Save if reply.has_model and reply.has_source => {
				filename = if (model.view.format == Roc) "notebook.roc" else "notebook.md"
				(done, [download_effect({ filename, source: reply.source })])
			}
			_ => (done, [])
		}
	}

	update : Model, Msg -> (Model, List(Effect(Msg)))
	update = |model, msg| match msg {
		Edited(source) => (edit(model, source), [Effect.cancel("job")])
		Reinterpreted(val) => (reinterpret(model, val), [Effect.cancel("job")])
		FileSelected(file) => {
			next = clear(model, "Opening notebook…")
			({ ..next, job: Opening(file.id) }, [open_effect(next.job_id, file.id)])
		}
		Perform(action) => perform(model, action)
		Stop => (clear(model, "Stopped."), [Effect.cancel("job")])
		Answered(reply_job_id, job, answer) => {
			if reply_job_id != model.job_id {
				return (model, [])
			}
			match (job, answer) {
				(Working(action, _), Ok(Done(reply))) => completed(model, { action, reply })
				(Opening(_), Ok(Opened(file))) => {
					format = if (file.name.with_ascii_lowercased().ends_with(".roc")) Roc else Markdown
					v = { source: file.source, format, context: Plain }
					(
						{
							..clear(model, "Opened ${file.name}. Saved outputs have not been verified."),
							view: v,
							alternate: NoAlternate,
						},
						[],
					)
				}
				(_, Ok(Failed(message))) => (clear(model, message), [])
				_ => (clear(model, "The document operation failed. Please try again."), [])
			}
		}
	}

	commands : Html.Html(Msg)
	commands = {
		cmd_button = |label_text, key, action| button([Attr.data("action", key), Event.on_click(Perform(action))], [text(label_text)])
		nav(
			[aria("label", "Document actions")],
			[
				cmd_button("Inspect cells", "parse", Inspect),
				cmd_button("Check", "check", Check),
				cmd_button("Run", "run", Run),
				cmd_button("Convert format", "convert", Convert),
				cmd_button("Preview runnable Roc", "export", Preview),
				button([id("stop"), Event.on_click(Stop)], [text("Stop")]),
				button([id("download"), Event.on_click(Perform(Save))], [text("Save source")]),
			],
		)
	}

	view : Model -> Html.Html(Msg)
	view = |model| main(
		[],
		[
			p([Attr.class("note")], [text("Edit the same Roclet notebook as Roc or Markdown. Switching back without edits restores your exact text. Generated code appears only in the runnable export. Execution stays in your browser.")]),
			nav(
				[aria("label", "Source options")],
				[
					label(
						[],
						[
							text("Source"),
							select(
								[
									id("format"),
									value(name(model.view.format)),
									Event.on_change(|val| Reinterpreted(val)),
								],
								[
									option([value("roc"), Attr.selected(model.view.format == Roc)], [text("Roc")]),
									option([value("markdown"), Attr.selected(model.view.format == Markdown)], [text("Markdown")]),
								],
							),
						],
					),
					label(
						[],
						[
							text("Open"),
							input([
								id("open"),
								type("file"),
								accept(".roc,.md,.markdown"),
								Attr.on_file(|file| FileSelected(file)),
							]),
						],
					),
				],
			),
			textarea(
				[
					id("source"),
					aria("label", "Roclet notebook source"),
					attribute("spellcheck", "false"),
					value(model.view.source),
					Event.on_input(|s| Edited(s)),
				],
				[],
			),
			commands,
			p([id("status"), role("status")], [text(model.status)]),
			pre([id("output"), aria("live", "polite")], [text(model.output)]),
			details(
				[id("generated-details"), open(!model.generated.is_empty())],
				[
					summary([], [text("Runnable Roc export")]),
					pre([id("generated")], [text(model.generated)]),
				],
			),
			details(
				[],
				[
					summary([], [text("Document model and diagnostics")]),
					pre([id("model")], [text(model.details)]),
				],
			),
		],
	)
}

## A source edit invalidates the exact representation saved by a conversion.
expect {
	model = { ..Formats.initial, alternate: Exact(Formats.initial.view) }
	Formats.edit(model, "changed").alternate == NoAlternate
}
