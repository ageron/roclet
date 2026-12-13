//! Deterministic offline manifests and portable distributions; no package manager.
const std = @import("std");
const proxy = @import("package-proxy.zig");
const cwd = std.Io.Dir.cwd();
const Asset = struct { path: []const u8, bytes: usize, sha256: []const u8 };
const File = struct { path: []const u8, data: []const u8 };
const MirrorPackage = struct { url: []const u8, file: []const u8, bytes: usize, sha256: []const u8, licenseFile: []const u8 };
fn mirrorFile(path: []const u8, prefix: []const u8) bool {
    return std.mem.startsWith(u8, path, prefix) and
        std.mem.eql(u8, std.fs.path.basename(path), path[prefix.len..]) and
        std.mem.findScalar(u8, path, '\\') == null and
        !std.mem.eql(u8, path[prefix.len..], ".") and !std.mem.eql(u8, path[prefix.len..], "..");
}
fn verifyMirror(gpa: std.mem.Allocator, io: std.Io, root: []const u8, entry: MirrorPackage) !void {
    if (!mirrorFile(entry.file, "archives/") or !mirrorFile(entry.licenseFile, "licenses/")) return error.InvalidMirrorPath;
    const data = try read(gpa, io, root, try std.mem.concat(gpa, u8, &.{ "web/vendor/roc-packages/", entry.file }));
    if (data.len != entry.bytes or !std.mem.eql(u8, try hash(gpa, data), entry.sha256)) return error.ChangedMirrorArchive;
    if (!std.mem.startsWith(u8, entry.url, "https://github.com/")) return error.InvalidMirrorUrl;
    var parts = std.mem.splitScalar(u8, entry.url["https://github.com/".len..], '/');
    const owner = parts.next() orelse return error.InvalidMirrorUrl;
    const repo = parts.next() orelse return error.InvalidMirrorUrl;
    if (!std.mem.eql(u8, parts.next() orelse "", "releases") or !std.mem.eql(u8, parts.next() orelse "", "download")) return error.InvalidMirrorUrl;
    const version = parts.next() orelse return error.InvalidMirrorUrl;
    const name = parts.next() orelse return error.InvalidMirrorUrl;
    if (parts.next() != null or !std.mem.eql(u8, name, std.fs.path.basename(entry.file))) return error.InvalidMirrorUrl;
    const package = try proxy.parse(gpa, try std.fmt.allocPrint(gpa, proxy.prefix ++ "{s}/{s}/{s}/{s}", .{ owner, repo, version, name }));
    try proxy.verify(data, package.hash);
}
fn hash(gpa: std.mem.Allocator, data: []const u8) ![]const u8 {
    var bytes: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(data, &bytes, .{});
    return gpa.dupe(u8, &std.fmt.bytesToHex(bytes, .lower));
}
fn json(gpa: std.mem.Allocator, value: anytype) ![]const u8 {
    var w: std.Io.Writer.Allocating = .init(gpa);
    try std.json.Stringify.value(value, .{}, &w.writer);
    return w.toOwnedSlice();
}
fn read(gpa: std.mem.Allocator, io: std.Io, root: []const u8, relative: []const u8) ![]const u8 {
    return cwd.readFileAlloc(io, try std.fs.path.join(gpa, &.{ root, relative }), gpa, .unlimited);
}
fn write(gpa: std.mem.Allocator, io: std.Io, root: []const u8, relative: []const u8, bytes: []const u8) !void {
    const path = try std.fs.path.join(gpa, &.{ root, relative });
    try cwd.createDirPath(io, std.fs.path.dirname(path).?);
    try cwd.writeFile(io, .{ .sub_path = path, .data = bytes });
}
fn archive(gpa: std.mem.Allocator, files: []const File) ![]const u8 {
    var out: std.Io.Writer.Allocating = .init(gpa);
    var directory: std.Io.Writer.Allocating = .init(gpa);
    for (files) |file| {
        const offset = out.written().len;
        const crc = std.hash.Crc32.hash(file.data);
        var local: [30]u8 = @splat(0);
        std.mem.writeInt(u32, local[0..4], 0x04034b50, .little);
        std.mem.writeInt(u16, local[4..6], 20, .little);
        std.mem.writeInt(u16, local[6..8], 0x800, .little);
        std.mem.writeInt(u32, local[14..18], crc, .little);
        std.mem.writeInt(u32, local[18..22], @intCast(file.data.len), .little);
        std.mem.writeInt(u32, local[22..26], @intCast(file.data.len), .little);
        std.mem.writeInt(u16, local[26..28], @intCast(file.path.len), .little);
        try out.writer.writeAll(&local);
        try out.writer.writeAll(file.path);
        try out.writer.writeAll(file.data);
        var entry: [46]u8 = @splat(0);
        std.mem.writeInt(u32, entry[0..4], 0x02014b50, .little);
        std.mem.writeInt(u16, entry[4..6], 0x314, .little); // Unix creator; executables remain executable.
        std.mem.writeInt(u16, entry[6..8], 20, .little);
        std.mem.writeInt(u16, entry[8..10], 0x800, .little);
        std.mem.writeInt(u32, entry[16..20], crc, .little);
        std.mem.writeInt(u32, entry[20..24], @intCast(file.data.len), .little);
        std.mem.writeInt(u32, entry[24..28], @intCast(file.data.len), .little);
        std.mem.writeInt(u16, entry[28..30], @intCast(file.path.len), .little);
        const executable = std.mem.eql(u8, file.path, "roclet") or std.mem.eql(u8, file.path, "roclet-serve") or std.mem.eql(u8, file.path, "roclet-native");
        std.mem.writeInt(u32, entry[38..42], @as(u32, if (executable) 0o100755 else 0o100644) << 16, .little);
        std.mem.writeInt(u32, entry[42..46], @intCast(offset), .little);
        try directory.writer.writeAll(&entry);
        try directory.writer.writeAll(file.path);
    }
    const offset = out.written().len;
    try out.writer.writeAll(directory.written());
    var end: [22]u8 = @splat(0);
    std.mem.writeInt(u32, end[0..4], 0x06054b50, .little);
    std.mem.writeInt(u16, end[8..10], @intCast(files.len), .little);
    std.mem.writeInt(u16, end[10..12], @intCast(files.len), .little);
    std.mem.writeInt(u32, end[12..16], @intCast(directory.written().len), .little);
    std.mem.writeInt(u32, end[16..20], @intCast(offset), .little);
    try out.writer.writeAll(&end);
    return out.toOwnedSlice();
}
/// The Signals build publishes one complete, content-addressed asset set.
fn siteAssets(gpa: std.mem.Allocator, io: std.Io, root: []const u8, paths: *std.ArrayList([]const u8)) !void {
    const hash_dir = try @import("site-assets.zig").hashDir(gpa, io, try std.fs.path.join(gpa, &.{ root, "site" }));
    try paths.append(gpa, "index.html");
    for ([_][]const u8{ "app.wasm", "environment.mjs", "file-service.mjs", "handoffs.mjs", "runtime.mjs", "startup.mjs", "worker.mjs" }) |name| {
        try paths.append(gpa, try std.fmt.allocPrint(gpa, "assets/{s}/{s}", .{ hash_dir, name }));
    }
}

pub fn main(init: std.process.Init) !void {
    const a = init.arena.allocator();
    const io = init.io;
    const args = try init.minimal.args.toSlice(a);
    if (args.len < 2 or args.len > 3) return error.ExpectedRootAndOptionalPackage;
    const root = args[1];
    try write(a, io, root, "web/vendor/md4c.LICENSE.md", try read(a, io, root, "vendor/md4c/LICENSE.md"));
    var paths: std.ArrayList([]const u8) = .empty;
    try siteAssets(a, io, root, &paths);
    for ([_][]const u8{
        "LICENSE",
        "THIRD_PARTY_NOTICES.md",
        "artifacts/display.json",
        "artifacts/manifest.json",
        "artifacts/roclet.wasm",
        "compiler-adapter/ROC-LICENSE",
        "compiler-adapter/wasm.mjs",
        "demos/01-reactivity.roc",
        "demos/02-coding-puzzle.roc",
        "demos/03-rich-outputs.roc",
        "demos/04-plume-charts.roc",
        "demos/05-csv-attachments.roc",
        "demos/06-meeting-windows.roc",
        "demos/data/cafe-sales.csv",
        "dependencies/roclet-display-url.txt",
        "install.ps1",
        "install.sh",
        "vendor/roclet-display/Display.roc",
        "vendor/roclet-display/Input.roc",
        "vendor/roclet-display/InputValues.roc",
        "vendor/roclet-display/LICENSE",
        "vendor/roclet-display/README.md",
        "vendor/roclet-display/main.roc",
        "web/assets/favicon.svg",
        "web/assets/roclet-dark.png",
        "web/assets/roclet-light.png",
        "web/assets/roclet-logo-large.png",
        "web/assets/roclet-logo.png",
        "web/compiler/build-cache.mjs",
        "web/compiler/compiler-service.mjs",
        "web/compiler/compiler-tools.mjs",
        "web/compiler/compiler-wire.mjs",
        "web/compiler/document-session.mjs",
        "web/compiler/format-worker.mjs",
        "web/compiler/workspace.mjs",
        "web/edit.html",
        "web/edit.mjs",
        "web/editor.wasm",
        "web/editor/cell-editor.mjs",
        "web/editor/editor-navigation.mjs",
        "web/editor/roc-highlighting.mjs",
        "web/files/archive.mjs",
        "web/files/attachment-dialog.mjs",
        "web/files/attachments.mjs",
        "web/files/gist.mjs",
        "web/files/local-files.mjs",
        "web/files/open-notebook.mjs",
        "web/files/project-files.mjs",
        "web/files/server-project.mjs",
        "web/files/sharing.mjs",
        "web/formats.html",
        "web/formats.mjs",
        "web/guide.mjs",
        "web/guide.wasm",
        "web/home.css",
        "web/install.html",
        "web/notebook/edit-cells.mjs",
        "web/notebook/edit-model.mjs",
        "web/notebook/input-values.mjs",
        "web/notebook/notebook-panel.mjs",
        "web/notebook/notebook-search-worker.mjs",
        "web/notebook/notebook-search.mjs",
        "web/notebook/snippet-dialog.mjs",
        "web/notebook/snippets.mjs",
        "web/notebook/workbench.mjs",
        "web/package-config.json",
        "web/packages/package-dialog.mjs",
        "web/packages/package-download.mjs",
        "web/packages/package-progress.mjs",
        "web/packages/packages.mjs",
        "web/playground.wasm",
        "web/ports/document-port.mjs",
        "web/ports/home-ports.mjs",
        "web/ports/roc.mjs",
        "web/ports/toolbar-ports.mjs",
        "web/rendering/display-view.mjs",
        "web/rendering/markdown-view.mjs",
        "web/rendering/math-view.mjs",
        "web/rendering/plotly-view.mjs",
        "web/rendering/widget-bridge.mjs",
        "web/shared/ordering.mjs",
        "web/signals.mjs",
        "web/storage/edit-store.mjs",
        "web/storage/offline-cache.mjs",
        "web/storage/offline-runtime.mjs",
        "web/storage/offline.mjs",
        "web/studio.html",
        "web/studio.wasm",
        "web/vendor/editor/README.md",
        "web/vendor/editor/lock.json",
        "web/vendor/katex/LICENSE",
        "web/vendor/katex/README.md",
        "web/vendor/katex/katex.css",
        "web/vendor/katex/katex.mjs",
        "web/vendor/katex/lock.json",
        "web/vendor/md4c.LICENSE.md",
        "web/vendor/plotly/LICENSE",
        "web/vendor/plotly/README.md",
        "web/vendor/plotly/lock.json",
        "web/vendor/plotly/plotly.min.js",
        "web/vendor/roc-packages/README.md",
        "web/vendor/roc-packages/manifest.json",
    }) |path| try paths.append(a, path);
    const lock = try std.json.parseFromSliceLeaky(std.json.Value, a, try read(a, io, root, "web/vendor/editor/lock.json"), .{});
    for (lock.object.get("packages").?.array.items) |package| {
        for ([_][]const u8{ "file", "licenseFile" }) |field| try paths.append(a, try std.fmt.allocPrint(a, "web/vendor/editor/{s}", .{package.object.get(field).?.string}));
    }
    const mirror = try std.json.parseFromSliceLeaky(struct { schema: u32, packages: []const MirrorPackage }, a, try read(a, io, root, "web/vendor/roc-packages/manifest.json"), .{ .ignore_unknown_fields = true });
    if (mirror.schema != 1) return error.UnsupportedMirrorSchema;
    var mirror_paths: std.StringHashMap(void) = .init(a);
    for (mirror.packages) |entry| {
        try verifyMirror(a, io, root, entry);
        for ([_][]const u8{ entry.file, entry.licenseFile }) |relative| {
            const path = try std.mem.concat(a, u8, &.{ "web/vendor/roc-packages/", relative });
            if (!(try mirror_paths.getOrPut(path)).found_existing) try paths.append(a, path);
        }
    }
    var assets: std.ArrayList(Asset) = .empty;
    var files: std.ArrayList(File) = .empty;
    for (paths.items) |path| {
        const generated = std.mem.eql(u8, path, "index.html") or std.mem.startsWith(u8, path, "assets/");
        const source = if (generated) try std.fs.path.join(a, &.{ "site/dist", path }) else path;
        const data = try read(a, io, root, source);
        try files.append(a, .{ .path = path, .data = data });
        try assets.append(a, .{ .path = if (std.mem.startsWith(u8, path, "web/")) path[4..] else try std.mem.concat(a, u8, &.{ "../", path }), .bytes = data.len, .sha256 = try hash(a, data) });
    }
    const release = try json(a, .{ .schema = 1, .version = try hash(a, try json(a, assets.items)), .assets = assets.items });
    const worker = try std.mem.concat(a, u8, &.{ "import {installOffline} from './storage/offline-runtime.mjs';\ninstallOffline(", release, ");\n" });
    try write(a, io, root, "web/offline-release.json", release);
    try write(a, io, root, "web/offline-worker.mjs", worker);
    try files.append(a, .{ .path = "web/offline-release.json", .data = release });
    try files.append(a, .{ .path = "web/offline-worker.mjs", .data = worker });
    if (args.len == 3 and std.mem.eql(u8, args[2], "package")) {
        const instructions = "Roclet offline distribution\n\nLocal projects: ./roclet serve [DIRECTORY|NOTEBOOK.roc|NOTEBOOK.md]\nOpens your browser; Save writes to disk and packages download automatically.\nUse --port PORT or --no-browser if needed. Keep the distribution files together.\n\nServe this directory over HTTPS or localhost. With the included host-platform server:\n  ./roclet-serve serve-static . 4173\nThen open http://127.0.0.1:4173/web/edit.html\nChoose File > Offline & storage > Prepare for offline use before disconnecting.\nNo Node, npm, Python, external CDN or account is required.\n\nHeadless runner (host platform): ./roclet run notebook.roc (or notebook.md).\nJSON stdout uses the same core and evaluation contract as the browser. Exit 1 means diagnostics/failure; 0 means success. Bound execution time in your job supervisor for untrusted/nonterminating programs. Imports remain limited to the pinned adapter capabilities.\nThe native binary is specific to the platform in artifacts/manifest.json.\n\nRoclet is licensed under UPL-1.0. See LICENSE and THIRD_PARTY_NOTICES.md. See docs/installation.md for setup and demos/README.md for examples. Chrome is the primary test browser. Additional automated checks run in headless Firefox and WebKit on Linux.\n";
        try files.append(a, .{ .path = "README.txt", .data = instructions });
        try files.append(a, .{ .path = "roclet-serve", .data = try read(a, io, root, "zig-out/bin/roclet-serve") });
        for ([_][]const u8{ "docs/installation.md", "demos/README.md" }) |path| try files.append(a, .{ .path = path, .data = try read(a, io, root, path) });
        var site: std.ArrayList(File) = .empty;
        for (files.items) |file| if (!std.mem.eql(u8, file.path, "roclet-serve")) try site.append(a, file);
        try site.append(a, .{ .path = ".nojekyll", .data = "" });
        try write(a, io, root, "zig-out/roclet-pages.zip", try archive(a, site.items));
        try files.append(a, .{ .path = "roclet", .data = try read(a, io, root, "zig-out/bin/roclet") });
        try files.append(a, .{ .path = "display.json", .data = try read(a, io, root, "artifacts/display.json") });
        try files.append(a, .{ .path = "roclet-native", .data = try read(a, io, root, "artifacts/roclet-native") });
        const distribution = try archive(a, files.items);
        try write(a, io, root, "zig-out/roclet.zip", distribution);
        var runner: std.ArrayList(File) = .empty;
        try runner.append(a, .{ .path = "display.json", .data = try read(a, io, root, "artifacts/display.json") });
        try runner.append(a, .{ .path = "roclet", .data = try read(a, io, root, "artifacts/roclet-native") });
        try runner.append(a, .{ .path = "README.txt", .data = "Roclet native runner\n\nRun: ./roclet run notebook.roc (or notebook.md).\nKeep display.json beside the executable.\nThis executable must match your operating system and architecture; see artifacts/manifest.json. The current native build is tested on macOS Apple Silicon.\nJSON stdout reports named values and diagnostics. Exit 0 is success; 1 is a notebook failure.\nLicensed under UPL-1.0; see LICENSE and THIRD_PARTY_NOTICES.md.\n" });
        for ([_][]const u8{ "LICENSE", "THIRD_PARTY_NOTICES.md", "artifacts/manifest.json", "compiler-adapter/ROC-LICENSE", "vendor/md4c/LICENSE.md" }) |path| try runner.append(a, .{ .path = path, .data = try read(a, io, root, path) });
        try write(a, io, root, "zig-out/roclet-headless.zip", try archive(a, runner.items));
        std.debug.print("Packaged zig-out/roclet.zip, roclet-headless.zip and roclet-pages.zip\n", .{});
    }
    std.debug.print("Offline release: {d} verified assets\n", .{assets.items.len});
}
