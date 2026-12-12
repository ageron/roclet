platform ""
	requires {
		accept : F64, F64, F64, F64, F64 -> U32,
		cells : List(U32) -> List(U32),
		editor : U32, U32, U32, U32, U32, U32, Str -> U32,
		positions : List(U8) -> List(U32),
		session : U32, U32, U32, U32 -> U32,
		text : U32, Str -> Str,
		workbench : U32, U32, U32, U32 -> U32
	}
	exposes []
	packages {}
	provides {
		"roc_accept": on_accept,
		"roc_cells": on_cells,
		"roc_editor": on_editor,
		"roc_positions": on_positions,
		"roc_session": on_session,
		"roc_text": on_text,
		"roc_workbench": on_workbench,
	}
	targets: {
		inputs_dir: "targets/",
		wasm32: {
			inputs: ["host.wasm", app],
			exports: ["prepare", "editor", "session", "cells", "workbench", "text", "result_len", "accept", "positions"],
		},
	}

on_editor = |op, a, b, c, d, e, bytes| editor(op, a, b, c, d, e, Str.from_utf8(bytes) ?? "")

on_session = session

on_cells = cells

on_workbench = workbench

on_accept = accept

on_positions = positions

on_text = |op, bytes| text(op, Str.from_utf8(bytes) ?? "").to_utf8()
