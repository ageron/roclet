import html.Html exposing [a, dd, div, dl, dt, footer, h1, h2, header, img, li, p, section, span, strong, ul, text]
import html.Attribute as Attr exposing [attribute, class, href, id]

Landing := [].{
	icon : List(Html.Html(msg)) -> Html.Html(msg)
	icon = |shapes| Html.svg(
		[
			class("section-icon"),
			attribute("viewBox", "0 0 24 24"),
			attribute("fill", "none"),
			attribute("stroke", "currentColor"),
			attribute("stroke-width", "1.7"),
			attribute("stroke-linecap", "round"),
			attribute("stroke-linejoin", "round"),
			Attr.aria("hidden", "true"),
		],
		shapes,
	)

	path : Str -> Html.Html(msg)
	path = |d| Html.element("path", [attribute("d", d)], [])

	rect : Str, Str, Str, Str, Str -> Html.Html(msg)
	rect = |x, y, width, height, rx| Html.element(
		"rect",
		[
			attribute("x", x),
			attribute("y", y),
			attribute("width", width),
			attribute("height", height),
			attribute("rx", rx),
		],
		[],
	)

	header_view : {} -> Html.Html(msg)
	header_view = |_| header(
		[],
		[
			a([class("wordmark"), href("./"), Attr.aria("label", "Roclet home")], [text("Roclet")]),
			a([class("repo"), href("https://github.com/ageron/roclet")], [text("GitHub "), span([Attr.aria("hidden", "true")], [text("↗")])]),
		],
	)

	intro : {} -> Html.Html(msg)
	intro = |_| div(
		[],
		[
			h1([id("welcome")], [text("Reactive notebooks"), Html.br([]), text("in Roc")]),
			p([class("description")], [text("Write Roc code alongside notes, equations, and images. When you change a value, all dependent results update automatically.")]),
			p([class("description")], [text("Notebooks can also be run as regular Roc apps or exported as Markdown documents.")]),
		],
	)

	logo : {} -> Html.Html(msg)
	logo = |_| img([
		class("hero-logo"),
		Attr.src("web/assets/roclet-logo-large.png"),
		Attr.width(640),
		Attr.height(640),
		Attr.alt("Roclet’s purple and turquoise origami hummingbird"),
		attribute("fetchpriority", "high"),
	])

	recent_heading : {} -> Html.Html(msg)
	recent_heading = |_| div(
		[class("section-heading")],
		[
			h2(
				[id("recent-heading")],
				[
					icon([path("M4 5a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1-2-2V5Zm0 12h15M8 7h7M8 11h5")]),
					text("Recent notebooks"),
				],
			),
			span([class("local-note")], [text("In this browser")]),
		],
	)

	demo_item : Str, Str, Str -> Html.Html(msg)
	demo_item = |url, title, detail| li(
		[],
		[
			a(
				[href(url)],
				[
					span([], [strong([], [text(title)]), span([class("detail")], [text(detail)])]),
					span([class("arrow"), Attr.aria("hidden", "true")], [text("↗")]),
				],
			),
		],
	)

	demos : {} -> Html.Html(msg)
	demos = |_| section(
		[Attr.aria("labelledby", "demos-heading")],
		[
			div(
				[class("section-heading")],
				[
					h2(
						[id("demos-heading")],
						[
							icon([rect("3", "3", "18", "18", "4"), path("m10 8 6 4-6 4V8Z")]),
							text("Demos"),
						],
					),
				],
			),
			ul(
				[class("demo-list")],
				[
					demo_item("web/edit.html?example=reactivity", "Simple reactive notebook", "Change a value and see dependent cells recompute."),
					demo_item("web/edit.html?example=coding-puzzle", "Coding puzzle: longest streak", "Complete a function using the examples, checks, and hints."),
					demo_item("web/edit.html?example=rich-outputs", "Rich Outputs and Widgets", "Create Markdown, tables, images, and widgets that communicate with Roc."),
					demo_item("web/edit.html?example=plume-charts", "Interactive charts with Plume", "Plot a sine wave and change its frequency with a slider."),
					demo_item("web/edit.html?example=csv-attachments", "A café sales report from CSV", "Inspect an attachment, decode it with roc-parser, and replace the data."),
					demo_item("web/edit.html?example=meeting-windows", "Meeting scheduler with roc-time", "Find a shared meeting time using a Roc date and time package."),
					demo_item("web/edit.html?example=gist-garden", "A garden plan from a GitHub Gist", "A small notebook using a relative Roc package, supporting modules, and planting notes. Requires internet."),
				],
			),
		],
	)

	use_item : List(Html.Html(msg)), Str, Str -> Html.Html(msg)
	use_item = |shapes, title, detail| div(
		[],
		[
			dt([], [icon(shapes), text(title)]),
			dd([], [text(detail)]),
		],
	)

	uses : {} -> Html.Html(msg)
	uses = |_| section(
		[class("uses"), Attr.aria("labelledby", "uses-heading")],
		[
			h2(
				[id("uses-heading")],
				[
					icon([path("M9 18h6M10 21h4M8 14a6 6 0 1 1 8 0c-1 1-1 2-1 2H9s0-1-1-2Z")]),
					text("What can you use it for?"),
				],
			),
			dl(
				[class("use-list")],
				[
					use_item([path("M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Zm0 0v15")], "Learning Roc", "Try expressions, inspect results, and keep notes next to the code."),
					use_item([path("m5 3 14 9-7 1-3 7-4-17Zm9 12 4 5")], "Learning interactively", "Explain a concept with text, equations, and code that readers can change."),
					use_item([path("M4 3v17h17M8 15v-4M13 15V7M18 15v-6")], "Data exploration", "Transform data and compare results as you refine your calculations."),
					use_item([path("m12 2 9 5v10l-9 5-9-5V7l9-5Zm-9 5 9 5 9-5M12 12v10M7.5 4.5l9 5")], "Exploring Roc packages", "Import a package and try its functions in a notebook, with examples you can save and share."),
					use_item([path("M5 3h10l4 4v14H5V3Zm10 0v5h4M8 11h7m-5 3-2 2 2 2m4-4 2 2-2 2")], "Literate programming", "Keep explanations beside production code and save the notebook as a runnable Roc script."),
				],
			),
		],
	)

	platforms : {} -> Html.Html(msg)
	platforms = |_| section(
		[class("platforms"), Attr.aria("labelledby", "platforms-heading")],
		[
			h2(
				[id("platforms-heading")],
				[
					icon([rect("8", "3", "8", "6", "1"), rect("2", "16", "8", "5", "1"), rect("14", "16", "8", "5", "1"), path("M12 9v4M6 16v-3h12v3")]),
					text("Planned platforms"),
				],
			),
			p([], [text("We plan to add Roclet platforms for specific uses, such as turtle graphics for teaching programming and tools for creating and testing web services. Each platform would provide the capabilities and interface that suit the task.")]),
		],
	)

	install : {} -> Html.Html(msg)
	install = |_| section(
		[class("platforms"), Attr.aria("labelledby", "install-heading")],
		[
			h2([id("install-heading")], [text("Prefer running your own server?")]),
			p([], [text("Most people can use Roclet right here. For a local copy, download the optional server for macOS, Windows, or Linux.")]),
			a([href("web/install.html")], [text("Install the Roclet server "), span([Attr.aria("hidden", "true")], [text("→")])]),
		],
	)

	footer_view : {} -> Html.Html(msg)
	footer_view = |_| footer(
		[],
		[
			span([], [text("Built with "), a([href("https://www.roc-lang.org/")], [text("Roc")]), text(".")]),
			a([href("https://github.com/ageron/roclet/issues")], [text("Report an issue "), span([Attr.aria("hidden", "true")], [text("↗")])]),
		],
	)
}
