## One per notebook, independent of the worker and the other panel. The host
## retains the opaque snapshots (including Blob handles) and carries this
## machine's state between events. It never decides which revision was kept.
Draft := [].{
	Stamp : { generation : U32, revision : U32, save : U32 }
	View : { source : Bool, current : Bool, markdown : Bool }
	Worker : { token : U32, epoch : U32, active : Bool, automatic : Bool, baseline : Bool, preview : U32, published : U32 }
	Reply : { token : U32, epoch : U32, generation : U32, revision : U32, automatic : Bool }
	Model : {
		worker : Worker,
		stamp : Stamp,
		view : View,
		cached : [Missing, Exact, Cells],
		past : U32,
		future : U32,
		grouped : Bool,
		editing : Bool,
		pending : Bool,
		after_operation : Bool,
		deferred : Bool,
		auto : Bool,
		saved : Bool,
		downloaded : Bool,
	}
	Event : [
		Load(U32, View, Bool),
		Edit({ group : Bool, same : Bool, elapsed : U32, composing : Bool, input : Bool, editing : Bool, current : Bool }),
		Travel({ redo : Bool, editing : Bool, view : View }),
		Trim(U32),
		EndGroup,
		Save,
		Settled(Stamp, Bool),
		Download({ complete : Bool, attachments : Bool, files : Bool }),
		Keep(Stamp),
		Guard(Stamp),
		Mode(Bool),
		Shown(Bool),
		Format(Bool),
		Converted(View),
		Schedule(Bool),
		Finish(Bool),
		Auto(Bool),
		Fire,
		Cancel,
		Resume,
		Evaluate(Bool),
		Inspect,
		Abort,
		Finished(U32),
		Dispatched,
		Received(Reply),
		Published,
		Stop,
		Dispose,
	]
	Effect : [None, Checkpoint, Coalesce, Back, Forward, Saved, Failed, Allow, Refuse, ShowSource, RenderSource, ParseCells, Restore, Convert, Changed, Preview, Publish, RenderCached]
	Timer : [Leave, Cancel, Later, Now, Run, Check]
	Turn : { model : Model, effect : Effect, timer : Timer }
	initial : Model
	initial = {
		worker: { token: 0, epoch: 0, active: False, automatic: False, baseline: False, preview: 0, published: 0 },
		stamp: { generation: 0, revision: 0, save: 0 },
		view: { source: False, current: False, markdown: False },
		cached: Missing,
		past: 0,
		future: 0,
		grouped: False,
		editing: False,
		pending: False,
		after_operation: False,
		deferred: False,
		auto: False,
		saved: False,
		downloaded: False,
	}

	# A replacement can have the same id and revision. Generation separates
	# successive loads. Preferences and layout saves share a content revision
	# but have distinct save sequence numbers.
	next : U32 -> U32
	next = |n| if (n == U32.highest) 1 else n + 1

	# A new request supersedes all prior operations. Automatic work may
	# supply provisional previews across input-only changes in one epoch.
	supersede : Worker, Bool -> Worker
	supersede = |worker, preserve| {
		..worker,
		token: next(worker.token),
		active: False,
		automatic: False,
		epoch: if (preserve) worker.epoch else next(worker.epoch),
		preview: if (preserve) worker.preview else 0,
	}

	changed : Model, Bool -> Model
	changed = |model, preserve| {
		stamp = model.stamp
		{ ..model, worker: supersede(model.worker, preserve), stamp: { ..stamp, revision: next(stamp.revision) }, saved: False, downloaded: False, grouped: False, cached: Missing }
	}

	turn : Model, Effect, Timer -> Turn
	turn = |model, effect, requested| {
		# A preference change must not start an automatic request while the
		# foreground operation still needs its worker. Arm on completion, even
		# when the foreground request fails. Cancellation revokes the intent.
		wait = !model.deferred and model.worker.active and !model.worker.automatic and (requested == Later or requested == Now)
		timer = match requested {
			_ if wait => Cancel
			Later | Now | Run | Check if model.deferred => Cancel
			_ => requested
		}
		pending = if (timer == Leave) model.pending else timer == Later or timer == Now
		after_operation = if (timer == Leave) model.after_operation else wait
		{ model: { ..model, pending, after_operation }, effect, timer }
	}

	step : Model, Event -> Turn
	step = |model, event| {
		stamp = model.stamp
		view = model.view
		worker = model.worker
		ignore = { model, effect: None, timer: Leave }
		match event {
			Load(revision, loaded, auto) => {
				fresh = { generation: next(stamp.generation), revision, save: 0 }
				reset = supersede(worker, False)
				turn({ ..initial, worker: { ..reset, baseline: False, published: 0 }, stamp: fresh, view: loaded, auto, deferred: model.deferred }, Changed, Cancel)
			}
			Edit(edit) => {
				group = model.past > 0 and model.grouped and edit.same and edit.elapsed <= 800
				past = if (group) model.past else (model.past + 1).min(100)
				base = changed(model, edit.input and worker.automatic)
				previous = base.worker
				updated = { ..base, worker: { ..previous, automatic: worker.automatic }, past, future: 0, grouped: edit.group, editing: model.editing or edit.editing, view: { ..view, current: edit.current } }
				timer = if (edit.composing) Cancel else if (edit.input) Now else Later
				turn(updated, if (group) Coalesce else Checkpoint, timer)
			}
			Travel(move) => {
				if (if (move.redo) model.future == 0 else model.past == 0) return ignore
				past = if (move.redo) model.past + 1 else model.past - 1
				future = if (move.redo) model.future - 1 else model.future + 1
				base = changed(model, False)
				# Preferences belong to the current notebook, not to undo snapshots.
				updated = { ..base, past, future, view: move.view, editing: model.editing or move.editing }
				turn(updated, if (move.redo) Forward else Back, Later)
			}
			Trim(available) => turn({ ..model, past: model.past.min(available) }, None, Leave)
			EndGroup => turn({ ..model, grouped: False }, None, Leave)
			Save => turn({ ..model, stamp: { ..stamp, save: next(stamp.save) }, saved: False }, None, Leave)
			Settled(token, success) => {
				if (token != stamp) return ignore
				turn({ ..model, saved: success }, if (success) Saved else Failed, Leave)
			}
			Download(copy) => {
				if (!copy.complete and (copy.attachments or copy.files)) return ignore
				turn({ ..model, downloaded: True }, None, Leave)
			}
			Guard(token) => turn(model, if (stamp == token) Allow else Refuse, Leave)
			Keep(token) => {
				if (stamp != token) return ignore
				turn(model, if (model.saved or model.downloaded) Allow else Refuse, Leave)
			}
			Mode(source) => {
				if (source == view.source) return ignore
				effect = if (!source) ParseCells else if (view.current) ShowSource else RenderSource
				turn(model, effect, Leave)
			}
			Shown(source) => {
				updated = { ..model, saved: False, view: { ..view, source, current: source or view.current } }
				turn(updated, Changed, if (model.auto) Later else Leave)
			}
			Format(markdown) => {
				if (markdown == view.markdown) return ignore
				# A cells-only cache has no authoritative text. When the active
				# editor shows source, render those cells before switching.
				effect = match model.cached {
					Missing => Convert
					Cells if view.source => RenderCached
					_ => Restore
				}
				turn(model, effect, Leave)
			}
			Converted(target) => {
				# Only two formats exist. An edit or history movement invalidates
				# the cached other representation. Never restore older preferences.
				base = changed(model, False)
				updated = { ..base, view: { ..target, source: view.source }, cached: if (view.current) Exact else Cells, past: (model.past + 1).min(100), future: 0 }
				turn(updated, Checkpoint, if (model.auto) Later else Cancel)
			}
			Schedule(immediate) => turn(model, None, if (immediate) Now else Later)
			Auto(auto) => turn({ ..model, auto, saved: False }, Changed, if (auto) Later else Cancel)
			Finish(flush) => {
				if (!model.editing) return ignore
				timer = if (!flush or !model.pending) Leave else if (model.auto) Run else Check
				turn({ ..model, editing: False }, None, timer)
			}
			Fire if model.pending => turn(model, None, if (model.auto) Run else Check)
			Fire => ignore
			Cancel => turn(model, None, Cancel)
			Resume => turn({ ..model, deferred: False }, None, Later)
			Evaluate(automatic) => {
				fresh = supersede(worker, automatic)
				turn({ ..model, editing: automatic and model.editing, worker: { ..fresh, active: True, automatic } }, None, Cancel)
			}
			Inspect => {
				fresh = supersede(worker, False)
				turn({ ..model, worker: { ..fresh, active: True } }, None, Cancel)
			}
			Abort => turn({ ..model, worker: supersede(worker, False) }, None, Cancel)
			Stop => turn({ ..model, saved: False, auto: False, worker: supersede(worker, False) }, Changed, Cancel)
			Dispose => turn({ ..model, saved: False, downloaded: False, stamp: { ..stamp, generation: next(stamp.generation) }, worker: supersede(worker, False) }, None, Cancel)
			Finished(token) if worker.active and token == worker.token => turn({ ..model, worker: { ..worker, active: False } }, Changed, if (model.after_operation) Later else Leave)
			Finished(_) => ignore
			Dispatched => turn({ ..model, worker: { ..worker, baseline: True } }, None, Leave)
			Published => turn({ ..model, worker: { ..worker, published: stamp.revision, preview: 0 } }, Publish, Leave)
			Received(reply) => {
				if (reply.generation != stamp.generation) return ignore
				if worker.active and reply.token == worker.token and reply.revision == stamp.revision {
					return turn({ ..model, worker: { ..worker, published: stamp.revision, preview: 0 } }, Publish, Leave)
				}
				if reply.automatic and reply.epoch == worker.epoch and reply.revision > worker.published.max(worker.preview) {
					return turn({ ..model, worker: { ..worker, preview: reply.revision } }, Preview, Leave)
				}
				ignore
			}
		}
	}

	flag : Bool -> U32
	flag = |v| if (v) 1 else 0

	# The fixed-width token is returned unchanged by the host on the next
	# event. Public projection fields are decoded once in edit-model.mjs.
	encode : Turn -> List(U32)
	encode = |result| {
		model = result.model
		effect = match result.effect {
			None => 0
			Checkpoint => 1
			Coalesce => 2
			Back => 3
			Forward => 4
			Saved => 5
			Failed => 6
			Allow => 7
			Refuse => 8
			ShowSource => 9
			RenderSource => 10
			ParseCells => 11
			Restore => 12
			Convert => 13
			Changed => 14
			Preview => 15
			Publish => 16
			RenderCached => 17
		}
		timer = match result.timer {
			Leave => 0
			Cancel => 1
			Later => 2
			Now => 3
			Run => 4
			Check => 5
		}
		[
			effect,
			timer,
			model.stamp.generation,
			model.stamp.revision,
			model.stamp.save,
			flag(model.auto),
			flag(model.view.source),
			flag(model.view.current),
			flag(model.view.markdown),
			flag(model.editing),
			flag(model.downloaded),
			model.past,
			model.future,
			flag(model.grouped),
			match model.cached {
				Missing => 0
				Exact => 1
				Cells => 2
			},
			flag(model.deferred),
			flag(model.pending),
			flag(model.saved),
			model.worker.token,
			model.worker.epoch,
			flag(model.worker.active),
			flag(model.worker.automatic),
			flag(model.worker.baseline),
			model.worker.preview,
			model.worker.published,
			flag(model.after_operation),
		]
	}

	message : List(U32) -> Event
	message = |words| match words {
		[0, revision, auto, source, current, markdown] => Load(revision, { source: source == 1, current: current == 1, markdown: markdown == 1 }, auto == 1)
		[1, group, same, elapsed, composing, input, editing, current] => Edit({ group: group == 1, same: same == 1, elapsed, composing: composing == 1, input: input == 1, editing: editing == 1, current: current == 1 })
		[2, redo, editing, source, current, markdown] => Travel({ redo: redo == 1, editing: editing == 1, view: { source: source == 1, current: current == 1, markdown: markdown == 1 } })
		[3, available] => Trim(available)
		[4] => EndGroup
		[5] => Save
		[6, generation, revision, save, success] => Settled({ generation, revision, save }, success == 1)
		[7, complete, attachments, files] => Download({ complete: complete == 1, attachments: attachments == 1, files: files == 1 })
		[8, generation, revision, save] => Keep({ generation, revision, save })
		[9, generation, revision, save] => Guard({ generation, revision, save })
		[10, source] => Mode(source == 1)
		[11, source] => Shown(source == 1)
		[12, markdown] => Format(markdown == 1)
		[13, current, markdown] => Converted({ source: False, current: current == 1, markdown: markdown == 1 })
		[14, immediate] => Schedule(immediate == 1)
		[15, flush] => Finish(flush == 1)
		[16, auto] => Auto(auto == 1)
		[17] => Fire
		[18] => Cancel
		[19] => Resume
		[20, automatic] => Evaluate(automatic == 1)
		[21] => Inspect
		[22] => Abort
		[23, token] => Finished(token)
		[24] => Dispatched
		[25, token, epoch, generation, revision, automatic] => Received({ token, epoch, generation, revision, automatic: automatic == 1 })
		[26] => Published
		[27] => Stop
		[28] => Dispose
		_ => crash "invalid draft event"
	}

	dispatch : List(U32) -> List(U32)
	dispatch = |words| match words {
		[deferred, .. as event] if words.len() == 7 => encode(step({ ..initial, deferred: deferred == 1 }, message(event)))
		[generation, revision, save, auto, source, current, markdown, editing, downloaded, past, future, grouped, cached, deferred, pending, saved, token, epoch, active, automatic, baseline, preview, published, after_operation, .. as event] => {
			model = {
				stamp: { generation, revision, save },
				worker: { token, epoch, active: active == 1, automatic: automatic == 1, baseline: baseline == 1, preview, published },
				view: { source: source == 1, current: current == 1, markdown: markdown == 1 },
				cached: match cached {
					0 => Missing
					1 => Exact
					_ => Cells
				},
				past,
				future,
				grouped: grouped == 1,
				editing: editing == 1,
				pending: pending == 1,
				after_operation: after_operation == 1,
				deferred: deferred == 1,
				auto: auto == 1,
				saved: saved == 1,
				downloaded: downloaded == 1,
			}
			encode(step(model, message(event)))
		}
		_ => crash "invalid draft state"
	}
}
