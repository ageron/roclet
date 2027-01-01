import html.Html exposing [a, button, div, h2, input, label, li, main, p, section, span, strong, time, ul, text]
import html.Attribute as Attr exposing [aria, attribute, class, data, disabled, hidden, href, id, role]
import html.Event
import pf.DOM
import pf.Effect
import pf.Sub
import pf.Wire
import Landing
import Routes

Home := [].{
	Recent : {
		id : Str,
		title : Str,
		version_one : Bool,
		has_cells : Bool,
		edited : Str,
		date_time : Str,
	}
	Project : [
		NoProject,
		ProjectFiles({ root : Str, entries : List(Str), initial : Str, home : Bool }),
		ProjectFailed(Str),
	]
	Navigation : { href : Str, replace : Bool }
	OpenResult : [Opened(Str), OpenFailed(Str)]

	Model : {
		recents : List(Recent),
		expanded : Bool,
		refresh : U64,
		recent_status : Str,
		removing : Bool,
		opening : Bool,
		open_status : Str,
		project : Project,
		focus_slot : Str,
	}

	Msg : [
		Refresh,
		GotRecents(U64, Try(List(Recent), Str)),
		ToggleExpanded,
		RemoveRecent(Str),
		Removed(Str, Try({}, Str)),
		FileSelected(Attr.FileInfo),
		FileOpened(U32, Try(OpenResult, Str)),
		GotProject(Try(Project, Str)),
	]

	empty_recents : Str
	empty_recents = "No recent notebooks. Create a notebook or open a demo to get started."

	open_id : Str
	open_id = "open-notebook"

	initial : Model
	initial = {
		recents: [],
		expanded: Bool.False,
		refresh: 0,
		recent_status: "Loading recent notebooks…",
		removing: Bool.False,
		opening: Bool.False,
		open_status: "",
		project: NoProject,
		focus_slot: "",
	}

	init : Str -> (Model, List(Effect(Msg)))
	init = |_| (
		initial,
		[
			list_recents(0),
			Effect.call("roclet/home/project", [], |reply| GotProject(decode_project_reply(reply))),
		],
	)

	subscriptions : Model -> List(Sub(Msg))
	subscriptions = |_| [
		Sub.listen("roclet/home/refresh", [], |_| Refresh),
	]

	list_recents : U64 -> Effect(Msg)
	list_recents = |gen| Effect.call(
		"roclet/home/list_recents",
		[],
		|reply| GotRecents(gen, decode_recents_reply(reply)),
	).with_key("list-recents")

	navigate : Navigation -> Effect(Msg)
	navigate = |job| Effect.send(
		"roclet/home/navigate",
		Wire.writer({}).str(job.href).bool(job.replace).done(),
	)

	visible : Model -> List(Recent)
	visible = |model| if (model.expanded) model.recents else model.recents.take_first(6)

	recent_status : List(Recent) -> Str
	recent_status = |recents| if (recents.is_empty()) empty_recents else ""

	## Reject unsafe schemes (such as javascript:, data:, vbscript:) and
	## control characters while permitting relative paths and http(s) URLs.
	is_safe_href : Str -> Bool
	is_safe_href = |raw| {
		trimmed = raw.trim()
		if trimmed.is_empty() {
			return Bool.False
		}
		bytes = trimmed.to_utf8()
		if bytes.any(|b| b < 32 or b == 127) {
			return Bool.False
		}
		if starts_with_ascii_ci(bytes, "http://") or starts_with_ascii_ci(bytes, "https://") {
			return Bool.True
		}
		# Relative paths may not have a ':' before the first '/', '?', or '#'.
		for b in bytes {
			if b == '/' or b == '?' or b == '#' {
				return Bool.True
			}
			if b == ':' {
				return Bool.False
			}
		}
		Bool.True
	}

	starts_with_ascii_ci : List(U8), Str -> Bool
	starts_with_ascii_ci = |bytes, prefix| {
		target = prefix.to_utf8()
		if bytes.len() < target.len() {
			return Bool.False
		}
		var $i = 0.U64
		for wanted in target {
			actual = bytes.get($i) ?? return Bool.False
			lower = if (actual >= 'A' and actual <= 'Z') actual + 32 else actual
			if lower != wanted {
				return Bool.False
			}
			$i = $i + 1
		}
		Bool.True
	}

	href_attr : Str -> List(Attr.Attribute(Msg))
	href_attr = |url| if (is_safe_href(url)) [href(url)] else []

	update : Model, Msg -> (Model, List(Effect(Msg)))
	update = |model, msg| match msg {
		Refresh => {
			next = model.refresh + 1
			# Back/bfcache can restore this exact instance after opening a file.
			(
				{ ..model, refresh: next, opening: Bool.False, open_status: "" },
				[list_recents(next)],
			)
		}
		GotRecents(gen, result) => {
			if gen != model.refresh {
				return (model, [])
			}
			match result {
				Ok(rows) => {
					recents = rows.keep_if(|row| row.version_one and row.has_cells and !row.id.is_empty())
					({ ..model, recents, recent_status: recent_status(recents) }, [])
				}
				Err(_) => (
					{
						..model,
						recents: [],
						recent_status: "Recent notebooks are unavailable because this browser could not open its storage. You can still try a demo.",
					},
					[],
				)
			}
		}
		ToggleExpanded => ({ ..model, expanded: !model.expanded }, [])
		RemoveRecent(target_id) => {
			if model.removing {
				return (model, [])
			}
			(
				{ ..model, removing: Bool.True },
				[
					Effect.call(
						"roclet/home/remove_recent",
						Wire.writer({}).str(target_id).done(),
						|reply| Removed(target_id, decode_unit_reply(reply)),
					),
				],
			)
		}
		Removed(target_id, result) => match result {
			Err(_) => (
				{
					..model,
					removing: Bool.False,
					recent_status: "Could not remove this notebook from recent history. Please try again.",
				},
				[],
			)
			Ok(_) => {
				index = visible(model).find_first_index(|recent| recent.id == target_id) ?? 0
				recents = model.recents.drop_if(|recent| recent.id == target_id)
				next = model.refresh + 1
				updated = {
					..model,
					recents,
					recent_status: recent_status(recents),
					removing: Bool.False,
					refresh: next,
				}
				remaining = visible(updated)
				# Only one removal button carries a focus marker so list updates stay O(n).
				focus_slot = if (remaining.is_empty()) "" else index.min(remaining.len() - 1).to_str()
				selector = if (focus_slot.is_empty()) "#${open_id}" else "[data-focus-target=\"next-remove\"]"
				(
					{ ..updated, focus_slot },
					[DOM.focus(selector), list_recents(next)],
				)
			}
		}
		FileSelected(file) => {
			if model.opening {
				return (model, [])
			}
			(
				{ ..model, opening: Bool.True, open_status: "Opening notebook…" },
				[
					Effect.call(
						"roclet/home/open_file",
						Wire.writer({}).u32(file.id).done(),
						|reply| FileOpened(file.id, decode_open_reply(reply)),
					),
				],
			)
		}
		FileOpened(_, result) => match result {
			Ok(Opened(notebook_id)) => (
				{ ..model, opening: Bool.False, open_status: "" },
				[navigate({ href: Routes.editor(Notebook, notebook_id), replace: Bool.False })],
			)
			Ok(OpenFailed(message)) => ({ ..model, opening: Bool.False, open_status: message }, [])
			Err(_) => ({ ..model, opening: Bool.False, open_status: "Could not open this notebook." }, [])
		}
		GotProject(result) => match result {
			Ok(ProjectFiles(files)) if !files.home and !files.initial.is_empty() and !model.opening => (
				{ ..model, project: ProjectFiles(files) },
				[navigate({ href: Routes.editor(Project, files.initial), replace: Bool.True })],
			)
			Ok(project) => ({ ..model, project }, [])
			Err(_) => ({ ..model, project: ProjectFailed("Could not list project notebooks.") }, [])
		}
	}

	encode_recents : List(Recent) -> List(U8)
	encode_recents = |rows| Wire.writer({}).list(
		rows,
		|w, r| w.str(r.id).str(r.title).bool(r.version_one).bool(r.has_cells).str(r.edited).str(r.date_time),
	).done()

	decode_recent : Wire.Reader -> Try((Recent, Wire.Reader), Wire.Problem)
	decode_recent = |r| {
		(row_id, r1) = r.str_strict()?
		(title, r2) = r1.str_strict()?
		(version_one, r3) = r2.bool()?
		(has_cells, r4) = r3.bool()?
		(edited, r5) = r4.str_strict()?
		(date_time, r6) = r5.str_strict()?
		Ok(({ id: row_id, title, version_one, has_cells, edited, date_time }, r6))
	}

	decode_recents_reply : List(U8) -> Try(List(Recent), Str)
	decode_recents_reply = |bytes| {
		body = Effect.reply(bytes) ? |_| "Could not load recents."
		(rows, rest) = Wire.reader(body).list(decode_recent) ? |_| "Invalid recents reply."
		rest.finish() ? |_| "Trailing bytes in recents reply."
		Ok(rows)
	}

	decode_unit_reply : List(U8) -> Try({}, Str)
	decode_unit_reply = |bytes| {
		body = Effect.reply(bytes) ? |_| "Operation failed."
		Wire.reader(body).finish() ? |_| "Invalid reply."
		Ok({})
	}

	encode_open_result : OpenResult -> List(U8)
	encode_open_result = |result| match result {
		Opened(notebook_id) => Wire.writer({}).u8(0).str(notebook_id).done()
		OpenFailed(message) => Wire.writer({}).u8(1).str(message).done()
	}

	decode_open_reply : List(U8) -> Try(OpenResult, Str)
	decode_open_reply = |bytes| {
		body = Effect.reply(bytes) ? |_| "Could not open this notebook."
		(tag, r1) = Wire.reader(body).u8() ? |_| "Invalid open reply."
		(text_val, r2) = r1.str_strict() ? |_| "Invalid open reply."
		r2.finish() ? |_| "Trailing bytes in open reply."
		match tag {
			0 => Ok(Opened(text_val))
			1 => Ok(OpenFailed(text_val))
			_ => Err("Invalid open reply.")
		}
	}

	encode_project : Project -> List(U8)
	encode_project = |project| match project {
		NoProject => Wire.writer({}).u8(0).done()
		ProjectFiles(files) => Wire.writer({}).u8(1).str(files.root).list(files.entries, |w, entry| w.str(entry)).str(files.initial).bool(files.home).done()
		ProjectFailed(message) => Wire.writer({}).u8(2).str(message).done()
	}

	decode_project_reply : List(U8) -> Try(Project, Str)
	decode_project_reply = |bytes| {
		body = Effect.reply(bytes) ? |_| "Could not list project notebooks."
		(tag, r1) = Wire.reader(body).u8() ? |_| "Invalid project reply."
		match tag {
			0 => {
				r1.finish() ? |_| "Trailing bytes in project reply."
				Ok(NoProject)
			}
			1 => {
				(root, r2) = r1.str_strict() ? |_| "Invalid project reply."
				(entries, r3) = r2.list(|r| r.str_strict()) ? |_| "Invalid project reply."
				(initial_file, r4) = r3.str_strict() ? |_| "Invalid project reply."
				(home, r5) = r4.bool() ? |_| "Invalid project reply."
				r5.finish() ? |_| "Trailing bytes in project reply."
				Ok(ProjectFiles({ root, entries, initial: initial_file, home }))
			}
			2 => {
				(message, r2) = r1.str_strict() ? |_| "Invalid project reply."
				r2.finish() ? |_| "Trailing bytes in project reply."
				Ok(ProjectFailed(message))
			}
			_ => Err("Invalid project reply.")
		}
	}

	status_view : Str, Str, Str -> Html.Html(Msg)
	status_view = |status_id, css_class, message| p(
		[
			id(status_id),
			class(css_class),
			role("status"),
			hidden(message.is_empty()),
		],
		[text(message)],
	)

	hero : Model -> Html.Html(Msg)
	hero = |model| section(
		[class("hero"), aria("labelledby", "welcome")],
		[
			div(
				[class("intro")],
				[
					Landing.intro({}),
					div(
						[class("home-actions")],
						[
							a([class("primary"), href("web/edit.html?new=1")], [span([aria("hidden", "true")], [text("＋")]), text(" New notebook")]),
							label(
								[
									class("secondary home-file-button"),
									aria("disabled", if (model.opening) "true" else "false"),
								],
								[
									text("Open notebook…"),
									input([
										id(open_id),
										Attr.type("file"),
										Attr.accept(".roc,.md,.roclet.zip,.zip"),
										aria("label", "Open notebook"),
										disabled(model.opening),
										Attr.on_file(|file| FileSelected(file)),
									]),
								],
							),
						],
					),
					status_view("open-status", "quiet", model.open_status),
					p([class("quiet")], [text("Runs in your browser, with no installation or account required.")]),
				],
			),
			Landing.logo({}),
		],
	)

	recent_row : U64, Recent, Bool, Bool -> Html.Html(Msg)
	recent_row = |slot, item, removing, focused| {
		display_title = if (item.title.is_empty()) "Untitled" else item.title
		focus_attr = if (focused) [data("focus-target", "next-remove")] else []
		Html.keyed(
			slot.to_str(),
			li(
				[class("recent-row")],
				[
					a(
						href_attr(Routes.editor(Notebook, item.id)),
						[
							span(
								[],
								[
									strong([], [text(display_title)]),
									time([Attr.datetime(item.date_time)], [text(item.edited)]),
								],
							),
							span([class("arrow"), aria("hidden", "true")], [text("→")]),
						],
					),
					button(
						[
							class("remove-recent"),
							Attr.type("button"),
							Attr.title("Remove from recent notebooks"),
							aria("label", "Remove ${display_title} from recent notebooks"),
							disabled(removing),
							Event.on_click(RemoveRecent(item.id)),
						].concat(focus_attr),
						[text("×")],
					),
				],
			),
		)
	}

	recent_list : Model -> Html.Html(Msg)
	recent_list = |model| {
		rows = visible(model)
		var $items = List.with_capacity(rows.len())
		var $idx = 0.U64
		for item in rows {
			idx = $idx
			focused = !model.focus_slot.is_empty() and idx.to_str() == model.focus_slot
			$items = $items.append(recent_row(idx, item, model.removing, focused))
			$idx = idx + 1
		}
		toggle_label = if (model.expanded) "Show fewer" else "Show all ${model.recents.len().to_str()} notebooks"
		section(
			[aria("labelledby", "recent-heading")],
			[
				Landing.recent_heading({}),
				status_view("recent-status", "empty", model.recent_status),
				ul([id("recents"), class("recent-list")], $items),
				button(
					[
						id("show-all"),
						class("text-button"),
						Attr.type("button"),
						hidden(model.recents.len() <= 6),
						Event.on_click(ToggleExpanded),
					],
					[text(toggle_label)],
				),
			],
		)
	}

	project_list : Model -> Html.Html(Msg)
	project_list = |model| match model.project {
		NoProject => text("")
		ProjectFailed(message) => section(
			[aria("labelledby", "project-heading")],
			[
				h2([id("project-heading")], [text("Project notebooks")]),
				p([], [text(message)]),
				ul([class("recent-list")], []),
				status_view("project-empty", "", ""),
			],
		)
		ProjectFiles(files) => {
			empty_message = if (files.entries.is_empty()) "No notebooks here yet. Create one above and use Save to choose its filename." else ""
			items = files.entries.map(
				|path| Html.keyed(
					path,
					li([], [a(href_attr(Routes.editor(Project, path)), [text(path)])]),
				),
			)
			section(
				[aria("labelledby", "project-heading")],
				[
					h2([id("project-heading")], [text("Project notebooks")]),
					p([], [text(files.root)]),
					ul([class("recent-list")], items),
					status_view("project-empty", "", empty_message),
				],
			)
		}
	}

	view : Model -> Html.Html(Msg)
	view = |model| div(
		[class("page")],
		[
			Landing.header_view({}),
			main(
				[],
				[
					hero(model),
					project_list(model),
					div([class("workspace")], [recent_list(model), Landing.demos({})]),
					Landing.uses({}),
					Landing.platforms({}),
					Landing.install({}),
				],
			),
			Landing.footer_view({}),
		],
	)
}

## An empty recent list directs visitors to create or open a notebook.
expect Home.recent_status([]) == Home.empty_recents

## Unsafe URL schemes are rejected by href filtering.
expect !Home.is_safe_href("javascript:alert(1)")
	and !Home.is_safe_href("JavaScript:alert(1)")
	and !Home.is_safe_href("data:text/html,hi")
	and Home.is_safe_href("web/edit.html?notebook=abc")
	and Home.is_safe_href("web/edit.html?file=a:b")
	and Home.is_safe_href("https://example.com")
	and Home.is_safe_href("HTTP://example.com")
