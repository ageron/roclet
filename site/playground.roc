app [Model, Msg, init, update, view, subscriptions] {
	pf: platform "https://github.com/lukewilliamboswell/joy/releases/download/0.36.0-rc.2/9cWUW8rHBu8145PVnV5qgMjS7zist4zm8WthSAAJSE87.tar.zst",
	html: "https://github.com/lukewilliamboswell/joy-html/releases/download/0.19.0-rc.3/pecL4axLGH6BzfhWACbGWzU1bg8CtKpXWqMrG5KijLh.tar.zst",
}

import Formats

Model : Formats.Model
Msg : Formats.Msg
init = Formats.init
update = Formats.update
view = Formats.view
subscriptions = Formats.subscriptions
