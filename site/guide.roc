app [Model, Msg, init, update, view, subscriptions] {
	pf: platform "https://github.com/lukewilliamboswell/joy/releases/download/0.36.0-rc.2/9cWUW8rHBu8145PVnV5qgMjS7zist4zm8WthSAAJSE87.tar.zst",
	html: "https://github.com/lukewilliamboswell/joy-html/releases/download/0.19.0-rc.3/pecL4axLGH6BzfhWACbGWzU1bg8CtKpXWqMrG5KijLh.tar.zst",
}

import Install

Model : Install.Model
Msg : Install.Msg
init = Install.init
update = Install.update
view = Install.view
subscriptions = Install.subscriptions
