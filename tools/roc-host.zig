//! Host of the Roc platform in server/platform.
//!
//! Zig's own startup code calls `main` below, exactly as in the plain executable
//! built from serve.zig. `main` calls the Roc app, and the app calls back into
//! `roclet_run`, which runs serve.zig. Arguments never pass through Roc.
const std = @import("std");
const builtin = @import("builtin");
const serve = @import("serve.zig");
const gpa = if (builtin.link_libc) std.heap.c_allocator else std.heap.smp_allocator;

const RocBytes = extern struct { bytes: ?[*]const u8, length: usize, capacity: usize };
extern fn roclet_app() callconv(.c) i32;

var process: std.process.Init = undefined;
var failure: ?anyerror = null;

pub fn main(init: std.process.Init) !u8 {
    process = init;
    const code = roclet_app();
    // Return the server's error itself, so that Zig reports it as it always has.
    if (failure) |err| return err;
    return @truncate(@as(u32, @bitCast(code)));
}

export fn roclet_run(site: RocBytes) callconv(.c) i32 {
    if (site.bytes) |bytes| serve.bundled_site = bytes[0..site.length];
    serve.main(process) catch |err| {
        failure = err;
        return 1;
    };
    return 0;
}

comptime {
    // Roc links console programs at mainCRTStartup; Zig names its entry point differently.
    if (builtin.os.tag == .windows) @export(&windowsStart, .{ .name = "mainCRTStartup" });
}
fn windowsStart() callconv(.c) noreturn {
    const start = @extern(*const fn () callconv(.c) noreturn, .{ .name = "wWinMainCRTStartup" });
    start();
}

// The runtime functions that every Roc host provides. Each allocation starts with
// its total length, because Roc does not pass it back.
fn prefix(alignment: usize) usize {
    return @max(alignment, @alignOf(usize), @sizeOf(usize));
}
fn allocation(pointer: [*]u8, alignment: usize) []u8 {
    const start = pointer - prefix(alignment);
    const total: *const usize = @ptrCast(@alignCast(start));
    return start[0..total.*];
}
export fn roc_alloc(length: usize, alignment: usize) callconv(.c) [*]u8 {
    const offset = prefix(alignment);
    const start = gpa.rawAlloc(offset + length, .fromByteUnits(offset), @returnAddress()) orelse @panic("Out of memory");
    const total: *usize = @ptrCast(@alignCast(start));
    total.* = offset + length;
    return start + offset;
}
export fn roc_dealloc(pointer: [*]u8, alignment: usize) callconv(.c) void {
    gpa.rawFree(allocation(pointer, alignment), .fromByteUnits(prefix(alignment)), @returnAddress());
}
export fn roc_realloc(pointer: [*]u8, length: usize, alignment: usize) callconv(.c) [*]u8 {
    const old = allocation(pointer, alignment)[prefix(alignment)..];
    const new = roc_alloc(length, alignment);
    const kept = @min(old.len, length);
    @memcpy(new[0..kept], old[0..kept]);
    roc_dealloc(pointer, alignment);
    return new;
}
export fn roc_dbg(bytes: [*]const u8, length: usize) callconv(.c) void {
    std.debug.print("[dbg] {s}\n", .{bytes[0..length]});
}
export fn roc_expect_failed(bytes: [*]const u8, length: usize) callconv(.c) void {
    std.debug.print("{s}\n", .{bytes[0..length]});
}
export fn roc_crashed(bytes: [*]const u8, length: usize) callconv(.c) noreturn {
    std.debug.print("Roc crashed: {s}\n", .{bytes[0..length]});
    std.process.exit(1);
}
