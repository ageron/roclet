import Workbench
import html.Html exposing [button, div, main, span, text]
import html.Attribute as Attr exposing [aria, class, data, hidden, id, role, tabindex]
import html.Event
import pf.Effect
import pf.Sub
import Toolbar
import Dialogs

## Tabs and menus observe the same panel facts in a single Joy model.
Studio := [].{
	Model : Toolbar.Model
	Msg : Toolbar.Msg

	init : Str -> (Model, List(Effect(Msg)))
	init = |_| (Toolbar.initial, [])

	subscriptions : Model -> List(Sub(Msg))
	subscriptions = Toolbar.subscriptions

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

	select : Model, Slot -> (Model, List(Effect(Msg)))
	select = |model, slot| Toolbar.dispatch(model, { id: "activate", value: slot_name(slot) })

	destination : Slot, Str -> Slot
	destination = |slot, key| match key {
		"Home" => Left
		"End" => Right
		"ArrowLeft" | "ArrowRight" => if (slot == Left) Right else Left
		_ => slot
	}

	update : Model, Msg -> (Model, List(Effect(Msg)))
	update = |model, msg| match msg {
		WorkspaceUpdated(Ok(workspace)) => ({ workspace: workspace }, [])
		WorkspaceUpdated(Err(_)) => (model, [])
		Trigger(action) => Toolbar.dispatch(model, action)
		TabKey(side, event) => {
			if event.ctrl or event.alt or event.meta or event.shift {
				return (model, [])
			}
			select(model, destination(side, event.key))
		}
	}

	tab : Model, Slot -> Html.Html(Msg)
	tab = |model, side| {
		slot = slot_name(side)
		facts = summary(if (side == Left) model.workspace.left else model.workspace.right)
		selected = model.workspace.active == slot
		name = if (facts.label.is_empty()) facts.title else "${facts.title}, ${facts.label}"
		button(
			[
				id("${slot}-tab"),
				role("tab"),
				data("slot", slot),
				aria("controls", "${slot}-panel"),
				aria("selected", if (selected) "true" else "false"),
				tabindex(if (selected) 0 else -1),
				aria("label", name),
				Attr.title(name),
				Event.on_click(Trigger({ id: "activate", value: slot })),
				Attr.on_key("keydown", ["Home", "End", "ArrowLeft", "ArrowRight"], |event| TabKey(side, event)).prevent_default(),
			],
			[
				span([class("tab-dot"), aria("hidden", "true"), data("state", facts.status)], []),
				span([class("tab-title")], [text(facts.title)]),
			],
		)
	}

	body : Model -> Html.Html(Msg)
	body = |model| {
		mode = match Workbench.layout(model.workspace.count, model.workspace.narrow) {
			Single => "single"
			Tabs => "tabs"
			Columns => "columns"
		}
		div(
			[class("studio-body")],
			[
				div(
					[
						class("panel-tabs"),
						id("panel-tabs"),
						role("tablist"),
						aria("label", "Open notebooks"),
						hidden(mode != "tabs"),
					],
					[tab(model, Left), tab(model, Right)],
				),
				main(
					[
						class("workbench"),
						id("workbench"),
						data("panels", if (mode == "single") "1" else "2"),
						data("layout", mode),
					],
					[],
				),
			],
		)
	}

	view : Model -> Html.Html(Msg)
	view = |model| div([class("studio")], [Toolbar.view(model), body(model), Dialogs.view({})])
}

## Both horizontal arrows move to the other tab in a two-panel layout.
expect Studio.destination(Right, "ArrowRight") == Left

## An unrelated key keeps the current tab.
expect Studio.destination(Left, "Enter") == Left

## A failed save outranks activity, which outranks diagnostics.
expect {
	panel = { ..Toolbar.empty, title: "Draft", status: "Needs attention · 1 failed test", save_status: "Saved in this browser" }
	running = { ..panel, busy: Bool.True }
	Studio.summary(panel) == { title: "Draft", status: "attention", label: "needs attention" } and
		Studio.summary(running) == { title: "Draft", status: "running", label: "running" } and
			Studio.summary({ ..running, save_status: "Not saved: quota. Download a copy." }) == { title: "Draft", status: "unsaved", label: "not saved" }
}

## A stale message cannot keep the activity indicator running.
expect {
	panel = { ..Toolbar.empty, status: "Waiting for package…" }
	Studio.summary(panel).status == "idle" and
		Studio.summary({ ..panel, status: "Current · 2 results" }).status == "idle" and
			Studio.summary({ ..panel, status: "Ready", busy: Bool.True }).status == "running"
}
