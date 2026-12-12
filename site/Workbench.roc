## Notebook identities and file handles stay in the host. The workbench
## owns duplicate prevention, layout and persistence decisions.
Workbench := [].{
	Open : [Load, Activate, Refuse]
	Layout : [Single, Tabs, Columns]
	Protection : [Pending, Safe, Failed, Stale]
	Close : [Remove, Promote, ReadRight, Wait, WarnRight, WarnLeft, Cancel]

	open : {
		named : Bool,
		same : Bool,
		other : Bool,
	} -> Open
	open = |{ named, same, other }| {
		if (named and same) return Activate
		if (named and other) return Refuse
		Load
	}

	layout : U32, Bool -> Layout
	layout = |count, narrow| if (count < 2) Single else if (narrow) Tabs else Columns

	# A close of the left panel replaces both documents. Both receipts must
	# still be current after reading the promoted draft from browser storage.
	Destination : [CloseRight, LoadRight, RightLoaded]
	close : {
		destination : Destination,
		right : Protection,
		left : Protection,
	} -> Close
	close = |{ destination, right, left }| {
		promote = destination != CloseRight
		if (right == Stale or (promote and left == Stale)) return Cancel
		if (right == Pending or (promote and left == Pending)) return Wait
		if (right == Failed) return WarnRight
		if (!promote) return Remove
		if (left == Failed) return WarnLeft
		if (destination == RightLoaded) Promote else ReadRight
	}

	protection : U32 -> Protection
	protection = |word| match word {
		0 => Pending
		1 => Safe
		2 => Failed
		_ => Stale
	}

	Status : [Idle, Running, Attention, Unsaved]

	status : {
		unsaved : Bool,
		busy : Bool,
		failed : Bool,
	} -> Status
	status = |{ unsaved, busy, failed }| {
		if (unsaved) return Unsaved
		if (busy) return Running
		if (failed) return Attention
		Idle
	}

	Disk : [Ignore, Reload, Conflict]

	disk : {
		same_draft : Bool,
		changed : Bool,
		clean : Bool,
	} -> Disk
	disk = |{ same_draft, changed, clean }| {
		if (!same_draft or !changed) return Ignore
		if (clean) Reload else Conflict
	}

	## A failed parse may still be saved as Markdown. Runnable Roc exports
	## require a successful parse for disk, single files and portable bundles.
	is_exportable : { roc : Bool, parsed : Bool } -> Bool
	is_exportable = |{ roc, parsed }| !roc or parsed

	decide : U32, U32, U32, U32 -> U32
	decide = |op, a, b, c| match op {
		0 => match open({
			named: a != 0,
			same: b != 0,
			other: c != 0,
		}) {
			Load => 0
			Activate => 1
			Refuse => 2
		}
		1 => match layout(a, b != 0) {
			Single => 0
			Tabs => 1
			Columns => 2
		}
		2 => match close({
			destination: match a {
				0 => CloseRight
				1 => LoadRight
				2 => RightLoaded
				_ => crash "Workbench.decide: unknown close destination"
			},
			right: protection(b),
			left: protection(c),
		}) {
			Remove => 0
			Promote => 1
			WarnRight => 2
			WarnLeft => 3
			ReadRight => 4
			Wait => 5
			Cancel => 6
		}
		3 => match status({
			unsaved: a != 0,
			busy: b != 0,
			failed: c != 0,
		}) {
			Idle => 0
			Running => 1
			Attention => 2
			Unsaved => 3
		}
		4 => match disk({
			same_draft: a != 0,
			changed: b != 0,
			clean: c != 0,
		}) {
			Ignore => 0
			Reload => 1
			Conflict => 2
		}
		5 => if (is_exportable({ roc: a != 0, parsed: b != 0 })) 1 else 0
		6 => if (a == 0 and b != 0 and c != 0) 1 else 0
		_ => crash "unknown workbench command"
	}

	transform : U32, Str -> Str
	transform = |op, value| match op {
		0 => if (value == "") "Roclet" else "Roclet: ${value}"
		1 => if (value.starts_with("Not saved") or value.contains("unavailable")) "unsaved" else ""
		2 => if (value.contains("Running") or value.contains("Saving before") or value.contains("Preparing document") or value.contains("Waiting for package")) "busy" else ""
		3 => {
			lower = value.with_ascii_lowercased()
			if (lower.contains("failed") or lower.contains("attention") or lower.contains("conflict")) "attention" else ""
		}
		4 => if (value.is_empty()) "empty" else if (value == "new") "new" else if (value.starts_with("example:")) "example" else "draft"
		_ => crash "unknown workbench text"
	}
}

## Closing the right panel is independent of the left panel's save receipt.
expect Workbench.close({
	destination: CloseRight,
	right: Safe,
	left: Failed,
}) == Remove

## Promotion requires a fresh receipt even after loading the other notebook.
expect Workbench.close({
	destination: RightLoaded,
	right: Safe,
	left: Stale,
}) == Cancel
