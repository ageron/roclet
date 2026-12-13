//! Resolve fingerprinted roc-signals assets for the site build and distribution archives.
const std = @import("std");

/// A Signals build publishes one complete, content-addressed asset set.
pub fn hashDir(gpa: std.mem.Allocator, io: std.Io, dir: []const u8) ![]const u8 {
    const assets_dir = try std.fs.path.join(gpa, &.{ dir, "dist/assets" });
    var assets = try std.Io.Dir.cwd().openDir(io, assets_dir, .{ .iterate = true });
    defer assets.close(io);
    var entries = assets.iterate();
    const entry = (try entries.next(io)) orelse return error.MissingSignalsAssets;
    if (entry.kind != .directory or entry.name.len != 16) return error.InvalidSignalsAssets;
    for (entry.name) |byte| if (!(std.ascii.isDigit(byte) or (byte >= 'a' and byte <= 'f'))) return error.InvalidSignalsAssets;
    const id = try gpa.dupe(u8, entry.name);
    if (try entries.next(io) != null) return error.InvalidSignalsAssets;
    return id;
}
