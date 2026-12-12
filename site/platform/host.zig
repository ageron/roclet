//! Synchronous editor calls have no retained Roc pointers. JavaScript copies
//! results before the next call, so all allocations share one call lifetime.
const std = @import("std");
var arena: std.heap.ArenaAllocator = .init(std.heap.wasm_allocator);
const List = extern struct { data: [*]u8, len: usize, capacity: usize };
var input: List = undefined;
var output: List = undefined;

extern fn roc_editor(op: u32, a: u32, b: u32, c: u32, d: u32, e: u32, text: List) u32;
extern fn roc_session(op: u32, a: u32, b: u32, c: u32) u32;
extern fn roc_cells(words: List) List;
extern fn roc_workbench(op: u32, a: u32, b: u32, c: u32) u32;
extern fn roc_accept(low: f64, high: f64, step: f64, initial: f64, value: f64) u32;
extern fn roc_positions(bytes: List) List;
extern fn roc_text(op: u32, text: List) List;

export fn prepare(bytes: usize) [*]u8 {
    _ = arena.reset(.retain_capacity);
    // RocList has a refcount one word before its payload. Zero denotes
    // borrowed, immutable data. Capacity is stored shifted left by one.
    const block = arena.allocator().alloc(u32, 1 + (bytes + 3) / 4) catch @trap();
    block[0] = 0;
    input = .{ .data = @ptrCast(block.ptr + 1), .len = bytes, .capacity = bytes << 1 };
    return input.data;
}
export fn editor(op: u32, a: u32, b: u32, c: u32, d: u32, e: u32) u32 {
    return roc_editor(op, a, b, c, d, e, input);
}
export fn session(op: u32, a: u32, b: u32, c: u32) u32 {
    _ = arena.reset(.retain_capacity);
    return roc_session(op, a, b, c);
}
export fn workbench(op: u32, a: u32, b: u32, c: u32) u32 {
    _ = arena.reset(.retain_capacity);
    return roc_workbench(op, a, b, c);
}
export fn cells() [*]u8 {
    output = roc_cells(.{ .data = input.data, .len = input.len / 4, .capacity = (input.len / 4) << 1 });
    return output.data;
}
export fn text(op: u32) [*]u8 {
    output = roc_text(op, input);
    return output.data;
}
export fn accept(low: f64, high: f64, step: f64, initial: f64, value: f64) u32 {
    _ = arena.reset(.retain_capacity);
    return roc_accept(low, high, step, initial, value);
}
export fn positions() [*]u8 {
    output = roc_positions(input);
    return output.data;
}
export fn result_len() usize {
    return output.len;
}

export fn roc_alloc(size: usize, alignment: usize) [*]u8 {
    const prefix = @max(@sizeOf(usize), alignment);
    const block = arena.allocator().rawAlloc(size + prefix, .fromByteUnits(prefix), @returnAddress()) orelse @trap();
    const result = block + prefix;
    @as(*usize, @ptrCast(@alignCast(result - @sizeOf(usize)))).* = size;
    return result;
}
export fn roc_dealloc(_: [*]u8, _: usize) void {}
export fn roc_realloc(old: [*]u8, size: usize, alignment: usize) [*]u8 {
    const len = @as(*usize, @ptrCast(@alignCast(old - @sizeOf(usize)))).*;
    const result = roc_alloc(size, alignment);
    const common = @min(len, size);
    @memcpy(result[0..common], old[0..common]);
    return result;
}
export fn roc_crashed(_: [*]u8, _: usize) void {
    @trap();
}
export fn roc_expect_failed(_: [*]u8, _: usize) void {
    @trap();
}
export fn roc_dbg(_: [*]u8, _: usize) void {}
export fn roc_runtime_seed() u64 {
    return 0;
}
