import Workbench
import html.Html exposing [a, button, details, div, header, img, input, label, nav, p, span, summary, text]
import html.Attribute as Attr exposing [accept, alt, aria, class, data, disabled, height, hidden, href, id, role, src, type, width]
import html.Event
import pf.Effect
import pf.Sub
import pf.Wire

Toolbar := [].{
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

	Model : { workspace : Workspace }

	Msg : [
		WorkspaceUpdated(Try(Workspace, Wire.Problem)),
		Trigger(Action),
		TabKey([Left, Right], Attr.KeyEvent),
	]

	empty : Panel
	empty = {
		notebook: "",
		title: "",
		status: "",
		save_status: "",
		busy: Bool.False,
		format: "roc",
		mode: "notebook",
		can_undo: Bool.False,
		can_redo: Bool.False,
	}

	start : Workspace
	start = {
		binding: "",
		left: empty,
		right: empty,
		active: "left",
		count: 1,
		narrow: Bool.False,
		engine_details: Bool.False,
		changing_format: Bool.False,
		theme: "system",
		can_open: Bool.False,
		can_save_as: Bool.False,
	}

	panel : Workspace -> Panel
	panel = |w| if (w.active == "right") w.right else w.left

	initial : Model
	initial = { workspace: start }

	subscriptions : Model -> List(Sub(Msg))
	subscriptions = |_| [
		Sub.listen("roclet/studio/workspace", [], |bytes| WorkspaceUpdated(decode_workspace(bytes))),
	]

	encode_panel : Wire.Writer, Panel -> Wire.Writer
	encode_panel = |w, p| w
		.str(p.notebook)
		.str(p.title)
		.str(p.status)
		.str(p.save_status)
		.bool(p.busy)
		.str(p.format)
		.str(p.mode)
		.bool(p.can_undo)
		.bool(p.can_redo)

	encode_workspace : Workspace -> List(U8)
	encode_workspace = |ws| encode_panel(encode_panel(Wire.writer({}).str(ws.binding), ws.left), ws.right)
		.str(ws.active)
		.u32(ws.count)
		.bool(ws.narrow)
		.bool(ws.engine_details)
		.bool(ws.changing_format)
		.str(ws.theme)
		.bool(ws.can_open)
		.bool(ws.can_save_as)
		.done()

	decode_panel : Wire.Reader -> Try((Panel, Wire.Reader), Wire.Problem)
	decode_panel = |r| {
		(notebook, r1) = r.str_strict()?
		(title, r2) = r1.str_strict()?
		(status, r3) = r2.str_strict()?
		(save_status, r4) = r3.str_strict()?
		(busy, r5) = r4.bool()?
		(format, r6) = r5.str_strict()?
		(mode, r7) = r6.str_strict()?
		(can_undo, r8) = r7.bool()?
		(can_redo, r9) = r8.bool()?
		Ok(({ notebook, title, status, save_status, busy, format, mode, can_undo, can_redo }, r9))
	}

	decode_workspace : List(U8) -> Try(Workspace, Wire.Problem)
	decode_workspace = |bytes| {
		(binding, r1) = Wire.reader(bytes).str_strict()?
		(left, r2) = decode_panel(r1)?
		(right, r3) = decode_panel(r2)?
		(active, r4) = r3.str_strict()?
		(count, r5) = r4.u32()?
		(narrow, r6) = r5.bool()?
		(engine_details, r7) = r6.bool()?
		(changing_format, r8) = r7.bool()?
		(theme, r9) = r8.str_strict()?
		(can_open, r10) = r9.bool()?
		(can_save_as, r11) = r10.bool()?
		r11.finish()?
		Ok({ binding, left, right, active, count, narrow, engine_details, changing_format, theme, can_open, can_save_as })
	}

	command_effect : Command -> Effect(Msg)
	command_effect = |cmd| Effect.send(
		"roclet/studio/command",
		Wire.writer({}).str(cmd.id).str(cmd.value).str(cmd.slot).str(cmd.notebook).str(cmd.binding).done(),
	)

	pressed : Bool -> Str
	pressed = |active| if (active) "true" else "false"

	## Commands name the panel and notebook that rendered the control.
	## The host checks the binding synchronously before invoking a browser API.
	dispatch : Model, Action -> (Model, List(Effect(Msg)))
	dispatch = |current, { id: action_id, value }| {
		w = current.workspace
		target = panel(w)
		notebook = target.notebook
		page = match action_id {
			"activate" | "open-side" | "close-side" | "engine-details" | "shortcuts" | "offline" | "theme" => Bool.True
			_ => Bool.False
		}
		if (action_id == "activate" and Workbench.layout(w.count, w.narrow) != Tabs) return (current, [])
		if (action_id == "open-side" and w.count == 2 or action_id == "close-side" and w.count != 2) return (current, [])
		if (action_id == "undo" and !target.can_undo or action_id == "redo" and !target.can_redo) return (current, [])
		if (action_id == "format" and (w.changing_format or target.format == value)) return (current, [])
		action = if (notebook.is_empty() and !page) "unavailable" else action_id
		workspace = if (action == "format") { ..w, changing_format: Bool.True } else w
		(
			{ workspace: workspace },
			[command_effect({ id: action, value, slot: w.active, notebook, binding: w.binding })],
		)
	}

	Button := {
		id : Str,
		label : Str,
		keys : Str ?? "",
		attrs : List(Attr.Attribute(Msg)) ?? [],
	}

	action_button : Button -> Html.Html(Msg)
	action_button = |{ id: btn_id, label: btn_label, keys, attrs }| {
		content = if (keys.is_empty()) [text(btn_label)] else [text("${btn_label} "), Html.element("kbd", [], [text(keys)])]
		button([id(btn_id), Event.on_click(Trigger({ id: btn_id, value: "" }))].concat(attrs), content)
	}

	choice : Workspace, [Format, Theme, InsertCategory], Str, Str -> Html.Html(Msg)
	choice = |w, group, val, btn_label| {
		(action_id, attrs) = match group {
			Format => (
				"format",
				[
					data("format", val),
					aria("pressed", pressed(panel(w).format == val)),
					disabled(w.changing_format),
				],
			)
			Theme => (
				"theme",
				[
					data("theme", val),
					aria("pressed", pressed(w.theme == val)),
				],
			)
			InsertCategory => ("insert-category", [data("insert-category", val)])
		}
		button(attrs.append(Event.on_click(Trigger({ id: action_id, value: val }))), [text(btn_label)])
	}

	choice_group : Str, Str, List(Html.Html(Msg)) -> Html.Html(Msg)
	choice_group = |group_id, group_label, options| div(
		[class("menu-group")],
		[
			span([class("menu-label"), id("${group_id}-label")], [text(group_label)]),
			div([id(group_id), class("menu-choices"), role("group"), aria("labelledby", "${group_id}-label")], options),
		],
	)

	divider : {} -> Html.Html(Msg)
	divider = |_| div([class("menu-divider"), role("separator")], [])

	menu : Workspace, Str, Str, List(Html.Html(Msg)) -> Html.Html(Msg)
	menu = |w, menu_id, menu_label, controls| {
		target = p(
			[class("menu-target"), hidden(w.count != 2)],
			[text(if (w.count == 2) "For: ${panel(w).title}" else "")],
		)
		details(
			[class("popover"), id("${menu_id}-menu")],
			[
				summary([aria("label", "${menu_label} menu")], [text(menu_label)]),
				div([class("menu-panel")], [target].concat(controls)),
			],
		)
	}

	file_menu : Workspace -> Html.Html(Msg)
	file_menu = |w| menu(
		w,
		"document",
		"File",
		[
			action_button({ id: "new", label: "New notebook" }),
			action_button({ id: "open-local", label: "Open file…", attrs: [hidden(!w.can_open)] }),
			label(
				[class("file-label")],
				[
					text("Import a copy…"),
					input([
						id("open"),
						disabled(panel(w).notebook.is_empty()),
						type("file"),
						accept(".roc,.md,.roclet.zip,.zip,text/plain,text/markdown,application/zip"),
						aria("label", "Open Roclet notebook"),
					]),
				],
			),
			action_button({ id: "recent", label: "Open recent…" }),
			action_button({ id: "open-gist", label: "Open GitHub Gist…" }),
			action_button({ id: "rich-example", label: "Rich Outputs and Widgets example" }),
			divider({}),
			action_button({ id: "save", label: "Save", keys: "⌘ / Ctrl S" }),
			action_button({ id: "save-as", label: "Save as…", keys: "⇧ ⌘ / Ctrl S", attrs: [hidden(!w.can_save_as)] }),
			action_button({ id: "recovery-copy", label: "Save a recovery copy", attrs: [hidden(!panel(w).save_status.starts_with("Not saved"))] }),
			action_button({ id: "download", label: "Download a copy" }),
			action_button({ id: "share", label: "Export & share…" }),
			choice_group(
				"format",
				"File format",
				[
					choice(w, Format, "roc", "Roc"),
					choice(w, Format, "markdown", "Markdown"),
				],
			),
			divider({}),
			action_button({ id: "attachments", label: "Attachments…" }),
			action_button({ id: "project-files", label: "Project files…" }),
			action_button({ id: "offline", label: "Offline & storage…" }),
			p([], [text("Drafts are saved in this browser. Save writes to your chosen file. Downloads are separate copies.")]),
		],
	)

	edit_menu : Workspace -> Html.Html(Msg)
	edit_menu = |w| menu(
		w,
		"edit",
		"Edit",
		[
			action_button({ id: "undo", label: "Undo", keys: "⌘ / Ctrl Z", attrs: [disabled(!panel(w).can_undo)] }),
			action_button({ id: "redo", label: "Redo", keys: "⇧ ⌘ / Ctrl Z", attrs: [disabled(!panel(w).can_redo)] }),
			divider({}),
			action_button({ id: "find", label: "Find & replace", keys: "⌘ / Ctrl F" }),
		],
	)

	insert_menu : Workspace -> Html.Html(Msg)
	insert_menu = |w| menu(
		w,
		"insert",
		"Insert",
		[
			action_button({ id: "insert-code", label: "Code cell" }),
			action_button({ id: "insert-markdown", label: "Markdown cell" }),
			divider({}),
			choice(w, InsertCategory, "widgets", "Widget…"),
			choice(w, InsertCategory, "charts", "Chart…"),
			choice(w, InsertCategory, "outputs", "Rich output…"),
			choice(w, InsertCategory, "code", "Code snippet…"),
		],
	)

	view_menu : Workspace -> Html.Html(Msg)
	view_menu = |w| menu(
		w,
		"view",
		"View",
		[
			action_button({ id: "notebook-view", label: "Notebook view", attrs: [aria("pressed", pressed(panel(w).mode == "notebook"))] }),
			action_button({ id: "source-view", label: "Source view", attrs: [aria("pressed", pressed(panel(w).mode == "source"))] }),
			action_button({ id: "preview", label: "View runnable Roc" }),
			divider({}),
			action_button({ id: "open-side", label: "Open side by side…", attrs: [disabled(w.count == 2)] }),
			action_button({ id: "close-side", label: "Close side panel", attrs: [hidden(w.count != 2)] }),
			action_button({ id: "engine-details", label: "Show engine details", attrs: [aria("pressed", pressed(w.engine_details))] }),
			divider({}),
			choice_group(
				"theme",
				"Theme",
				[
					choice(w, Theme, "system", "System"),
					choice(w, Theme, "light", "Light"),
					choice(w, Theme, "dark", "Dark"),
				],
			),
		],
	)

	view : Model -> Html.Html(Msg)
	view = |model| {
		w = model.workspace
		header(
			[class("document-bar")],
			[
				a([class("logo"), href("../?home=1"), aria("label", "Roclet home")], [img([src("./assets/roclet-logo.png"), width(127), height(128), alt("")])]),
				a([class("brand"), href("../?home=1")], [text("Roclet")]),
				nav(
					[class("header-menus"), aria("label", "Notebook menus")],
					[
						file_menu(w),
						edit_menu(w),
						insert_menu(w),
						view_menu(w),
						menu(
							w,
							"help",
							"Help",
							[
								action_button({ id: "shortcuts", label: "Keyboard shortcuts", keys: "?" }),
								a([href("./formats.html")], [text("Format playground ↗")]),
							],
						),
					],
				),
			],
		)
	}
}
