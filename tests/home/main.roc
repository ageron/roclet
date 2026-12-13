app [target] {
	engine: "https://github.com/lukewilliamboswell/roc-signals/releases/download/0.10.1/engine-DEgjeYswFwzf74NtPnnwgoTVc2rToDkrsjxUhHRS5nAF.tar.zst",
	pf: "platform/main.roc",
	star: platform "https://github.com/lukewilliamboswell/roc-star/releases/download/0.9.0/H3eSzfPVYWLuu72sYBELu47Au5orUA34FBPBfeW88qaX.tar.zst",
}

import star.Fuzz
import star.Bench
import pf.PortJson
import star.Star
import pf.Dom
import pf.ProgramCore
import pf.WebServiceWire as Wire
import engine.EngineHost
import Home
import CellsSpec
import EditorSpec
import SessionSpec
import WorkbenchSpec
import SnippetSpec
import ToolbarSpec
import FormatsSpec
import PanelSpec

Page : { instance : EngineHost.App({}), buf : List(U8), work : List(U8) }

Turn : { page : Page, node : U32, handler : U32, payload : List(U8) }

driver = ProgramCore.driver(Home.program)

mount = |_| {
	(instance, buf, work) = (driver.init)([])
	{ instance, buf, work }
}

run : Turn -> Page
run = |{ page, node, handler, payload }| {
	(instance, buf, work) = (driver.event)(page.instance, page.buf, page.work, node, handler, payload)
	{ instance, buf, work }
}

request : List(Dom.FxCmd), Str -> U32
request = |fx, name| {
	for action in fx {
		match action {
			ServiceAsk(req) => match Dom.web_service_ask(req) {
				PortCall(id, port, _, _) | PortListen(id, port, _) if port == "roclet/home/${name}" => return id
				_ => {}
			}
			_ => {}
		}
	}
	crash "missing request ${name}"
}

answer : Page, U32, Str -> Turn
answer = |page, handler, reply| {
	body = Wire.put_str([], reply).concat([0, 0, 0, 0, 0, 0, 0, 0])
	payload = Wire.put_u32([32, 1, 14, 0, 0, 0, 0, 0], body.len().to_u32_wrap()).concat(body)
	{ page, node: 0xffffffff, handler, payload }
}

Screen : { page : Page, dom : Dom.Model, fx : List(Dom.FxCmd) }

apply : Page, Dom.Model -> Screen
apply = |page, before| {
	(dom, _, fx) = Dom.apply_fx(before, page.buf)
	{ page, dom, fx }
}

start = |_| {
	cold = apply(mount({}), Dom.new({}))
	ready = apply(run({ page: cold.page, node: 0xffffffff, handler: 0, payload: [254] }), cold.dom)
	{ ..ready, fx: cold.fx.concat(ready.fx) }
}

element : Dom.Model, Str -> U64
element = |dom, id| Dom.by_attr(dom, "id", id) ?? crash "missing #${id}"

child : Dom.Model, U64, U64 -> U64
child = |dom, parent, index| Dom.node(dom, parent).kids.get(index) ?? crash "missing child ${index.to_str()}"

click : Page, Dom.Model, U64 -> Turn
click = |page, dom, index| {
	control = Dom.click_target(dom, index) ?? crash "no click handler"
	{ page, node: control.node, handler: control.handler, payload: [0, 0] }
}

toggle = |screen| click(screen.page, screen.dom, element(screen.dom, "show-all"))

json : a -> Str where [a.PortJson.Sendable]
json = |value| (PortJson.encode(value) ?? crash "message too deep").json

recent : U64, Str -> Home.Recent
recent = |i, title| {
	id = (1000000 + i).to_str()
	{ id, title, version_one: True, has_cells: True, edited: "Edited ${id}", date_time: "2026-12-12" }
}

recents : U64 -> List(Home.Recent)
recents = |n| (0.U64).until(n).fold(List.with_capacity(n), |list, i| list.append(recent(i, "Book ${(1000000 + i).to_str()}")))

project : U64 -> Home.Project
project = |n| {
	entries = (0.U64).until(n).fold(
		List.with_capacity(n),
		|list, i| {
			path = "sub/${(1000000 + i).to_str()}.roc"
			list.append(path)
		},
	)
	ProjectFiles({ root: "/project", entries, initial: "", home: False })
}

load = |screen, rows| apply(run(answer(screen.page, request(screen.fx, "list-recents"), json(rows))), screen.dom)

check_rows : Dom.Model, List(Home.Recent), Bool, Bool -> {}
check_rows = |dom, all, expanded, busy| {
	list = element(dom, "recents")
	count = if (expanded) all.len() else all.len().min(6)
	if Dom.node(dom, list).kids.len() != count {
		crash "wrong number of recent rows"
	}
	button = element(dom, "show-all")
	label = if (expanded) "Show fewer" else "Show all ${all.len().to_str()} notebooks"
	if Dom.has_attr(Dom.node(dom, button), "hidden") != (all.len() <= 6) or Dom.text_of(dom, button) != label {
		crash "wrong toggle"
	}
	for i in (0.U64).until(count) {
		item = all.get(i) ?? crash "model row"
		row = child(dom, list, i)
		link = child(dom, row, 0)
		title = if (item.title.is_empty()) "Untitled" else item.title
		if Dom.attr_of(Dom.node(dom, link), "href") != "web/edit.html?notebook=${item.id}" or Dom.text_of(dom, child(dom, child(dom, link, 0), 0)) != title {
			crash "wrong recent title or URL"
		}
		time = child(dom, child(dom, link, 0), 1)
		if Dom.attr_of(Dom.node(dom, time), "datetime") != item.date_time or Dom.text_of(dom, time) != item.edited {
			crash "wrong edit timestamp"
		}
		remove = Dom.node(dom, child(dom, row, 1))
		if Dom.attr_of(remove, "aria-label") != "Remove ${title} from recent notebooks" or Dom.has_attr(remove, "disabled") != busy {
			crash "wrong removal control"
		}
	}
}

remove_at = |screen, index| click(screen.page, screen.dom, child(screen.dom, child(screen.dom, element(screen.dom, "recents"), index), 1))

check_focus : Screen, U64, Bool, U64 -> {}
check_focus = |done, remaining, expanded, index| {
	wanted = if (remaining == 0) element(done.dom, "open-notebook") else {
		last = if (expanded) remaining else remaining.min(6)
		child(done.dom, child(done.dom, element(done.dom, "recents"), index.min(last - 1)), 1)
	}
	if !done.fx.any(
		|cmd| match cmd {
			Ref({ target: focused, action: Focus(_), .. }) => focused == wanted
			_ => False
		},
	) {
		crash "incorrect focus after removal"
	}
}

history : { count : U64, choice : U64, title : Str } -> Fuzz.Outcome
history = |{ count, choice, title }| {
	# Mutated saved examples can bypass generator bounds.
	if count > 128 {
		return Fuzz.reject
	}
	rows = (0.U64).until(count).fold([], |list, i| list.append(recent(i, if (i % 2 == 0) title else "")))
	loaded = load(start({}), rows)
	check_rows(loaded.dom, rows, False, False)
	if count == 0 {
		if !Dom.text_of(loaded.dom, element(loaded.dom, "recent-status")).starts_with("No recent") {
			crash "empty status"
		}
		row = recent(0, title)
		unsafe = { ..row, id: "x&new=1" }
		test = load(start({}), [{ ..row, id: "" }, { ..row, version_one: False }, { ..row, has_cells: False }, unsafe])
		if Dom.node(test.dom, element(test.dom, "recents")).kids.len() != 1 or Dom.by_attr(test.dom, "href", "web/edit.html?notebook=x%26new%3D1").is_err() {
			crash "invalid recent accepted or id unescaped"
		}
		return Fuzz.keep
	}
	if !Dom.has_attr(Dom.node(loaded.dom, element(loaded.dom, "recent-status")), "hidden") {
		crash "unexpected status after loading"
	}
	expanded = count > 6 and choice % 2 == 1
	screen = if (expanded) apply(run(toggle(loaded)), loaded.dom) else loaded
	check_rows(screen.dom, rows, expanded, False)
	index = (choice // 2) % (if (expanded) count else count.min(6))
	pending = apply(run(remove_at(screen, index)), screen.dom)
	check_rows(pending.dom, rows, expanded, True)
	handle = request(pending.fx, "remove-recent")
	for action in pending.fx {
		match action {
			ServiceAsk(req) if req.id == handle => match Dom.web_service_ask(req) {
				PortCall(_, _, message, _) if message.json == json((rows.get(index) ?? crash "index").id) => {}
				_ => crash "incorrect removal key"
			}
			_ => {}
		}
	}
	failed = apply(run(answer(pending.page, handle, "[]")), pending.dom)
	check_rows(failed.dom, rows, expanded, False)
	if !Dom.text_of(failed.dom, element(failed.dom, "recent-status")).starts_with("Could not remove") {
		crash "missing removal failure"
	}
	done = apply(run(answer(pending.page, handle, "{}")), pending.dom)
	left = rows.drop_at(index)
	check_rows(done.dom, left, expanded, False)
	check_focus(done, left.len(), expanded, index)
	fresh = load(done, left)
	check_rows(fresh.dom, left, expanded, False)
	if expanded and left.len() > 6 {
		fewer = apply(run(toggle(fresh)), fresh.dom)
		check_rows(fewer.dom, left, False, False)
	}
	if left.len() > 1 {
		# Move the focus reference between live rows, in either direction.
		at = if (index == 0) left.len().min(6) - 1 else 0
		again = apply(run(remove_at(fresh, at)), fresh.dom)
		second = apply(run(answer(again.page, request(again.fx, "remove-recent"), "{}")), again.dom)
		check_rows(second.dom, left.drop_at(at), expanded, False)
		check_focus(second, left.len() - 1, expanded, at)
	}
	Fuzz.keep
}

## Check that a result is routed to exactly the requested destination.
navigation : List(Dom.FxCmd), Str, Bool -> {}
navigation = |fx, href, replace| {
	var $sent = []
	for cmd in fx {
		match cmd {
			ServiceCommand(command) => match Dom.web_service_command(command) {
				PortSend(port, msg) => {
					$sent = $sent.append((port, msg.json))
				}
				_ => {}
			}
			_ => {}
		}
	}
	if $sent != [("roclet/home/navigate", json({ href, replace }))] {
		crash "incorrect navigation ${Str.inspect($sent)} wanted ${json({ href, replace })}"
	}
}

projects : U64 -> Fuzz.Outcome
projects = |n| {
	if n > 128 {
		return Fuzz.reject
	}
	s = start({})
	id = request(s.fx, "project")
	resolve = |reply| apply(run(answer(s.page, id, reply)), s.dom)
	if Dom.by_attr((resolve("\"NoProject\"")).dom, "id", "project-heading").is_ok() {
		crash "unexpected project"
	}
	initial : Home.Project
	initial = ProjectFiles({ root: "/", entries: [], initial: "x&new=1.roc", home: False })
	navigation((resolve(json(initial))).fx, "web/edit.html?file=x%26new%3D1.roc", True)
	for reply in ["{\"ProjectFailed\":\"offline\"}", "null"] {
		message = resolve(reply).dom
		section = Dom.by_attr(message, "aria-labelledby", "project-heading") ?? crash "missing failure"
		expected = if (reply == "null") "Could not list project notebooks." else "offline"
		if Dom.text_of(message, child(message, section, 1)) != expected {
			crash "project failure"
		}
	}
	files = project(n)
	dom = resolve(json(files)).dom
	section = Dom.by_attr(dom, "aria-labelledby", "project-heading") ?? crash "missing project"
	if Dom.text_of(dom, child(dom, section, 1)) != "/project" {
		crash "wrong root"
	}
	if Dom.has_attr(Dom.node(dom, element(dom, "project-empty")), "hidden") != (n > 0) {
		crash "wrong empty project state"
	}
	list = child(dom, section, 2)
	if Dom.node(dom, list).kids.len() != n {
		crash "wrong project row count"
	}
	for i in (0.U64).until(n) {
		a = child(dom, child(dom, list, i), 0)
		path = "sub/${(1000000 + i).to_str()}.roc"
		if Dom.text_of(dom, a) != path or Dom.attr_of(Dom.node(dom, a), "href") != "web/edit.html?file=sub%2F${(1000000 + i).to_str()}.roc" {
			crash "project link"
		}
	}
	manual : Home.Project
	manual = ProjectFiles({ root: "/", entries: ["unsafe&new=1.roc"], initial: "startup.roc", home: True })
	bad = resolve(json(manual)).dom
	if Dom.by_attr(bad, "href", "web/edit.html?file=unsafe%26new%3D1.roc").is_err() {
		crash "unsafe project URL"
	}
	Fuzz.keep
}

## A real file-input event, with a staged blob handle and a typed port reply.
choose : Screen -> Screen
choose = |s| {
	control = Dom.target(s.dom, element(s.dom, "open-notebook"), "change", True) ?? crash "missing picker"
	meta = Wire.put_str(Wire.put_str([1, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0], "book.md"), "text/markdown")
	(instance, buf, work) = (driver.handles)(s.page.instance, s.page.buf, s.page.work, control.node, control.handler, meta, [Box.box(0x1000000000010001)])
	apply({ instance, buf, work }, s.dom)
}

files_test : Str -> Fuzz.Outcome
files_test = |suffix| {
	initial = start({})
	pending = choose(initial)
	if !Dom.has_attr(Dom.node(pending.dom, element(pending.dom, "open-notebook")), "disabled") {
		crash "picker still active"
	}
	id = request(pending.fx, "open-file")
	if choose(pending).fx.any(
		|cmd| match cmd {
			ServiceAsk(_) => True
			_ => False
		},
	) {
		crash "duplicate request while opening a file"
	}
	message = "bad file ${suffix}"
	bad : Home.OpenResult
	bad = OpenFailed(message)
	for reply in [json(bad), "[]"] {
		failed = apply(run(answer(pending.page, id, reply)), pending.dom)
		if failed.fx.any(
			|cmd| match cmd {
				ServiceCommand(_) => True
				_ => False
			},
		) {
			crash "unexpected command after open failure"
		}
		expected = if (reply == "[]") "Could not open this notebook." else message
		if Dom.has_attr(Dom.node(failed.dom, element(failed.dom, "open-notebook")), "disabled") or Dom.text_of(failed.dom, element(failed.dom, "open-status")) != expected {
			crash "picker did not recover"
		}
		retry = choose(failed)
		next = request(retry.fx, "open-file")
		success = apply(run(answer(retry.page, next, "{\"Opened\":\"x\"}")), retry.dom)
		navigation(success.fx, "web/edit.html?notebook=x", False)
		# A cached page gets a pageshow subscription event, not a fresh mount.
		back = refresh(success, request(initial.fx, "refresh"))
		if Dom.has_attr(Dom.node(back.dom, element(back.dom, "open-notebook")), "disabled") or Dom.text_of(back.dom, element(back.dom, "open-status")) != "" {
			crash "picker still busy after Back"
		}
		reopened = choose(back)
		again = request(reopened.fx, "open-file")
		if again == next {
			crash "reused completed file request"
		}
		navigation(apply(run(answer(reopened.page, again, "{\"Opened\":\"y\"}")), reopened.dom).fx, "web/edit.html?notebook=y", False)
	}
	Fuzz.keep
}

refresh = |s, subscription| {
	turn = answer(s.page, subscription, "{}")
	# A subscription message is non-terminal.
	payload = turn.payload.set(1, 0) ?? crash "missing envelope"
	apply(run({ ..turn, payload }), s.dom)
}

expanded_page = |n| {
	s = start({})
	loaded = load(s, recents(n))
	{ screen: apply(run(toggle(loaded)), loaded.dom), subscription: request(s.fx, "refresh") }
}

reordered = |n| (0.U64).until(n).fold([], |rows, i| rows.append(recent(if (i % 2 == 0) i // 2 else n - 1 - i // 2, "Updated")))

refresh_test : U64 -> Fuzz.Outcome
refresh_test = |n| {
	if n < 7 or n > 128 {
		return Fuzz.reject
	}
	{ screen, subscription } = expanded_page(n)
	waiting = refresh(screen, subscription)
	latest = refresh(waiting, subscription)
	obsolete = request(waiting.fx, "list-recents")
	id = request(latest.fx, "list-recents")
	if obsolete == id {
		crash "stale request still current"
	}
	failed = apply(run(answer(latest.page, id, "{}")), latest.dom)
	if !Dom.text_of(failed.dom, element(failed.dom, "recent-status")).starts_with("Recent notebooks are unavailable") {
		crash "missing storage error"
	}
	rows = reordered(n)
	updated = load(latest, rows)
	check_rows(updated.dom, rows, True, False)
	stale = apply(run(answer(updated.page, obsolete, "[]")), updated.dom)
	check_rows(stale.dom, rows, True, False)
	pending = apply(run(remove_at(stale, 1)), stale.dom)
	done = apply(run(answer(pending.page, request(pending.fx, "remove-recent"), "null")), pending.dom)
	check_rows(done.dom, rows.drop_at(1), True, False)
	Fuzz.keep
}

sizes : List(U64)
sizes = [128, 256, 512, 1024, 2048]

Operation : [Load, Projects, Expand, Collapse, Refresh, StorageFailure, Remove, Confirm, Fail, LongTitle, LongPath, OpenFailure]

setup : Operation, U64 -> Turn
setup = |op, n| match op {
	Load | Projects | LongTitle | LongPath => {
		s = start({})
		match op {
			Load => answer(s.page, request(s.fx, "list-recents"), json(recents(n)))
			Projects => answer(s.page, request(s.fx, "project"), json(project(n)))
			LongTitle => answer(s.page, request(s.fx, "list-recents"), json([recent(1, "猫".repeat(n))]))
			_ => {
				path = "a".repeat(n)
				value : Home.Project
				value = ProjectFiles({ root: "/", entries: [path], initial: "", home: False })
				answer(s.page, request(s.fx, "project"), json(value))
			}
		}
	}
	OpenFailure => {
		s = choose(start({}))
		reply : Home.OpenResult
		reply = OpenFailed("猫".repeat(n))
		answer(s.page, request(s.fx, "open-file"), json(reply))
	}
	Expand => toggle(load(start({}), recents(n)))
	Collapse => toggle(expanded_page(n).screen)
	Refresh | StorageFailure => {
		{ screen, subscription } = expanded_page(n)
		s = refresh(screen, subscription)
		answer(s.page, request(s.fx, "list-recents"), if (op == Refresh) json(reordered(n)) else "{}")
	}
	Remove | Confirm | Fail => {
		s = expanded_page(n).screen
		turn = remove_at(s, 0)
		if op == Remove {
			return turn
		}
		pending = apply(run(turn), s.dom)
		answer(pending.page, request(pending.fx, "remove-recent"), if (op == Confirm) "null" else "[]")
	}
}

# Transfer the page as the host does. Keeping a second live copy of the
# instance during a benchmark would measure copy-on-write in the harness.
update : Turn -> Turn
update = |turn| { ..turn, page: run(turn) }

operations : List(Operation)
operations = [Load, Projects, Expand, Collapse, Refresh, StorageFailure, Remove, Confirm, Fail, LongTitle, LongPath, OpenFailure]

target = Star.suite(
	[
		Fuzz.target_with({ name: "history", generator: { count: Fuzz.u64_in(0, 48), choice: Fuzz.u64, title: Fuzz.str }.Fuzz, examples: [0.U64, 1, 2, 6, 7, 8, 17].map(|count| Fuzz.example({ name: "rows-${count.to_str()}", revision: "1", make: || { count, choice: if (count == 8) 15.U64 else if (count == 6) 10 else if (count == 17) 1 else count, title: "A & <B> 🐦" } })), test: history, show: Str.inspect }),
		Fuzz.target_with({ name: "projects", generator: Fuzz.u64_in(0, 64), examples: [0.U64, 1, 32].map(|n| Fuzz.example({ name: "paths-${n.to_str()}", revision: "1", make: || n })), test: projects, show: Str.inspect }),
		Fuzz.target_with({ name: "files", generator: Fuzz.str, examples: [Fuzz.example({ name: "retry", revision: "1", make: || "📝.md" })], test: files_test, show: Str.inspect }),
		Fuzz.target_with({ name: "refresh", generator: Fuzz.u64_in(7, 64), examples: [7.U64, 16, 31].map(|n| Fuzz.example({ name: "reload-${n.to_str()}", revision: "1", make: || n })), test: refresh_test, show: Str.inspect }),
	].concat(CellsSpec.suite).concat(EditorSpec.suite).concat(SessionSpec.suite).concat(WorkbenchSpec.suite).concat(SnippetSpec.suite).concat(ToolbarSpec.suite).concat(FormatsSpec.suite).concat(PanelSpec.suite).concat(operations.map(|op| Bench.in_place({ name: "home-${Str.inspect(op)}", cases: if (op == LongTitle or op == LongPath or op == OpenFailure) [2048, 4096, 8192, 16384, 32768] else sizes, setup: |n| setup(op, n), update, max_growth: Linear }))),
)
