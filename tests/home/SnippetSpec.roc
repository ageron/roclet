import star.Bench
import star.Fuzz
import star.Target
import Snippets

# Repeated use on one draft must keep fields in sync, skip all occupied
# suffixes and avoid adding the same dependency or import twice.
collisions : U64 -> Snippets.Request
collisions = |size| {
	code = (2.U64).until(size + 1).fold("slider", |source, i| source.concat(" slider_${i.to_str()}"))
	{
		code,
		keys: ["slider_key"],
		preamble: "# app {} import roclet.Input\napp [main!] {}",
		parts: ["", "slider", " = ", "Input", ".slider(\"", "slider_key", "\")\nout = ", "slider", ".value"],
		deps: [{ alias: "roclet", url: "https://github.com/owner/display/download/{hash}", repository: "owner/display", modules: ["Input"], label: "Display" }],
	}
}

prepare_test : U64 -> Fuzz.Outcome
prepare_test = |seed| {
	n = seed % 64 + 1
	input = collisions(n)
	first = Snippets.prepare(input) ?? crash "first insertion failed"
	name = "slider_${(n + 1).to_str()}"
	if first.source != "${name} = Input.slider(\"slider_key_2\")\nout = ${name}.value" {
		crash "inconsistent placeholders"
	}
	if first.added != ["Display"] or !first.preamble.ends_with("}\nimport roclet.Input\n") {
		crash "missing package or import"
	}
	again = Snippets.prepare({ ..input, preamble: first.preamble, code: "${input.code}\n${first.source}" }) ?? crash "repeated insertion failed"
	if !again.added.is_empty() or again.preamble != first.preamble {
		crash "duplicate import"
	}
	if !again.source.starts_with("slider_${(n + 2).to_str()} = Input.slider(\"slider_key_3\")") {
		crash "collision after second insertion"
	}
	broken = Snippets.prepare({ ..input, preamble: "app [main!] {" })
	if broken.is_ok() {
		crash "invalid app header accepted"
	}
	Fuzz.keep
}

picker_test : U64 -> Fuzz.Outcome
picker_test = |seed| {
	count = (seed % 1024).to_u32_wrap()
	position = ((seed // 1024) % (count.to_u64() + 1)).to_u32_wrap()
	down = Snippets.navigate({
		key: "ArrowDown",
		position,
		count,
	})
	up = Snippets.navigate({
		key: "ArrowUp",
		position,
		count,
	})
	if down != (position + 1).min(count) or up > count {
		crash "keyboard escaped list"
	}
	if position > 1 and up != position - 1 {
		crash "arrow skipped an item"
	}
	if Snippets.navigate({
		key: "End",
		position,
		count,
	}) != count or Snippets.navigate({
		key: "Enter",
		position,
		count,
	}) != 0 {
		crash "picker key mapping"
	}
	entries = [
		{ id: "line", category: "charts", content: "line plume" },
		{ id: "bar", category: "charts", content: "bar plume" },
		{ id: "input", category: "widgets", content: "bar value" },
	]
	selected = if (seed % 2 == 0) "bar" else "input"
	base = { category: "charts", words: ["plume"], entries, selected }
	filtered = Snippets.search(base)
	expected = if (selected == "bar") "bar" else "line"
	if filtered.ids != ["line", "bar"] or filtered.selected != expected {
		crash "filtered selection"
	}
	if Snippets.search({ ..base, category: "all", words: ["bar", "plume"] }).ids != ["bar"] {
		crash "multiword search"
	}
	if Snippets.search({ ..base, words: ["value"] }).selected != "" {
		crash "empty search"
	}
	Fuzz.keep
}

SnippetSpec := [].{
	suite : List(Target)
	suite = [
		Fuzz.target_with({
			name: "snippet-prepare",
			generator: Fuzz.u64,
			examples: [0.U64, 7, 63].map(|n| Fuzz.example({ name: "occupied-${(n + 1).to_str()}", revision: "1", make: || n })),
			test: prepare_test,
			show: Str.inspect,
		}),
		Fuzz.target_with({
			name: "snippet-picker",
			generator: Fuzz.u64,
			examples: [0.U64, 1, 2050, 3077].map(|n| Fuzz.example({ name: "picker-${n.to_str()}", revision: "1", make: || n })),
			test: picker_test,
			show: Str.inspect,
		}),
		Bench.workload({ name: "snippet-Collisions", cases: [128.U64, 256, 512, 1024, 2048], setup: collisions, run: Snippets.prepare, max_growth: Linear }),
	]
}
