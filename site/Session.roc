## One pending worker job and at most one queued automatic evaluation.
## The host retains the promises, worker and file handles. This machine
## decides which job may use them and when the worker must be replaced.
Session :: [].{

	## A manual request may pass the oldest automatic request once. The
	## bypassed head goes next even if more manual requests arrive.
	admit : Bool, List(U32) -> U32
	admit = |bypassed, manual| {
		if (bypassed) return 0
		var $index = 0.U32
		for priority in manual {
			if (priority == 1) return $index
			$index = $index + 1
		}
		0
	}

	## Only accept a reply for the immutable input and acknowledged base of
	## the active operation. Old jobs can still have messages in the pipe.
	receipt : List(U32) -> List(U32)
	receipt = |args| match args {
		[0, bound, gen, epoch, job, base, target, input, g, e, j, b, t, i] => {
			want = ticket(gen, epoch, job, base, target, input)
			got = ticket(g, e, j, b, t, i)
			match correlate(want, got, bound == 1) {
				Stale => [0]
				Current => [1]
				Invalid => [2]
			}
		}
		[1, bypassed, .. as manual] => [admit(bypassed == 1, manual)]
		_ => [2]
	}

	decide : U32, U32, U32, U32 -> U32
	decide = |op, a, b, c| match op {
		20 => delay(unpack(a), { previous: b, elapsed: c })
		21 => match join({
			aborted: a != 0,
			retry: b != 0,
			indexed: c != 0,
		}) {
			Cancel => 0
			Private => 1
			Create => 2
			Join => 3
		}
		22 => match leave({
			member: a != 0,
			remaining: b,
			visible: c != 0,
		}) {
			Skip => 0
			Update => 1
			Abort => 2
			Remove => 3
		}
		# Accept a read continuation only for the same live dialog.
		23 => if (a == 0 and b == 0 and c != 0) 1 else 0
		24 => if (a <= 32 * 1024 * 1024) 1 else 0
		25 => retry_delay({
			status: a,
			attempt: b,
			header: c,
		})
		26 => match after_failure({
			status: a,
			tried: b,
			retryable: c != 0,
		}) {
			Retry => 1
			Direct => 2
			Cooldown => 3
		}
		27 => attempts
		28 => 60000
		# The local proxy always wins. A cooling remote proxy yields to
		# direct download and never receives credentials.
		29 => if (a == 0) 0 else if (b != 0) 1 else if (c == 0) 2 else 0
		30 => match lookup({
			owns_lock: a != 0,
			cached: b != 0,
			reloaded: c != 0,
		}) {
			Reload => 0
			Install => 1
			Missing => 2
		}
		# Only an unavailable lock manager can fall back to a direct fetch.
		31 => if (a == 0 and b == 0) 1 else 0
		32 => if (a >= 150) 1 else 0
		# A network download has its own deadline. Keep a watchdog for a
		# silent worker, but suspend deadlines while the user chooses a file.
		33 => match unpack(a) {
			Idle | Busy(Choosing, _) => 0
			Busy(Downloading, _) => 60000
			Busy(Running, _) => if (c == 0) 60000 else b.max(1)
		}
		_ => {
			# Async callbacks carry the originating request. The host checks
			# object identity, so even a reused worker has distinct requests.
			event = if (op >= 5 and b == 0) Stale else event_for(op, b, c)
			{ state, effect } = step(unpack(a), event)
			pack(state) + effect_code(effect) * 8
		}
	}

	github_path : Str -> Str
	github_path = |source| match source.split_on("/") {
		["https:", "", "github.com", owner, repo, "releases", "download", tag, file] => {
			if (!is_segment(owner, False) or !is_segment(repo, False) or !is_segment(tag, True) or !is_segment(file, True)) return ""
			if (!file.ends_with(".tar.zst") or file.count_utf8_bytes() <= 8) return ""
			"${owner}/${repo}/${tag}/${file}"
		}
		_ => ""
	}

	## URL labels are normalized by the browser. Numeric fields follow the
	## label on separate lines, leaving spaces and punctuation untouched.
	progress : U32, Str -> Str
	progress = |op, value| match op {
		40 => "Waiting for ${value} from another notebook…"
		41 => match value.split_on("\n") {
			[label, received, total] => {
				have = U32.from_str(received) ?? 0
				all = U32.from_str(total) ?? 0
				if (have == 0) return "Downloading ${label}…"
				end = if (all >= have) "of ${size(all)}" else "received"
				"Downloading ${label} · ${size(have)} ${end}…"
			}
			_ => "Downloading package…"
		}
		42 => "Verifying ${value}…"
		43 => match value.split_on("\n") {
			[label, attempt, count, delay_ms] => {
				ms = U32.from_str(delay_ms) ?? 0
				wait = if (ms == 0) "" else " in ${(1 + (ms - 1) // 1000).to_str()} s"
				"Retrying ${label} · attempt ${attempt} of ${count}${wait}…"
			}
			_ => "Retrying package…"
		}
		45 => github_path(value)
		_ => "Loading ${value}…"
	}
}

Phase : [Running, Downloading, Choosing]

Queue : [Empty, Queued]

State : [Idle, Busy(Phase, Queue)]

Event : [
	Automatic({ admitted : Bool, automatic : Bool }),
	Manual,
	Stop,
	Invalidate,
	ClearQueue,
	Expired,
	Download,
	Downloaded,
	Choose,
	Selected,
	Finished,
	Failed,
	Progress,
	Prepared,
	Stale,
]

Effect : [
	Ignore,
	Dispatch,
	Restart,
	Enqueue,
	Terminate,
	Drop,
	Preempt,
	Pause,
	Resume,
	Prompt,
	Submit,
	Publish,
	Drain,
	Reject,
	Report,
	Send,
	Replace,
]

Transition : { state : State, effect : Effect }

step : State, Event -> Transition
step = |state, event| match (state, event) {
	(_, Stop) => { state: Idle, effect: Terminate }
	(Idle, Automatic(_)) | (Idle, Manual) => { state: Busy(Running, Empty), effect: Dispatch }
	(Idle, _) => { state: Idle, effect: Ignore }
	(Busy(phase, queue), _) => match event {
		# Keep an automatic job's queue position until it starts. An open
		# package chooser has released its slot but still owns its request.
		Automatic(previous) if phase == Running and previous.automatic and !previous.admitted => {
			state: Busy(Running, Empty),
			effect: Replace,
		}
		Automatic(_) => { state: Busy(phase, Queued), effect: Enqueue }
		Manual => { state: Busy(Running, Empty), effect: Restart }
		Invalidate => { state: Idle, effect: Terminate }
		ClearQueue => { state: Busy(phase, Empty), effect: Drop }
		Expired if phase == Running and queue == Queued => { state: Busy(Running, Empty), effect: Preempt }
		Download if phase == Running => { state: Busy(Downloading, queue), effect: Pause }
		Downloaded if phase == Downloading => { state: Busy(Running, queue), effect: Resume }
		Choose if phase == Running => { state: Busy(Choosing, queue), effect: Prompt }
		Selected if phase == Choosing => { state: Busy(Running, queue), effect: Submit }
		Finished if phase == Running => if (queue == Queued) { state: Busy(Running, Empty), effect: Drain } else { state: Idle, effect: Publish }
		Failed => { state: Idle, effect: Reject }
		Progress => { state, effect: Report }
		Prepared if phase == Running => { state, effect: Send }
		_ => { state, effect: Ignore }
	}
}

## A package wait suspends the budget. Restart timing when computation
## resumes. Zero means no timer, positive values are microseconds + 1.
delay : State, { previous : U32, elapsed : U32 } -> U32
delay = |state, { previous, elapsed }| {
	if (state != Busy(Running, Queued)) return 0
	budget = previous.min(62500).max(25000) * 4
	1 + (budget - elapsed.min(budget))
}

## A retry gets a private prompt. The URL index only contains live,
## shareable prompts. Leaving the final group member removes its entry
## immediately, even when the old dialog rejection is still in flight.
join : {
	aborted : Bool,
	retry : Bool,
	indexed : Bool,
} -> [Cancel, Private, Create, Join]
join = |{ aborted, retry, indexed }| {
	if (aborted) return Cancel
	if (retry) return Private
	if (indexed) return Join
	Create
}

leave : {
	member : Bool,
	remaining : U32,
	visible : Bool,
} -> [Skip, Update, Abort, Remove]
leave = |{ member, remaining, visible }| {
	if (!member) return Skip
	if (remaining > 0) return if (visible) Update else Skip
	if (visible) Abort else Remove
}

## The proxy uses 502 for invalid archives. Only retry transient failures.
## A Retry-After value of zero is valid. The wire reserves zero for
## absence and represents all other durations in microseconds plus one.
attempts : U32
attempts = 3

retry_delay : {
	status : U32,
	attempt : U32,
	header : U32,
} -> U32
retry_delay = |{ status, attempt, header }| match status {
	0 | 408 | 425 | 429 | 500 | 503 | 504 => {
		if (header > 5000001) return 0
		if (header > 0) return header
		match attempt {
			0 => 500001
			1 => 1000001
			2 => 2000001
			_ => 4000001
		}
	}
	_ => 0
}

## A busy response is specific to this request. Only sustained outages
## and quota failures send the next package straight to the origin.
after_failure : {
	status : U32,
	tried : U32,
	retryable : Bool,
} -> [Retry, Direct, Cooldown]
after_failure = |{ status, tried, retryable }| {
	if (retryable and tried < attempts) return Retry
	if (retryable and status == 503) return Direct
	if (status == 0 or status == 429 or status >= 500) return Cooldown
	Direct
}

## A different notebook can install a package while this worker waits
## for the download lock. Recheck storage at most once per lookup.
lookup : {
	owns_lock : Bool,
	cached : Bool,
	reloaded : Bool,
} -> [Reload, Install, Missing]
lookup = |{ owns_lock, cached, reloaded }| {
	if (!reloaded and (owns_lock or !cached)) return Reload
	if (cached) Install else Missing
}

## Only canonical GitHub releases may use a configured package proxy.
is_segment : Str, Bool -> Bool
is_segment = |part, plus| {
	if (part.is_empty() or part == "." or part == "..") return False
	part.to_utf8().all(
		|b| (b >= 'a' and b <= 'z') or (b >= 'A' and b <= 'Z') or (b >= '0' and b <= '9') or b == '_' or b == '.' or b == '-' or (plus and b == '+'),
	)
}

size : U32 -> Str
size = |bytes| {
	if (bytes < 1024) return "${bytes.to_str()} B"
	if (bytes < 1048576) return "${((bytes + 512) // 1024).to_str()} KB"
	tenths = (bytes.to_u64() * 10 + 524288) // 1048576
	"${(tenths // 10).to_str()}.${(tenths % 10).to_str()} MB"
}

## Wire format shared with document-session.mjs. Three low bits encode
## the next state, upper bits encode the effect. No worker data crosses.
unpack : U32 -> State
unpack = |token| match token {
	1 => Busy(Running, Empty)
	2 => Busy(Downloading, Empty)
	3 => Busy(Choosing, Empty)
	5 => Busy(Running, Queued)
	6 => Busy(Downloading, Queued)
	7 => Busy(Choosing, Queued)
	0 => Idle
	_ => crash "Session.unpack: unknown worker state"
}

pack : State -> U32
pack = |state| match state {
	Idle => 0
	Busy(phase, queue) => {
		base = match phase {
			Running => 1
			Downloading => 2
			Choosing => 3
		}
		if (queue == Queued) base + 4 else base
	}
}

event_for : U32, U32, U32 -> Event
event_for = |op, b, c| match op {
	0 => Automatic({ admitted: b != 0, automatic: c != 0 })
	1 => Manual
	2 => Stop
	3 => Invalidate
	4 => ClearQueue
	5 => Expired
	6 => Download
	7 => Downloaded
	8 => Choose
	9 => Selected
	10 => Finished
	11 => Failed
	12 => Progress
	13 => Prepared
	_ => Stale
}

effect_code : Effect -> U32
effect_code = |effect| match effect {
	Ignore => 0
	Dispatch => 1
	Restart => 2
	Enqueue => 3
	Terminate => 4
	Drop => 5
	Preempt => 6
	Pause => 7
	Resume => 8
	Prompt => 9
	Submit => 10
	Publish => 11
	Drain => 12
	Reject => 13
	Report => 14
	Send => 15
	Replace => 16
}

## Finishing a job with an automatic successor drains the queue exactly once.
expect step(Busy(Running, Queued), Finished) == { state: Busy(Running, Empty), effect: Drain }

## Cancelling queued work while a prompt is visible keeps that prompt active.
expect step(Busy(Choosing, Queued), ClearQueue) == { state: Busy(Choosing, Empty), effect: Drop }

## The browser token preserves the suspended phase and queued work.
expect unpack(pack(Busy(Downloading, Queued))) == Busy(Downloading, Queued)

Ticket : {
	generation : [Generation(U32)],
	epoch : [WorkerEpoch(U32)],
	job : [Operation(U32)],
	base : [Revision(U32)],
	target : [Revision(U32)],
	input : [Snapshot(U32)],
}

ticket : U32, U32, U32, U32, U32, U32 -> Ticket
ticket = |g, e, j, b, t, i| {
	generation: Generation(g),
	epoch: WorkerEpoch(e),
	job: Operation(j),
	base: Revision(b),
	target: Revision(t),
	input: Snapshot(i),
}

correlate : Ticket, Ticket, Bool -> [Stale, Current, Invalid]
correlate = |want, got, bound| {
	if (got.epoch != want.epoch or got.job != want.job) return Stale
	if (bound and got == want) Current else Invalid
}

expect Session.receipt([0, 1, 1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 7]) == [2]
expect Session.admit(True, [0, 1]) == 0
