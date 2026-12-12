app [accept, cells, editor, positions, session, text, workbench] { pf: platform "./platform/main.roc" }

import Editor
import Cells
import Session
import Workbench
import Panel
import Files
import Inputs
import Source
import Snippets

editor = Editor.decide

session = Session.decide

# One transfer for all ranges in an editor transaction or cards on a panel.
cells = |args| match args {
	[100, .. as request] => Panel.dispatch(request)
	[101, .. as request] => Editor.columns(request)
	_ => Cells.dispatch(args)
}

workbench = Workbench.decide

accept = Inputs.accept

positions = Source.positions

text = |op, value| {
	if (op >= 60 and op <= 86) return Panel.transform(op, value)
	if (op >= 50 and op <= 59) return Snippets.transform(op, value)
	if (op == 16) return Inputs.source(value)
	if (op >= 20 and op <= 23) return Source.transform(op, value)
	if (op >= 40 and op <= 45) return Session.progress(op, value)
	if (op >= 10 and op <= 19) return Files.transform(op, value)
	Workbench.transform(op, value)
}
