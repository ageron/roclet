import Workbench
import pf.Engine
import pf.Html
import pf.Port

Toolbar := [].{
	Snapshot : {
		title : Str,
		two : Bool,
		engine_details : Bool,
		format : Str,
		changing_format : Bool,
		mode : Str,
		theme : Str,
		save_status : Str,
		can_undo : Bool,
		can_redo : Bool,
		can_open : Bool,
		can_save_as : Bool,
	}
	Panel : {
		notebook : Str,
		title : Str,
		status : Str,
		save_status : Str,
		busy : Bool,
		format : Str,
		mode : Str,
		can_undo : Bool,
		can_redo : Bool,
	}
	Workspace : {
		binding : Str,
		left : Panel,
		right : Panel,
		active : Str,
		count : U32,
		narrow : Bool,
		engine_details : Bool,
		changing_format : Bool,
		theme : Str,
		can_open : Bool,
		can_save_as : Bool,
	}
	Action : { id : Str, value : Str }
	Command : { id : Str, value : Str, slot : Str, notebook : Str, binding : Str }
	Ports : { workspace : Port.Subscription({}, Workspace), action : Port.Command(Command) }
	ports : Ports
	ports = {
		workspace: Port.subscription({ name: "roclet/studio/workspace", delivery: Latest }),
		action: Port.command({ name: "roclet/studio/command" }),
	}
	registrations = Port.registrations(Toolbar.ports)

	Model : { workspace : Workspace, snapshot : Snapshot, action : Engine.Outbox(Command) }
	Ctx : Engine.In(Engine.Root, Model)
	State : Engine.State(Ctx, Model)
	Control : Engine.Elem(Ctx)
	Attribute : Engine.Attr(Ctx)

	empty : Panel
	empty = {
		notebook: "",
		title: "",
		status: "",
		save_status: "",
		busy: False,
		format: "roc",
		mode: "notebook",
		can_undo: False,
		can_redo: False,
	}

	start : Workspace
	start = {
		binding: "",
		left: Toolbar.empty,
		right: Toolbar.empty,
		active: "left",
		count: 1,
		narrow: False,
		engine_details: False,
		changing_format: False,
		theme: "system",
		can_open: False,
		can_save_as: False,
	}

	panel : Workspace -> Panel
	panel = |w| if (w.active == "right") w.right else w.left

	snapshot_of : Workspace -> Snapshot
	snapshot_of = |w| {
		target = Toolbar.panel(w)
		{
			title: target.title,
			two: w.count == 2,
			engine_details: w.engine_details,
			format: target.format,
			changing_format: w.changing_format,
			mode: target.mode,
			theme: w.theme,
			save_status: target.save_status,
			can_undo: target.can_undo,
			can_redo: target.can_redo,
			can_open: w.can_open,
			can_save_as: w.can_save_as,
		}
	}

	initial : Model
	initial = {
		workspace: Toolbar.start,
		snapshot: Toolbar.snapshot_of(Toolbar.start),
		action: Engine.outbox({}),
	}

	effects : State -> List(Control)
	effects = |state| [
		Engine.watch(
			Engine.const({}),
			|_| [Toolbar.ports.workspace.ask({})],
			state.on_result(
				|current, _, result| match result {
					Ok(workspace) => { ..current, workspace, snapshot: Toolbar.snapshot_of(workspace) }
					Err(_) => current
				},
			),
		),
		Engine.on_post(state.signal().map(|current| current.action), |job| [Engine.command(Toolbar.ports.action.send(job))], Engine.ignore({})),
	]

	pressed : Bool -> Str
	pressed = |active| if (active) "true" else "false"

	## Commands name the panel and notebook that rendered the control.
	## The host checks the binding synchronously before invoking a browser API.
	dispatch : Model, Action -> Model
	dispatch = |current, { id, value }| {
		w = current.workspace
		s = current.snapshot
		notebook = Toolbar.panel(w).notebook
		page = match id {
			"activate" | "open-side" | "close-side" | "engine-details" | "shortcuts" | "offline" | "theme" => True
			_ => False
		}
		if (id == "activate" and Workbench.layout(w.count, w.narrow) != Tabs) return current
		if (id == "open-side" and s.two or id == "close-side" and !s.two) return current
		if (id == "undo" and !s.can_undo or id == "redo" and !s.can_redo) return current
		if (id == "format" and (s.changing_format or s.format == value)) return current
		action = if (notebook.is_empty() and !page) "unavailable" else id
		snapshot = if (action == "format") { ..s, changing_format: True } else s
		{ ..current, snapshot, action: current.action.post({ id: action, value, slot: w.active, notebook, binding: w.binding }) }
	}

	click : State, Action -> Attribute
	click = |state, action| Engine.on_click(state.update(|current| Toolbar.dispatch(current, action)))

	Button := {
		id : Str,
		label : Str,
		keys : Str ?? "",
		attrs : List(Attribute) ?? [],
	}

	button : State, Button -> Control
	button = |state, { id, label, keys, attrs }| {
		content = if (keys.is_empty()) [Engine.text(label)] else [Engine.text("${label} "), Engine.element("kbd", [], [Engine.text(keys)])]
		Engine.element("button", [Engine.attr("id", id), Toolbar.click(state, { id, value: "" })].concat(attrs), content)
	}

	choice : State,
	{
		group : [Format, Theme, InsertCategory],
		value : Str,
		label : Str,
	} -> Control
	choice = |state, { group, value, label }| {
		snapshot = state.signal().map(|current| current.snapshot)
		attrs = match group {
			Format => [
				Engine.attr("data-format", value),
				Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.format == value))),
				Html.disabled(snapshot.map(|s| s.changing_format)),
			]
			Theme => [
				Engine.attr("data-theme", value),
				Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.theme == value))),
			]
			InsertCategory => [Engine.attr("data-insert-category", value)]
		}
		id = match group {
			Format => "format"
			Theme => "theme"
			InsertCategory => "insert-category"
		}
		Engine.element("button", attrs.append(Toolbar.click(state, { id, value })), [Engine.text(label)])
	}

	choice_group : {
		id : Str,
		label : Str,
		options : List(Control),
	} -> Control
	choice_group = |{ id, label, options }| Html.div(
		"menu-group",
		[
			Engine.element("span", [Engine.class("menu-label"), Engine.attr("id", "${id}-label")], [Engine.text(label)]),
			Engine.element("div", [Engine.attr("id", id), Engine.class("menu-choices"), Engine.attr("role", "group"), Engine.attr("aria-labelledby", "${id}-label")], options),
		],
	)

	divider : {} -> Control
	divider = |_| Engine.element("div", [Engine.class("menu-divider"), Engine.attr("role", "separator")], [])

	menu : State,
	{
		id : Str,
		label : Str,
		controls : List(Control),
	} -> Control
	menu = |state, { id, label, controls }| {
		model = state.signal()
		target = Html.p_s(
			model.map(|current| if (current.snapshot.two) "For: ${current.snapshot.title}" else ""),
			[Engine.class("menu-target"), Html.hidden_s(model.map(|current| if (current.snapshot.two) Shown else Hidden))],
		)
		Engine.element(
			"details",
			[Engine.class("popover"), Engine.attr("id", "${id}-menu")],
			[
				Engine.element("summary", [Engine.attr("aria-label", "${label} menu")], [Engine.text(label)]),
				Html.div("menu-panel", [target].concat(controls)),
			],
		)
	}

	file_menu : State -> Control
	file_menu = |state| {
		snapshot = state.signal().map(|current| current.snapshot)
		Toolbar.menu(
			state,
			{
				id: "document",
				label: "File",
				controls: [
					Toolbar.button(state, { id: "new", label: "New notebook" }),
					Toolbar.button(
						state,
						{
							id: "open-local",
							label: "Open file…",
							attrs: [Html.hidden_s(snapshot.map(|s| if (s.can_open) Shown else Hidden))],
						},
					),
					Engine.element(
						"label",
						[Engine.class("file-label")],
						[
							Engine.text("Import a copy…"),
							Engine.element(
								"input",
								[
									Engine.attr("id", "open"),
									Html.disabled(state.signal().map(|m| Toolbar.panel(m.workspace).notebook.is_empty())),
									Engine.attr("type", "file"),
									Engine.attr("accept", ".roc,.md,.roclet.zip,.zip,text/plain,text/markdown,application/zip"),
									Engine.attr("aria-label", "Open Roclet notebook"),
								],
								[],
							),
						],
					),
					Toolbar.button(state, { id: "recent", label: "Open recent…" }),
					Toolbar.button(state, { id: "open-gist", label: "Open GitHub Gist…" }),
					Toolbar.button(state, { id: "rich-example", label: "Rich Outputs and Widgets example" }),
					Toolbar.divider({}),
					Toolbar.button(
						state,
						{
							id: "save",
							label: "Save",
							keys: "⌘ / Ctrl S",
						},
					),
					Toolbar.button(
						state,
						{
							id: "save-as",
							label: "Save as…",
							keys: "⇧ ⌘ / Ctrl S",
							attrs: [Html.hidden_s(snapshot.map(|s| if (s.can_save_as) Shown else Hidden))],
						},
					),
					Toolbar.button(
						state,
						{
							id: "recovery-copy",
							label: "Save a recovery copy",
							attrs: [Html.hidden_s(snapshot.map(|s| if (s.save_status.starts_with("Not saved")) Shown else Hidden))],
						},
					),
					Toolbar.button(state, { id: "download", label: "Download a copy" }),
					Toolbar.button(state, { id: "share", label: "Export & share…" }),
					Toolbar.choice_group({
						id: "format",
						label: "File format",
						options: [
							Toolbar.choice(
								state,
								{
									group: Format,
									value: "roc",
									label: "Roc",
								},
							),
							Toolbar.choice(
								state,
								{
									group: Format,
									value: "markdown",
									label: "Markdown",
								},
							),
						],
					}),
					Toolbar.divider({}),
					Toolbar.button(state, { id: "attachments", label: "Attachments…" }),
					Toolbar.button(state, { id: "project-files", label: "Project files…" }),
					Toolbar.button(state, { id: "offline", label: "Offline & storage…" }),
					Engine.element("p", [], [Engine.text("Drafts are saved in this browser. Save writes to your chosen file. Downloads are separate copies.")]),
				],
			},
		)
	}

	edit_menu : State -> Control
	edit_menu = |state| Toolbar.menu(
		state,
		{
			id: "edit",
			label: "Edit",
			controls: [
				Toolbar.button(
					state,
					{
						id: "undo",
						label: "Undo",
						keys: "⌘ / Ctrl Z",
						attrs: [Html.disabled(state.signal().map(|current| !current.snapshot.can_undo))],
					},
				),
				Toolbar.button(
					state,
					{
						id: "redo",
						label: "Redo",
						keys: "⇧ ⌘ / Ctrl Z",
						attrs: [Html.disabled(state.signal().map(|current| !current.snapshot.can_redo))],
					},
				),
				Toolbar.divider({}),
				Toolbar.button(
					state,
					{
						id: "find",
						label: "Find & replace",
						keys: "⌘ / Ctrl F",
					},
				),
			],
		},
	)

	insert_menu : State -> Control
	insert_menu = |state| Toolbar.menu(
		state,
		{
			id: "insert",
			label: "Insert",
			controls: [
				Toolbar.button(state, { id: "insert-code", label: "Code cell" }),
				Toolbar.button(state, { id: "insert-markdown", label: "Markdown cell" }),
				Toolbar.divider({}),
				Toolbar.choice(
					state,
					{
						group: InsertCategory,
						value: "widgets",
						label: "Widget…",
					},
				),
				Toolbar.choice(
					state,
					{
						group: InsertCategory,
						value: "charts",
						label: "Chart…",
					},
				),
				Toolbar.choice(
					state,
					{
						group: InsertCategory,
						value: "outputs",
						label: "Rich output…",
					},
				),
				Toolbar.choice(
					state,
					{
						group: InsertCategory,
						value: "code",
						label: "Code snippet…",
					},
				),
			],
		},
	)

	view_menu : State -> Control
	view_menu = |state| {
		snapshot = state.signal().map(|current| current.snapshot)
		Toolbar.menu(
			state,
			{
				id: "view",
				label: "View",
				controls: [
					Toolbar.button(
						state,
						{
							id: "notebook-view",
							label: "Notebook view",
							attrs: [Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.mode == "notebook")))],
						},
					),
					Toolbar.button(
						state,
						{
							id: "source-view",
							label: "Source view",
							attrs: [Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.mode == "source")))],
						},
					),
					Toolbar.button(state, { id: "preview", label: "View runnable Roc" }),
					Toolbar.divider({}),
					Toolbar.button(
						state,
						{
							id: "open-side",
							label: "Open side by side…",
							attrs: [Html.disabled(snapshot.map(|s| s.two))],
						},
					),
					Toolbar.button(
						state,
						{
							id: "close-side",
							label: "Close side panel",
							attrs: [Html.hidden_s(snapshot.map(|s| if (s.two) Shown else Hidden))],
						},
					),
					Toolbar.button(
						state,
						{
							id: "engine-details",
							label: "Show engine details",
							attrs: [Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.engine_details)))],
						},
					),
					Toolbar.divider({}),
					Toolbar.choice_group({
						id: "theme",
						label: "Theme",
						options: [
							Toolbar.choice(
								state,
								{
									group: Theme,
									value: "system",
									label: "System",
								},
							),
							Toolbar.choice(
								state,
								{
									group: Theme,
									value: "light",
									label: "Light",
								},
							),
							Toolbar.choice(
								state,
								{
									group: Theme,
									value: "dark",
									label: "Dark",
								},
							),
						],
					}),
				],
			},
		)
	}

	view : State -> Control
	view = |state| {
		logo : Html.Markup(Ctx)
		logo = "<a class='logo' href='../?home=1' aria-label='Roclet home'><img src='./assets/roclet-logo.png' width='127' height='128' alt=''></a>"
		brand : Html.Markup(Ctx)
		brand = "<a class='brand' href='../?home=1'>Roclet</a>"
		playground : Html.Markup(Ctx)
		playground = "<a href='./formats.html'>Format playground ↗</a>"
		Engine.element(
			"header",
			[Engine.class("document-bar")],
			[
				logo.to_elem(),
				brand.to_elem(),
				Engine.element(
					"nav",
					[Engine.class("header-menus"), Engine.attr("aria-label", "Notebook menus")],
					[
						Toolbar.file_menu(state),
						Toolbar.edit_menu(state),
						Toolbar.insert_menu(state),
						Toolbar.view_menu(state),
						Toolbar.menu(
							state,
							{
								id: "help",
								label: "Help",
								controls: [
									Toolbar.button(
										state,
										{
											id: "shortcuts",
											label: "Keyboard shortcuts",
											keys: "?",
										},
									),
									playground.to_elem(),
								],
							},
						),
					],
				),
			].concat(Toolbar.effects(state)),
		)
	}
}
