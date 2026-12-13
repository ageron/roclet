import pf.Engine
import pf.Html

Dialogs := [].{
	view : {} -> Engine.Elem(ctx)
	view = |_| Engine.element(
		"div",
		[Engine.class("dialogs")],
		[
			Dialogs.snippet({}).to_elem(),
			Dialogs.navigation_help({}).to_elem(),
			Dialogs.recent({}).to_elem(),
			Dialogs.shortcuts({}).to_elem(),
			Dialogs.share({}),
			Dialogs.offline({}).to_elem(),
			Dialogs.attachments({}),
			Dialogs.gist({}).to_elem(),
			Dialogs.project({}).to_elem(),
			Dialogs.bundle({}).to_elem(),
			Dialogs.side({}).to_elem(),
			Dialogs.dependencies({}).to_elem(),
			Dialogs.rename({}).to_elem(),
			Dialogs.generated({}).to_elem(),
		],
	)

	snippet : {} -> Html.Markup(ctx)
	snippet = |_|
		\\<dialog id="snippet-dialog" aria-labelledby="snippet-dialog-title">
		\\  <h2 id="snippet-dialog-title">Insert</h2><p class="snippet-muted" data-snippet="target"></p>
		\\  <div class="snippet-filters"><input data-snippet="search" type="search" aria-label="Search snippets" placeholder="Search widgets, charts, snippets…"><select data-snippet="category" aria-label="Snippet category"></select></div>
		\\  <div class="snippet-layout"><div><div class="snippet-list" data-snippet="list" role="group" aria-label="Snippets"></div><p data-snippet="empty" hidden>No matches. Try another search or category.</p></div>
		\\    <section class="snippet-detail" data-snippet="detail" aria-label="Snippet preview"><h3 data-snippet="title"></h3><p data-snippet="description"></p><div class="snippet-preview" data-snippet="preview"></div>
		\\      <details><summary>Roc code</summary><pre data-snippet="code"></pre></details><p class="snippet-muted" data-snippet="dependencies"></p>
		\\    </section>
		\\  </div><p data-snippet="status" role="status"></p>
		\\  <div class="snippet-actions"><button data-close>Cancel</button><button data-snippet="insert">Insert</button></div>
		\\</dialog>

	navigation_help : {} -> Html.Markup(ctx)
	navigation_help = |_|
		\\<p id="navigation-help" class="sr-only">Escape selects a cell. Arrow keys move between cells; Shift plus arrows extends the selection. Enter edits. Use your usual copy, cut and paste shortcuts for selected cells.</p>

	recent : {} -> Html.Markup(ctx)
	recent = |_|
		\\<dialog id="recent-dialog" aria-labelledby="recent-title"><div class="dialog-title"><h2 id="recent-title">Recent notebooks</h2><button data-close aria-label="Close recent notebooks">×</button></div><p id="recent-status" role="status">Notebooks saved in this browser.</p><div id="recent-list"></div></dialog>

	shortcuts : {} -> Html.Markup(ctx)
	shortcuts = |_|
		\\<dialog id="shortcuts-dialog" aria-labelledby="shortcuts-title"><div class="dialog-title"><h2 id="shortcuts-title">Keyboard shortcuts</h2><button data-close aria-label="Close keyboard shortcuts">×</button></div>
		\\  <p>Inside a cell, type and select text as usual. Press <kbd>Esc</kbd> to select the whole cell.</p>
		\\  <dl class="shortcuts"><dt>Enter</dt><dd>Edit the selected cell</dd><dt>↑ / ↓</dt><dd>Select previous / next cell</dd><dt>Shift ↑ / ↓</dt><dd>Extend or shrink the cell selection</dd><dt>⌘ / Ctrl A</dt><dd>Select all cells</dd><dt>⌘ / Ctrl C, X, V</dt><dd>Copy, cut, paste cells after the selection</dd><dt>A / B</dt><dd>Insert code above / below the selection</dd><dt>Delete / Backspace</dt><dd>Delete selected cells (undoable)</dd><dt>⌘ / Ctrl Enter</dt><dd>Run the current cell</dd><dt>Shift Enter</dt><dd>Run, then select the next cell</dd><dt>Alt Enter</dt><dd>Insert below, then run the current cell</dd><dt>⌘ / Ctrl Z</dt><dd>Undo (add Shift to redo)</dd><dt>⌘ / Ctrl S</dt><dd>Save to file</dd><dt>⇧ ⌘ / Ctrl S</dt><dd>Save as</dd><dt>?</dt><dd>Show this help in cell selection mode</dd></dl>
		\\  <h3>While editing text</h3><dl class="shortcuts"><dt>↑ / ↓</dt><dd>Move a line; cross to the adjacent cell at an edge</dd><dt>Page Up / Down</dt><dd>Move one editor page, preserving the column</dd><dt>Cmd ↑ / ↓</dt><dd>Jump to the first / last line; cross to the adjacent cell when already there</dd><dt>Home / Cmd ←</dt><dd>Move to indentation, then the start of the line</dd><dt>Ctrl Space</dt><dd>Complete a checked notebook name (with its type)</dd><dt>F2</dt><dd>Rename the binding under the cursor</dd><dt>Hover a name</dt><dd>Show its checked type</dd><dt>⌘ / Ctrl /</dt><dd>Comment/uncomment the current or selected lines</dd><dt>⌘ / Ctrl F</dt><dd>Find and replace in the active notebook</dd><dt>⇧ ⌘ / Ctrl F</dt><dd>Find and replace in the active notebook</dd><dt>⇧ ⌘ / Ctrl −</dt><dd>Split cell at cursor</dd><dt>Shift M</dt><dd>Merge selected cells (cell selection mode)</dd><dt>Alt / Option click</dt><dd>Add a cursor</dd><dt>⌘ / Ctrl Alt ↑ / ↓</dt><dd>Add a cursor above / below</dd><dt>⌘ / Ctrl D</dt><dd>Select the next occurrence</dd><dt>⌘ / Ctrl Shift L</dt><dd>Select all occurrences</dd><dt>Alt Shift drag</dt><dd>Select a rectangle</dd></dl><p>Multiple cursors edit within one cell. Shift extends text selections without leaving the cell. Vertical motion keeps its intended column across shorter lines and cells.</p>
		\\  <p>Use the triangle beside a cell to collapse or expand it, including Markdown. Arrow keys connect the App header and the first cell in both editing and cell-selection mode. Click a cell number to select it; Shift-click to select a range. Open ⋯ on any selected cell to move, collapse/expand, or merge the group. Click prose to edit Markdown. Tab moves between controls; it indents in an editor. Press Esc first to navigate controls.</p>
		\\</dialog>

	share : {} -> Engine.Elem(ctx)
	share = |_| Engine.element(
		"dialog",
		[Engine.attr("id", "share-dialog"), Engine.attr("aria-labelledby", "share-title")],
		[
			Engine.element(
				"div",
				[Engine.class("dialog-title")],
				[
					Engine.element("h2", [Engine.attr("id", "share-title")], [Engine.text("Export & share")]),
					Engine.element("button", [Engine.attr("data-close", ""), Engine.attr("aria-label", "Close export")], [Engine.text("×")]),
				],
			),
			Engine.element(
				"section",
				[Engine.attr("id", "share-gist"), Engine.attr("hidden", "")],
				[
					Engine.element("h3", [], [Engine.text("Share original Gist")]),
					Engine.element("p", [Engine.attr("id", "share-gist-description")], []),
					Engine.element("button", [Engine.attr("id", "share-gist-copy"), Engine.attr("type", "button")], [Engine.text("Copy Roclet link")]),
					Engine.element("input", [Engine.attr("id", "share-gist-link"), Engine.class("gist-link"), Engine.attr("aria-label", "Roclet link to original Gist"), Engine.attr("readonly", ""), Engine.attr("hidden", "")], []),
					Engine.element("p", [Engine.attr("id", "share-gist-status"), Engine.attr("role", "status")], []),
					Engine.element("hr", [], []),
				],
			),
			Engine.element(
				"p",
				[],
				[
					Engine.element(
						"label",
						[],
						[
							Engine.text("Export as "),
							Engine.element(
								"select",
								[Engine.attr("id", "share-type")],
								[
									Engine.element("option", [Engine.prop(Engine.Prop.value, "bundle")], [Engine.text("Roclet bundle (.roclet.zip)")]),
									Engine.element("option", [Engine.prop(Engine.Prop.value, "report")], [Engine.text("Static report (.html)")]),
									Engine.element("option", [Engine.prop(Engine.Prop.value, "site")], [Engine.text("Interactive site (.site.zip)")]),
								],
							),
						],
					),
				],
			),
			Engine.element(
				"p",
				[],
				[
					Engine.element(
						"label",
						[],
						[
							Engine.element("input", [Engine.attr("type", "checkbox"), Engine.attr("id", "share-results")], []),
							Engine.text(" Include current result snapshots"),
						],
					),
					Engine.element("br", [], []),
					Engine.element(
						"label",
						[],
						[
							Engine.element("input", [Engine.attr("type", "checkbox"), Engine.attr("id", "share-debug")], []),
							Engine.text(" Include debug messages from this run"),
						],
					),
					Engine.element("br", [], []),
					Engine.element(
						"label",
						[],
						[
							Engine.element("input", [Engine.attr("type", "checkbox"), Engine.attr("id", "share-source"), Engine.prop(Engine.Prop.checked, True)], []),
							Engine.text(" Show code in the static report"),
						],
					),
				],
			),
			Engine.element(
				"p",
				[],
				[
					Engine.text("Roclet bundles include the source, attachments, project files, cell structure, and compiler identity. Open them in a compatible version of Roclet. Reports open directly in a browser. Interactive sites include Roclet and the compiler for hosting on HTTPS or localhost. Existing saved-output comments stay part of the source. Nothing is uploaded."),
				],
			),
			Engine.element(
				"p",
				[],
				[
					Engine.text("Roc downloads are runnable scripts. Rich outputs use a pinned Display package, which Roc downloads automatically. Roclet supplies it offline."),
				],
			),
			Engine.element("button", [Engine.attr("id", "export-share")], [Engine.text("Download export")]),
			Engine.element("p", [Engine.attr("id", "share-status"), Engine.attr("role", "status")], []),
		],
	)

	offline : {} -> Html.Markup(ctx)
	offline = |_|
		\\<dialog id="offline-dialog" aria-labelledby="offline-title"><div class="dialog-title"><h2 id="offline-title">Offline & storage</h2><button data-close aria-label="Close offline settings">×</button></div>
		\\<p id="offline-state" role="status">Not prepared for offline use</p><button id="prepare-offline">Prepare for offline use</button>
		\\<p>This installs a verified copy of Roclet and its compiler. Bookmark this Roclet address, then reopen it to edit and run without a network connection. Updates take effect after all Roclet tabs are closed.</p>
		\\<p id="storage-state" role="status"></p><button id="persist-storage">Keep browser storage</button><p>Browser drafts belong to this origin and profile. Keep downloaded copies of important notebooks.</p></dialog>

	attachments : {} -> Engine.Elem(ctx)
	attachments = |_| Engine.element(
		"dialog",
		[Engine.attr("id", "attachments-dialog"), Engine.attr("aria-labelledby", "attachments-title")],
		[
			Engine.element(
				"div",
				[Engine.class("dialog-title")],
				[
					Engine.element("h2", [Engine.attr("id", "attachments-title")], [Engine.text("Attachments")]),
					Engine.element("button", [Engine.attr("data-close", ""), Engine.attr("aria-label", "Close attachments")], [Engine.text("×")]),
				],
			),
			Engine.element(
				"p",
				[Engine.class("attachment-intro")],
				[
					Engine.text("Keep a copy of your data with this notebook. Files stay in your browser and are included in Roclet bundles."),
				],
			),
			Engine.element(
				"div",
				[Engine.attr("id", "attachment-controls")],
				[
					Engine.element(
						"div",
						[Engine.attr("id", "attachment-drop")],
						[
							Engine.element("span", [], [Engine.text("Drop files here, or")]),
							Engine.element("button", [Engine.attr("id", "attachment-add"), Engine.class("attachment-primary")], [Engine.text("Choose files…")]),
							Engine.element("small", [], [Engine.text("Up to 16 MiB per notebook · text and binary files")]),
						],
					),
					Engine.element("input", [Engine.attr("id", "attachment-upload"), Engine.attr("type", "file"), Engine.attr("multiple", ""), Engine.attr("hidden", ""), Engine.attr("aria-label", "Choose attachments")], []),
					Engine.element("input", [Engine.attr("id", "attachment-replacement"), Engine.attr("type", "file"), Engine.attr("hidden", ""), Engine.attr("aria-label", "Choose replacement file")], []),
					Engine.element("p", [Engine.attr("id", "attachment-count"), Engine.class("attachment-muted")], []),
					Engine.element("p", [Engine.attr("id", "attachment-empty")], [Engine.text("No attachments yet. Add a CSV, JSON, image, or another file to get started.")]),
					Engine.element(
						"div",
						[Engine.class("attachment-layout")],
						[
							Engine.element("nav", [Engine.attr("id", "attachment-list"), Engine.attr("aria-label", "Attached files")], []),
							Engine.element(
								"section",
								[Engine.attr("id", "attachment-details"), Engine.attr("hidden", ""), Engine.attr("aria-label", "Selected attachment")],
								[
									Engine.element("label", [Engine.attr("for", "attachment-path")], [Engine.text("Path in this notebook")]),
									Engine.element(
										"div",
										[Engine.class("attachment-path-row")],
										[
											Engine.element("input", [Engine.attr("id", "attachment-path"), Engine.attr("spellcheck", "false"), Engine.attr("autocomplete", "off")], []),
											Engine.element("button", [Engine.attr("id", "attachment-rename")], [Engine.text("Update path")]),
										],
									),
									Engine.element(
										"small",
										[Engine.class("attachment-muted")],
										[
											Engine.text("Use a relative path such as data/measurements.csv. Changing it also requires updating your import."),
										],
									),
									Engine.element("p", [Engine.attr("id", "attachment-meta"), Engine.class("attachment-muted")], []),
									Engine.element(
										"div",
										[Engine.class("attachment-actions")],
										[
											Engine.element("button", [Engine.attr("id", "attachment-replace")], [Engine.text("Replace file…")]),
											Engine.element("button", [Engine.attr("id", "attachment-download")], [Engine.text("Download file")]),
											Engine.element("button", [Engine.attr("id", "attachment-remove")], [Engine.text("Remove")]),
										],
									),
									Engine.element(
										"div",
										[Engine.class("attachment-code")],
										[
											Engine.element("label", [Engine.attr("for", "attachment-kind")], [Engine.text("Use in Roc as")]),
											Engine.element(
												"select",
												[Engine.attr("id", "attachment-kind")],
												[
													Engine.element("option", [Engine.prop(Engine.Prop.value, "text")], [Engine.text("UTF-8 text · Str")]),
													Engine.element("option", [Engine.prop(Engine.Prop.value, "bytes")], [Engine.text("Raw bytes · List(U8)")]),
												],
											),
											Engine.element(
												"div",
												[Engine.class("attachment-path-row")],
												[
													Engine.element("textarea", [Engine.attr("id", "attachment-import"), Engine.attr("readonly", ""), Engine.attr("rows", "2"), Engine.attr("spellcheck", "false"), Engine.attr("aria-label", "Roc import")], []),
													Engine.element("button", [Engine.attr("id", "attachment-copy")], [Engine.text("Copy import")]),
												],
											),
										],
									),
									Engine.element("h3", [Engine.attr("id", "attachment-preview-label")], [Engine.text("Preview")]),
									Engine.element("pre", [Engine.attr("id", "attachment-preview")], []),
									Engine.element("small", [Engine.attr("id", "attachment-preview-note"), Engine.class("attachment-muted")], []),
								],
							),
						],
					),
				],
			),
			Engine.element(
				"div",
				[Engine.class("attachment-status-row")],
				[
					Engine.element("p", [Engine.attr("id", "attachment-status"), Engine.attr("role", "status"), Engine.attr("aria-live", "polite")], []),
					Engine.element("button", [Engine.attr("id", "attachment-undo"), Engine.attr("hidden", "")], [Engine.text("Undo")]),
				],
			),
			Engine.element(
				"p",
				[Engine.class("attachment-footnote")],
				[
					Engine.text("Save a "),
					Engine.element("strong", [], [Engine.text("Roclet bundle")]),
					Engine.text(" to take your data with you. A .roc or .md source file contains only the notebook code and prose."),
				],
			),
		],
	)

	gist : {} -> Html.Markup(ctx)
	gist = |_|
		\\<dialog id="gist-dialog" aria-labelledby="gist-title"><div class="dialog-title"><h2 id="gist-title">Open GitHub Gist</h2><button data-close aria-label="Close Gist import">×</button></div>
		\\<form id="gist-form">
		\\  <p><label>Gist URL or ID <input id="gist-url" required placeholder="https://gist.github.com/…"></label></p>
		\\  <p><label>Notebook filename (optional) <input id="gist-file" placeholder="notebook.roc"></label></p>
		\\  <p>Open an editable copy or share a link that opens this Gist in Roclet. Anyone with the link can read the Gist. Edits stay in your browser.</p>
		\\  <button id="gist-submit" type="submit">Open copy</button>
		\\  <button id="gist-copy" type="button">Copy Roclet link</button>
		\\  <input id="gist-link" class="gist-link" aria-label="Roclet link to Gist" readonly hidden>
		\\  <p id="gist-status" role="status"></p>
		\\</form></dialog>

	project : {} -> Html.Markup(ctx)
	project = |_|
		\\<dialog id="project-dialog" aria-labelledby="project-title"><div class="dialog-title"><h2 id="project-title">Project files</h2><button data-close aria-label="Close project files">×</button></div>
		\\<p>Add Roc modules and text files beside your notebook. Import a module with <code>import Geometry</code>. Download a Roclet bundle to include these files.</p>
		\\<p><label class="file-label">Add files…<input id="project-upload" type="file" multiple accept=".roc,.json,.csv,.txt,text/plain" aria-label="Add project files"></label></p>
		\\<p><label>File <select id="project-select" aria-label="Project file"></select></label><button id="project-remove">Remove file</button></p>
		\\<p><label>Path <input id="project-path" aria-label="Project file path" placeholder="Geometry.roc"></label></p>
		\\<textarea id="project-source" aria-label="Project file source" rows="12" spellcheck="false"></textarea>
		\\<button id="project-save">Save file</button><p id="project-status" role="status"></p>
		\\</dialog>

	bundle : {} -> Html.Markup(ctx)
	bundle = |_|
		\\<dialog id="package-dialog" aria-labelledby="package-title"><div class="dialog-title"><h2 id="package-title">Load package bundle</h2><button data-close aria-label="Cancel package loading">×</button></div>
		\\<p>This package couldn't be downloaded automatically. Its host may block browser access, or the network may be unavailable.</p>
		\\<p><a id="package-download" target="_blank" rel="noopener noreferrer">Download bundle ↗</a></p>
		\\<p id="package-url" class="quiet" style="overflow-wrap:anywhere"></p><p id="package-needed" class="quiet" hidden></p>
		\\<p>Download the <code>.tar.zst</code> file, then load it below. Roclet verifies the package hash before using it and caches verified bundles in this browser. Additional dependencies may ask for their own bundle.</p>
		\\<button id="package-load">Load bundle…</button><input id="package-file" type="file" accept=".tar.zst" aria-label="Load downloaded package bundle" hidden>
		\\<button data-close>Cancel</button><p id="package-status" role="status" aria-live="polite"></p>
		\\<details><summary>Download details</summary><pre id="package-error" style="white-space:pre-wrap;overflow-wrap:anywhere"></pre></details>
		\\</dialog>

	side : {} -> Html.Markup(ctx)
	side = |_|
		\\<dialog id="side-dialog" aria-labelledby="side-title"><div class="dialog-title"><h2 id="side-title">Open side by side</h2><button data-close aria-label="Close side by side">×</button></div>
		\\<p>Choose a notebook for the right panel. Each panel has its own compiler worker, undo history and status.</p><div id="side-choices" class="side-choices"></div></dialog>

	dependencies : {} -> Html.Markup(ctx)
	dependencies = |_|
		\\<dialog id="dependencies-dialog" aria-labelledby="dependencies-title"><div class="dialog-title"><h2 id="dependencies-title">Dependencies & timing</h2><button data-close aria-label="Close dependencies">×</button></div><div id="dependencies-content"></div></dialog>

	rename : {} -> Html.Markup(ctx)
	rename = |_|
		\\<dialog id="rename-dialog" aria-labelledby="rename-title"><div class="dialog-title"><h2 id="rename-title">Rename binding</h2><button data-close aria-label="Close rename">×</button></div><p>Update this definition and its resolved references across the notebook.</p><input id="rename-name" aria-label="New binding name" autocomplete="off"><button id="rename-apply">Rename</button><p id="rename-error" role="status"></p></dialog>

	generated : {} -> Html.Markup(ctx)
	generated = |_|
		\\<dialog id="generated-dialog" aria-labelledby="generated-title"><div class="dialog-title"><h2 id="generated-title">Runnable Roc</h2><button data-close aria-label="Close runnable Roc">×</button></div><pre id="generated"></pre></dialog>
}
