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
	Action : { id : Str, value : Str }
	Ports : { snapshot : Port.Subscription({}, Snapshot), action : Port.Command(Action) }
	ports : Ports
	ports = {
		snapshot: Port.subscription({ name: "roclet/toolbar/state", delivery: Latest }),
		action: Port.command({ name: "roclet/toolbar/action" }),
	}
	registrations = Port.registrations(Toolbar.ports)

	Model : { snapshot : Snapshot, action : Engine.Outbox(Action) }
	Ctx : Engine.In(Engine.Root, Model)
	State : Engine.State(Ctx, Model)
	Control : Engine.Elem(Ctx)
	Attribute : Engine.Attr(Ctx)

	initial : Model
	initial = {
		snapshot: {
			title: "",
			two: False,
			engine_details: False,
			format: "roc",
			changing_format: False,
			mode: "notebook",
			theme: "system",
			save_status: "",
			can_undo: False,
			can_redo: False,
			can_open: False,
			can_save_as: False,
		},
		action: Engine.outbox({}),
	}

	effects : State -> List(Control)
	effects = |state| [
		Engine.watch(
			Engine.const({}),
			|_| [Toolbar.ports.snapshot.ask({})],
			state.on_result(
				|current, _, result| match result {
					Ok(snapshot) => { ..current, snapshot }
					Err(_) => current
				},
			),
		),
		Engine.on_post(state.signal().map(|current| current.action), |job| [Engine.command(Toolbar.ports.action.send(job))], Engine.ignore({})),
	]

	pressed : Bool -> Str
	pressed = |active| if (active) "true" else "false"

	click : State, Str, Str -> Attribute
	click = |state, id, value| Engine.on_click(
		state.update(
			|current| {
				if (id == "format" and (current.snapshot.changing_format or current.snapshot.format == value)) return current
				# Lock both choices in the click turn. Latest may coalesce a
				# quick conversion's pending and completed snapshots.
				snapshot = if (id == "format") { ..current.snapshot, changing_format: True } else current.snapshot
				{ snapshot, action: current.action.post({ id, value }) }
			},
		),
	)

	button : State, Str, Str, Str, List(Attribute) -> Control
	button = |state, id, label, keys, attrs| {
		content = if (keys.is_empty()) [Engine.text(label)] else [Engine.text("${label} "), Engine.element("kbd", [], [Engine.text(keys)])]
		Engine.element("button", [Engine.attr("id", id), Toolbar.click(state, id, "")].concat(attrs), content)
	}

	choice : State, Str, Str, Str -> Control
	choice = |state, group, value, label| {
		snapshot = state.signal().map(|current| current.snapshot)
		attrs = match group {
			"format" => [
				Engine.attr("data-format", value),
				Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.format == value))),
				Html.disabled(snapshot.map(|s| s.changing_format)),
			]
			"theme" => [
				Engine.attr("data-theme", value),
				Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.theme == value))),
			]
			_ => [Engine.attr("data-insert-category", value)]
		}
		Engine.element("button", attrs.append(Toolbar.click(state, group, value)), [Engine.text(label)])
	}

	choice_group : Str, Str, List(Control) -> Control
	choice_group = |id, label, options| Html.div(
		"menu-group",
		[
			Engine.element("span", [Engine.class("menu-label"), Engine.attr("id", "${id}-label")], [Engine.text(label)]),
			Engine.element("div", [Engine.attr("id", id), Engine.class("menu-choices"), Engine.attr("role", "group"), Engine.attr("aria-labelledby", "${id}-label")], options),
		],
	)

	divider : {} -> Control
	divider = |_| Engine.element("div", [Engine.class("menu-divider"), Engine.attr("role", "separator")], [])

	menu : State, Str, Str, List(Control) -> Control
	menu = |state, id, label, controls| {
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
			"document",
			"File",
			[
				Toolbar.button(state, "new", "New notebook", "", []),
				Toolbar.button(state, "open-local", "Open file…", "", [Html.hidden_s(snapshot.map(|s| if (s.can_open) Shown else Hidden))]),
				Engine.element(
					"label",
					[Engine.class("file-label")],
					[
						Engine.text("Import a copy…"),
						Engine.element(
							"input",
							[
								Engine.attr("id", "open"),
								Engine.attr("type", "file"),
								Engine.attr("accept", ".roc,.md,.roclet.zip,.zip,text/plain,text/markdown,application/zip"),
								Engine.attr("aria-label", "Open Roclet notebook"),
							],
							[],
						),
					],
				),
				Toolbar.button(state, "recent", "Open recent…", "", []),
				Toolbar.button(state, "open-gist", "Open GitHub Gist…", "", []),
				Toolbar.button(state, "rich-example", "Rich Outputs and Widgets example", "", []),
				Toolbar.divider({}),
				Toolbar.button(state, "save", "Save", "⌘ / Ctrl S", []),
				Toolbar.button(state, "save-as", "Save as…", "⇧ ⌘ / Ctrl S", [Html.hidden_s(snapshot.map(|s| if (s.can_save_as) Shown else Hidden))]),
				Toolbar.button(state, "recovery-copy", "Save a recovery copy", "", [Html.hidden_s(snapshot.map(|s| if (s.save_status.starts_with("Not saved")) Shown else Hidden))]),
				Toolbar.button(state, "download", "Download a copy", "", []),
				Toolbar.button(state, "share", "Export & share…", "", []),
				Toolbar.choice_group(
					"format",
					"File format",
					[
						Toolbar.choice(state, "format", "roc", "Roc"),
						Toolbar.choice(state, "format", "markdown", "Markdown"),
					],
				),
				Toolbar.divider({}),
				Toolbar.button(state, "attachments", "Attachments…", "", []),
				Toolbar.button(state, "project-files", "Project files…", "", []),
				Toolbar.button(state, "offline", "Offline & storage…", "", []),
				Engine.element("p", [], [Engine.text("Drafts are saved in this browser. Save writes to your chosen file. Downloads are separate copies.")]),
			],
		)
	}

	edit_menu : State -> Control
	edit_menu = |state| Toolbar.menu(
		state,
		"edit",
		"Edit",
		[
			Toolbar.button(state, "undo", "Undo", "⌘ / Ctrl Z", [Html.disabled(state.signal().map(|current| !current.snapshot.can_undo))]),
			Toolbar.button(state, "redo", "Redo", "⇧ ⌘ / Ctrl Z", [Html.disabled(state.signal().map(|current| !current.snapshot.can_redo))]),
			Toolbar.divider({}),
			Toolbar.button(state, "find", "Find & replace", "⌘ / Ctrl F", []),
		],
	)

	insert_menu : State -> Control
	insert_menu = |state| Toolbar.menu(
		state,
		"insert",
		"Insert",
		[
			Toolbar.button(state, "insert-code", "Code cell", "", []),
			Toolbar.button(state, "insert-markdown", "Markdown cell", "", []),
			Toolbar.divider({}),
			Toolbar.choice(state, "insert-category", "widgets", "Widget…"),
			Toolbar.choice(state, "insert-category", "charts", "Chart…"),
			Toolbar.choice(state, "insert-category", "outputs", "Rich output…"),
			Toolbar.choice(state, "insert-category", "code", "Code snippet…"),
		],
	)

	view_menu : State -> Control
	view_menu = |state| {
		snapshot = state.signal().map(|current| current.snapshot)
		Toolbar.menu(
			state,
			"view",
			"View",
			[
				Toolbar.button(state, "notebook-view", "Notebook view", "", [Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.mode == "notebook")))]),
				Toolbar.button(state, "source-view", "Source view", "", [Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.mode == "source")))]),
				Toolbar.button(state, "preview", "View runnable Roc", "", []),
				Toolbar.divider({}),
				Toolbar.button(state, "open-side", "Open side by side…", "", [Html.disabled(snapshot.map(|s| s.two))]),
				Toolbar.button(state, "close-side", "Close side panel", "", [Html.hidden_s(snapshot.map(|s| if (s.two) Shown else Hidden))]),
				Toolbar.button(state, "engine-details", "Show engine details", "", [Engine.attr_s("aria-pressed", snapshot.map(|s| Toolbar.pressed(s.engine_details)))]),
				Toolbar.divider({}),
				Toolbar.choice_group(
					"theme",
					"Theme",
					[
						Toolbar.choice(state, "theme", "system", "System"),
						Toolbar.choice(state, "theme", "light", "Light"),
						Toolbar.choice(state, "theme", "dark", "Dark"),
					],
				),
			],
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
							"help",
							"Help",
							[
								Toolbar.button(state, "shortcuts", "Keyboard shortcuts", "?", []),
								playground.to_elem(),
							],
						),
					],
				),
			].concat(Toolbar.effects(state)),
		)
	}

	root : {} -> Engine.Elem(Engine.Root)
	root = |_| Engine.state(Toolbar.initial, Toolbar.view)
}
