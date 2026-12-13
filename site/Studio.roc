import pf.Engine
import Workbench
import pf.Html
import Toolbar
import Dialogs

## Tabs and menus observe the same panel facts in a single Signals state.
Studio := [].{
	State : Toolbar.State
	Ctx : Toolbar.Ctx

	summary : Toolbar.Panel -> { title : Str, status : Str, label : Str }
	summary = |p| {
		dot = Workbench.status({ save_status: p.save_status, busy: p.busy, status: p.status })
		(status, label) = match dot {
			Idle => ("idle", "")
			Running => ("running", "running")
			Attention => ("attention", "needs attention")
			Unsaved => ("unsaved", "not saved")
		}
		{ title: p.title, status, label }
	}

	Slot : [Left, Right]

	slot_name : Slot -> Str
	slot_name = |slot| match slot {
		Left => "left"
		Right => "right"
	}

	select : Toolbar.Model, Slot -> Toolbar.Model
	select = |model, slot| Toolbar.dispatch(model, { id: "activate", value: slot_name(slot) })

	destination : Slot, Str -> Slot
	destination = |slot, key| match key {
		"Home" => Left
		"End" => Right
		"ArrowLeft" | "ArrowRight" => if (slot == Left) Right else Left
		_ => slot
	}

	tab : State, Slot -> Engine.Elem(Ctx)
	tab = |state, side| {
		slot = slot_name(side)
		model = state.signal()
		facts = model.map(|m| Studio.summary(if (side == Left) m.workspace.left else m.workspace.right))
		selected = model.map(|m| m.workspace.active == slot)
		name = facts.map(|t| if (t.label.is_empty()) t.title else "${t.title}, ${t.label}")
		keys = Engine.Keymap.prevent(["Home", "End", "ArrowLeft", "ArrowRight"].map(Engine.Chord.plain))
		Engine.element(
			"button",
			[
				Engine.attr("id", "${slot}-tab"),
				Engine.attr("role", "tab"),
				Engine.attr("data-slot", slot),
				Engine.attr("aria-controls", "${slot}-panel"),
				Engine.attr_s("aria-selected", selected.map(|active| if (active) "true" else "false")),
				Engine.attr_s("tabindex", selected.map(|active| if (active) "0" else "-1")),
				Engine.attr_s("aria-label", name),
				Engine.attr_s("title", name),
				Engine.on_click(state.update(|m| Studio.select(m, side))),
				Engine.on_key({ keymap: Engine.const(keys) }, state.set_value(|m, key| Studio.select(m, Studio.destination(side, key.key)))),
			],
			[
				Engine.element("span", [Engine.class("tab-dot"), Engine.attr("aria-hidden", "true"), Engine.attr_s("data-state", facts.map(|t| t.status))], []),
				Engine.element("span", [Engine.class("tab-title")], [Engine.text_s(facts.map(|t| t.title))]),
			],
		)
	}

	view : State -> Engine.Elem(Ctx)
	view = |state| {
		model = state.signal()
		mode = model.map(
			|m| match Workbench.layout(m.workspace.count, m.workspace.narrow) {
				Single => "single"
				Tabs => "tabs"
				Columns => "columns"
			},
		)
		Html.div(
			"studio-body",
			[
				Engine.element(
					"div",
					[
						Engine.class("panel-tabs"),
						Engine.attr("id", "panel-tabs"),
						Engine.attr("role", "tablist"),
						Engine.attr("aria-label", "Open notebooks"),
						Html.hidden_s(mode.map(|layout| if (layout == "tabs") Shown else Hidden)),
					],
					[Studio.tab(state, Left), Studio.tab(state, Right)],
				),
				Engine.element(
					"main",
					[
						Engine.class("workbench"),
						Engine.attr("id", "workbench"),
						Engine.attr_s("data-panels", mode.map(|layout| if (layout == "single") "1" else "2")),
						Engine.attr_s("data-layout", mode),
					],
					[],
				),
			],
		)
	}

	program : Engine.Program({})
	program = Engine.program(
		|| Engine.state(
			Toolbar.initial,
			|state| Html.div("studio", [Toolbar.view(state), Studio.view(state), Dialogs.view({})]),
		),
	).with_ports(Toolbar.registrations)
}

## Both horizontal arrows move to the other tab in a two-panel layout.
expect Studio.destination(Right, "ArrowRight") == Left

## An unrelated key keeps the current tab.
expect Studio.destination(Left, "Enter") == Left

## A failed save outranks activity, which outranks diagnostics.
expect {
	panel = { ..Toolbar.empty, title: "Draft", status: "Needs attention · 1 failed test", save_status: "Saved in this browser" }
	running = { ..panel, busy: True }
	Studio.summary(panel) == { title: "Draft", status: "attention", label: "needs attention" } and
		Studio.summary(running) == { title: "Draft", status: "running", label: "running" } and
			Studio.summary({ ..running, save_status: "Not saved: quota. Download a copy." }) == { title: "Draft", status: "unsaved", label: "not saved" }
}

## A stale message cannot keep the activity indicator running.
expect {
	panel = { ..Toolbar.empty, status: "Waiting for package…" }
	Studio.summary(panel).status == "idle" and
		Studio.summary({ ..panel, status: "Current · 2 results" }).status == "idle" and
			Studio.summary({ ..panel, status: "Ready", busy: True }).status == "running"
}
