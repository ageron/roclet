import pf.Engine
import pf.Html
import pf.Port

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
	Job : [Idle, Opening(Engine.File), Working(Action, Request)]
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
	Ports : {
		request : Port.Call(Request, Reply),
		open : Port.Call(Engine.File, Reply),
		download : Port.Command(Download),
	}
	ports : Ports
	ports = {
		request: Port.call({ name: "roclet/formats/request" }),
		open: Port.call({ name: "roclet/formats/open" }),
		download: Port.command({ name: "roclet/formats/download" }),
	}

	Model : {
		view : View,
		alternate : [NoAlternate, Exact(View)],
		job : Job,
		download : Engine.Outbox(Download),
		status : Str,
		output : Str,
		generated : Str,
		details : Str,
	}
	Ctx : Engine.In(Engine.Root, Model)
	State : Engine.State(Ctx, Model)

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

	initial : Model
	initial = {
		view: { source: example, format: Roc, context: Plain },
		alternate: NoAlternate,
		job: Working(
			Prepare,
			{
				action: "parse",
				source: "",
				format: "roc",
				target: "roc",
				context: Plain,
			},
		),
		download: Engine.outbox({}),
		status: "Preparing the document engine…",
		output: "",
		generated: "",
		details: "",
	}

	name : Format -> Str
	name = |format| if (format == Roc) "roc" else "markdown"

	clear : Model, Str -> Model
	clear = |model, status| {
		..model,
		status,
		job: Idle,
		output: "",
		generated: "",
		details: "",
	}

	edit : Model, Str -> Model
	edit = |model, source| {
		view = { ..model.view, source }
		{
			..clear(model, "Source changed. Previous results cleared."),
			view,
			alternate: NoAlternate,
		}
	}

	reinterpret : Model, Str -> Model
	reinterpret = |model, value| {
		format = if (value == "markdown") Markdown else Roc
		view = { ..model.view, format, context: Plain }
		{
			..clear(model, "Source interpretation changed."),
			view,
			alternate: NoAlternate,
		}
	}

	selected : Model, Engine.Received -> Model
	selected = |model, selection| match selection.files.first() {
		Ok(file) => { ..clear(model, "Opening notebook…"), job: Opening(file) }
		Err(_) => model
	}

	perform : Model, Action -> Model
	perform = |model, action| {
		view = model.view
		format = name(view.format)
		{ operation, target, status } = match action {
			Convert => {
				match model.alternate {
					Exact(previous) => return {
						..clear(model, "Format switched · original text restored."),
						view: previous,
						alternate: Exact(view),
					}
					NoAlternate => {}
				}
				{
					operation: "view",
					target: if (view.format == Roc) "markdown" else "roc",
					status: "Converting…",
				}
			}
			Check => {
				operation: "check",
				target: format,
				status: "Checking…",
			}
			Run => {
				operation: "run",
				target: format,
				status: "Running…",
			}
			Inspect | Prepare => {
				operation: "parse",
				target: format,
				status: "Inspecting…",
			}
			Preview => {
				operation: "export",
				target: "roc",
				status: "Preparing runnable Roc…",
			}
			Save => {
				operation: "export",
				target: format,
				status: "Saving…",
			}
		}
		context = if (view.format == Markdown) view.context else Plain
		request = {
			action: operation,
			format,
			target,
			context,
			source: view.source,
		}
		{ ..clear(model, status), job: Working(action, request) }
	}

	response_text : Response -> Str
	response_text = |reply| {
		events = reply.events.map(|e| if (e.kind == "dbg") "dbg: ${e.message}" else e.message)
		lines = events.concat(reply.diagnostics.map(|d| "${d.title}: ${d.message}"))
		Str.join_with(if (reply.failure.is_empty()) lines else lines.append(reply.failure), "\n")
	}

	completed : Model, { action : Action, reply : Response } -> Model
	completed = |model, { action, reply }| {
		if action == Prepare {
			if (reply.status == "ok") return clear(model, "Ready. All operations run locally.")
			return clear(model, if (reply.failure.is_empty()) "Document engine could not start." else reply.failure)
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
				{
					..done,
					view: { format, source: reply.source, context },
					alternate: Exact(model.view),
				}
			}
			Preview => { ..done, generated: reply.source }
			Save if reply.has_model and reply.has_source => {
				filename = if (model.view.format == Roc) "notebook.roc" else "notebook.md"
				{ ..done, download: model.download.post({ filename, source: reply.source }) }
			}
			_ => done
		}
	}

	answered : Model, Job, Try(Reply, Port.Error) -> Model
	answered = |model, job, answer| match (job, answer) {
		(Working(action, _), Ok(Done(reply))) => completed(model, { action, reply })
		(Opening(_), Ok(Opened(file))) => {
			format = if (file.name.with_ascii_lowercased().ends_with(".roc")) Roc else Markdown
			view = { source: file.source, format, context: Plain }
			{
				..clear(model, "Opened ${file.name}. Saved outputs have not been verified."),
				view,
				alternate: NoAlternate,
			}
		}
		(_, Ok(Failed(message))) => clear(model, message)
		_ => clear(model, "The document operation failed. Please try again.")
	}

	commands : State -> Engine.Elem(Ctx)
	commands = |state| {
		button = |label, key, action| Html.button(label, [Engine.attr("data-action", key)], state.update(|model| perform(model, action)))
		Engine.element(
			"nav",
			[Engine.attr("aria-label", "Document actions")],
			[
				button("Inspect cells", "parse", Inspect),
				button("Check", "check", Check),
				button("Run", "run", Run),
				button("Convert format", "convert", Convert),
				button("Preview runnable Roc", "export", Preview),
				Html.button("Stop", [Engine.attr("id", "stop")], state.update(|model| clear(model, "Stopped."))),
				Html.button("Save source", [Engine.attr("id", "download")], state.update(|model| perform(model, Save))),
			],
		)
	}

	render : State -> Engine.Elem(Ctx)
	render = |state| {
		model = state.signal()
		intro : Html.Markup(Ctx)
		intro =
			\\<p class="note">Edit the same Roclet notebook as Roc or Markdown. Switching back without edits restores your exact text. Generated code appears only in the runnable export. Execution stays in your browser.</p>

		Engine.element(
			"main",
			[],
			[
				intro.to_elem(),
				Engine.element(
					"nav",
					[Engine.attr("aria-label", "Source options")],
					[
						Engine.element(
							"label",
							[],
							[
								Engine.text("Source"),
								Engine.element(
									"select",
									[
										Engine.attr("id", "format"),
										Engine.prop_s(Engine.Prop.value, model.map(|m| name(m.view.format))),
										Html.on_change(state.set_value(reinterpret)),
									],
									[
										Engine.element("option", [Engine.prop(Engine.Prop.value, "roc")], [Engine.text("Roc")]),
										Engine.element("option", [Engine.prop(Engine.Prop.value, "markdown")], [Engine.text("Markdown")]),
									],
								),
							],
						),
						Engine.element(
							"label",
							[],
							[
								Engine.text("Open"),
								Engine.element(
									"input",
									[
										Engine.attr("id", "open"),
										Engine.attr("type", "file"),
										Engine.attr("accept", ".roc,.md,.markdown"),
										Engine.on_files(Change, state.set_value(selected)),
									],
									[],
								),
							],
						),
					],
				),
				Html.textarea(Engine.const("Roclet notebook source"), model.map(|m| m.view.source), [Engine.attr("id", "source"), Engine.attr("spellcheck", "false")], state.set_value(edit)),
				commands(state),
				Html.p_s(model.map(|m| m.status), [Engine.attr("id", "status"), Engine.attr("role", "status")]),
				Html.pre_s(model.map(|m| m.output), [Engine.attr("id", "output"), Engine.attr("aria-live", "polite")]),
				Engine.element(
					"details",
					[Engine.attr("id", "generated-details"), Html.boolean("open", model.map(|m| !m.generated.is_empty()))],
					[
						Engine.element("summary", [], [Engine.text("Runnable Roc export")]),
						Html.pre_s(model.map(|m| m.generated), [Engine.attr("id", "generated")]),
					],
				),
				Engine.element(
					"details",
					[],
					[
						Engine.element("summary", [], [Engine.text("Document model and diagnostics")]),
						Html.pre_s(model.map(|m| m.details), [Engine.attr("id", "model")]),
					],
				),
				# Changing jobs or returning to Idle cancels the previous port call,
				# including on edit, Stop and file selection. Late replies are dropped.
				Engine.watch_latest(
					model.map(|m| m.job),
					|job| match job {
						Idle => []
						Opening(file) => [ports.open.ask(file)]
						Working(_, request) => [ports.request.ask(request)]
					},
					state.on_result(answered),
				),
				Engine.on_post(model.map(|m| m.download), |job| [Engine.command(ports.download.send(job))], Engine.ignore({})),
			],
		)
	}

	program : Engine.Program({})
	program = Engine.program(|| Engine.state(initial, render)).with_ports(Port.registrations(ports))
}

## A source edit invalidates the exact representation saved by a conversion.
expect {
	model = { ..Formats.initial, alternate: Exact(Formats.initial.view) }
	Formats.edit(model, "changed").alternate == NoAlternate
}
