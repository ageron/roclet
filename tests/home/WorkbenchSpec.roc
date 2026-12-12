import star.Model
import star.Fuzz
import star.Bench
import star.Target
import Workbench
import Inputs
import Source
import Files

Panels : { left : U32, right : U32, narrow : Bool, dirty : Bool }

Action : [OpenLeft, OpenRight, Other, Edit, Save, CloseLeft, CloseRight, Resize]

step : Panels, Action -> Panels
step = |s, action| match action {
	Resize => { ..s, narrow: !s.narrow }
	Edit => { ..s, dirty: True }
	Save => { ..s, dirty: False }
	CloseLeft | CloseRight => {
		if (s.right == 0) return s
		match Workbench.close(action == CloseLeft, !s.dirty, !s.dirty) {
			Remove => { ..s, right: 0 }
			Promote => { ..s, left: s.right, right: 0 }
			SaveRight | SaveLeft => s
		}
	}
	OpenLeft | OpenRight | Other => {
		id = if (action == OpenLeft) 1.U32 else if (action == OpenRight) 2 else 3
		if (s.dirty) return s
		match Workbench.open(True, s.right == id, s.left == id) {
			Load => { ..s, right: id }
			Activate | Refuse => s
		}
	}
}

panels : Model.Machine(Panels, Action)
panels = {
	init: { left: 1, right: 0, narrow: False, dirty: False },
	enabled: |_| [OpenLeft, OpenRight, Other, Edit, Save, CloseLeft, CloseRight, Resize],
	step,
	rules: [
		Model.always("one writer per draft", |s| s.left > 0 and s.left != s.right),
		Model.always(
			"layout follows available panels",
			|s| {
				layout = Workbench.layout(if (s.right == 0) 1 else 2, s.narrow)
				if (s.right == 0) layout == Single else if (s.narrow) layout == Tabs else layout == Columns
			},
		),
		Model.step_always(
			"closing preserves unsaved work",
			|{ before, event, after }| {
				if (event != CloseLeft and event != CloseRight) return True
				if (before.dirty or before.right == 0) return before == after
				after.right == 0 and after.left == (if (event == CloseLeft) before.right else before.left)
			},
		),
		Model.sometimes("two tabs with unsaved changes", |s| s.right != 0 and s.dirty and s.narrow),
		Model.sometimes("promote the right document", |s| s.left == 2 and s.right == 0),
	],
}

files : Str -> Fuzz.Outcome
files = |value| {
	if (value.to_utf8().len() > 32768) return Fuzz.reject
	if (Files.project_path("folder/../${value}")) crash "traversal allowed"
	if (Files.project_path("${value}/")) crash "empty component allowed"
	if (Files.widget_key("${value}\"")) crash "unescaped quote in widget key"
	if (Files.gist("/owner/abcde/${value}?token=secret") != "") crash "Gist accepted query data"
	pin = (if (value.is_empty()) "b" else "A").repeat(40)
	if (Files.gist("/user/abcde/${pin}") != "https://gist.github.com/user/abcde/${pin}") crash "lost revision"
	if (Files.priority("notebook.md") >= Files.priority("example-${value}.md")) crash "wrong precedence"
	Fuzz.keep
}

widgets : List(U8) -> Fuzz.Outcome
widgets = |events| {
	var $value = 10.U8
	for event in events {
		before = $value
		if Inputs.accept(1, 42, 1, 10, event.to_f64()) == 1 {
			$value = event
		}
		if ((event == 0 or event > 42) and $value != before) crash "out-of-bounds update"
		if ((event > 0 and event <= 42) and $value != event) crash "valid input ignored"
	}
	Fuzz.keep
}

positions : Str -> Fuzz.Outcome
positions = |suffix| {
	if (suffix.to_utf8().len() > 32768) return Fuzz.reject
	units = Source.positions("A📝猫".concat(suffix).to_utf8())
	if (units.take_first(9) != [0, 1, 1, 1, 1, 3, 3, 3, 4]) crash "byte offset inside a scalar"
	if (units.len() != suffix.to_utf8().len() + 9) crash "missing terminal position"
	if (Source.name("A${suffix}", False)) crash "upper-case rename accepted"
	if (Source.name("name${suffix}!", False)) crash "effectful rename accepted"
	Fuzz.keep
}

sizes : List(U64)
sizes = [128, 256, 512, 1024, 2048]

WorkbenchSpec := [].{
	suite : List(Target)
	suite = [
		Model.walk_target({
			name: "workbench-panels",
			machine: panels,
			examples: [
				Model.walk_example(panels, { name: "duplicate and promote", revision: "1", trace: [OpenLeft, OpenRight, OpenRight, Resize, Edit, CloseLeft, Save, CloseLeft] }),
				Model.walk_example(panels, { name: "cancel close", revision: "1", trace: [OpenRight, Edit, CloseRight, Save, Other, CloseRight] }),
			],
		}),
		Fuzz.target_with({ name: "workbench-files", generator: Fuzz.str, examples: ["", "📝.md", "a/b", "../Main.roc"].map(|s| Fuzz.example({ name: "path-${s.to_utf8().len().to_str()}", revision: "1", make: || s })), test: files, show: Str.inspect }),
		Fuzz.target_with({ name: "workbench-widgets", generator: Fuzz.list(Fuzz.u8, 80), examples: [Fuzz.example({ name: "input range", revision: "1", make: || [10.U8, 0, 1, 42, 43, 255, 7] })], test: widgets, show: Str.inspect }),
		Fuzz.target_with({ name: "source-positions", generator: Fuzz.str, examples: [Fuzz.example({ name: "surrogates", revision: "1", make: || "🌍猫" })], test: positions, show: Str.inspect }),
		Bench.workload({ name: "source-Positions", cases: sizes, setup: |n| "🙂猫 xyz".repeat(n).to_utf8(), run: Source.positions, max_growth: Linear }),
		Bench.workload({ name: "workbench-Inputs", cases: sizes, setup: |n| "key=1.0\n".repeat(n).concat("last=2.0"), run: Inputs.source, max_growth: Linear }),
		Bench.workload({ name: "workbench-Paths", cases: sizes, setup: |n| "dir/".repeat(n).concat("file.roc"), run: Files.project_path, max_growth: Linear }),
	]
}
