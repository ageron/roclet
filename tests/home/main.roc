app [target] {
	html: "https://github.com/lukewilliamboswell/joy-html/releases/download/0.19.0-rc.1/2w5J5zFS5gXw4qomjVkW8fb89HFgDXvFhh8yxEucYzzR.tar.zst",
	pf: "platform/main.roc",
	star: platform "https://github.com/lukewilliamboswell/roc-star/releases/download/0.12.1/CjMze4KByNnYZDSbv1N3NyGWAbbuMA4mJExQ7mLUuLQ9.tar.zst",
}

import html.Html
import html.Query
import pf.Effect
import pf.Wire
import star.Bench
import star.Fuzz
import star.Star
import Home
import Routes
import CellsSpec
import EditorSpec
import SessionSpec
import WorkbenchSpec
import SnippetSpec
import ToolbarSpec
import FormatsSpec
import PanelSpec

State : { model : Home.Model, effects : List(Effect.Effect(Home.Msg)) }

start : {} -> State
start = |_| {
	(model, effects) = Home.init("")
	{ model, effects }
}

send : State, Home.Msg -> State
send = |state, msg| {
	(model, effects) = Home.update(state.model, msg)
	{ model, effects }
}

find_effect : List(Effect.Effect(Home.Msg)), Str -> Effect.Effect(Home.Msg)
find_effect = |effects, name| {
	for eff in effects {
		if eff.identity().id == name {
			return eff
		}
	}
	crash "missing effect ${name}"
}

reply_ok : State, Str, List(U8) -> State
reply_ok = |state, name, body| {
	eff = find_effect(state.effects, name)
	msg = eff.deliver([0].concat(body)) ?? crash "effect ${name} is not a call"
	send(state, msg)
}

reply_err : State, Str, Str -> State
reply_err = |state, name, reason| {
	eff = find_effect(state.effects, name)
	msg = eff.deliver([1].concat(reason.to_utf8())) ?? crash "effect ${name} is not a call"
	send(state, msg)
}

children_of : Html.Html(msg) -> List(Html.Html(msg))
children_of = |node| match Html.inspect(node) {
	Element(_, _, kids) => kids
	Text(_) => []
}

child_at : Html.Html(msg), U64 -> Html.Html(msg)
child_at = |node, index| children_of(node).get(index) ?? crash "missing child ${index.to_str()}"

by_id : Html.Html(msg), Str -> Html.Html(msg)
by_id = |tree, target_id| Query.by_id(tree, target_id) ?? crash "missing #${target_id}"

recent : U64, Str -> Home.Recent
recent = |i, title| {
	row_id = (1000000 + i).to_str()
	{ id: row_id, title, version_one: Bool.True, has_cells: Bool.True, edited: "Edited ${row_id}", date_time: "2026-12-12" }
}

recents : U64 -> List(Home.Recent)
recents = |n| (0.U64).until(n).fold(List.with_capacity(n), |list, i| list.append(recent(i, "Book ${(1000000 + i).to_str()}")))

project : U64 -> Home.Project
project = |n| {
	entries = (0.U64).until(n).fold(
		List.with_capacity(n),
		|list, i| list.append("sub/${(1000000 + i).to_str()}.roc"),
	)
	ProjectFiles({ root: "/project", entries, initial: "", home: Bool.True })
}

load : State, List(Home.Recent) -> State
load = |state, rows| reply_ok(state, "roclet/home/list_recents", Home.encode_recents(rows))

check_rows : Html.Html(Home.Msg), List(Home.Recent), Bool, Bool -> {}
check_rows = |tree, all, expanded, busy| {
	list = by_id(tree, "recents")
	items = children_of(list)
	count = if (expanded) all.len() else all.len().min(6)
	if items.len() != count {
		crash "wrong number of recent rows"
	}
	button = by_id(tree, "show-all")
	label = if (expanded) "Show fewer" else "Show all ${all.len().to_str()} notebooks"
	if Query.has_attr(button, "hidden") != (all.len() <= 6) or Query.text_of(button) != label {
		crash "wrong toggle"
	}
	for i in (0.U64).until(count) {
		item = all.get(i) ?? crash "model row"
		row = items.get(i) ?? crash "dom row"
		link = child_at(row, 0)
		title = if (item.title.is_empty()) "Untitled" else item.title
		expected_href = Routes.editor(Notebook, item.id)
		if Query.attr_of(link, "href") != Ok(expected_href) or Query.text_of(child_at(child_at(link, 0), 0)) != title {
			crash "wrong recent title or URL"
		}
		time_el = child_at(child_at(link, 0), 1)
		if Query.attr_of(time_el, "datetime") != Ok(item.date_time) or Query.text_of(time_el) != item.edited {
			crash "wrong edit timestamp"
		}
		remove = child_at(row, 1)
		if Query.attr_of(remove, "aria-label") != Ok("Remove ${title} from recent notebooks") or Query.has_attr(remove, "disabled") != busy {
			crash "wrong removal control"
		}
	}
}

focus_targets : List(Effect.Effect(Home.Msg)) -> List(Str)
focus_targets = |effects| {
	var $found = []
	for eff in effects {
		if eff.identity().id == "joy/dom/focus" {
			match Wire.reader(eff.identity().args).str() {
				Ok((selector, _)) => {
					$found = $found.append(selector)
				}
				Err(_) => {}
			}
		}
	}
	$found
}

check_focus : State, U64, Bool, U64 -> {}
check_focus = |done, remaining, expanded, index| {
	focused_selectors = focus_targets(done.effects)
	if remaining == 0 {
		if focused_selectors != ["#open-notebook"] {
			crash "expected focus on #open-notebook when empty, got ${Str.inspect(focused_selectors)}"
		}
	} else {
		last = if (expanded) remaining else remaining.min(6)
		wanted_slot = index.min(last - 1).to_str()
		if focused_selectors != ["[data-focus-target=\"next-remove\"]"] or done.model.focus_slot != wanted_slot {
			crash "incorrect focus after removal: selectors=${Str.inspect(focused_selectors)} slot=${done.model.focus_slot} wanted=${wanted_slot}"
		}
		tree = Home.view(done.model)
		marked = Query.find_all(tree, |el| Query.attr_of(el, "data-focus-target") == Ok("next-remove"))
		if marked.len() != 1 {
			crash "expected exactly one focus marker button, got ${marked.len().to_str()}"
		}
	}
}

check_navigation : List(Effect.Effect(Home.Msg)), Str, Bool -> {}
check_navigation = |effects, href, replace| {
	var $sent = []
	for eff in effects {
		if eff.identity().id == "roclet/home/navigate" {
			match Wire.reader(eff.identity().args).str() {
				Ok((url, rest)) => match rest.bool() {
					Ok((rep, _)) => {
						$sent = $sent.append((url, rep))
					}
					Err(_) => crash "bad navigate bool"
				}
				Err(_) => crash "bad navigate str"
			}
		}
	}
	if $sent != [(href, replace)] {
		crash "incorrect navigation ${Str.inspect($sent)} wanted ${Str.inspect((href, replace))}"
	}
}

history : { count : U64, choice : U64, title : Str } -> Fuzz.Outcome
history = |{ count, choice, title }| {
	if count > 128 {
		return Fuzz.reject
	}
	rows = (0.U64).until(count).fold([], |list, i| list.append(recent(i, if (i % 2 == 0) title else "")))
	loaded = load(start({}), rows)
	check_rows(Home.view(loaded.model), rows, Bool.False, Bool.False)
	if count == 0 {
		if !Query.text_of(by_id(Home.view(loaded.model), "recent-status")).starts_with("No recent") {
			crash "empty status"
		}
		invalid_row = { ..recent(0, title), id: "" }
		filtered = load(start({}), [invalid_row])
		if !filtered.model.recents.is_empty() {
			crash "empty id row should be filtered"
		}
		if Home.is_safe_href("javascript:alert(1)") {
			crash "unsafe href accepted"
		}
		return Fuzz.keep
	}
	if !Query.has_attr(by_id(Home.view(loaded.model), "recent-status"), "hidden") {
		crash "unexpected status after loading"
	}
	expanded = count > 6 and choice % 2 == 1
	screen = if (expanded) send(loaded, ToggleExpanded) else loaded
	check_rows(Home.view(screen.model), rows, expanded, Bool.False)
	index = (choice // 2) % (if (expanded) count else count.min(6))
	selected_row = rows.get(index) ?? crash "index"
	pending = send(screen, RemoveRecent(selected_row.id))
	check_rows(Home.view(pending.model), rows, expanded, Bool.True)
	remove_eff = find_effect(pending.effects, "roclet/home/remove_recent")
	match Wire.reader(remove_eff.identity().args).str() {
		Ok((key, _)) if key == selected_row.id => {}
		_ => crash "incorrect removal key"
	}
	failed = reply_err(pending, "roclet/home/remove_recent", "Error: failed")
	check_rows(Home.view(failed.model), rows, expanded, Bool.False)
	if !Query.text_of(by_id(Home.view(failed.model), "recent-status")).starts_with("Could not remove") {
		crash "missing removal failure"
	}
	done = reply_ok(pending, "roclet/home/remove_recent", [])
	left = rows.drop_at(index)
	check_rows(Home.view(done.model), left, expanded, Bool.False)
	check_focus(done, left.len(), expanded, index)
	fresh = load(done, left)
	check_rows(Home.view(fresh.model), left, expanded, Bool.False)
	if expanded and left.len() > 6 {
		fewer = send(fresh, ToggleExpanded)
		check_rows(Home.view(fewer.model), left, Bool.False, Bool.False)
	}
	if left.len() > 1 {
		at = if (index == 0) left.len().min(6) - 1 else 0
		second_target = left.get(at) ?? crash "second target"
		again = send(fresh, RemoveRecent(second_target.id))
		second = reply_ok(again, "roclet/home/remove_recent", [])
		check_rows(Home.view(second.model), left.drop_at(at), expanded, Bool.False)
		check_focus(second, left.len() - 1, expanded, at)
	}
	Fuzz.keep
}

projects : U64 -> Fuzz.Outcome
projects = |n| {
	if n > 128 {
		return Fuzz.reject
	}
	s = start({})
	resolve = |body| reply_ok(s, "roclet/home/project", body)
	if Query.by_id(Home.view(resolve(Home.encode_project(NoProject)).model), "project-heading").is_ok() {
		crash "unexpected project"
	}
	opened = resolve(Home.encode_project(ProjectFiles({ root: "/project", entries: ["x.roc"], initial: "x.roc", home: Bool.False })))
	check_navigation(opened.effects, Routes.editor(Project, "x.roc"), Bool.True)
	for body in [Home.encode_project(ProjectFailed("offline")), [99]] {
		res = resolve(body)
		tree = Home.view(res.model)
		section = Query.find_first(tree, |el| Query.attr_of(el, "aria-labelledby") == Ok("project-heading")) ?? crash "missing failure"
		expected = if (body == [99]) "Could not list project notebooks." else "offline"
		if Query.text_of(child_at(section, 1)) != expected {
			crash "project failure mismatch"
		}
	}
	files = project(n)
	tree = Home.view(resolve(Home.encode_project(files)).model)
	section = Query.find_first(tree, |el| Query.attr_of(el, "aria-labelledby") == Ok("project-heading")) ?? crash "missing project"
	if Query.text_of(child_at(section, 1)) != "/project" {
		crash "wrong root"
	}
	if Query.has_attr(by_id(tree, "project-empty"), "hidden") != (n > 0) {
		crash "wrong empty project state"
	}
	list = child_at(section, 2)
	items = children_of(list)
	if items.len() != n {
		crash "wrong project row count"
	}
	for i in (0.U64).until(n) {
		item_link = child_at(items.get(i) ?? crash "row", 0)
		path = "sub/${(1000000 + i).to_str()}.roc"
		if Query.text_of(item_link) != path or Query.attr_of(item_link, "href") != Ok(Routes.editor(Project, path)) {
			crash "project link mismatch"
		}
	}
	Fuzz.keep
}

files_test : Str -> Fuzz.Outcome
files_test = |suffix| {
	initial = start({})
	file = { id: 1.U32, name: "book.md", mime: "text/markdown", size: 4.U64 }
	pending = send(initial, FileSelected(file))
	if !Query.has_attr(by_id(Home.view(pending.model), "open-notebook"), "disabled") {
		crash "picker still active"
	}
	_ = find_effect(pending.effects, "roclet/home/open_file")
	duplicate = send(pending, FileSelected({ ..file, id: 2.U32 }))
	if duplicate.effects.any(|eff| eff.identity().id == "roclet/home/open_file") {
		crash "duplicate request while opening a file"
	}
	message = "bad file ${suffix}"
	for body in [Home.encode_open_result(OpenFailed(message)), [99]] {
		failed = reply_ok(pending, "roclet/home/open_file", body)
		if failed.effects.any(|eff| eff.identity().id == "roclet/home/navigate") {
			crash "unexpected navigation after open failure"
		}
		expected = if (body == [99]) "Could not open this notebook." else message
		tree = Home.view(failed.model)
		if Query.has_attr(by_id(tree, "open-notebook"), "disabled") or Query.text_of(by_id(tree, "open-status")) != expected {
			crash "picker did not recover"
		}
		retry = send(failed, FileSelected(file))
		success = reply_ok(retry, "roclet/home/open_file", Home.encode_open_result(Opened("x")))
		check_navigation(success.effects, Routes.editor(Notebook, "x"), Bool.False)
		back = send(success, Refresh)
		back_tree = Home.view(back.model)
		if Query.has_attr(by_id(back_tree, "open-notebook"), "disabled") or Query.text_of(by_id(back_tree, "open-status")) != "" {
			crash "picker still busy after Back"
		}
		reopened = send(back, FileSelected({ ..file, id: 3.U32 }))
		done = reply_ok(reopened, "roclet/home/open_file", Home.encode_open_result(Opened("y")))
		check_navigation(done.effects, Routes.editor(Notebook, "y"), Bool.False)
	}
	Fuzz.keep
}

expanded_page : U64 -> State
expanded_page = |n| send(load(start({}), recents(n)), ToggleExpanded)

reordered : U64 -> List(Home.Recent)
reordered = |n| (0.U64).until(n).fold([], |rows, i| rows.append(recent(if (i % 2 == 0) i // 2 else n - 1 - i // 2, "Updated")))

refresh_test : U64 -> Fuzz.Outcome
refresh_test = |n| {
	if n < 7 or n > 128 {
		return Fuzz.reject
	}
	screen = expanded_page(n)
	waiting = send(screen, Refresh)
	obsolete = find_effect(waiting.effects, "roclet/home/list_recents")
	latest = send(waiting, Refresh)
	current = find_effect(latest.effects, "roclet/home/list_recents")
	if obsolete.key() != Ok("list-recents") or current.key() != Ok("list-recents") {
		crash "list_recents must share a cancellation key"
	}
	failed = reply_err(latest, "roclet/home/list_recents", "Error: storage")
	if !Query.text_of(by_id(Home.view(failed.model), "recent-status")).starts_with("Recent notebooks are unavailable") {
		crash "missing storage error"
	}
	rows = reordered(n)
	updated = load(latest, rows)
	check_rows(Home.view(updated.model), rows, Bool.True, Bool.False)
	stale_msg = obsolete.deliver([0].concat(Home.encode_recents([]))) ?? crash "stale msg"
	stale = send(updated, stale_msg)
	check_rows(Home.view(stale.model), rows, Bool.True, Bool.False)
	selected_row = rows.get(1) ?? crash "row 1"
	pending = send(stale, RemoveRecent(selected_row.id))
	done = reply_ok(pending, "roclet/home/remove_recent", [])
	check_rows(Home.view(done.model), rows.drop_at(1), Bool.True, Bool.False)
	Fuzz.keep
}

sizes : List(U64)
sizes = [128, 256, 512, 1024, 2048]

Operation : [Load, Projects, Expand, Collapse, Refresh, StorageFailure, Remove, Confirm, Fail, LongTitle, LongPath, OpenFailure]

setup : Operation, U64 -> (Home.Model, Home.Msg)
setup = |op, n| match op {
	Load => (start({}).model, GotRecents(0, Ok(recents(n))))
	Projects => (start({}).model, GotProject(Ok(project(n))))
	LongTitle => (start({}).model, GotRecents(0, Ok([recent(1, "猫".repeat(n))])))
	LongPath => {
		path = "a".repeat(n)
		(start({}).model, GotProject(Ok(ProjectFiles({ root: "/", entries: [path], initial: "", home: Bool.True }))))
	}
	OpenFailure => {
		pending = send(start({}), FileSelected({ id: 1.U32, name: "book.md", mime: "text/markdown", size: 4.U64 }))
		(pending.model, FileOpened(1.U32, Ok(OpenFailed("猫".repeat(n)))))
	}
	Expand => (load(start({}), recents(n)).model, ToggleExpanded)
	Collapse => (expanded_page(n).model, ToggleExpanded)
	Refresh => {
		s = send(expanded_page(n), Refresh)
		(s.model, GotRecents(s.model.refresh, Ok(reordered(n))))
	}
	StorageFailure => {
		s = send(expanded_page(n), Refresh)
		(s.model, GotRecents(s.model.refresh, Err("storage")))
	}
	Remove => {
		s = expanded_page(n)
		(s.model, RemoveRecent((recent(0, "")).id))
	}
	Confirm => {
		id = (recent(0, "")).id
		pending = send(expanded_page(n), RemoveRecent(id))
		(pending.model, Removed(id, Ok({})))
	}
	Fail => {
		id = (recent(0, "")).id
		pending = send(expanded_page(n), RemoveRecent(id))
		(pending.model, Removed(id, Err("failed")))
	}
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

run_op : (Home.Model, Home.Msg) -> U64
run_op = |(model, msg)| {
	(next, _) = Home.update(model, msg)
	force_view(Home.view(next))
}

operations : List(Operation)
operations = [Load, Projects, Expand, Collapse, Refresh, StorageFailure, Remove, Confirm, Fail, LongTitle, LongPath, OpenFailure]

target = Star.suite(
	[
		Fuzz.target_with({ name: "history", generator: { count: Fuzz.u64_in(0, 48), choice: Fuzz.u64, title: Fuzz.str }.Fuzz, examples: [0.U64, 1, 2, 6, 7, 8, 17].map(|count| Fuzz.example({ name: "rows-${count.to_str()}", revision: "1", make: || { count, choice: if (count == 8) 15.U64 else if (count == 6) 10 else if (count == 17) 1 else count, title: "A & <B> 🐦" } })), test: history, show: Str.inspect }),
		Fuzz.target_with({ name: "projects", generator: Fuzz.u64_in(0, 64), examples: [0.U64, 1, 32].map(|n| Fuzz.example({ name: "paths-${n.to_str()}", revision: "1", make: || n })), test: projects, show: Str.inspect }),
		Fuzz.target_with({ name: "files", generator: Fuzz.str, examples: [Fuzz.example({ name: "retry", revision: "1", make: || "📝.md" })], test: files_test, show: Str.inspect }),
		Fuzz.target_with({ name: "refresh", generator: Fuzz.u64_in(7, 64), examples: [7.U64, 16, 31].map(|n| Fuzz.example({ name: "reload-${n.to_str()}", revision: "1", make: || n })), test: refresh_test, show: Str.inspect }),
	].concat(CellsSpec.suite).concat(EditorSpec.suite).concat(SessionSpec.suite).concat(WorkbenchSpec.suite).concat(SnippetSpec.suite).concat(ToolbarSpec.suite).concat(FormatsSpec.suite).concat(PanelSpec.suite).concat(operations.map(|op| Bench.workload({ name: "home-${Str.inspect(op)}", cases: if (op == LongTitle or op == LongPath or op == OpenFailure) [32768, 65536, 131072, 262144, 524288] else sizes, setup: |n| setup(op, n), run: run_op, max_growth: Linear }))),
)
