import star.Bench
import star.Fuzz
import star.Target
import Search

# Compare overlapping literal prefixes against a direct reference scan.
literal : { query : List(U8), text : List(U8) } -> Fuzz.Outcome
literal = |{ query, text }| {
	needle = query.map(|x| (x % 3).to_u32())
	source = text.map(|x| (x % 3).to_u32())
	var $expected = []
	var $at = 0.U64
	while !needle.is_empty() and $at + needle.len() <= source.len() {
		if source.drop_first($at).take_first(needle.len()) == needle {
			$expected = $expected.append($at.to_u32_wrap())
			$at = $at + needle.len()
		} else {
			$at = $at + 1
		}
	}
	if Search.literal(needle, source) != $expected { crash "wrong non-overlapping matches" }
	Fuzz.keep
}

# The resulting text grows quadratically. Planning visits only the ranges
# and leaves the text in the host, rejecting plans that exceed the budget.
prefixes : U64 -> List(U32)
prefixes = |n| {
	var $out = [3.U32, n.to_u32_wrap()]
	for i in (0.U64).until(n) {
		end = i.to_u32_wrap()
		$out = $out.concat([1, 1, 0, 0, end, end])
	}
	$out
}

sizes : List(U64)
sizes = [32, 64, 128, 256, 512]

SearchSpec := [].{
	suite : List(Target)
	suite = [
		Fuzz.target_with({
			name: "search-literal",
			generator: { query: Fuzz.list(Fuzz.u8, 16), text: Fuzz.list(Fuzz.u8, 128) }.Fuzz,
			examples: [
				Fuzz.example({ name: "prefix", revision: "1", make: || { query: [0.U8, 0, 1], text: [0.U8, 0, 0, 1, 0, 0, 1] } }),
				Fuzz.example({ name: "overlap", revision: "1", make: || { query: [0.U8, 0], text: [0.U8, 0, 0] } }),
			],
			test: literal,
			show: Str.inspect,
		}),
		Bench.workload({
			name: "search-Match",
			cases: [256, 512, 1024, 2048, 4096],
			setup: |n| [2.U32, n.to_u32_wrap()].concat(List.repeat(0.U32, n - 1)).append(1).concat(List.repeat(0.U32, n * 4)),
			run: Search.dispatch,
			max_growth: Linear,
		}),
		Bench.workload({ name: "search-Plan", cases: sizes, setup: prefixes, run: Search.dispatch, max_growth: Linear }),
	]
}
