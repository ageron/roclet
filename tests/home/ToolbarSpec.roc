import engine.EngineHost
import pf.Dom
import pf.PortJson
import pf.ProgramCore
import pf.WebServiceWire as Wire
import star.Bench
import star.Fuzz
import star.Target
import Toolbar
import Studio

# Mount the actual Signals toolbar, feed its persistent subscription and
# dispatch through the handlers bound to the resulting DOM.
Page : { instance : EngineHost.App({}), buf : List(U8), work : List(U8) }

Turn : { page : Page, node : U32, handler : U32, payload : List(U8) }

Screen : { page : Page, dom : Dom.Model, subscription : U32 }

driver = ProgramCore.driver(Studio.program)

run : Turn -> Page
run = |{ page, node, handler, payload }| {
	(instance, buf, work) = (driver.event)(page.instance, page.buf, page.work, node, handler, payload)
	{ instance, buf, work }
}

mount : {} -> Screen
mount = |_| {
	(instance, buf, work) = (driver.init)([])
	(dom, _, asks) = Dom.apply_fx(Dom.new({}), buf)
	for action in asks {
		match action {
			ServiceAsk(req) => match Dom.web_service_ask(req) {
				PortListen(subscription, "roclet/studio/workspace", _) => return { page: { instance, buf, work }, dom, subscription }
				_ => {}
			}
			_ => {}
		}
	}
	crash "toolbar state subscription missing"
}

json : a -> Str where [a.PortJson.Sendable]
json = |value| (PortJson.encode(value) ?? crash "message too deep").json

publish : Screen, Toolbar.Workspace -> Turn
publish = |screen, snapshot| {
	body = Wire.put_str([], json(snapshot)).concat([0, 0, 0, 0, 0, 0, 0, 0])
	payload = Wire.put_u32([32, 0, 14, 0, 0, 0, 0, 0], body.len().to_u32_wrap()).concat(body)
	{ page: screen.page, node: 0xffffffff, handler: screen.subscription, payload }
}

step : Screen, Turn, List(Toolbar.Command) -> Screen
step = |screen, turn, expected| {
	page = run(turn)
	(dom, _, effects) = Dom.apply_fx(screen.dom, page.buf)
	var $commands = []
	for effect in effects {
		match effect {
			ServiceCommand(cmd) => match Dom.web_service_command(cmd) {
				PortSend(port, msg) => {
					$commands = $commands.append((port, msg.json))
				}
				_ => crash "unexpected browser command"
			}
			_ => {}
		}
	}
	if $commands != expected.map(|action| ("roclet/studio/command", json(action))) {
		crash "expected ${Str.inspect(expected)} got ${Str.inspect($commands)}"
	}
	{ ..screen, page, dom }
}

click : Screen, Str, Str, List(Toolbar.Command) -> Screen
click = |screen, key, value, expected| {
	index = Dom.by_attr(screen.dom, key, value) ?? crash "missing ${key}=${value}"
	control = Dom.click_target(screen.dom, index) ?? crash "missing toolbar handler"
	step(screen, { page: screen.page, node: control.node, handler: control.handler, payload: [0, 0] }, expected)
}

attribute : Dom.Model, Str, Str, Str -> Str
attribute = |dom, key, value, name| {
	index = Dom.by_attr(dom, key, value) ?? crash "missing ${value}"
	Dom.attr_of(Dom.node(dom, index), name)
}

assert_toolbar : Dom.Model, Toolbar.Snapshot -> {}
assert_toolbar = |dom, s| {
	for (id, key, present) in [
		("undo", "disabled", !s.can_undo),
		("redo", "disabled", !s.can_redo),
		("open-side", "disabled", s.two),
		("close-side", "hidden", !s.two),
		("open-local", "hidden", !s.can_open),
		("save-as", "hidden", !s.can_save_as),
		("recovery-copy", "hidden", s.save_status.is_empty()),
	] {
		node = Dom.node(dom, Dom.by_attr(dom, "id", id) ?? crash "missing ${id}")
		if Dom.has_attr(node, key) != present {
			crash "wrong ${key} for ${id}"
		}
	}
	target = Dom.by_attr(dom, "class", "menu-target") ?? crash "missing menu title"
	title = if (s.two) "For: ${s.title}" else ""
	if Dom.has_attr(Dom.node(dom, target), "hidden") == s.two or Dom.text_of(dom, target) != title {
		crash "wrong active notebook"
	}
	for (key, value, selected) in [
		("id", "notebook-view", s.mode == "notebook"),
		("id", "source-view", s.mode == "source"),
		("id", "engine-details", s.engine_details),
		("data-theme", "system", s.theme == "system"),
		("data-theme", "dark", s.theme == "dark"),
		("data-theme", "light", s.theme == "light"),
		("data-format", "roc", s.format == "roc"),
		("data-format", "markdown", s.format == "markdown"),
	] {
		pressed = if (selected) "true" else "false"
		if attribute(dom, key, value, "aria-pressed") != pressed {
			crash "wrong pressed state for ${value}"
		}
	}
	for value in ["roc", "markdown"] {
		index = Dom.by_attr(dom, "data-format", value) ?? crash "missing format choice"
		if Dom.has_attr(Dom.node(dom, index), "disabled") != s.changing_format {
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
		narrow: True,
		engine_details: True,
		can_open: True,
		can_save_as: True,
		theme: if (seed % 2 == 0) "dark" else "light",
	}
	# Expected values are derived independently of Toolbar.snapshot_of.
	active = {
		..Toolbar.initial.snapshot,
		title,
		two: True,
		engine_details: True,
		format: "markdown",
		mode: "source",
		can_open: True,
		can_save_as: True,
		can_undo: right.can_undo,
		can_redo: right.can_redo,
		save_status: right.save_status,
		theme: workspace.theme,
	}
	page = mount({})
	assert_toolbar(page.dom, Toolbar.initial.snapshot)
	ready = step(page, publish(page, workspace), [])
	assert_toolbar(ready.dom, active)
	if attribute(ready.dom, "id", "right-tab", "aria-selected") != "true" or attribute(ready.dom, "id", "right-tab", "aria-label") != "${title}, not saved" or attribute(ready.dom, "id", "workbench", "data-layout") != "tabs" {
		crash "wrong active tab"
	}
	command = |id, value| [{ id, value, slot: "right", notebook: "b", binding: "9" }]
	ids = ["new", "open-local", "recent", "open-gist", "rich-example", "save", "save-as", "recovery-copy", "download", "share", "attachments", "project-files", "offline", "find", "insert-code", "insert-markdown", "notebook-view", "source-view", "preview", "close-side", "engine-details", "shortcuts"]
	id = ids.get(seed % ids.len()) ?? crash "id"
	first = click(ready, "id", id, command(id, ""))
	again = click(first, "id", id, command(id, ""))
	undo = click(again, "id", "undo", if (right.can_undo) command("undo", "") else [])
	redo = click(undo, "id", "redo", if (right.can_redo) command("redo", "") else [])
	theme = click(redo, "data-theme", "system", command("theme", "system"))
	category = ["widgets", "outputs", "code", "charts"].get(seed % 4) ?? crash "category"
	picker = click(theme, "data-insert-category", category, command("insert-category", category))
	same = click(picker, "data-format", "markdown", [])
	request = click(same, "data-format", "roc", command("format", "roc"))
	busy = { ..active, changing_format: True }
	assert_toolbar(request.dom, busy)
	pending = step(request, publish(request, { ..workspace, changing_format: True }), [])
	assert_toolbar(pending.dom, busy)
	ignored = click(pending, "data-format", "roc", [])
	switching = click(ignored, "id", "left-tab", command("activate", "left"))
	wide = { ..workspace, binding: "10", active: "left", narrow: False }
	switched = step(switching, publish(switching, wide), [])
	if attribute(switched.dom, "id", "workbench", "data-layout") != "columns" or attribute(switched.dom, "id", "left-tab", "aria-selected") != "true" {
		crash "wrong wide layout"
	}
	hidden = click(switched, "id", "right-tab", [])
	saved = click(hidden, "id", "save", [{ id: "save", value: "", slot: "left", notebook: "a", binding: "10" }])
	done = step(saved, publish(saved, Toolbar.start), [])
	assert_toolbar(done.dom, Toolbar.initial.snapshot)
	_ = click(done, "id", "save", [{ id: "unavailable", value: "", slot: "left", notebook: "", binding: "" }])
	Fuzz.keep
}

# Switching sides after both notebooks have loaded exercises the persistent
# subscription and reuse of the DOM patch buffer, including long Unicode titles.
switch_panel : U64 -> Turn
switch_panel = |n| {
	cold = mount({})
	first = {
		..Toolbar.start,
		left: { ..Toolbar.empty, notebook: "a", title: "猫".repeat(n) },
		right: { ..Toolbar.empty, notebook: "b", title: "犬".repeat(n) },
		count: 2,
	}
	ready = step(cold, publish(cold, first), [])
	publish(ready, { ..first, active: "right", binding: "2" })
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
		Bench.in_place({
			name: "toolbar-Title",
			cases: [2048.U64, 4096, 8192, 16384, 32768],
			setup: switch_panel,
			update: |turn| { ..turn, page: run(turn) },
			max_growth: Linear,
		}),
	]
}
