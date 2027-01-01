import html.Html exposing [a, br, button, code, dd, details, dialog, div, dl, dt, form, h2, h3, hr, input, label, nav, option, p, pre, section, select, small, span, strong, summary, textarea, text]
import html.Attribute as Attr exposing [accept, aria, attribute, autocomplete, boolean, checked, class, data, for_, hidden, href, id, multiple, placeholder, readonly, required, role, rows, target, type, value]

Dialogs := [].{
	close_button : Str -> Html.Html(msg)
	close_button = |label_text| button([boolean("data-close", Bool.True), aria("label", label_text)], [text("×")])

	title_bar : Str, Str, Str -> Html.Html(msg)
	title_bar = |title_id, heading, close_label| div(
		[class("dialog-title")],
		[
			h2([id(title_id)], [text(heading)]),
			close_button(close_label),
		],
	)

	shortcut : Str, Str -> List(Html.Html(msg))
	shortcut = |keys, description| [dt([], [text(keys)]), dd([], [text(description)])]

	view : {} -> Html.Html(msg)
	view = |_| div(
		[class("dialogs")],
		[
			snippet({}),
			navigation_help({}),
			recent({}),
			shortcuts({}),
			share({}),
			offline({}),
			attachments({}),
			gist({}),
			project({}),
			bundle({}),
			side({}),
			dependencies({}),
			rename({}),
			generated({}),
		],
	)

	snippet : {} -> Html.Html(msg)
	snippet = |_| dialog(
		[id("snippet-dialog"), aria("labelledby", "snippet-dialog-title")],
		[
			h2([id("snippet-dialog-title")], [text("Insert")]),
			p([class("snippet-muted"), data("snippet", "target")], []),
			div(
				[class("snippet-filters")],
				[
					input([data("snippet", "search"), type("search"), aria("label", "Search snippets"), placeholder("Search widgets, charts, snippets…")]),
					select([data("snippet", "category"), aria("label", "Snippet category")], []),
				],
			),
			div(
				[class("snippet-layout")],
				[
					div(
						[],
						[
							div([class("snippet-list"), data("snippet", "list"), role("group"), aria("label", "Snippets")], []),
							p([data("snippet", "empty"), hidden(Bool.True)], [text("No matches. Try another search or category.")]),
						],
					),
					section(
						[class("snippet-detail"), data("snippet", "detail"), aria("label", "Snippet preview")],
						[
							h3([data("snippet", "title")], []),
							p([data("snippet", "description")], []),
							div([class("snippet-preview"), data("snippet", "preview")], []),
							details([], [summary([], [text("Roc code")]), pre([data("snippet", "code")], [])]),
							p([class("snippet-muted"), data("snippet", "dependencies")], []),
						],
					),
				],
			),
			p([data("snippet", "status"), role("status")], []),
			div(
				[class("snippet-actions")],
				[
					button([boolean("data-close", Bool.True)], [text("Cancel")]),
					button([data("snippet", "insert")], [text("Insert")]),
				],
			),
		],
	)

	navigation_help : {} -> Html.Html(msg)
	navigation_help = |_| p(
		[id("navigation-help"), class("sr-only")],
		[text("Escape selects a cell. Arrow keys move between cells; Shift plus arrows extends the selection. Enter edits. Use your usual copy, cut and paste shortcuts for selected cells.")],
	)

	recent : {} -> Html.Html(msg)
	recent = |_| dialog(
		[id("recent-dialog"), aria("labelledby", "recent-title")],
		[
			title_bar("recent-title", "Recent notebooks", "Close recent notebooks"),
			p([id("recent-status"), role("status")], [text("Notebooks saved in this browser.")]),
			div([id("recent-list")], []),
		],
	)

	shortcuts : {} -> Html.Html(msg)
	shortcuts = |_| dialog(
		[id("shortcuts-dialog"), aria("labelledby", "shortcuts-title")],
		[
			title_bar("shortcuts-title", "Keyboard shortcuts", "Close keyboard shortcuts"),
			p([], [text("Inside a cell, type and select text as usual. Press "), Html.element("kbd", [], [text("Esc")]), text(" to select the whole cell.")]),
			dl(
				[class("shortcuts")],
				List.join([
					shortcut("Enter", "Edit the selected cell"),
					shortcut("↑ / ↓", "Select previous / next cell"),
					shortcut("Shift ↑ / ↓", "Extend or shrink the cell selection"),
					shortcut("⌘ / Ctrl A", "Select all cells"),
					shortcut("⌘ / Ctrl C, X, V", "Copy, cut, paste cells after the selection"),
					shortcut("A / B", "Insert code above / below the selection"),
					shortcut("Delete / Backspace", "Delete selected cells (undoable)"),
					shortcut("⌘ / Ctrl Enter", "Run the current cell"),
					shortcut("Shift Enter", "Run, then select the next cell"),
					shortcut("Alt Enter", "Insert below, then run the current cell"),
					shortcut("⌘ / Ctrl Z", "Undo (add Shift to redo)"),
					shortcut("⌘ / Ctrl S", "Save to file"),
					shortcut("⇧ ⌘ / Ctrl S", "Save as"),
					shortcut("?", "Show this help in cell selection mode"),
				]),
			),
			h3([], [text("While editing text")]),
			dl(
				[class("shortcuts")],
				List.join([
					shortcut("↑ / ↓", "Move a line; cross to the adjacent cell at an edge"),
					shortcut("Page Up / Down", "Move one editor page, preserving the column"),
					shortcut("Cmd ↑ / ↓", "Jump to the first / last line; cross to the adjacent cell when already there"),
					shortcut("Home / Cmd ←", "Move to indentation, then the start of the line"),
					shortcut("Ctrl Space", "Complete a checked notebook name (with its type)"),
					shortcut("F2", "Rename the binding under the cursor"),
					shortcut("Hover a name", "Show its checked type"),
					shortcut("⌘ / Ctrl /", "Comment/uncomment the current or selected lines"),
					shortcut("⌘ / Ctrl F", "Find and replace in the active notebook"),
					shortcut("⇧ ⌘ / Ctrl F", "Find and replace in the active notebook"),
					shortcut("⇧ ⌘ / Ctrl −", "Split cell at cursor"),
					shortcut("Shift M", "Merge selected cells (cell selection mode)"),
					shortcut("Alt / Option click", "Add a cursor"),
					shortcut("⌘ / Ctrl Alt ↑ / ↓", "Add a cursor above / below"),
					shortcut("⌘ / Ctrl D", "Select the next occurrence"),
					shortcut("⌘ / Ctrl Shift L", "Select all occurrences"),
					shortcut("Alt Shift drag", "Select a rectangle"),
				]),
			),
			p([], [text("Multiple cursors edit within one cell. Shift extends text selections without leaving the cell. Vertical motion keeps its intended column across shorter lines and cells.")]),
			p([], [text("Use the triangle beside a cell to collapse or expand it, including Markdown. Arrow keys connect the App header and the first cell in both editing and cell-selection mode. Click a cell number to select it; Shift-click to select a range. Open ⋯ on any selected cell to move, collapse/expand, or merge the group. Click prose to edit Markdown. Tab moves between controls; it indents in an editor. Press Esc first to navigate controls.")]),
		],
	)

	share : {} -> Html.Html(msg)
	share = |_| dialog(
		[id("share-dialog"), aria("labelledby", "share-title")],
		[
			title_bar("share-title", "Export & share", "Close export"),
			section(
				[id("share-gist"), hidden(Bool.True)],
				[
					h3([], [text("Share original Gist")]),
					p([id("share-gist-description")], []),
					button([id("share-gist-copy"), type("button")], [text("Copy Roclet link")]),
					input([id("share-gist-link"), class("gist-link"), aria("label", "Roclet link to original Gist"), readonly(Bool.True), hidden(Bool.True)]),
					p([id("share-gist-status"), role("status")], []),
					hr([]),
				],
			),
			p(
				[],
				[
					label(
						[],
						[
							text("Export as "),
							select(
								[id("share-type")],
								[
									option([value("bundle")], [text("Roclet bundle (.roclet.zip)")]),
									option([value("report")], [text("Static report (.html)")]),
									option([value("site")], [text("Interactive site (.site.zip)")]),
								],
							),
						],
					),
				],
			),
			p(
				[],
				[
					label([], [input([type("checkbox"), id("share-results")]), text(" Include current result snapshots")]),
					br([]),
					label([], [input([type("checkbox"), id("share-debug")]), text(" Include debug messages from this run")]),
					br([]),
					label([], [input([type("checkbox"), id("share-source"), checked(Bool.True)]), text(" Show code in the static report")]),
				],
			),
			p([], [text("Roclet bundles include the source, attachments, project files, cell structure, and compiler identity. Open them in a compatible version of Roclet. Reports open directly in a browser. Interactive sites include Roclet and the compiler for hosting on HTTPS or localhost. Existing saved-output comments stay part of the source. Nothing is uploaded.")]),
			p([], [text("Roc downloads are runnable scripts. Rich outputs use a pinned Display package, which Roc downloads automatically. Roclet supplies it offline.")]),
			button([id("export-share")], [text("Download export")]),
			p([id("share-status"), role("status")], []),
		],
	)

	offline : {} -> Html.Html(msg)
	offline = |_| dialog(
		[id("offline-dialog"), aria("labelledby", "offline-title")],
		[
			title_bar("offline-title", "Offline & storage", "Close offline settings"),
			p([id("offline-state"), role("status")], [text("Not prepared for offline use")]),
			button([id("prepare-offline")], [text("Prepare for offline use")]),
			p([], [text("This installs a verified copy of Roclet and its compiler. Bookmark this Roclet address, then reopen it to edit and run without a network connection. Updates take effect after all Roclet tabs are closed.")]),
			p([id("storage-state"), role("status")], []),
			button([id("persist-storage")], [text("Keep browser storage")]),
			p([], [text("Browser drafts belong to this origin and profile. Keep downloaded copies of important notebooks.")]),
		],
	)

	attachments : {} -> Html.Html(msg)
	attachments = |_| dialog(
		[id("attachments-dialog"), aria("labelledby", "attachments-title")],
		[
			title_bar("attachments-title", "Attachments", "Close attachments"),
			p([class("attachment-intro")], [text("Keep a copy of your data with this notebook. Files stay in your browser and are included in Roclet bundles.")]),
			div(
				[id("attachment-controls")],
				[
					div(
						[id("attachment-drop")],
						[
							span([], [text("Drop files here, or")]),
							button([id("attachment-add"), class("attachment-primary")], [text("Choose files…")]),
							small([], [text("Up to 16 MiB per notebook · text and binary files")]),
						],
					),
					input([id("attachment-upload"), type("file"), multiple(Bool.True), hidden(Bool.True), aria("label", "Choose attachments")]),
					input([id("attachment-replacement"), type("file"), hidden(Bool.True), aria("label", "Choose replacement file")]),
					p([id("attachment-count"), class("attachment-muted")], []),
					p([id("attachment-empty")], [text("No attachments yet. Add a CSV, JSON, image, or another file to get started.")]),
					div(
						[class("attachment-layout")],
						[
							nav([id("attachment-list"), aria("label", "Attached files")], []),
							section(
								[id("attachment-details"), hidden(Bool.True), aria("label", "Selected attachment")],
								[
									label([for_("attachment-path")], [text("Path in this notebook")]),
									div(
										[class("attachment-path-row")],
										[
											input([id("attachment-path"), attribute("spellcheck", "false"), autocomplete("off")]),
											button([id("attachment-rename")], [text("Update path")]),
										],
									),
									small([class("attachment-muted")], [text("Use a relative path such as data/measurements.csv. Changing it also requires updating your import.")]),
									p([id("attachment-meta"), class("attachment-muted")], []),
									div(
										[class("attachment-actions")],
										[
											button([id("attachment-replace")], [text("Replace file…")]),
											button([id("attachment-download")], [text("Download file")]),
											button([id("attachment-remove")], [text("Remove")]),
										],
									),
									div(
										[class("attachment-code")],
										[
											label([for_("attachment-kind")], [text("Use in Roc as")]),
											select(
												[id("attachment-kind")],
												[
													option([value("text")], [text("UTF-8 text · Str")]),
													option([value("bytes")], [text("Raw bytes · List(U8)")]),
												],
											),
											div(
												[class("attachment-path-row")],
												[
													textarea([id("attachment-import"), readonly(Bool.True), rows(2), attribute("spellcheck", "false"), aria("label", "Roc import")], []),
													button([id("attachment-copy")], [text("Copy import")]),
												],
											),
										],
									),
									h3([id("attachment-preview-label")], [text("Preview")]),
									pre([id("attachment-preview")], []),
									small([id("attachment-preview-note"), class("attachment-muted")], []),
								],
							),
						],
					),
				],
			),
			div(
				[class("attachment-status-row")],
				[
					p([id("attachment-status"), role("status"), aria("live", "polite")], []),
					button([id("attachment-undo"), hidden(Bool.True)], [text("Undo")]),
				],
			),
			p([class("attachment-footnote")], [text("Save a "), strong([], [text("Roclet bundle")]), text(" to take your data with you. A .roc or .md source file contains only the notebook code and prose.")]),
		],
	)

	gist : {} -> Html.Html(msg)
	gist = |_| dialog(
		[id("gist-dialog"), aria("labelledby", "gist-title")],
		[
			title_bar("gist-title", "Open GitHub Gist", "Close Gist import"),
			form(
				[id("gist-form")],
				[
					p([], [label([], [text("Gist URL or ID "), input([id("gist-url"), required(Bool.True), placeholder("https://gist.github.com/…")])])]),
					p([], [label([], [text("Notebook filename (optional) "), input([id("gist-file"), placeholder("notebook.roc")])])]),
					p([], [text("Open an editable copy or share a link that opens this Gist in Roclet. Anyone with the link can read the Gist. Edits stay in your browser.")]),
					button([id("gist-submit"), type("submit")], [text("Open copy")]),
					button([id("gist-copy"), type("button")], [text("Copy Roclet link")]),
					input([id("gist-link"), class("gist-link"), aria("label", "Roclet link to Gist"), readonly(Bool.True), hidden(Bool.True)]),
					p([id("gist-status"), role("status")], []),
				],
			),
		],
	)

	project : {} -> Html.Html(msg)
	project = |_| dialog(
		[id("project-dialog"), aria("labelledby", "project-title")],
		[
			title_bar("project-title", "Project files", "Close project files"),
			p([], [text("Add Roc modules and text files beside your notebook. Import a module with "), code([], [text("import Geometry")]), text(". Download a Roclet bundle to include these files.")]),
			p([], [label([class("file-label")], [text("Add files…"), input([id("project-upload"), type("file"), multiple(Bool.True), accept(".roc,.json,.csv,.txt,text/plain"), aria("label", "Add project files")])])]),
			p([], [label([], [text("File "), select([id("project-select"), aria("label", "Project file")], [])]), button([id("project-remove")], [text("Remove file")])]),
			p([], [label([], [text("Path "), input([id("project-path"), aria("label", "Project file path"), placeholder("Geometry.roc")])])]),
			textarea([id("project-source"), aria("label", "Project file source"), rows(12), attribute("spellcheck", "false")], []),
			button([id("project-save")], [text("Save file")]),
			p([id("project-status"), role("status")], []),
		],
	)

	bundle : {} -> Html.Html(msg)
	bundle = |_| dialog(
		[id("package-dialog"), aria("labelledby", "package-title")],
		[
			title_bar("package-title", "Load package bundle", "Cancel package loading"),
			p([], [text("This package couldn't be downloaded automatically. Its host may block browser access, or the network may be unavailable.")]),
			p([], [a([id("package-download"), target("_blank"), Attr.rel("noopener noreferrer")], [text("Download bundle ↗")])]),
			p([id("package-url"), class("quiet"), Attr.style([("overflow-wrap", "anywhere")])], []),
			p([id("package-needed"), class("quiet"), hidden(Bool.True)], []),
			p([], [text("Download the "), code([], [text(".tar.zst")]), text(" file, then load it below. Roclet verifies the package hash before using it and caches verified bundles in this browser. Additional dependencies may ask for their own bundle.")]),
			button([id("package-load")], [text("Load bundle…")]),
			input([id("package-file"), type("file"), accept(".tar.zst"), aria("label", "Load downloaded package bundle"), hidden(Bool.True)]),
			button([boolean("data-close", Bool.True)], [text("Cancel")]),
			p([id("package-status"), role("status"), aria("live", "polite")], []),
			details([], [summary([], [text("Download details")]), pre([id("package-error"), Attr.style([("white-space", "pre-wrap"), ("overflow-wrap", "anywhere")])], [])]),
		],
	)

	side : {} -> Html.Html(msg)
	side = |_| dialog(
		[id("side-dialog"), aria("labelledby", "side-title")],
		[
			title_bar("side-title", "Open side by side", "Close side by side"),
			p([], [text("Choose a notebook for the right panel. Each panel has its own compiler worker, undo history and status.")]),
			div([id("side-choices"), class("side-choices")], []),
		],
	)

	dependencies : {} -> Html.Html(msg)
	dependencies = |_| dialog(
		[id("dependencies-dialog"), aria("labelledby", "dependencies-title")],
		[
			title_bar("dependencies-title", "Dependencies & timing", "Close dependencies"),
			div([id("dependencies-content")], []),
		],
	)

	rename : {} -> Html.Html(msg)
	rename = |_| dialog(
		[id("rename-dialog"), aria("labelledby", "rename-title")],
		[
			title_bar("rename-title", "Rename binding", "Close rename"),
			p([], [text("Update this definition and its resolved references across the notebook.")]),
			input([id("rename-name"), aria("label", "New binding name"), autocomplete("off")]),
			button([id("rename-apply")], [text("Rename")]),
			p([id("rename-error"), role("status")], []),
		],
	)

	generated : {} -> Html.Html(msg)
	generated = |_| dialog(
		[id("generated-dialog"), aria("labelledby", "generated-title")],
		[
			title_bar("generated-title", "Runnable Roc", "Close runnable Roc"),
			pre([id("generated")], []),
		],
	)
}
