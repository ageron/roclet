import pf.Engine
import pf.Html
import pf.Clipboard

## The installation instructions and native disclosure are readable in
## the first frame. Copy actions share the exact text rendered in each block.
Install := [].{
	header : {} -> Html.Markup(ctx)
	header = |_|
		\\<header><a class="wordmark" href="../" aria-label="Roclet home">Roclet</a><a class="repo" href="https://github.com/ageron/roclet">GitHub <span aria-hidden="true">↗</span></a></header>

	intro : {} -> Html.Markup(ctx)
	intro = |_|
		\\<div>
		\\<h1>Install the Roclet server</h1>
		\\<p>You can <a href="../">use Roclet in your browser</a> without installing anything. Use the optional server when you want to open and save notebooks directly in a local project, alongside your modules and data files. It also downloads and caches GitHub release packages automatically, so you don’t have to download and upload bundles by hand.</p>
		\\<p>This is useful for projects you manage with Git or edit with other tools. You keep the same interactive notebook interface, and code still runs in your browser. No Roc or Zig installation is needed.</p>
		\\<h2>1. Install</h2>
		\\<p>On macOS or Linux, run:</p>
		\\</div>

	unix : Str
	unix =
		\\curl -fsSL https://ageron.github.io/roclet/install.sh -o /tmp/roclet-install.sh
		\\sh /tmp/roclet-install.sh

	windows_heading : {} -> Html.Markup(ctx)
	windows_heading = |_|
		\\<p>On Windows, run in PowerShell:</p>

	windows : Str
	windows =
		\\Invoke-WebRequest https://ageron.github.io/roclet/install.ps1 -OutFile "$env:TEMP/roclet-install.ps1"
		\\powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP/roclet-install.ps1"

	start : {} -> Html.Markup(ctx)
	start = |_|
		\\<div>
		\\<p>The installer downloads the latest server release for your computer and verifies its checksum. No administrator access is needed. You can inspect the downloaded script before running it. Run it again to upgrade, or pass a version (<code>sh /tmp/roclet-install.sh 0.2.0</code>, or <code>-Version 0.2.0</code> in PowerShell).</p>
		\\<p>On macOS and Linux, follow the printed instruction to add <code>~/.local/bin</code> to your PATH if needed. Windows adds the command to your user PATH; open a new terminal if necessary. Previous versions remain installed.</p>
		\\<h2>2. Start Roclet</h2>
		\\<p>Open a terminal in your notebook project and run:</p>
		\\</div>

	manual : {} -> Html.Markup(ctx)
	manual = |_|
		\\<div>
		\\<p>You can also pass a project directory or notebook filename after <code>serve</code>. Open the private URL printed in your terminal (it starts with <code>http://127.0.0.1:4173/?token=</code>). Keep it private: it grants access to your project. Keep the terminal running; press Ctrl+C to stop the server. If the port is busy, use <code>--port 4174</code>. Run <code>roclet --help</code> for options and examples.</p>
		\\<details><summary>Manual installation</summary>
		\\<p>Download an archive from the <a href="https://github.com/ageron/roclet/releases/latest">latest server release</a>. Replace <code>VERSION</code> below with the release version.</p>
		\\<table><thead><tr><th>Computer</th><th>Archive</th></tr></thead><tbody>
		\\<tr><td>Mac · Apple Silicon</td><td><code>roclet-VERSION-macos-arm64.tar.gz</code></td></tr>
		\\<tr><td>Mac · Intel</td><td><code>roclet-VERSION-macos-x64.tar.gz</code></td></tr>
		\\<tr><td>Windows · x64</td><td><code>roclet-VERSION-windows-x64.zip</code></td></tr>
		\\<tr><td>Linux · x64</td><td><code>roclet-VERSION-linux-x64.tar.gz</code></td></tr>
		\\<tr><td>Linux · ARM64</td><td><code>roclet-VERSION-linux-arm64.tar.gz</code></td></tr>
		\\</tbody></table>
		\\<p>Extract the archive and keep the resulting <code>roclet</code> folder somewhere permanent. Keep the executable and its folders together. From that folder, run <code>./roclet serve</code> on macOS/Linux or <code>.\roclet.exe serve</code> in PowerShell. Add the folder to your PATH to use <code>roclet</code> anywhere.</p>
		\\</details>
		\\</div>

	https : {} -> Html.Markup(ctx)
	https = |_|
		\\<div>
		\\<h2>Optional HTTPS with Caddy</h2>
		\\<p>For use on the same computer, ordinary local HTTP is enough. For HTTPS, <a href="https://caddyserver.com/docs/install">install Caddy</a> and run it alongside Roclet. Caddy handles encryption and certificates; Roclet still requires its private token URL.</p>
		\\<h3>On this computer</h3>
		\\<p>Start Roclet (replace <code>demos</code> with your project directory):</p>
		\\<pre><code>roclet serve demos --public-url https://localhost:8443 --no-browser</code></pre>
		\\<p>In a second terminal, start Caddy:</p>
		\\<pre><code>caddy reverse-proxy --from localhost:8443 --to 127.0.0.1:4173</code></pre>
		\\<p>Open the <strong>HTTPS token URL printed by Roclet</strong>. Caddy may ask for an administrator password to trust its local certificate. If the browser still reports an untrusted certificate, follow <a href="https://caddyserver.com/docs/automatic-https#local-https">Caddy’s local certificate instructions</a>. Keep both processes running; Ctrl+C stops each one.</p>
		\\<h3>With a public domain</h3>
		\\<p>Point a domain such as <code>notebooks.example.com</code> to your server and allow incoming ports 80 and 443 through its firewall/router. Run both commands on that server:</p>
		\\<pre><code>roclet serve demos --public-url https://notebooks.example.com --no-browser
		\\caddy reverse-proxy --from notebooks.example.com --to 127.0.0.1:4173</code></pre>
		\\<p>Run these in separate terminals, or configure services for continuous use. Caddy automatically obtains and renews a trusted certificate; it needs permission to bind ports 80 and 443. See <a href="https://caddyserver.com/docs/automatic-https">Caddy’s HTTPS requirements</a>. Only share Roclet’s token URL with people allowed to read and edit your project.</p>
		\\<p>For private-network access without a public domain, use the server’s hostname or IP in both commands instead of <code>localhost</code>. Each connecting device must trust Caddy’s root certificate. Do not forward ports on your router for this setup.</p>
		\\<p><code>--public-url</code> accepts an HTTPS origin with an optional port, but no path, query, or fragment. It does not enable TLS inside Roclet. Keep Roclet bound to <code>127.0.0.1</code> (the default), with Caddy on the same computer. If you change Roclet’s <code>--port</code>, change Caddy’s <code>--to</code> address to match. The token changes whenever Roclet restarts.</p>
		\\<p>The server serves the browser app; it does not run notebooks headlessly. For development and the separate headless runner, see the <a href="https://github.com/ageron/roclet/blob/main/docs/installation.md#build-from-source">source build instructions</a>.</p>
		\\</div>

	footer : {} -> Html.Markup(ctx)
	footer = |_|
		\\<footer><a href="../">← Back to Roclet</a><span>Built with <a href="https://www.roc-lang.org/">Roc</a>.</span></footer>

	Model : {
		clipboard : [Ready, Writing],
		message : Str,
		copy : Engine.Outbox({}),
	}

	initial : Model
	initial = { clipboard: Ready, message: "", copy: Engine.outbox({}) }

	command : {
		id : Str,
		label : Str,
		text : Str,
	} -> Engine.Elem(Engine.Root)
	command = |{ id, label, text }| Engine.state(
		Install.initial,
		|state| {
			model = state.signal()
			Html.div(
				"install-command",
				[
					Engine.element("pre", [], [Engine.element("code", [], [Engine.text(text)])]),
					Html.div(
						"install-actions",
						[
							Engine.element(
								"button",
								[
									Engine.attr("type", "button"),
									Engine.attr("id", id),
									Html.disabled(model.map(|s| s.clipboard == Writing)),
									Engine.on_click(
										state.update(
											|s| {
												..s,
												clipboard: Writing,
												message: "",
												copy: s.copy.post({}),
											},
										),
									),
								],
								[Engine.text(label)],
							),
							Engine.element("span", [Engine.attr("role", "status")], [Engine.text_s(model.map(|s| s.message))]),
						],
					),
					Engine.on_post(
						model.map(|s| s.copy),
						|_| [Clipboard.text(text)],
						state.on_result(
							|s, _, result| {
								message = match result {
									Ok(_) => "Copied."
									Err(_) => "Select and copy the command above manually."
								}
								{ ..s, clipboard: Ready, message }
							},
						),
					),
				],
			)
		},
	)

	view : {} -> Engine.Elem(Engine.Root)
	view = |_| Html.div(
		"page install-page",
		[
			Install.header({}).to_elem(),
			Engine.element(
				"main",
				[],
				[
					Install.intro({}).to_elem(),
					Install.command({
						id: "copy-unix",
						label: "Copy macOS or Linux commands",
						text: Install.unix,
					}),
					Install.windows_heading({}).to_elem(),
					Install.command({
						id: "copy-windows",
						label: "Copy PowerShell commands",
						text: Install.windows,
					}),
					Install.start({}).to_elem(),
					Install.command({
						id: "copy-serve",
						label: "Copy start command",
						text: "roclet serve",
					}),
					Install.manual({}).to_elem(),
					Install.https({}).to_elem(),
				],
			),
			Install.footer({}).to_elem(),
		],
	)

	program : Engine.Program({})
	program = Engine.program_startup({}, Engine.entries({ fallback: Some("/") }, [{ path: "/", route: Guide }]), |_| Install.view({}))
}

## The copy button starts ready for the first request.
expect Install.initial.clipboard == Ready
