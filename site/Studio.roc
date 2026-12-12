import pf.Engine
import pf.Port
import pf.Html
import Toolbar
import Dialogs

## The two editor slots keep their DOM identity across activation and resize.
## Only tab summaries cross this boundary. Editor buffers stay in CodeMirror.
Studio := [].{
	Tab : {
		title : Str,
		status : Str,
		label : Str,
	}
	Layout : {
		mode : Str,
		active : Str,
		left : Tab,
		right : Tab,
	}
	Ports : { layout : Port.Subscription({}, Layout), activate : Port.Command(Str) }
	ports : Ports
	ports = {
		layout: Port.subscription({ name: "roclet/studio/layout", delivery: Latest }),
		activate: Port.command({ name: "roclet/studio/activate" }),
	}

	Model : { layout : Layout, activate : Engine.Outbox(Str) }
	Ctx : Engine.In(Engine.Root, Model)
	State : Engine.State(Ctx, Model)

	empty_tab : Tab
	empty_tab = { title: "", status: "idle", label: "" }

	initial : Model
	initial = {
		layout: {
			mode: "single",
			active: "left",
			left: Studio.empty_tab,
			right: Studio.empty_tab,
		},
		activate: Engine.outbox({}),
	}

	Slot : [Left, Right]

	slot_name : Slot -> Str
	slot_name = |slot| match slot {
		Left => "left"
		Right => "right"
	}

	select : Model, Slot -> Model
	select = |model, slot| if model.layout.mode == "tabs" {
		{ ..model, activate: model.activate.post(slot_name(slot)) }
	} else {
		model
	}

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
		summary = model.map(|m| if (side == Left) m.layout.left else m.layout.right)
		selected = model.map(|m| m.layout.active == slot)
		name = summary.map(|t| if (t.label.is_empty()) t.title else "${t.title}, ${t.label}")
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
				Engine.element("span", [Engine.class("tab-dot"), Engine.attr("aria-hidden", "true"), Engine.attr_s("data-state", summary.map(|t| t.status))], []),
				Engine.element("span", [Engine.class("tab-title")], [Engine.text_s(summary.map(|t| t.title))]),
			],
		)
	}

	view : State -> Engine.Elem(Ctx)
	view = |state| {
		model = state.signal()
		mode = model.map(|m| m.layout.mode)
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
				Engine.watch(
					Engine.const({}),
					|_| [Studio.ports.layout.ask({})],
					state.on_result(
						|current, _, result| match result {
							Ok(layout) => { ..current, layout }
							Err(_) => current
						},
					),
				),
				Engine.on_post(model.map(|m| m.activate), |slot| [Engine.command(Studio.ports.activate.send(slot))], Engine.ignore({})),
			],
		)
	}

	program : Engine.Program({})
	program = Engine.program(
		|| Html.div(
			"studio",
			[
				Toolbar.root({}),
				Engine.state(Studio.initial, Studio.view),
				Dialogs.view({}),
			],
		),
	).with_ports(Toolbar.registrations.concat(Port.registrations(Studio.ports)))
}

## Both horizontal arrows move to the other tab in a two-panel layout.
expect Studio.destination(Right, "ArrowRight") == Left

## An unrelated key keeps the current tab.
expect Studio.destination(Left, "Enter") == Left
