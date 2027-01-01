//! The engine-owned reactive baseline: the dependency graph of the last
//! participating request and, per root, the presentation of that root's last
//! successful evaluation in this engine. Memory only: never persisted, never
//! imported, never Roc values. Reuse is a scheduling hint over deterministic
//! evaluation; `frontend.plan` decides it from the graphs alone.
const std = @import("std");
const notebook = @import("notebook.zig");
const frontend = @import("document_frontend.zig");
const A = std.mem.Allocator;
const S = []const u8;

/// Retained presentation bytes above this are evicted, least recently stored
/// first, before the next participating request plans.
pub const retained_limit: usize = 64 * 1024 * 1024;

/// One root's observable result: a value (output roots) or a test outcome
/// (expectation roots), plus the root's events in execution order.
pub const Presentation = struct {
    value: ?notebook.Value = null,
    test_result: ?notebook.TestResult = null,
    events: []const notebook.Event = &.{},
};

/// Values, tests and events of a set of roots, in root order.
pub const Outcomes = struct {
    values: []const notebook.Value = &.{},
    tests: []const notebook.TestResult = &.{},
    events: []const notebook.Event = &.{},
};

/// Built once per evaluation in the request arena. Merge keeps every occurrence
/// in wire order. Only the last successful value/test is eligible for caching.
const Group = struct {
    values: std.ArrayList(notebook.Value) = .empty,
    tests: std.ArrayList(notebook.TestResult) = .empty,
    events: std.ArrayList(notebook.Event) = .empty,
    reuse: bool = false,
    requested: bool = false,

    fn successful(self: Group) ?Presentation {
        const value = self.values.last();
        const result = self.tests.last();
        if (if (result) |r| !r.passed else value == null) return null;
        return .{ .value = value, .test_result = result, .events = self.events.items };
    }
};

pub const Index = struct {
    groups: std.StringHashMapUnmanaged(Group) = .empty,
    fresh: Outcomes,
    visits: if (@import("builtin").is_test) *usize else void = if (@import("builtin").is_test) undefined else {},

    fn visit(self: Index) void {
        if (@import("builtin").is_test) self.visits.* += 1;
    }
    fn find(self: Index, root: S) ?*Group {
        self.visit();
        return self.groups.getPtr(root);
    }

    fn group(self: *Index, a: A, root: S) !*Group {
        self.visit();
        const slot = try self.groups.getOrPut(a, root);
        if (!slot.found_existing) slot.value_ptr.* = .{};
        return slot.value_ptr;
    }

    pub fn build(a: A, roots: []const S, reused: []const S, fresh: Outcomes) !Index {
        var index: Index = .{ .fresh = fresh };
        if (@import("builtin").is_test) {
            index.visits = try a.create(usize);
            index.visits.* = 0;
        }
        try index.groups.ensureTotalCapacity(a, @intCast(roots.len));
        for (roots) |root| (try index.group(a, root)).requested = true;
        for (reused) |root| (try index.group(a, root)).reuse = true;
        for (fresh.values) |v| try (try index.group(a, v.root)).values.append(a, v);
        for (fresh.tests) |t| try (try index.group(a, t.root)).tests.append(a, t);
        for (fresh.events) |e| try (try index.group(a, e.root)).events.append(a, e);
        return index;
    }
};

pub const Baseline = struct {
    gpa: A,
    limit: usize = retained_limit,
    /// Null until a participating request checks successfully.
    graph: ?*Snapshot = null,
    /// Keyed by root; each key is owned by its entry.
    entries: std.StringArrayHashMapUnmanaged(*Entry) = .empty,
    /// Sum of retained presentation sizes.
    bytes: usize = 0,

    const Snapshot = struct { arena: std.heap.ArenaAllocator, graph: frontend.Graph };
    const Entry = struct {
        arena: std.heap.ArenaAllocator,
        presentation: Presentation,
        size: usize,

        fn create(gpa: A, presentation: Presentation) !*Entry {
            var arena = std.heap.ArenaAllocator.init(gpa);
            errdefer arena.deinit();
            const a = arena.allocator();
            const entry = try a.create(Entry);
            var size: usize = 0;
            var copy: Presentation = .{};
            if (presentation.value) |value| {
                var display: ?std.json.Value = null;
                if (value.display) |shown| {
                    const wire = try stringify(gpa, shown);
                    defer gpa.free(wire);
                    size += wire.len;
                    display = try std.json.parseFromSliceLeaky(std.json.Value, a, wire, .{ .allocate = .alloc_always });
                }
                copy.value = .{ .root = try a.dupe(u8, value.root), .text = try a.dupe(u8, value.text), .display = display };
                size += value.root.len + value.text.len;
            }
            if (presentation.test_result) |result| {
                copy.test_result = .{ .root = try a.dupe(u8, result.root), .passed = result.passed, .message = try a.dupe(u8, result.message) };
                size += result.root.len + result.message.len;
            }
            const events = try a.alloc(notebook.Event, presentation.events.len);
            for (events, presentation.events) |*out, event| {
                out.* = .{ .kind = event.kind, .message = try a.dupe(u8, event.message), .root = try a.dupe(u8, event.root), .region = event.region };
                size += event.message.len + event.root.len;
            }
            copy.events = events;
            entry.* = .{ .arena = arena, .presentation = copy, .size = size };
            return entry;
        }
        fn root(self: *const Entry) S {
            const p = self.presentation;
            return if (p.value) |value| value.root else p.test_result.?.root;
        }
        fn destroy(self: *Entry) void {
            self.arena.deinit();
        }
    };

    pub fn init(gpa: A) Baseline {
        return .{ .gpa = gpa };
    }

    pub fn deinit(self: *Baseline) void {
        self.clear();
        self.entries.deinit(self.gpa);
        self.* = undefined;
    }

    /// Forget the graph and every presentation (`reactivity.reset`).
    pub fn clear(self: *Baseline) void {
        for (self.entries.values()) |entry| entry.destroy();
        self.entries.clearRetainingCapacity();
        self.bytes = 0;
        if (self.graph) |snapshot| snapshot.arena.deinit();
        self.graph = null;
    }

    /// The planner input for `current` against this baseline. `previous` is
    /// copied into `a` because the plan may name definitions only it has.
    /// Evicts over-limit entries first, so they are simply re-evaluated.
    pub fn planInput(self: *Baseline, a: A, current: frontend.Graph, roots: []const S, force: []const S) !frontend.PlanInput {
        self.trim();
        const snapshot = self.graph orelse return .{ .current = current, .roots = roots, .force = force };
        const available = try a.alloc(S, self.entries.count());
        for (available, self.entries.values()) |*out, entry| out.* = try a.dupe(u8, entry.root());
        return .{ .known = true, .previous = try copyGraph(a, snapshot.graph), .current = current, .available = available, .roots = roots, .force = force };
    }

    /// The complete outcomes of `roots`: the retained presentation of each
    /// root in `reused`, the fresh one otherwise, in `roots` order. Fresh items
    /// of other roots follow. Retained items borrow from this baseline and stay
    /// valid until the next `planInput`, `clear` or `deinit`.
    pub fn merge(self: *const Baseline, a: A, roots: []const S, reused: []const S, fresh: Outcomes) !Outcomes {
        return self.mergeIndex(a, roots, try Index.build(a, roots, reused, fresh));
    }

    pub fn mergeIndex(self: *const Baseline, a: A, roots: []const S, index: Index) !Outcomes {
        const fresh = index.fresh;
        var values: std.ArrayList(notebook.Value) = .empty;
        var tests: std.ArrayList(notebook.TestResult) = .empty;
        var events: std.ArrayList(notebook.Event) = .empty;
        try values.ensureTotalCapacityPrecise(a, @max(roots.len, fresh.values.len));
        try events.ensureTotalCapacityPrecise(a, fresh.events.len);
        for (roots) |root| {
            const group = index.find(root).?;
            if (group.reuse) {
                const entry = self.entries.get(root) orelse continue;
                const p = entry.presentation;
                if (p.value) |value| try values.append(a, value);
                if (p.test_result) |result| try tests.append(a, result);
                try events.appendSlice(a, p.events);
                continue;
            }
            try values.appendSlice(a, group.values.items);
            try tests.appendSlice(a, group.tests.items);
            try events.appendSlice(a, group.events.items);
        }
        for (fresh.values) |value| if (!index.find(value.root).?.requested) try values.append(a, value);
        for (fresh.tests) |result| if (!index.find(result.root).?.requested) try tests.append(a, result);
        for (fresh.events) |event| if (!index.find(event.root).?.requested) try events.append(a, event);
        return .{ .values = values.items, .tests = tests.items, .events = events.items };
    }

    /// Remember `graph` and, for each of `roots`: keep the presentation of a
    /// root in `reused`, store a fresh successful one (a value, or a passed
    /// test), and drop everything else. On failure the baseline is emptied.
    pub fn commit(self: *Baseline, graph: frontend.Graph, roots: []const S, reused: []const S, fresh: Outcomes) !void {
        errdefer self.clear();
        var scratch = std.heap.ArenaAllocator.init(self.gpa);
        defer scratch.deinit();
        const index = try Index.build(scratch.allocator(), roots, reused, fresh);
        return self.commitIndex(graph, roots, index);
    }

    pub fn commitIndex(self: *Baseline, graph: frontend.Graph, roots: []const S, index: Index) !void {
        errdefer self.clear();
        var next: std.StringArrayHashMapUnmanaged(*Entry) = .empty;
        errdefer {
            for (next.values()) |entry| entry.destroy();
            next.deinit(self.gpa);
        }
        try next.ensureTotalCapacity(self.gpa, roots.len);
        var bytes: usize = 0;
        for (roots) |root| {
            if (next.contains(root)) continue;
            const group = index.find(root).?;
            if (group.reuse) continue;
            const presentation = group.successful() orelse continue;
            const entry = try Entry.create(self.gpa, presentation);
            next.putAssumeCapacity(entry.root(), entry);
            bytes += entry.size;
        }
        var snapshot = std.heap.ArenaAllocator.init(self.gpa);
        errdefer snapshot.deinit();
        const stored = try snapshot.allocator().create(Snapshot);
        stored.graph = try copyGraph(snapshot.allocator(), graph);
        stored.arena = snapshot;
        // Infallible from here on.
        // Newest first, with reused entries retaining their previous age order.
        // All fresh allocations have succeeded before transferring any ownership.
        for (self.entries.values()) |entry| {
            if (index.find(entry.root())) |group| {
                if (group.reuse and group.requested) {
                    next.putAssumeCapacity(entry.root(), entry);
                    bytes += entry.size;
                    continue;
                }
            }
            entry.destroy();
        }
        self.entries.deinit(self.gpa);
        self.entries = next;
        self.bytes = bytes;
        if (self.graph) |old| old.arena.deinit();
        self.graph = stored;
    }

    /// Evict the least recently stored entries until within `limit`.
    fn trim(self: *Baseline) void {
        while (self.bytes > self.limit and self.entries.count() > 0) {
            const entry = self.entries.pop().?.value;
            self.bytes -= entry.size;
            entry.destroy();
        }
    }
};

fn copyGraph(a: A, graph: frontend.Graph) !frontend.Graph {
    return .{
        .version = graph.version,
        .context = try a.dupe(u8, graph.context),
        .scope = try a.dupe(u8, graph.scope),
        .definitions = try copyNodes(a, graph.definitions),
        .types = try copyNodes(a, graph.types),
        .modules = try copyNodes(a, graph.modules),
    };
}
fn copyNodes(a: A, nodes: []const frontend.Node) ![]const frontend.Node {
    const copy = try a.alloc(frontend.Node, nodes.len);
    for (copy, nodes) |*out, node| out.* = .{
        .name = try a.dupe(u8, node.name),
        .binders = try copyStrings(a, node.binders),
        .fingerprint = try a.dupe(u8, node.fingerprint),
        .dependencies = try copyStrings(a, node.dependencies),
    };
    return copy;
}
fn copyStrings(a: A, strings: []const S) ![]const S {
    const copy = try a.alloc(S, strings.len);
    for (copy, strings) |*out, string| out.* = try a.dupe(u8, string);
    return copy;
}

fn stringify(a: A, value: anytype) ![]u8 {
    var w: std.Io.Writer.Allocating = .init(a);
    errdefer w.deinit();
    try std.json.Stringify.value(value, .{}, &w.writer);
    return w.toOwnedSlice();
}
// --- Tests: pure, no compiler ---

const first_graph: frontend.Graph = .{
    .context = "c",
    .scope = "definitions",
    .definitions = &.{
        .{ .name = "out_a", .binders = &.{"out_a"}, .fingerprint = "a1", .dependencies = &.{"Point"} },
        .{ .name = "out_b", .fingerprint = "b1", .dependencies = &.{"module:Geometry"} },
        .{ .name = "roclet_expect_1", .fingerprint = "t1" },
    },
    .types = &.{.{ .name = "Point", .fingerprint = "p1" }},
    .modules = &.{.{ .name = "module:Geometry", .fingerprint = "g1" }},
};

fn freshOutcomes(a: A, tag: S) !Outcomes {
    return .{
        .values = try a.dupe(notebook.Value, &.{
            .{ .root = "out_a", .text = try std.fmt.allocPrint(a, "a-{s}", .{tag}) },
            .{ .root = "out_b", .text = try std.fmt.allocPrint(a, "b-{s}", .{tag}), .display = try std.json.parseFromSliceLeaky(std.json.Value, a, "{\"kind\":\"table\",\"rows\":[1,2.5]}", .{}) },
        }),
        .tests = try a.dupe(notebook.TestResult, &.{.{ .root = "roclet_expect_1", .passed = true, .message = "Expectation passed" }}),
        .events = try a.dupe(notebook.Event, &.{
            .{ .kind = .dbg, .message = "a1", .root = "out_a" },
            .{ .kind = .dbg, .message = "b1", .root = "out_b" },
            .{ .kind = .dbg, .message = "b2", .root = "out_b" },
        }),
    };
}

const all_roots: []const S = &.{ "out_a", "out_b", "roclet_expect_1" };

test "merged outcomes follow root order and mix retained with fresh presentations" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var baseline: Baseline = .init(std.testing.allocator);
    defer baseline.deinit();
    const first = try freshOutcomes(a, "old");
    try baseline.commit(first_graph, all_roots, &.{}, first);
    try std.testing.expectEqual(@as(usize, 3), baseline.entries.count());

    const input = try baseline.planInput(a, first_graph, all_roots, &.{"out_a"});
    try std.testing.expect(input.known);
    // The retained graph is a complete copy: every node list and binder.
    try std.testing.expectEqualStrings(try stringify(a, first_graph), try stringify(a, input.previous));
    try std.testing.expectEqual(@as(usize, 3), input.available.len);
    const plan = try frontend.plan(a, input);
    try std.testing.expectEqualStrings("out_a", plan.evaluate[0]);
    try std.testing.expectEqual(@as(usize, 2), plan.reused.len);

    // Only out_a ran; its fresh event precedes out_b's retained ones.
    const fresh: Outcomes = .{
        .values = try a.dupe(notebook.Value, &.{.{ .root = "out_a", .text = "a-new" }}),
        .events = try a.dupe(notebook.Event, &.{.{ .kind = .dbg, .message = "a2", .root = "out_a" }}),
    };
    const merged = try baseline.merge(a, all_roots, plan.reused, fresh);
    try std.testing.expectEqual(@as(usize, 2), merged.values.len);
    try std.testing.expectEqualStrings("a-new", merged.values[0].text);
    try std.testing.expectEqualStrings("b-old", merged.values[1].text);
    try std.testing.expectEqualStrings(try stringify(a, first.values[1].display.?), try stringify(a, merged.values[1].display.?));
    try std.testing.expectEqual(@as(usize, 1), merged.tests.len);
    try std.testing.expect(merged.tests[0].passed);
    try std.testing.expectEqual(@as(usize, 3), merged.events.len);
    for ([_]S{ "a2", "b1", "b2" }, merged.events) |message, event| try std.testing.expectEqualStrings(message, event.message);
}

test "commit drops failed, unevaluated and removed roots and keeps reused ones" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var baseline: Baseline = .init(std.testing.allocator);
    defer baseline.deinit();
    try baseline.commit(first_graph, all_roots, &.{}, try freshOutcomes(a, "old"));
    const kept = baseline.entries.get("out_b").?;

    // out_a failed (no value), the test failed, out_b was reused.
    try baseline.commit(first_graph, all_roots, &.{"out_b"}, .{
        .tests = try a.dupe(notebook.TestResult, &.{.{ .root = "roclet_expect_1", .passed = false, .message = "boom" }}),
    });
    try std.testing.expectEqual(@as(usize, 1), baseline.entries.count());
    try std.testing.expectEqual(kept, baseline.entries.get("out_b").?);

    // An analyze lists out_b in evaluate but runs nothing: dropped.
    try baseline.commit(first_graph, all_roots, &.{}, .{});
    try std.testing.expectEqual(@as(usize, 0), baseline.entries.count());
    try std.testing.expectEqual(@as(usize, 0), baseline.bytes);

    // Roots no longer in the document are dropped too.
    try baseline.commit(first_graph, all_roots, &.{}, try freshOutcomes(a, "new"));
    try baseline.commit(first_graph, &.{"out_a"}, &.{"out_a"}, .{});
    try std.testing.expectEqual(@as(usize, 1), baseline.entries.count());
    try std.testing.expect(baseline.entries.get("out_a") != null);
}

test "a failed root is planned again and the reset baseline knows nothing" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var baseline: Baseline = .init(std.testing.allocator);
    defer baseline.deinit();
    var outcomes = try freshOutcomes(a, "old");
    outcomes.values = outcomes.values[1..];
    try baseline.commit(first_graph, all_roots, &.{}, outcomes);
    const plan = try frontend.plan(a, try baseline.planInput(a, first_graph, all_roots, &.{}));
    try std.testing.expectEqualStrings("out_a", plan.evaluate[0]);
    try std.testing.expectEqualStrings("No successful result", plan.explanations[0].reason);

    baseline.clear();
    try std.testing.expect(baseline.graph == null);
    const input = try baseline.planInput(a, first_graph, all_roots, &.{});
    try std.testing.expect(!input.known);
    const fresh_plan = try frontend.plan(a, input);
    try std.testing.expectEqual(@as(usize, 0), fresh_plan.reused.len);
    try std.testing.expectEqual(@as(usize, 3), fresh_plan.evaluate.len);
}

test "retained bytes above the limit evict the least recently stored entries first" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var baseline: Baseline = .init(std.testing.allocator);
    defer baseline.deinit();
    const big = try a.alloc(u8, 1000);
    @memset(big, 'x');
    try baseline.commit(first_graph, all_roots, &.{}, .{ .values = try a.dupe(notebook.Value, &.{.{ .root = "out_a", .text = big }}) });
    // out_a is reused while out_b is stored after it.
    try baseline.commit(first_graph, all_roots, &.{"out_a"}, .{ .values = try a.dupe(notebook.Value, &.{.{ .root = "out_b", .text = big }}) });
    try std.testing.expectEqual(@as(usize, 2 * (1000 + 5)), baseline.bytes);
    // Within the limit nothing is evicted.
    try std.testing.expectEqual(@as(usize, 2), (try baseline.planInput(a, first_graph, all_roots, &.{})).available.len);
    baseline.limit = 1500;
    const input = try baseline.planInput(a, first_graph, all_roots, &.{});
    try std.testing.expectEqual(@as(usize, 1), input.available.len);
    try std.testing.expectEqualStrings("out_b", input.available[0]);
    try std.testing.expectEqual(@as(usize, 1005), baseline.bytes);
    // The default limit is the documented 64 MiB.
    try std.testing.expectEqual(@as(usize, 64 * 1024 * 1024), Baseline.init(std.testing.allocator).limit);
}

test "indexed root merge and commit stay within a linear scratch budget, including repeated and unplaced events" {
    var base_bytes: usize = 0;
    var base_allocations: usize = 0;
    var base_peak: usize = 0;
    for ([_]usize{ 128, 256, 512, 1024, 2048 }) |count| {
        var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
        defer arena.deinit();
        var counter = std.testing.FailingAllocator.init(arena.allocator(), .{});
        const a = counter.allocator();
        var baseline: Baseline = .init(std.testing.allocator);
        defer baseline.deinit();
        const roots = try a.alloc(S, count);
        const values = try a.alloc(notebook.Value, count);
        const events = try a.alloc(notebook.Event, count * 2 + 1);
        for (roots, 0..) |*root, i| {
            root.* = try std.fmt.allocPrint(a, "root_{d:0>4}", .{i});
            values[count - i - 1] = .{ .root = root.*, .text = "result" };
            events[i] = .{ .root = root.*, .kind = .dbg, .message = "first" };
            events[i + count] = .{ .root = root.*, .kind = .dbg, .message = "second" };
        }
        events[count * 2] = .{ .root = "unknown", .kind = .dbg, .message = "extra" };
        // The same index serves both publication and retention.
        const fresh = try Index.build(a, roots, &.{}, .{ .values = values, .events = events });
        const first = try baseline.mergeIndex(a, roots, fresh);
        try std.testing.expectEqual(events.len, first.events.len);
        try std.testing.expectEqualStrings("extra", first.events[count * 2].message);
        try baseline.commitIndex(first_graph, roots, fresh);
        const reused = try Index.build(a, roots, roots, .{});
        const second = try baseline.mergeIndex(a, roots, reused);
        try baseline.commitIndex(first_graph, roots, reused);
        try std.testing.expectEqual(count, second.values.len);
        try std.testing.expectEqual(count * 2, second.events.len);
        for (roots, 0..) |root, i| {
            try std.testing.expectEqualStrings(root, second.values[i].root);
            try std.testing.expectEqualStrings(root, second.events[i * 2].root);
            try std.testing.expectEqualStrings("first", second.events[i * 2].message);
            try std.testing.expectEqualStrings("second", second.events[i * 2 + 1].message);
        }
        // Publish the first half from retained entries and the second half
        // from new values. Unplaced events must be appended only once.
        const mixed = try Index.build(a, roots, roots[0 .. count / 2], .{ .values = values[0 .. count / 2], .events = events });
        const third = try baseline.mergeIndex(a, roots, mixed);
        try std.testing.expectEqual(count, third.values.len);
        try std.testing.expectEqual(events.len, third.events.len);
        for (roots, 0..) |root, i| {
            try std.testing.expectEqualStrings(root, third.values[i].root);
            try std.testing.expectEqualStrings(root, third.events[2 * i].root);
            try std.testing.expectEqualStrings("second", third.events[2 * i + 1].message);
        }
        try baseline.commitIndex(first_graph, roots, mixed);
        try std.testing.expectEqual(count * 9 + 2, fresh.visits.*);
        try std.testing.expectEqual(count * 5, reused.visits.*);
        try std.testing.expectEqual(count * 9 + count / 2 + 2, mixed.visits.*);

        const bytes = counter.allocated_bytes;
        const peak = arena.queryCapacity();
        if (base_bytes == 0) {
            base_bytes = bytes;
            base_allocations = counter.allocations;
            base_peak = peak;
        }
        try std.testing.expect(bytes * 128 * 5 <= base_bytes * count * 6);
        try std.testing.expect(counter.allocations * 128 * 5 <= base_allocations * count * 6);
        try std.testing.expect(peak * 128 * 5 <= base_peak * count * 6);
    }
}
