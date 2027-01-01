import html.Html exposing [a, button, code, details, div, footer, h1, h2, h3, header, main, p, pre, span, summary, table, tbody, td, th, thead, tr, text]
import html.Attribute as Attr exposing [aria, class, disabled, href, id, role]
import html.Event
import pf.Clipboard
import pf.Effect
import pf.Sub

## The installation instructions and native disclosure are readable in
## the first frame. Copy actions share the exact text rendered in each block.
Install := [].{
	Slot : [Unix, Windows, Serve]

	CopyState : {
		writing : Bool,
		message : Str,
	}

	Model : {
		unix : CopyState,
		windows : CopyState,
		serve : CopyState,
	}

	Msg : [
		Copy(Slot),
		Copied(Slot, Try({}, Clipboard.Problem)),
	]

	unix_text : Str
	unix_text =
		\\curl -fsSL https://ageron.github.io/roclet/install.sh -o /tmp/roclet-install.sh
		\\sh /tmp/roclet-install.sh

	windows_text : Str
	windows_text =
		\\Invoke-WebRequest https://ageron.github.io/roclet/install.ps1 -OutFile "$env:TEMP/roclet-install.ps1"
		\\powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP/roclet-install.ps1"

	serve_text : Str
	serve_text = "roclet serve"

	command_text : Slot -> Str
	command_text = |slot| match slot {
		Unix => unix_text
		Windows => windows_text
		Serve => serve_text
	}

	ready : CopyState
	ready = { writing: Bool.False, message: "" }

	initial : Model
	initial = { unix: ready, windows: ready, serve: ready }

	init : Str -> (Model, List(Effect(Msg)))
	init = |_| (initial, [])

	subscriptions : Model -> List(Sub(Msg))
	subscriptions = |_| []

	get_state : Model, Slot -> CopyState
	get_state = |model, slot| match slot {
		Unix => model.unix
		Windows => model.windows
		Serve => model.serve
	}

	set_state : Model, Slot, CopyState -> Model
	set_state = |model, slot, next| match slot {
		Unix => { ..model, unix: next }
		Windows => { ..model, windows: next }
		Serve => { ..model, serve: next }
	}

	update : Model, Msg -> (Model, List(Effect(Msg)))
	update = |model, msg| match msg {
		Copy(slot) => {
			if get_state(model, slot).writing {
				return (model, [])
			}
			(
				set_state(model, slot, { writing: Bool.True, message: "" }),
				[Clipboard.write_text(command_text(slot), |result| Copied(slot, result))],
			)
		}
		Copied(slot, result) => {
			message = match result {
				Ok(_) => "Copied."
				Err(_) => "Select and copy the command above manually."
			}
			(set_state(model, slot, { writing: Bool.False, message }), [])
		}
	}

	header_view : Html.Html(Msg)
	header_view = header(
		[],
		[
			a([class("wordmark"), href("../"), aria("label", "Roclet home")], [text("Roclet")]),
			a([class("repo"), href("https://github.com/ageron/roclet")], [text("GitHub "), span([aria("hidden", "true")], [text("↗")])]),
		],
	)

	intro : Html.Html(Msg)
	intro = div(
		[],
		[
			h1([], [text("Install the Roclet server")]),
			p([], [text("You can "), a([href("../")], [text("use Roclet in your browser")]), text(" without installing anything. Use the optional server when you want to open and save notebooks directly in a local project, alongside your modules and data files. It also downloads and caches GitHub release packages automatically, so you don’t have to download and upload bundles by hand.")]),
			p([], [text("This is useful for projects you manage with Git or edit with other tools. You keep the same interactive notebook interface, and code still runs in your browser. No Roc or Zig installation is needed.")]),
			h2([], [text("1. Install")]),
			p([], [text("On macOS or Linux, run:")]),
		],
	)

	start : Html.Html(Msg)
	start = div(
		[],
		[
			p([], [text("The installer downloads the latest server release for your computer and verifies its checksum. No administrator access is needed. You can inspect the downloaded script before running it. Run it again to upgrade, or pass a version ("), code([], [text("sh /tmp/roclet-install.sh 0.2.0")]), text(", or "), code([], [text("-Version 0.2.0")]), text(" in PowerShell).")]),
			p([], [text("On macOS and Linux, follow the printed instruction to add "), code([], [text("~/.local/bin")]), text(" to your PATH if needed. Windows adds the command to your user PATH; open a new terminal if necessary. Previous versions remain installed.")]),
			h2([], [text("2. Start Roclet")]),
			p([], [text("Open a terminal in your notebook project and run:")]),
		],
	)

	archive_row : Str, Str -> Html.Html(Msg)
	archive_row = |computer, archive| tr([], [td([], [text(computer)]), td([], [code([], [text(archive)])])])

	manual : Html.Html(Msg)
	manual = div(
		[],
		[
			p([], [text("You can also pass a project directory or notebook filename after "), code([], [text("serve")]), text(". Open the private URL printed in your terminal (it starts with "), code([], [text("http://127.0.0.1:4173/?token=")]), text("). Keep it private: it grants access to your project. Keep the terminal running; press Ctrl+C to stop the server. If the port is busy, use "), code([], [text("--port 4174")]), text(". Run "), code([], [text("roclet --help")]), text(" for options and examples.")]),
			details(
				[],
				[
					summary([], [text("Manual installation")]),
					p([], [text("Download an archive from the "), a([href("https://github.com/ageron/roclet/releases/latest")], [text("latest server release")]), text(". Replace "), code([], [text("VERSION")]), text(" below with the release version.")]),
					table(
						[],
						[
							thead([], [tr([], [th([], [text("Computer")]), th([], [text("Archive")])])]),
							tbody(
								[],
								[
									archive_row("Mac · Apple Silicon", "roclet-VERSION-macos-arm64.tar.gz"),
									archive_row("Mac · Intel", "roclet-VERSION-macos-x64.tar.gz"),
									archive_row("Windows · x64", "roclet-VERSION-windows-x64.zip"),
									archive_row("Linux · x64", "roclet-VERSION-linux-x64.tar.gz"),
									archive_row("Linux · ARM64", "roclet-VERSION-linux-arm64.tar.gz"),
								],
							),
						],
					),
					p([], [text("Extract the archive and keep the resulting "), code([], [text("roclet")]), text(" folder somewhere permanent. Keep the executable and its folders together. From that folder, run "), code([], [text("./roclet serve")]), text(" on macOS/Linux or "), code([], [text(".\\roclet.exe serve")]), text(" in PowerShell. Add the folder to your PATH to use "), code([], [text("roclet")]), text(" anywhere.")]),
				],
			),
		],
	)

	https : Html.Html(Msg)
	https = div(
		[],
		[
			h2([], [text("Optional HTTPS with Caddy")]),
			p([], [text("For use on the same computer, ordinary local HTTP is enough. For HTTPS, "), a([href("https://caddyserver.com/docs/install")], [text("install Caddy")]), text(" and run it alongside Roclet. Caddy handles encryption and certificates; Roclet still requires its private token URL.")]),
			h3([], [text("On this computer")]),
			p([], [text("Start Roclet (replace "), code([], [text("demos")]), text(" with your project directory):")]),
			pre([], [code([], [text("roclet serve demos --public-url https://localhost:8443 --no-browser")])]),
			p([], [text("In a second terminal, start Caddy:")]),
			pre([], [code([], [text("caddy reverse-proxy --from localhost:8443 --to 127.0.0.1:4173")])]),
			p([], [text("Open the "), Html.strong([], [text("HTTPS token URL printed by Roclet")]), text(". Caddy may ask for an administrator password to trust its local certificate. If the browser still reports an untrusted certificate, follow "), a([href("https://caddyserver.com/docs/automatic-https#local-https")], [text("Caddy’s local certificate instructions")]), text(". Keep both processes running; Ctrl+C stops each one.")]),
			h3([], [text("With a public domain")]),
			p([], [text("Point a domain such as "), code([], [text("notebooks.example.com")]), text(" to your server and allow incoming ports 80 and 443 through its firewall/router. Run both commands on that server:")]),
			pre([], [code([], [text("roclet serve demos --public-url https://notebooks.example.com --no-browser\ncaddy reverse-proxy --from notebooks.example.com --to 127.0.0.1:4173")])]),
			p([], [text("Run these in separate terminals, or configure services for continuous use. Caddy automatically obtains and renews a trusted certificate; it needs permission to bind ports 80 and 443. See "), a([href("https://caddyserver.com/docs/automatic-https")], [text("Caddy’s HTTPS requirements")]), text(". Only share Roclet’s token URL with people allowed to read and edit your project.")]),
			p([], [text("For private-network access without a public domain, use the server’s hostname or IP in both commands instead of "), code([], [text("localhost")]), text(". Each connecting device must trust Caddy’s root certificate. Do not forward ports on your router for this setup.")]),
			p([], [code([], [text("--public-url")]), text(" accepts an HTTPS origin with an optional port, but no path, query, or fragment. It does not enable TLS inside Roclet. Keep Roclet bound to "), code([], [text("127.0.0.1")]), text(" (the default), with Caddy on the same computer. If you change Roclet’s "), code([], [text("--port")]), text(", change Caddy’s "), code([], [text("--to")]), text(" address to match. The token changes whenever Roclet restarts.")]),
			p([], [text("The server serves the browser app; it does not run notebooks headlessly. For development and the separate headless runner, see the "), a([href("https://github.com/ageron/roclet/blob/main/docs/installation.md#build-from-source")], [text("source build instructions")]), text(".")]),
		],
	)

	footer_view : Html.Html(Msg)
	footer_view = footer(
		[],
		[
			a([href("../")], [text("← Back to Roclet")]),
			span([], [text("Built with "), a([href("https://www.roc-lang.org/")], [text("Roc")]), text(".")]),
		],
	)

	command : Model, Slot, Str, Str -> Html.Html(Msg)
	command = |model, slot, button_id, label| {
		state = get_state(model, slot)
		div(
			[class("install-command")],
			[
				pre([], [code([], [text(command_text(slot))])]),
				div(
					[class("install-actions")],
					[
						button(
							[
								Attr.type("button"),
								id(button_id),
								disabled(state.writing),
								Event.on_click(Copy(slot)),
							],
							[text(label)],
						),
						span([role("status")], [text(state.message)]),
					],
				),
			],
		)
	}

	view : Model -> Html.Html(Msg)
	view = |model| div(
		[class("page install-page")],
		[
			header_view,
			main(
				[],
				[
					intro,
					command(model, Unix, "copy-unix", "Copy macOS or Linux commands"),
					p([], [text("On Windows, run in PowerShell:")]),
					command(model, Windows, "copy-windows", "Copy PowerShell commands"),
					start,
					command(model, Serve, "copy-serve", "Copy start command"),
					manual,
					https,
				],
			),
			footer_view,
		],
	)
}

## The copy buttons start ready for the first request.
expect !Install.initial.unix.writing and !Install.initial.windows.writing and !Install.initial.serve.writing
