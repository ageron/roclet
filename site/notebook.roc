app [accept, cells, editor, positions, session, text, workbench] { pf: platform "./platform/main.roc" }

import Editor
import Search
import Document
import Cells
import Session
import Workbench
import Panel
import Files
import Inputs
import Source
import Snippets

editor : U32, U32, U32, U32, U32, U32, Str -> U32
editor = Editor.decide

session : U32, U32, U32, U32 -> U32
session = Session.decide

# One transfer for all ranges in an editor transaction or cards on a panel.
cells : List(U32) -> List(U32)
cells = |args| match args {
	[100, .. as request] => Panel.dispatch(request)
	[101, .. as request] => Editor.columns(request)
	[107, .. as request] => Session.receipt(request)
	[108, .. as request] => Document.dispatch(request)
	[109, .. as request] => Document.view(request)
	[110, .. as request] => if (Document.valid(request)) [1] else [0]
	[112, .. as request] => Document.revise(request)
	[120, .. as request] => Inputs.permissions(request)
	[111, .. as request] => Search.dispatch(request)
	_ => Cells.dispatch(args)
}

workbench : U32, U32, U32, U32 -> U32
workbench = Workbench.decide

accept : F64, F64, F64, F64, F64 -> U32
accept = |low, high, step, initial, value| match Inputs.accept({
	low,
	high,
	step,
	initial,
	value,
}) {
	Accepted => 1
	Rejected => 0
}

positions : List(U8) -> List(U32)
positions = Source.positions

text : U32, Str -> Str
text = |op, value| {
	if (op >= 60 and op <= 86) return Panel.transform(op, value)
	if (op >= 50 and op <= 59) return Snippets.transform(op, value)
	if (op == 16) return Inputs.source(value)
	if (op >= 20 and op <= 23) return Source.transform(op, value)
	if (op >= 40 and op <= 45) return Session.progress(op, value)
	if ((op >= 10 and op <= 19) or (op >= 24 and op <= 26)) return Files.transform(op, value)
	Workbench.transform(op, value)
}
