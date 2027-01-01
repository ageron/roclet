//! Prepare a pinned compiler snapshot without modifying the supplied checkout.
const std = @import("std");
const Allocator = std.mem.Allocator;
const cwd = std.Io.Dir.cwd();
const inputs = [_][]const u8{ "build.zig", "build.zig.zon", "tools/prepare-compiler.sh", "tools/compress-builtins.zig", "compiler-adapter/embedding.patch", "compiler-adapter/engine.zig", "compiler-adapter/notebook.zig", "compiler-adapter/analysis.zig", "compiler-adapter/script.zig", "compiler-adapter/engine_state.zig", "compiler-adapter/display.zig", "compiler-adapter/image.zig", "compiler-adapter/workspace.zig", "compiler-adapter/platform.zig", "compiler-adapter/platform/main.roc", "compiler-adapter/platform/Echo.roc", "tools/build-tool.zig", "compiler.lock.json", "compiler-adapter/bridge.zig", "compiler-adapter/native.zig", "compiler-adapter/syntax.zig", "compiler-adapter/document.zig", "compiler-adapter/baseline.zig", "compiler-adapter/document_frontend.zig", "vendor/md4c/md4c.c", "vendor/md4c/md4c.h", "vendor/md4c/roclet-md.h" };
const runtime_inputs = [_][]const u8{ "vendor/roclet-display/Display.roc", "vendor/roclet-display/Input.roc", "vendor/roclet-display/InputValues.roc", "dependencies/roclet-display-url.txt" };
const Lock = struct { protocol: u32, compilerRepository: []const u8, compilerCommit: []const u8, zigVersion: []const u8, nativeOptimize: []const u8, wasmOptimize: []const u8 };
fn path(gpa: Allocator, root: []const u8, relative: []const u8) ![]const u8 {
    return std.fs.path.join(gpa, &.{ root, relative });
}
fn read(gpa: Allocator, io: std.Io, file: []const u8) ![]u8 {
    return cwd.readFileAlloc(io, file, gpa, .limited(256 * 1024 * 1024));
}
fn digest(bytes: []const u8) [64]u8 {
    var hash: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(bytes, &hash, .{});
    return std.fmt.bytesToHex(hash, .lower);
}
fn writeJson(gpa: Allocator, io: std.Io, file: []const u8, value: anytype) !void {
    var out: std.Io.Writer.Allocating = .init(gpa);
    defer out.deinit();
    try std.json.Stringify.value(value, .{ .whitespace = .indent_2 }, &out.writer);
    try out.writer.writeByte('\n');
    try cwd.writeFile(io, .{ .sub_path = file, .data = out.written() });
}
fn artifactHash(io: std.Io, file: []const u8) !struct { bytes: u64, sha256: [64]u8 } {
    const f = try cwd.openFile(io, file, .{});
    defer f.close(io);
    var hasher = std.crypto.hash.sha2.Sha256.init(.{});
    var buffer: [64 * 1024]u8 = undefined;
    var size: u64 = 0;
    while (true) {
        const n = f.readStreaming(io, &.{&buffer}) catch |err| switch (err) {
            error.EndOfStream => break,
            else => return err,
        };
        if (n == 0) continue;
        hasher.update(buffer[0..n]);
        size += n;
    }
    var hash: [32]u8 = undefined;
    hasher.final(&hash);
    return .{ .bytes = size, .sha256 = std.fmt.bytesToHex(hash, .lower) };
}
fn runtimeAssets(gpa: Allocator, io: std.Io, root: []const u8) !void {
    try cwd.createDirPath(io, try path(gpa, root, "artifacts"));
    try writeJson(gpa, io, try path(gpa, root, "artifacts/display.json"), .{
        .schema = 1,
        .url = std.mem.trim(u8, try read(gpa, io, try path(gpa, root, "dependencies/roclet-display-url.txt")), "\r\n"),
        .display = try read(gpa, io, try path(gpa, root, "vendor/roclet-display/Display.roc")),
        .input = try read(gpa, io, try path(gpa, root, "vendor/roclet-display/Input.roc")),
        .input_values = try read(gpa, io, try path(gpa, root, "vendor/roclet-display/InputValues.roc")),
    });
}
fn publish(gpa: Allocator, io: std.Io, root: []const u8, lock: Lock, binaries: []const []const u8) !void {
    try cwd.createDirPath(io, try path(gpa, root, "artifacts"));
    if (binaries.len < 2 or binaries.len > 4) return error.InvalidArguments;
    const native_mode = if (binaries.len >= 3) binaries[2] else lock.nativeOptimize;
    const wasm_mode = if (binaries.len == 4) binaries[3] else if (binaries.len == 3) binaries[2] else lock.wasmOptimize;
    try cwd.copyFile(binaries[0], cwd, try path(gpa, root, "artifacts/roclet-native"), io, .{});
    try cwd.copyFile(binaries[1], cwd, try path(gpa, root, "artifacts/roclet-profile.wasm"), io, .{});
    const wasm = try stripWasmDebug(gpa, try read(gpa, io, binaries[1]));
    defer gpa.free(wasm);
    try cwd.writeFile(io, .{ .sub_path = try path(gpa, root, "artifacts/roclet.wasm"), .data = wasm });
    try runtimeAssets(gpa, io, root);
    var artifacts: std.json.ObjectMap = .empty;
    for ([_][]const u8{ "roclet-native", "roclet.wasm", "display.json" }) |name| {
        const hash = try artifactHash(io, try path(gpa, root, try std.fmt.allocPrint(gpa, "artifacts/{s}", .{name})));
        var item: std.json.ObjectMap = .empty;
        try item.put(gpa, "bytes", .{ .integer = @intCast(hash.bytes) });
        try item.put(gpa, "sha256", .{ .string = try gpa.dupe(u8, &hash.sha256) });
        try artifacts.put(gpa, name, .{ .object = item });
    }
    var input_hashes: std.json.ObjectMap = .empty;
    for (inputs) |name| try input_hashes.put(gpa, name, .{ .string = try gpa.dupe(u8, &digest(try read(gpa, io, try path(gpa, root, name)))) });
    for (runtime_inputs) |name|
        try input_hashes.put(gpa, name, .{ .string = try gpa.dupe(u8, &digest(try read(gpa, io, try path(gpa, root, name)))) });
    try writeJson(gpa, io, try path(gpa, root, "artifacts/manifest.json"), .{
        .protocol = lock.protocol,
        .compilerRepository = lock.compilerRepository,
        .compilerCommit = lock.compilerCommit,
        .zigVersion = lock.zigVersion,
        .nativeOptimize = native_mode,
        .wasmOptimize = wasm_mode,
        .host = @tagName(@import("builtin").os.tag) ++ "-" ++ @tagName(@import("builtin").cpu.arch),
        .inputs = std.json.Value{ .object = input_hashes },
        .artifacts = std.json.Value{ .object = artifacts },
    });
}
fn check(gpa: Allocator, io: std.Io, root: []const u8) !void {
    const bytes = read(gpa, io, try path(gpa, root, "artifacts/manifest.json")) catch {
        std.debug.print("Prepare the compiler with sh tools/prepare-compiler.sh /path/to/roc, then run zig build\n", .{});
        return error.MissingAdapter;
    };
    const manifest = try std.json.parseFromSliceLeaky(std.json.Value, gpa, bytes, .{});
    for (inputs) |name| {
        const expected = manifest.object.get("inputs").?.object.get(name) orelse return error.OutdatedAdapter;
        if (!std.mem.eql(u8, expected.string, &digest(try read(gpa, io, try path(gpa, root, name))))) {
            std.debug.print("Adapter inputs changed ({s}); rebuild with zig build\n", .{name});
            return error.OutdatedAdapter;
        }
    }
    for (runtime_inputs) |name| {
        const expected = manifest.object.get("inputs").?.object.get(name) orelse return error.OutdatedDisplayAssets;
        if (!std.mem.eql(u8, expected.string, &digest(try read(gpa, io, try path(gpa, root, name))))) {
            std.debug.print("Display assets changed ({s}); regenerate with zig build adapter (engines can be reused)\n", .{name});
            return error.OutdatedDisplayAssets;
        }
    }
    var it = manifest.object.get("artifacts").?.object.iterator();
    while (it.next()) |entry| {
        const file = try path(gpa, root, try std.fmt.allocPrint(gpa, "artifacts/{s}", .{entry.key_ptr.*}));
        if (!std.mem.eql(u8, entry.value_ptr.object.get("sha256").?.string, &(try artifactHash(io, file)).sha256)) return error.ArtifactHashMismatch;
    }
}
fn rocCacheDir(gpa: Allocator, init: std.process.Init) ![]const u8 {
    if (init.environ_map.get("XDG_CACHE_HOME")) |dir| if (dir.len > 0) return std.fs.path.join(gpa, &.{ dir, "roc/packages" });
    if (init.environ_map.get("LOCALAPPDATA")) |dir| if (dir.len > 0) return std.fs.path.join(gpa, &.{ dir, "roc/packages" });
    const home = init.environ_map.get("HOME") orelse return error.MissingHomeDirectory;
    return std.fs.path.join(gpa, &.{ home, ".cache/roc/packages" });
}

fn joyBundleHash(main_roc: []const u8) ![]const u8 {
    const marker = "pf: platform \"";
    const start = (std.mem.find(u8, main_roc, marker) orelse return error.MissingJoyPlatform) + marker.len;
    const end = std.mem.findScalarPos(u8, main_roc, start, '"') orelse return error.MissingJoyPlatform;
    const url = main_roc[start..end];
    const slash = (std.mem.findScalarLast(u8, url, '/') orelse return error.InvalidJoyPlatformUrl) + 1;
    const file = url[slash..];
    if (!std.mem.endsWith(u8, file, ".tar.zst")) return error.InvalidJoyPlatformUrl;
    return file[0 .. file.len - ".tar.zst".len];
}

fn buildSite(init: std.process.Init, root: []const u8, compiler: []const u8) !void {
    const gpa = init.arena.allocator();
    const roc = try std.Io.Dir.cwd().realPathFileAlloc(init.io, compiler, gpa);
    const bin = std.fs.path.dirname(roc) orelse return error.ExpectedRocCompilerPath;
    // The tool starts child builds by looking up `roc` on PATH.
    const search = if (init.environ_map.get("PATH")) |inherited|
        try std.fmt.allocPrint(gpa, "{s}{c}{s}", .{ bin, std.fs.path.delimiter, inherited })
    else
        bin;
    try init.environ_map.put("PATH", search);
    const io = init.io;
    const site = try path(gpa, root, "site");

    // Compile all four Joy pages. Roc downloads and verifies the pinned Joy
    // and joy-html bundles on the first build.
    inline for (.{ "main", "guide", "studio-main", "playground" }, .{ "home", "guide", "studio", "playground" }) |src, dest| {
        try runSiteCompiler(init, site, &.{ roc, "build", "--target=wasm32", "--opt=size", src ++ ".roc", "--output=../web/" ++ dest ++ ".wasm" });
    }

    // Build web/joy-runtime.mjs from the pinned Joy bundle's minified runtime
    // plus the clipboard and DOM feature modules used by the site apps.
    const bundle_hash = try joyBundleHash(try read(gpa, io, try path(gpa, site, "main.roc")));
    const cache = try rocCacheDir(gpa, init);
    const bundle_dir = try std.fs.path.join(gpa, &.{ cache, bundle_hash });
    const core_js = try read(gpa, io, try std.fs.path.join(gpa, &.{ bundle_dir, "www/min/runtime.js" }));
    const clipboard_js = try read(gpa, io, try std.fs.path.join(gpa, &.{ bundle_dir, "www/min/features/clipboard.js" }));
    const dom_js = try read(gpa, io, try std.fs.path.join(gpa, &.{ bundle_dir, "www/min/features/dom.js" }));
    const runtime_js = try std.mem.concat(gpa, u8, &.{ core_js, "\n", clipboard_js, "\n", dom_js, "\n" });
    try cwd.writeFile(io, .{ .sub_path = try path(gpa, root, "web/joy-runtime.mjs"), .data = runtime_js });

    // Prerender Home and Install using Joy's pure modules + joy-html Html.render
    // so both pages are readable before WebAssembly loads and hydrate cleanly.
    const prerender = try path(gpa, root, ".zig-cache/roclet-prerender");
    const pf_dir = try std.fs.path.join(gpa, &.{ prerender, "platform" });
    try cwd.createDirPath(io, pf_dir);
    inline for (.{ "Clipboard", "Console", "DOM", "Effect", "Http", "Keyboard", "Lazy", "Media", "Navigation", "Port", "Sub", "Test", "Time", "WebCrypto", "Wire" }) |mod| {
        try cwd.copyFile(try std.fs.path.join(gpa, &.{ bundle_dir, mod ++ ".roc" }), cwd, try std.fs.path.join(gpa, &.{ pf_dir, mod ++ ".roc" }), io, .{});
    }
    const pf_main = try read(gpa, io, try std.fs.path.join(gpa, &.{ bundle_dir, "main.roc" }));
    const html_key = "html: \"";
    const html_start = (std.mem.find(u8, pf_main, html_key) orelse return error.MissingJoyHtmlPin) + html_key.len;
    const html_end = std.mem.findScalarPos(u8, pf_main, html_start, '"') orelse return error.MissingJoyHtmlPin;
    const html_url = pf_main[html_start..html_end];
    const pkg_header = try std.fmt.allocPrint(gpa, "package [Clipboard, Console, DOM, Effect, Http, Keyboard, Lazy, Media, Navigation, Port, Sub, Test, Time, WebCrypto, Wire] {{ html: \"{s}\" }}\n", .{html_url});
    try cwd.writeFile(io, .{ .sub_path = try std.fs.path.join(gpa, &.{ pf_dir, "main.roc" }), .data = pkg_header });
    inline for (.{ "prerender.roc", "Home.roc", "Install.roc", "Landing.roc", "Routes.roc" }) |file| {
        try cwd.copyFile(try path(gpa, site, file), cwd, try std.fs.path.join(gpa, &.{ prerender, file }), io, .{});
    }
    const exe_path = try std.fs.path.join(gpa, &.{ prerender, "prerender" });
    const output_flag = try std.fmt.allocPrint(gpa, "--output={s}", .{exe_path});
    try runSiteCompiler(init, prerender, &.{ roc, "build", "--opt=dev", "prerender.roc", output_flag });
    const result = try std.process.run(gpa, io, .{ .argv = &.{exe_path} });
    if (result.term != .exited or result.term.exited != 0) return error.PrerenderFailed;
    const rendered = std.mem.trimEnd(u8, result.stdout, "\r\n");
    const split = "<!--ROCLET_PRERENDER_SPLIT-->";
    const split_at = std.mem.find(u8, rendered, split) orelse return error.InvalidPrerenderOutput;
    const home_html = rendered[0..split_at];
    const install_html = rendered[split_at + split.len ..];

    const marker = "<!--ROCLET_PRERENDER-->";
    const home_template = try read(gpa, io, try path(gpa, site, "index.html"));
    if (std.mem.count(u8, home_template, marker) != 1) return error.MissingPrerenderMarker;
    const home_page = try std.mem.replaceOwned(u8, gpa, home_template, marker, home_html);
    try cwd.createDirPath(io, try path(gpa, site, "dist"));
    try cwd.writeFile(io, .{ .sub_path = try path(gpa, site, "dist/index.html"), .data = home_page });

    const guide_template = try read(gpa, io, try path(gpa, site, "guide.html"));
    if (std.mem.count(u8, guide_template, marker) != 1) return error.MissingPrerenderMarker;
    const guide_page = try std.mem.replaceOwned(u8, gpa, guide_template, marker, install_html);
    try cwd.writeFile(io, .{ .sub_path = try path(gpa, root, "web/install.html"), .data = guide_page });
}

fn runSiteCompiler(init: std.process.Init, dir: []const u8, argv: []const []const u8) !void {
    var child = try std.process.spawn(init.io, .{
        .argv = argv,
        .cwd = .{ .path = dir },
        .environ_map = init.environ_map,
    });
    const term = try child.wait(init.io);
    // Roc exits with 2 after a successful run with compiler warnings.
    if (term != .exited or (term.exited != 0 and term.exited != 2)) return error.JoyBuildFailed;
}

pub fn main(init: std.process.Init) !void {
    const gpa = init.arena.allocator();
    const args = try init.minimal.args.toSlice(gpa);
    if (args.len < 3) return error.InvalidArguments;
    const root = args[2];
    if (std.mem.eql(u8, args[1], "site")) {
        if (args.len != 4) return error.ExpectedRocCompilerPath;
        return buildSite(init, root, args[3]);
    }
    const lock = try std.json.parseFromSliceLeaky(Lock, gpa, try read(gpa, init.io, try path(gpa, root, "compiler.lock.json")), .{});
    if (std.mem.eql(u8, args[1], "assets")) return runtimeAssets(gpa, init.io, root);
    if (std.mem.eql(u8, args[1], "publish")) return publish(gpa, init.io, root, lock, args[3..]);
    if (std.mem.eql(u8, args[1], "check")) return check(gpa, init.io, root);
    return error.InvalidArguments;
}

// Keep full DWARF in the adjacent profiling artifact; browsers load only code,
// data and function names. This does not require an external wasm-strip tool.
fn readLeb(bytes: []const u8, at: *usize) !u32 {
    var result: u32 = 0;
    var shift: u5 = 0;
    for (0..5) |i| {
        if (at.* == bytes.len) return error.InvalidWasm;
        const byte = bytes[at.*];
        at.* += 1;
        if (i == 4 and byte > 15) return error.InvalidWasm;
        result |= @as(u32, byte & 127) << shift;
        if (byte < 128) return result;
        if (i < 4) shift += 7;
    }
    return error.InvalidWasm;
}
fn stripWasmDebug(a: Allocator, bytes: []const u8) ![]u8 {
    if (bytes.len < 8 or !std.mem.eql(u8, bytes[0..8], "\x00asm\x01\x00\x00\x00")) return error.InvalidWasm;
    var out: std.Io.Writer.Allocating = .init(a);
    errdefer out.deinit();
    try out.writer.writeAll(bytes[0..8]);
    var at: usize = 8;
    while (at < bytes.len) {
        const start = at;
        const kind = bytes[at];
        at += 1;
        const size: usize = try readLeb(bytes, &at);
        if (size > bytes.len - at) return error.InvalidWasm;
        const end = at + size;
        var skip = false;
        if (kind == 0) {
            const name_len: usize = try readLeb(bytes[0..end], &at);
            if (name_len > end - at) return error.InvalidWasm;
            skip = std.mem.startsWith(u8, bytes[at..][0..name_len], ".debug_");
        }
        if (!skip) try out.writer.writeAll(bytes[start..end]);
        at = end;
    }
    return out.toOwnedSlice();
}
test "WASM publication removes DWARF but keeps named code" {
    const input = "\x00asm\x01\x00\x00\x00" ++ "\x00\x0a\x08.debug_x!" ++ "\x00\x06\x04name!";
    const output = try stripWasmDebug(std.testing.allocator, input);
    defer std.testing.allocator.free(output);
    try std.testing.expectEqualStrings("\x00asm\x01\x00\x00\x00\x00\x06\x04name!", output);
}

test "streaming artifact hashes include the complete file and stop at EOF" {
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const io = std.testing.io;
    const data = try std.testing.allocator.alloc(u8, 128 * 1024 + 7);
    defer std.testing.allocator.free(data);
    for (data, 0..) |*byte, i| byte.* = @truncate(i);
    try tmp.dir.writeFile(io, .{ .sub_path = "artifact", .data = data });
    const name = try tmp.dir.realPathFileAlloc(io, "artifact", std.testing.allocator);
    defer std.testing.allocator.free(name);
    const result = try artifactHash(io, name);
    try std.testing.expectEqual(data.len, result.bytes);
    try std.testing.expectEqualStrings(&digest(data), &result.sha256);
}
