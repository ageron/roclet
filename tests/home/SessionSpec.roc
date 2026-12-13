import star.Model
import star.Fuzz
import star.Bench
import star.Target
import Session

# Drive the same wire entry point used by DocumentSession. Include callbacks
# captured on a previous request on the very same worker.
Action : [Auto, Run, Stop, Invalidate, Clear, Timeout, Download, Downloaded, Prompt, Selected, Finished, Failed, Progress, Prepared, Late(U32)]

Job : { token : U32, effect : U32 }

op : Action -> U32
op = |event| match event {
	Auto => 0
	Run => 1
	Stop => 2
	Invalidate => 3
	Clear => 4
	Timeout => 5
	Download => 6
	Downloaded => 7
	Prompt => 8
	Selected => 9
	Finished => 10
	Failed => 11
	Progress => 12
	Prepared => 13
	Late(n) => n
}

worker : Model.Machine(Job, Action)
worker = {
	init: { token: 0, effect: 0 },
	enabled: |_| [Auto, Run, Stop, Invalidate, Clear, Timeout, Download, Downloaded, Prompt, Selected, Finished, Failed, Progress, Prepared, Late(5), Late(9), Late(10), Late(11), Late(12), Late(13)],
	step: |job, event| {
		current = match event {
			Late(_) => 0.U32
			_ => 1
		}
		answer = Session.decide(op(event), job.token, current, 0)
		{ token: answer % 8, effect: answer // 8 }
	},
	rules: [
		Model.always(
			"only running with a queued successor has a budget",
			|job| {
				low = Session.decide(20, job.token, 0, 0)
				high = Session.decide(20, job.token, U32.highest, 0)
				due = Session.decide(20, job.token, 30000, 120001)
				if (job.token == 5) low == 100001 and high == 250001 and due == 1 else low == 0 and high == 0 and due == 0
			},
		),
		Model.always(
			"only an unstarted automatic job can be replaced in place",
			|job| {
				waiting = Session.decide(0, job.token, 0, 1)
				manual = Session.decide(0, job.token, 0, 0)
				active = Session.decide(0, job.token, 1, 1)
				if (manual != active or active // 8 == 16) return False
				if (job.token % 4 == 1) waiting == 16 * 8 + 1 else waiting == active
			},
		),
		Model.always(
			"the worker watchdog follows the current phase",
			|job| {
				watch = Session.decide(33, job.token, 15000, 1)
				match job.token % 4 {
					1 => watch == 15000 and Session.decide(33, job.token, 0, 0) == 60000
					2 => watch == 60000
					_ => watch == 0
				}
			},
		),
		Model.step_always(
			"automatic edits queue, explicit Run replaces",
			|{ before, event, after }| match event {
				Auto | Run if before.token == 0 => after == { token: 1, effect: 1 }
				Auto => after == { token: before.token % 4 + 4, effect: 3 }
				Run => after == { token: 1, effect: 2 }
				Clear if before.token != 0 => after == { token: before.token % 4, effect: 5 }
				_ => True
			},
		),
		Model.step_always(
			"stop, failures and old replies",
			|{ before, event, after }| match event {
				Late(_) => after == { token: before.token, effect: 0 }
				Stop => after == { token: 0, effect: 4 }
				Invalidate if before.token != 0 => after == { token: 0, effect: 4 }
				Failed if before.token != 0 => after == { token: 0, effect: 13 }
				_ if before.token == 0 and event != Run and event != Auto => after == { token: 0, effect: 0 }
				_ => True
			},
		),
		Model.step_always(
			"no preemption while awaiting a package",
			|{ before, event, after }| match event {
				Timeout if before.token == 5 => after == { token: 1, effect: 6 }
				Timeout => after == { token: before.token, effect: 0 }
				Download if before.token % 4 == 1 => after == { token: before.token + 1, effect: 7 }
				Downloaded if before.token % 4 == 2 => after == { token: before.token - 1, effect: 8 }
				Prompt if before.token % 4 == 1 => after == { token: before.token + 2, effect: 9 }
				Selected if before.token % 4 == 3 => after == { token: before.token - 2, effect: 10 }
				Download | Downloaded | Prompt | Selected => after == { token: before.token, effect: 0 }
				_ => True
			},
		),
		Model.step_always(
			"only a running request publishes and drains",
			|{ before, event, after }| match event {
				Finished if before.token == 5 => after == { token: 1, effect: 12 }
				Finished if before.token == 1 => after == { token: 0, effect: 11 }
				Finished => after == { token: before.token, effect: 0 }
				Progress if before.token != 0 => after == { token: before.token, effect: 14 }
				Prepared if before.token % 4 == 1 => after == { token: before.token, effect: 15 }
				Prepared => after == { token: before.token, effect: 0 }
				_ => True
			},
		),
		Model.step_sometimes("preempt slow run", |{ after, .. }| after.effect == 6),
		Model.step_sometimes("drain after file selection", |{ before, after, .. }| before.token == 7 and after.effect == 10),
	],
}

# One URL, two notebooks. Leaving the last requester must immediately make
# the old prompt unavailable to joins, even before its pending rejection.
prompts : U32 -> Fuzz.Outcome
prompts = |remaining| {
	if Session.decide(22, 1, remaining, 1) != (if (remaining == 0) 2 else 1) {
		crash "visible prompt ownership"
	}
	if Session.decide(22, 1, remaining, 0) != (if (remaining == 0) 3 else 0) {
		crash "queued prompt ownership"
	}
	if Session.decide(22, 0, remaining, 1) != 0 {
		crash "duplicate leave"
	}
	for bits in (0.U32).until(8) {
		join = Session.decide(21, bits % 2, (bits // 2) % 2, bits // 4)
		expected = [2.U32, 0, 1, 0, 3, 0, 1, 0].get(bits.to_u64()) ?? crash "prompt decision"
		if join != expected {
			crash "retry, join or cancellation"
		}
		if (Session.decide(23, bits % 2, (bits // 2) % 2, bits // 4) == 1) != (bits == 4) {
			crash "stale file read"
		}
	}
	if (Session.decide(24, remaining, 0, 0) == 1) != (remaining <= 33554432) {
		crash "archive size"
	}
	Fuzz.keep
}

package_rules : { status : U32, value : U32, suffix : Str } -> Fuzz.Outcome
package_rules = |{ status, value, suffix }| {
	retry = [0.U32, 408, 425, 429, 500, 503, 504].contains(status)
	delay = Session.decide(25, status, 0, value)
	if !retry or value > 5000001 {
		if delay != 0 {
			crash "unbounded or non-retryable wait"
		}
	} else if delay != (if (value == 0) 500001 else value) {
		crash "retry header"
	}
	if (Session.decide(26, status, 1, if (delay > 0) 1 else 0) == 1) != (delay > 0) {
		crash "unexpected retry"
	}
	final = Session.decide(26, status, 3, if (delay > 0) 1 else 0)
	if final == 1 {
		crash "too many retries"
	}
	if (status == 503 and delay > 0 and final != 2) or (status == 429 and final != 3) {
		crash "busy vs quota"
	}
	for bits in (0.U32).until(8) {
		a = bits % 2
		b = (bits // 2) % 2
		c = bits // 4
		route = Session.decide(29, a, b, c)
		if (route == 1) != (a == 1 and b == 1) or (route == 2) != (bits == 1) {
			crash "wrong host"
		}
		lookup = Session.decide(30, a, b, c)
		if (lookup == 0) != (c == 0 and (a == 1 or b == 0)) or (lookup == 2) != (c == 1 and b == 0) {
			crash "package cache race"
		}
	}
	url = "https://github.com/owner/repo/releases/download/v1+2/p.tar.zst"
	if Session.progress(45, url) != "owner/repo/v1+2/p.tar.zst" {
		crash "release lookup"
	}
	for invalid in ["${url}?${suffix}", "${url}/${suffix}", "https://github.com/owner/repo/releases/download/../p.tar.zst"] {
		if Session.progress(45, invalid) != "" {
			crash "unsafe proxy URL"
		}
	}
	label = suffix.replace_each("\n", "%0A")
	if Session.progress(41, "${label}\n1048576\n2097152") != "Downloading ${label} · 1.0 MB of 2.0 MB…" {
		crash "progress units"
	}
	if Session.progress(43, "${label}\n2\n3\n1501") != "Retrying ${label} · attempt 2 of 3 in 2 s…" {
		crash "retry countdown"
	}
	Fuzz.keep
}

events : U64 -> List(U32)
events = |n| {
	pattern = [0.U32, 0, 6, 5, 7, 8, 9, 10, 0, 5, 12, 10, 1, 11, 0, 2]
	(0.U64).until(n).fold(List.with_capacity(n), |items, i| items.append(pattern.get(i % 16) ?? crash "missing event"))
}

receipts : U32 -> Fuzz.Outcome
receipts = |n| {
	for field in (0.U64).until(7) {
		var $words = [0.U32, 1, n, n, n, n, n, n]
		for i in (0.U64).until(6) {
			$words = $words.append(if (i == field) (if (n == 0) 1 else 0) else n)
		}
		expected = if (field == 6) 1.U32 else if (field == 1 or field == 2) 0 else 2
		if (Session.receipt($words) != [expected]) crash "unexpected worker receipt"
	}
	if (Session.receipt([0, 0, n, n, n, n, n, n, n, n, n, n, n, n]) != [2]) crash "unbound worker receipt"
	Fuzz.keep
}

fairness : List(U8) -> Fuzz.Outcome
fairness = |jobs| {
	if (jobs.is_empty()) return Fuzz.reject
	flags = jobs.map(|n| n.to_u32() % 2)
	choice = Session.admit(False, flags)
	if (flags.take_first(choice.to_u64()).contains(1)) crash "manual queue reordered"
	if choice > 0 {
		if ((flags.get(choice.to_u64()) ?? 0) != 1) crash "automatic job bypassed queue"
		if (Session.admit(True, flags.append(1)) != 0) crash "oldest job starved"
	} else if (flags.first() ?? 0) == 0 and flags.contains(1) {
		crash "ignored manual priority"
	}
	Fuzz.keep
}

SessionSpec := [].{
	suite : List(Target)
	suite = [
		Fuzz.target_with({ name: "session-receipts", generator: Fuzz.u32, examples: [0.U32, 1, U32.highest].map(|n| Fuzz.example({ name: "ticket-${n.to_str()}", revision: "1", make: || n })), test: receipts, show: Str.inspect }),
		Fuzz.target_with({ name: "session-fairness", generator: Fuzz.list(Fuzz.u8, 64), examples: [Fuzz.example({ name: "continuous-manual", revision: "1", make: || [0.U8, 1, 1, 1] })], test: fairness, show: Str.inspect }),
		Bench.workload({ name: "session-admission", cases: [1024.U64, 2048, 4096, 8192, 16384], setup: |n| (0.U64).until(n).fold(List.with_capacity(n + 1), |items, _| items.append(0.U32)).append(1), run: |flags| Session.admit(False, flags), max_growth: Linear }),
		Model.walk_target({
			name: "session-events",
			machine: worker,
			examples: [
				Model.walk_example(worker, { name: "latest queued", revision: "1", trace: [Auto, Auto, Auto, Timeout, Late(10), Late(11), Finished] }),
				Model.walk_example(worker, { name: "paused budget", revision: "1", trace: [Run, Download, Auto, Timeout, Downloaded, Prompt, Timeout, Selected, Finished, Finished] }),
				Model.walk_example(worker, { name: "stale callbacks", revision: "1", trace: [Run, Prepared, Prompt, Stop, Run, Late(9), Late(12), Late(13), Auto, Clear, Late(5), Progress, Finished] }),
				Model.walk_example(worker, { name: "explicit run", revision: "1", trace: [Run, Auto, Run, Invalidate, Auto, Failed] }),
			],
		}),
		Fuzz.target_with({
			name: "session-prompts",
			generator: Fuzz.u32,
			examples: [0.U32, 1, 2, 33554432, 33554433, U32.highest].map(|n| Fuzz.example({ name: "remaining-${n.to_str()}", revision: "1", make: || n })),
			test: prompts,
			show: Str.inspect,
		}),
		Fuzz.target_with({
			name: "session-packages",
			generator: { status: Fuzz.u32_in(0, 599), value: Fuzz.u32, suffix: Fuzz.str }.Fuzz,
			examples: [0.U32, 408, 425, 429, 500, 502, 503, 504].map(|s| Fuzz.example({ name: "http-${s.to_str()}", revision: "1", make: || { status: s, value: if (s == 429) 5000002.U32 else if (s == 503) 5000001 else 0, suffix: "α" } })),
			test: package_rules,
			show: Str.inspect,
		}),
		Bench.workload({ name: "session-dispatch", cases: [1024.U64, 2048, 4096, 8192, 16384], setup: events, run: |items| items.fold(0.U32, |previous, code| Session.decide(code, previous % 8, 1, 0)), max_growth: Linear }),
		Bench.workload({ name: "session-release", cases: [1024.U64, 2048, 4096, 8192, 16384], setup: |n| "https://github.com/a/b/releases/download/v1/${"x".repeat(n)}.tar.zst", run: Session.github_path, max_growth: Linear }),
	]
}
