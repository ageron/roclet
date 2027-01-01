import html.Html
import html.Query
import pf.Effect
import pf.Wire
import star.Bench
import star.Fuzz
import star.Target
import Toolbar
import Studio

State : { model : Studio.Model, effects : List(Effect.Effect(Studio.Msg)) }

mount : {} -> State
mount = |_| {
	(model, effects) = Studio.init("")
	{ model, effects }
}

publish : State, Toolbar.Workspace -> State
publish = |state, snapshot| {
	subs = Studio.subscriptions(state.model)
	sub = subs.first() ?? crash "toolbar state subscription missing"
	if sub.identity().id != "roclet/studio/workspace" {
		crash "unexpected subscription id"
	}
	msg = sub.deliver(Toolbar.encode_workspace(snapshot))
	(model, effects) = Studio.update(state.model, msg)
	{ model, effects }
}

decode_command : Effect.Effect(Studio.Msg) -> Toolbar.Command
decode_command = |eff| {
	if eff.identity().id != "roclet/studio/command" {
		crash "unexpected effect ${eff.identity().id}"
	}
	(action_id, r1) = Wire.reader(eff.identity().args).str_strict() ?? crash "command id"
	(value, r2) = r1.str_strict() ?? crash "command value"
	(slot, r3) = r2.str_strict() ?? crash "command slot"
	(notebook, r4) = r3.str_strict() ?? crash "command notebook"
	(binding, r5) = r4.str_strict() ?? crash "command binding"
	r5.finish() ?? crash "trailing command bytes"
	{ id: action_id, value, slot, notebook, binding }
}

click : State, Str, Str, List(Toolbar.Command) -> State
click = |state, key, value, expected| {
	tree = Studio.view(state.model)
	msg = Query.click(tree, |el| Query.attr_of(el, key) == Ok(value)) ?? crash "missing click handler for ${key}=${value}"
	(model, effects) = Studio.update(state.model, msg)
	actual = effects.map(decode_command)
	if actual != expected {
		crash "expected ${Str.inspect(expected)} got ${Str.inspect(actual)}"
	}
	{ model, effects }
}

attribute : Html.Html(Studio.Msg), Str, Str, Str -> Str
attribute = |tree, key, value, name| {
	el = Query.find_first(tree, |node| Query.attr_of(node, key) == Ok(value)) ?? crash "missing ${key}=${value}"
	Query.attr_of(el, name) ?? ""
}

assert_toolbar : Html.Html(Studio.Msg), Toolbar.Workspace -> {}
assert_toolbar = |tree, w| {
	target_panel = if (w.active == "left") w.left else w.right
	two = w.count == 2
	for (el_id, key, present) in [
		("undo", "disabled", !target_panel.can_undo),
		("redo", "disabled", !target_panel.can_redo),
		("open-side", "disabled", two),
		("close-side", "hidden", !two),
		("open-local", "hidden", !w.can_open),
		("save-as", "hidden", !w.can_save_as),
		("recovery-copy", "hidden", !target_panel.save_status.starts_with("Not saved")),
	] {
		node = Query.by_id(tree, el_id) ?? crash "missing ${el_id}"
		if Query.has_attr(node, key) != present {
			crash "wrong ${key} for ${el_id}"
		}
	}
	target = Query.find_first(tree, |el| Query.has_class(el, "menu-target")) ?? crash "missing menu title"
	title = if (two) "For: ${target_panel.title}" else ""
	if Query.has_attr(target, "hidden") == two or Query.text_of(target) != title {
		crash "wrong active notebook"
	}
	for (key, value, selected) in [
		("id", "notebook-view", target_panel.mode == "notebook"),
		("id", "source-view", target_panel.mode == "source"),
		("id", "engine-details", w.engine_details),
		("data-theme", "system", w.theme == "system"),
		("data-theme", "dark", w.theme == "dark"),
		("data-theme", "light", w.theme == "light"),
		("data-format", "roc", target_panel.format == "roc"),
		("data-format", "markdown", target_panel.format == "markdown"),
	] {
		pressed = if (selected) "true" else "false"
		if attribute(tree, key, value, "aria-pressed") != pressed {
			crash "wrong pressed state for ${value}"
		}
	}
	for value in ["roc", "markdown"] {
		node = Query.find_first(tree, |el| Query.attr_of(el, "data-format") == Ok(value)) ?? crash "missing format choice"
		if Query.has_attr(node, "disabled") != w.changing_format {
			crash "format choices must be disabled during conversion"
		}
	}
}

test : { title : Str, seed : U64 } -> Fuzz.Outcome
test = |{ title, seed }| {
	left = { ..Toolbar.empty, notebook: "a", title: "Left" }
	right = {
		..Toolbar.empty,
		notebook: "b",
		title,
		format: "markdown",
		mode: "source",
		can_undo: seed % 2 == 0,
		can_redo: seed % 3 == 0,
		save_status: "Not saved to the browser",
	}
	workspace = {
		..Toolbar.start,
		binding: "9",
		left,
		right,
		count: 2,
		active: "right",
		narrow: Bool.True,
		engine_details: Bool.True,
		can_open: Bool.True,
		can_save_as: Bool.True,
		theme: if (seed % 2 == 0) "dark" else "light",
	}
	page = mount({})
	assert_toolbar(Studio.view(page.model), Toolbar.start)
	ready = publish(page, workspace)
	ready_tree = Studio.view(ready.model)
	assert_toolbar(ready_tree, workspace)
	if attribute(ready_tree, "id", "right-tab", "aria-selected") != "true" or attribute(ready_tree, "id", "right-tab", "aria-label") != "${title}, not saved" or attribute(ready_tree, "id", "workbench", "data-layout") != "tabs" {
		crash "wrong active tab"
	}
	command = |cmd_id, value| [{ id: cmd_id, value, slot: "right", notebook: "b", binding: "9" }]
	ids = ["new", "open-local", "recent", "open-gist", "rich-example", "save", "save-as", "recovery-copy", "download", "share", "attachments", "project-files", "offline", "find", "insert-code", "insert-markdown", "notebook-view", "source-view", "preview", "close-side", "engine-details", "shortcuts"]
	cmd_id = ids.get(seed % ids.len()) ?? crash "id"
	first = click(ready, "id", cmd_id, command(cmd_id, ""))
	again = click(first, "id", cmd_id, command(cmd_id, ""))
	undo = click(again, "id", "undo", if (right.can_undo) command("undo", "") else [])
	redo = click(undo, "id", "redo", if (right.can_redo) command("redo", "") else [])
	theme = click(redo, "data-theme", "system", command("theme", "system"))
	category = ["widgets", "outputs", "code", "charts"].get(seed % 4) ?? crash "category"
	picker = click(theme, "data-insert-category", category, command("insert-category", category))
	same = click(picker, "data-format", "markdown", [])
	request = click(same, "data-format", "roc", command("format", "roc"))
	busy = { ..workspace, changing_format: Bool.True }
	assert_toolbar(Studio.view(request.model), busy)
	pending = publish(request, busy)
	assert_toolbar(Studio.view(pending.model), busy)
	ignored = click(pending, "data-format", "roc", [])
	switching = click(ignored, "id", "left-tab", command("activate", "left"))
	wide = { ..workspace, binding: "10", active: "left", narrow: Bool.False }
	switched = publish(switching, wide)
	switched_tree = Studio.view(switched.model)
	assert_toolbar(switched_tree, wide)
	if attribute(switched_tree, "id", "workbench", "data-layout") != "columns" or attribute(switched_tree, "id", "left-tab", "aria-selected") != "true" {
		crash "wrong wide layout"
	}
	hidden_click = click(switched, "id", "right-tab", [])
	saved = click(hidden_click, "id", "save", [{ id: "save", value: "", slot: "left", notebook: "a", binding: "10" }])
	done = publish(saved, Toolbar.start)
	assert_toolbar(Studio.view(done.model), Toolbar.start)
	_ = click(done, "id", "save", [{ id: "unavailable", value: "", slot: "left", notebook: "", binding: "" }])
	Fuzz.keep
}

switch_panel : U64 -> (Studio.Model, List(U8))
switch_panel = |n| {
	cold = mount({})
	first = {
		..Toolbar.start,
		left: { ..Toolbar.empty, notebook: "a", title: "猫".repeat(n) },
		right: { ..Toolbar.empty, notebook: "b", title: "犬".repeat(n) },
		count: 2,
	}
	ready = publish(cold, first)
	(ready.model, Toolbar.encode_workspace({ ..first, active: "right", binding: "2" }))
}

force_view : Html.Html(msg) -> U64
force_view = |node| match Html.inspect(node) {
	Text(content) => content.count_utf8_bytes()
	Element(tag, attrs, kids) => {
		var $total = tag.count_utf8_bytes() + attrs.len()
		for child in kids {
			$total = $total + force_view(child)
		}
		$total
	}
}

ToolbarSpec := [].{
	suite : List(Target)
	suite = [
		Fuzz.target_with({
			name: "toolbar",
			generator: { title: Fuzz.str, seed: Fuzz.u64 }.Fuzz,
			examples: [0.U64, 1, 5, 9, 14, 21].map(|seed| Fuzz.example({ name: "menu-${seed.to_str()}", revision: "1", make: || { title: "Cat 🐈 & <A>", seed } })),
			test,
			show: Str.inspect,
		}),
		Bench.workload({
			name: "toolbar-Title",
			cases: [32768.U64, 65536, 131072, 262144, 524288],
			setup: switch_panel,
			run: |(model, bytes)| {
				(next, _) = Studio.update(model, WorkspaceUpdated(Toolbar.decode_workspace(bytes)))
				force_view(Studio.view(next))
			},
			max_growth: Linear,
		}),
	]
}
